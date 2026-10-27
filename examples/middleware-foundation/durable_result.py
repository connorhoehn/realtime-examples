"""C9 durable result + realtime projection gate (acceptance.py --durable-result).

Runs platform-api's own work-graph path end to end in an owned Compose project:

  source publisher -> transactional outbox (DynamoDB) -> outbox drainer -> MQ
  (ddb-v2) -> work-graph consumer -> conditional projection commit with its
  own outbox row -> projection-changed durable event + Redis signal ->
  gateway replay -> a reader's WebSocket.

Across a broker kill, a consumer kill, redelivery of an already-committed
event, a store outage and a stale completion it checks the authoritative rows:
one event marker per business event, contiguous projection revisions, no
pending source outbox rows, a projection-changed event for every revision
drained by the gateway's durable consumer and re-broadcast on Redis (its queue
and DLQ end empty), the realtime signal, and that a WebSocket reader (snapshot, then
the gateway stream from its cursor) sees every revision as one contiguous
watermark chain across gateway, broker, consumer and store kills. It also checks that the durable runtime
profile reports each loss on /health and refuses to start undeclared.

Requires MQ_IMAGE, PLATFORM_API_IMAGE, GATEWAY_IMAGE, REDIS_IMAGE and DDB_LOCAL_IMAGE present
locally. No host ports, no cloud resources; removes only its own project.

MQ_REPLICAS=2 runs the broker as durable-replicated: two processes behind one
service name, and each is SIGKILLed in turn while the other must carry the
outbox, consumer and projection traffic without waiting for the dead one.
"""
import json
import secrets
import os
import subprocess
import sys
import threading
import time

PROJECTION_QUEUE = 'work-graph-projection-changed-v1'
SIGNAL_CHANNEL = 'work-graph.projection.changed'


def run(*, compose, api, up, base, project):
    os.environ.setdefault('MNS_IMAGE', os.environ.get('DDB_LOCAL_IMAGE', ''))
    os.environ.setdefault('WORK_GRAPH_CURSOR_SECRET', secrets.token_urlsafe(48))
    os.environ.setdefault('SERVICE_AUTH_SECRET', secrets.token_urlsafe(48))
    replicas = int(os.environ.setdefault('MQ_REPLICAS', '1'))
    if replicas > 1:
        os.environ.setdefault('MQ_PROFILE', 'durable-replicated')
    images = {}
    for key in ('MQ_IMAGE', 'PLATFORM_API_IMAGE', 'GATEWAY_IMAGE', 'REDIS_IMAGE', 'DDB_LOCAL_IMAGE'):
        inspected = json.loads(subprocess.check_output(['docker', 'image', 'inspect', os.environ[key]], text=True))[0]
        images[key] = {'ref': os.environ[key], 'id': inspected['Id'],
                       'revision': (inspected['Config'].get('Labels') or {}).get('org.opencontainers.image.revision')}

    expected = []        # eventIds the business flow produced, in order
    checks = {}
    signals = []
    subscriber = None

    def probe(*args, expect_ok=True):
        result = subprocess.run([*base, 'exec', '-T', 'platform-api', 'node', 'durable-result-probe.cjs', *args],
                                capture_output=True, text=True, timeout=60)
        if expect_ok:
            assert result.returncode == 0, (args, result.stdout[-2000:], result.stderr[-2000:])
            return json.loads(result.stdout.strip().splitlines()[-1])
        return result

    def health(expect=None):
        out = compose('exec', '-T', 'platform-api', 'node', '-e',
                      "fetch('http://127.0.0.1:3001/health',{signal:AbortSignal.timeout(8000)})"
                      ".then(async r=>console.log(JSON.stringify({status:r.status,body:await r.json()})))"
                      ".catch(e=>console.log(JSON.stringify({status:0,error:String(e)})))")
        value = json.loads(out)
        if expect is not None:
            assert value['status'] == expect, value
        return value

    def failing(value):
        return sorted(check['name'] for check in value.get('body', {}).get('checks', []) if not check.get('ok'))

    def wait_health(expect, timeout=60, predicate=None):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            last = health()
            if last['status'] == expect and (predicate is None or predicate(last)):
                return last
            time.sleep(1)
        raise AssertionError(f'health never reached {expect}: {json.dumps(last)[:2000]}')

    def wait_count(events, timeout=90):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            last = probe('count')
            if last['events'] >= events and last['sourceOutboxPending'] == 0:
                break
            time.sleep(1)
        assert last['events'] == events, ('event markers', events, last)
        assert last['distinctEventIds'] == events, ('duplicate business result', last)
        assert last['revision'] == events and last['deltas'] == events and last['watermarksContiguous'], last
        assert last['sourceOutboxPending'] == 0, last
        return last

    def publish(run_id, status):
        result = probe('publish', run_id, status)
        expected.append(result['eventId'])
        return result['event']

    def reader_events():
        out = compose('logs', '--no-color', '--no-log-prefix', 'ws-client')
        events = []
        for line in out.splitlines():
            line = line.strip()
            if line.startswith('{'):
                try:
                    events.append(json.loads(line))
                except ValueError:
                    pass
        return events

    def reader_chain(events):
        """The watermark the reader holds after applying its frames in order.
        A delta must continue exactly where the reader stands; a snapshot
        (initial or after reset-required) restarts the chain from its watermark."""
        held, gaps = None, []
        for event in events:
            if event['event'] == 'snapshot':
                held = int(event['watermark'])
            elif event['event'] == 'delta':
                if held is None or int(event['previousWatermark']) != held:
                    gaps.append((held, event['previousWatermark'], event['watermark']))
                held = int(event['watermark'])
            elif event['event'] == 'invalidate':
                raise AssertionError(f'reader invalidated: {event}')
        return held, gaps

    def wait_reader(watermark, timeout=90):
        deadline = time.time() + timeout
        held = None
        while time.time() < deadline:
            events = reader_events()
            held, gaps = reader_chain(events)
            assert not gaps, ('reader watermark gap', gaps)
            if held is not None and held >= watermark:
                return events
            time.sleep(1)
        raise AssertionError(f'reader held {held}, expected {watermark}: {json.dumps(reader_events()[-20:])}')

    def broker_containers():
        ids = compose('ps', '-q', 'message-queue').split()
        assert len(ids) == replicas, ('running broker replicas', ids)
        return ids

    def served(container):
        """Queue sends and receives one broker process answered (pino-http lines)."""
        logs = subprocess.run(['docker', 'logs', container], capture_output=True, text=True).stdout
        return {'send': logs.count('/messages"') + logs.count('/messages/batch'),
                'receive': logs.count('/messages/receive')}

    def queue_depth(name):
        """Live messages in a queue: ready, in flight, delayed (v2's own counts)."""
        attrs = api('GET', f'/queues/{name}/attributes')['attributes']
        return {key: int(attrs.get(key, '0')) for key in
                ('ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible', 'ApproximateNumberOfMessagesDelayed')}

    try:
        refused = subprocess.run(['docker', 'run', '--rm', '--network', 'none',
                                  '-e', 'PLATFORM_RUNTIME_PROFILE=durable', '-e', 'DYNAMODB_ENDPOINT=http://dynamodb:8000',
                                  '-e', 'COGNITO_REQUIRED=false', '-e', 'OTEL_SDK_DISABLED=true',
                                  os.environ['PLATFORM_API_IMAGE'], 'node', 'dist/index.js'],
                                 capture_output=True, text=True, timeout=60)
        assert refused.returncode == 2, (refused.returncode, refused.stdout[-1500:], refused.stderr[-1500:])
        assert 'runtime profile requirements failed' in refused.stdout + refused.stderr
        checks['undeclaredDurableProfileRefused'] = True

        up('dynamodb', 'ddb-init', 'mq-table-init', 'redis', 'message-queue', 'platform-api', 'gateway')
        ready = wait_health(200)
        assert all(check['ok'] for check in ready['body']['checks'] if check['name'].startswith('feature:')), ready
        checks['durableProfileReady'] = sorted(c['name'] for c in ready['body']['checks'] if c['name'].startswith('feature:'))
        for line in compose('logs', '--no-color', 'message-queue').splitlines():
            if 'Queue runtime requirements satisfied' in line:
                checks['brokerRuntime'] = json.loads(line.split('|', 1)[1])['runtime']
        assert checks.get('brokerRuntime', {}).get('store') == 'ddb-v2', checks.get('brokerRuntime')
        probe('seed')
        up('ws-client')
        wait_reader(0, timeout=60)

        subscriber = subprocess.Popen([*base, 'exec', '-T', 'redis', 'redis-cli', '--raw', 'SUBSCRIBE', SIGNAL_CHANNEL],
                                      stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)

        def read_signals():
            for line in subscriber.stdout:
                line = line.strip()
                if line.startswith('{'):
                    try:
                        wire = json.loads(line)
                        signals.append((wire['metadata']['publisherNodeId'], wire['payload']['revision']))
                    except (ValueError, KeyError):
                        pass
        threading.Thread(target=read_signals, daemon=True).start()
        time.sleep(1)

        # 1. Steady state.
        publish('run-a', 'running'); publish('run-a', 'completed'); publish('run-b', 'running')
        wait_count(len(expected))
        # Under the 30 s safety poll: the projection-changed signal drove it.
        caught_up = time.time()
        wait_reader(len(expected), timeout=10)
        checks['steadyState'] = len(expected)
        checks['readerLagAfterCommitSeconds'] = round(time.time() - caught_up, 1)

        # 2. Broker killed: readiness drops on the mandatory catalog; accepted
        #    outbox rows wait in DynamoDB and drain once a new broker serves.
        compose('kill', '-s', 'SIGKILL', 'message-queue')
        lost = wait_health(503, predicate=lambda v: 'feature:event-catalog' in failing(v))
        checks['brokerLossFailsReadiness'] = failing(lost)
        publish('run-b', 'completed'); publish('run-c', 'running')
        time.sleep(3)
        assert probe('count')['sourceOutboxPending'] >= 1, 'outbox rows should wait while the broker is down'
        up('message-queue', replace=True)
        wait_health(200)
        wait_count(len(expected))
        checks['brokerReplacedNoLossNoDuplicate'] = True

        # 2b. Replicated: one broker at a time is SIGKILLed. The survivor serves
        #     the same name; accepted events finish while the victim stays down.
        if replicas > 1:
            survivals = []
            for index in range(replicas):
                containers = broker_containers()
                victim = containers[index]
                subprocess.run(['docker', 'kill', '-s', 'SIGKILL', victim], check=True, capture_output=True)
                publish(f'run-r{index}', 'running'); publish(f'run-r{index}', 'completed')
                wait_count(len(expected))
                wait_reader(len(expected))
                survivals.append({'killed': victim[:12], 'events': len(expected)})
                up('message-queue')
                wait_health(200)
            per_replica = {c[:12]: served(c) for c in broker_containers()}
            assert all(v['receive'] > 0 for v in per_replica.values()), ('every replica must serve receives', per_replica)
            checks['replicatedBrokerSurvivedEachLoss'] = {'replicas': replicas, 'survivals': survivals,
                                                          'served': per_replica}

        # 3. Consumer process killed mid-stream and replaced.
        publish('run-c', 'completed'); publish('run-d', 'running'); publish('run-d', 'completed')
        compose('kill', '-s', 'SIGKILL', 'platform-api')
        up('platform-api', replace=True)
        wait_health(200)
        wait_count(len(expected))
        checks['consumerReplacedNoLossNoDuplicate'] = True
        wait_reader(len(expected))

        # 3b. Gateway killed: the signals published meanwhile reach nobody. The
        #     reader reconnects to the replacement with its last cursor and the
        #     replay from that watermark carries what it missed.
        compose('kill', '-s', 'SIGKILL', 'gateway')
        publish('run-h', 'running'); publish('run-h', 'completed')
        wait_count(len(expected))
        up('gateway', replace=True)
        wait_reader(len(expected))
        checks['gatewayReplacedReaderCaughtUp'] = True

        # 4. Redelivery of results that already committed (the lost-ACK case):
        #    the same events arrive again through outbox and broker.
        committed = probe('publish', 'run-e', 'running')
        expected.append(committed['eventId'])
        wait_count(len(expected))
        for _ in range(2):
            probe('replay', json.dumps(committed['event']))
        time.sleep(4)
        after_replay = wait_count(len(expected))
        checks['redeliveredCommittedResultIgnored'] = after_replay['events'] == len(expected)

        # 5. Store outage: readiness fails, writes are refused (not dropped),
        #    and the persisted rows survive the store process restarting.
        compose('kill', '-s', 'SIGKILL', 'dynamodb')
        outage = wait_health(503, predicate=lambda v: 'dynamodb' in failing(v))
        checks['storeLossFailsReadiness'] = failing(outage)
        rejected = probe('publish', 'run-f', 'running', expect_ok=False)
        assert rejected.returncode != 0, 'publish must fail while the store is down'
        up('dynamodb')
        wait_health(200, timeout=120)
        wait_count(len(expected))
        publish('run-f', 'running')
        wait_count(len(expected))
        checks['storeOutageRejectedThenRecovered'] = True

        # 6. Stale completion: an old expected revision is refused unchanged.
        stale = probe('stale', 'run-g')
        assert stale['refused'] == 'WorkGraphConcurrencyError' and stale['unchanged'], stale
        checks['staleCompletionRejected'] = True

        # 7. Realtime projection: the gateway's durable consumer drained a
        #    projection-changed event for every revision (redelivery may repeat
        #    one, never skip one) and re-broadcast each on Redis; nothing waits
        #    in the queue or was dead-lettered.
        final = wait_count(len(expected))
        everything = set(range(1, final['revision'] + 1))
        deadline = time.time() + 60
        while time.time() < deadline:
            rebroadcast = {revision for node, revision in signals if not node.startswith('platform-api@')}
            depth = queue_depth(PROJECTION_QUEUE)
            if everything <= rebroadcast and not any(depth.values()):
                break
            time.sleep(1)
        assert everything <= rebroadcast, ('not re-broadcast', sorted(everything - rebroadcast))
        assert not any(depth.values()), ('projection queue not drained', depth)
        dead = queue_depth(PROJECTION_QUEUE + '-dlq')
        assert not any(dead.values()), ('projection events dead-lettered', dead)
        checks['projectionEventsConsumedAndRebroadcast'] = {
            'revisions': final['revision'], 'rebroadcast': len(rebroadcast & everything),
            'queueDepth': depth, 'deadLettered': dead}
        assert signals and max(revision for _, revision in signals) == final['revision'], (signals, final)
        checks['realtimeSignalReachedFinalRevision'] = True
        events = wait_reader(final['revision'])
        held, gaps = reader_chain(events)
        assert held == final['revision'] and not gaps, (held, gaps)
        tally = {}
        for event in events:
            tally[event['event']] = tally.get(event['event'], 0) + 1
        checks['webSocketReaderReachedFinalRevision'] = {
            'watermark': held, 'contiguous': True, 'frames': tally,
            'resets': sorted({e.get('reason') for e in events if e['event'] == 'reset-required'} - {None})}

        print(json.dumps({'project': project, 'images': images, 'brokerReplicas': replicas,
                          'businessEvents': len(expected),
                          'final': final, **checks, 'hostPorts': False, 'externalNetwork': False}, indent=2))
        return 0
    except Exception:
        try:
            print(compose('logs', '--no-color', '--tail', '80', 'message-queue', 'platform-api', 'gateway', 'ws-client'), file=sys.stderr)
        except Exception as log_error:
            print(f'Could not collect logs for {project}: {log_error}', file=sys.stderr)
        raise
    finally:
        if subscriber and subscriber.poll() is None:
            subscriber.kill()
        failing_run = sys.exc_info()[0] is not None
        try:
            compose('down', '--volumes', '--timeout', '10')
        except Exception as cleanup_error:
            print(f'Cleanup incomplete for owned project {project}: {cleanup_error}', file=sys.stderr)
            if not failing_run:
                raise
