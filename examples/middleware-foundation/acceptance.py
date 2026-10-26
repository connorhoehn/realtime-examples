#!/usr/bin/env python3
"""Test the real MQ -> MNS container contract in an owned temporary Compose project.

Requires MNS_IMAGE, MQ_IMAGE and REDIS_IMAGE pointing at locally present images.
Optional application services use development identities on an isolated network.
No host ports or cloud resources are used.
"""
import secrets
import argparse
import base64
import json
import os
from pathlib import Path
import subprocess
import selectors
import sys
import uuid

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--application', action='store_true', help='Also verify platform API teams across replacement')
parser.add_argument('--durable-result', action='store_true',
                    help='C9: outbox -> MQ -> consumer -> idempotent projection -> realtime signal on DynamoDB Local')
args = parser.parse_args()

os.environ.setdefault('MQ_SERVICE_AUTH_SECRET', secrets.token_urlsafe(32))
os.environ.setdefault('EVENT_CATALOG_AUTH_TOKEN', secrets.token_urlsafe(32))

project = 'middleware-gate-' + uuid.uuid4().hex[:12]
compose_file = str(Path(__file__).with_name('compose.yml'))
base = ['docker', 'compose', '-p', project, '-f', compose_file]
if args.application or args.durable_result:
    base += ['--profile', 'application']
if args.durable_result:
    base[base.index(compose_file) + 1:base.index(compose_file) + 1] = ['-f', str(Path(__file__).with_name('compose.durable-result.yml'))]


def compose(*args):
    try:
        return subprocess.check_output([*base, *args], text=True, stderr=subprocess.PIPE).strip()
    except subprocess.CalledProcessError as error:
        print(error.stderr, file=sys.stderr)
        raise


def api(method, path, body=None, expect=200, origin="http://127.0.0.1:3000/api/v1", headers=None, signed=True):
    program = (
        "import {createServiceRequestHeaders} from '@connorhoehn/service-runtime';"
        f'const url={json.dumps(origin)}+{json.dumps(path)}, method={json.dumps(method)};'
        f'const body={json.dumps(json.dumps(body) if body is not None else "")};'
        f'const headers={json.dumps({"content-type": "application/json", **(headers or {})})};'
        + ("Object.assign(headers,createServiceRequestHeaders({secret:process.env.MQ_SERVICE_AUTH_SECRET,serviceId:'acceptance',audience:'message-queue'})({url,method,body}));"
           if signed and origin.startswith('http://127.0.0.1:3000') else '')
        + ("headers.Authorization='Bearer '+process.env.EVENT_CATALOG_AUTH_TOKEN;"
           if signed and origin.startswith('http://event-catalog:3010') else '')
        + 'const r=await fetch(url,{method,headers,'
        + ('body,' if body is not None else '')
        + "redirect:'error',signal:AbortSignal.timeout(12000)});"
        'console.log(JSON.stringify({status:r.status,body:await r.json()}));'
    )
    runner = 'platform-api' if origin.startswith('http://event-catalog:3010') else 'message-queue'
    response = json.loads(compose('exec', '-T', runner, 'node', '--input-type=module', '-e', program))
    assert response['status'] == expect, (method, path, response)
    return response['body']


def up(*services, replace=False):
    compose('up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '90',
            *(['--force-recreate'] if replace else []), *services)


def receive():
    return api('POST', '/queues/recovery/messages/receive', {'max_number_of_messages': 1})['messages']


def ack(receipt, expect=200):
    from urllib.parse import quote
    return api('DELETE', '/queues/recovery/messages/' + quote(receipt, safe=''), expect=expect)


if args.durable_result:
    from durable_result import run as run_durable_result
    sys.exit(run_durable_result(compose=compose, api=api, up=up, base=base, project=project))

# Refuse missing or remote images before creating any resources.
images = {}
for key in ('MNS_IMAGE', 'MQ_IMAGE', 'REDIS_IMAGE') + (('PLATFORM_API_IMAGE', 'GATEWAY_IMAGE', 'CATALOG_IMAGE') if args.application else ()):
    image = os.environ[key]
    images[key] = subprocess.check_output(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], text=True).strip()

try:
    unconfigured = subprocess.run(['docker', 'run', '--rm', '--network', 'none',
        '-e', 'NODE_ENV=production', os.environ['MQ_IMAGE']], capture_output=True, text=True, timeout=20)
    assert unconfigured.returncode != 0, 'Unconfigured production MQ unexpectedly started'
    assert 'MQ service authentication requires a secret and caller allowlist' in unconfigured.stdout + unconfigured.stderr
    if args.application:
        unconfigured_catalog = subprocess.run(['docker', 'run', '--rm', '--network', 'none',
            '-e', 'NODE_ENV=production', '-e', 'REDIS_URL=redis://127.0.0.1:1', os.environ['CATALOG_IMAGE']],
            capture_output=True, text=True, timeout=20)
        assert unconfigured_catalog.returncode != 0
        assert 'required in production' in unconfigured_catalog.stdout + unconfigured_catalog.stderr
    up()
    api('GET', '/queues', expect=401, signed=False)
    ws_auth = compose('exec', '-T', 'message-queue', 'node', '--input-type=module', '-e', """
      import {WebSocket} from 'ws';
      import {createServiceRequestHeaders} from '@connorhoehn/service-runtime';
      const url='http://127.0.0.1:3000/ws';
      async function connect(headers, admitted) {
        await new Promise((resolve,reject)=>{
          const ws=new WebSocket(url.replace('http:','ws:'),{headers});
          const timeout=setTimeout(()=>{ws.terminate();reject(Error('upgrade timeout'));},4000);
          ws.on('open',()=>{clearTimeout(timeout);ws.close();admitted?resolve():reject(Error('unsigned upgrade admitted'));});
          ws.on('error',error=>{clearTimeout(timeout);!admitted && error.message.includes('401')?resolve():reject(error);});
        });
      }
      await connect({},false);
      const headers=createServiceRequestHeaders({secret:process.env.MQ_SERVICE_AUTH_SECRET,serviceId:'acceptance',audience:'message-queue'})({url,method:'GET',body:''});
      await connect(headers,true);
      console.log('upgrades-verified');
    """)
    assert 'upgrades-verified' in ws_auth
    api('DELETE', '/queues/recovery/messages/unknown', expect=401, signed=False)
    # An already initialized store must be safe to revisit without masking drift.
    revisit = compose('run', '--rm', '--no-deps', 'ddb-init')
    schema = json.loads(Path(compose_file).parents[2].joinpath('infra/dynamodb-schemas.json').read_text())
    assert all('ready ' + table['tableName'] in revisit.splitlines() for table in schema['tables']), revisit
    api('POST', '/queues', {'queue_name': 'recovery', 'configuration': {'visibility_timeout_seconds': 120}}, expect=201)
    sent = api('POST', '/queues/recovery/messages', {'message_body': 'accepted-before-crash'}, expect=201)
    # No graceful flush. Recreate both services over the same store volume.
    compose('kill', '-s', 'SIGKILL', 'message-queue', 'dynamodb')
    up('dynamodb', 'message-queue', replace=True)
    messages = receive()
    assert len(messages) == 1 and messages[0]['body'] == 'accepted-before-crash', messages
    assert messages[0]['message_id'] == sent['message_id'], messages
    receipt = messages[0]['receipt_handle']
    # Receipt issued before MQ dies must remove the durable body after recovery.
    compose('kill', '-s', 'SIGKILL', 'message-queue')
    up('message-queue', replace=True)
    ack(receipt)
    assert receive() == []
    # Acknowledged deletion must also survive store and process replacement.
    compose('kill', '-s', 'SIGKILL', 'message-queue', 'dynamodb')
    up('dynamodb', 'message-queue', replace=True)
    assert receive() == []
    api('POST', '/queues/recovery/messages', {'message_body': 'retry-after-outage'}, expect=201)
    retry_receipt = receive()[0]['receipt_handle']
    compose('kill', '-s', 'SIGKILL', 'dynamodb')
    api('GET', '/ready', expect=503, origin='http://127.0.0.1:3000')
    api('GET', '/health', origin='http://127.0.0.1:3000')
    ack(retry_receipt, expect=500)
    up('dynamodb')
    api('GET', '/ready', origin='http://127.0.0.1:3000')
    ack(retry_receipt)
    compose('kill', '-s', 'SIGKILL', 'message-queue', 'dynamodb')
    up('dynamodb', 'message-queue', replace=True)
    assert receive() == []
    # SIGTERM must complete the lifecycle hooks, not wait for Docker's SIGKILL.
    api('POST', '/queues/recovery/messages', {'message_body': 'before-graceful-stop'}, expect=201)
    queue_container = compose('ps', '-q', 'message-queue')
    compose('stop', '--timeout', '35', 'message-queue')
    state = json.loads(subprocess.check_output(['docker', 'inspect', '--format', '{{json .State}}', queue_container], text=True))
    assert state['ExitCode'] == 0 and not state['OOMKilled'], state
    shutdown_logs = compose('logs', '--no-color', 'message-queue')
    assert 'hook done: storage' in shutdown_logs and 'hook error:' not in shutdown_logs, shutdown_logs[-3000:]
    up('message-queue')
    graceful = receive()
    assert len(graceful) == 1 and graceful[0]['body'] == 'before-graceful-stop', graceful
    ack(graceful[0]['receipt_handle'])
    application_checks = {}
    if args.application:
        declaration = {'name': 'foundation:registered', 'transport': 'durable', 'producer': 'acceptance',
                       'schema': {'type': 'object', 'properties': {'retained': {'type': 'boolean'}}}}
        api('POST', '/events', declaration, expect=401, origin='http://event-catalog:3010/api', signed=False)
        api('POST', '/events', declaration, expect=201, origin='http://event-catalog:3010/api')
        compose('kill', '-s', 'SIGKILL', 'event-catalog')
        up('event-catalog', replace=True)
        registered = api('GET', '/events/foundation%3Aregistered', origin='http://event-catalog:3010/api')
        assert registered['name'] == declaration['name'], registered
        catalog_probe = subprocess.Popen([*base, 'exec', '-T', 'platform-api', 'node', 'catalog-probe.cjs'],
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(catalog_probe.stdout, selectors.EVENT_READ)
                assert selector.select(30), 'Catalog consumer did not receive the message'
                assert json.loads(catalog_probe.stdout.readline())['readyForOutage']
                compose('kill', '-s', 'SIGKILL', 'dynamodb')
                catalog_probe.stdin.write('release\n'); catalog_probe.stdin.flush()
                assert selector.select(30), 'Catalog consumer did not observe failed acknowledgement'
                assert json.loads(catalog_probe.stdout.readline())['acknowledgementFailureObserved']
            up('dynamodb')
            output, error = catalog_probe.communicate('recover\n', timeout=35)
            assert catalog_probe.returncode == 0, error
            assert json.loads(output)['redeliveryRecovered']
        finally:
            if catalog_probe.poll() is None:
                catalog_probe.kill()
                catalog_probe.communicate()

        def encode(value):
            return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip('=')
        # Development identity only, in this isolated SKIP_AUTH profile.
        token = encode({'alg': 'none'}) + '.' + encode({'sub': 'foundation-user', 'orgId': 'foundation-org'}) + '.'
        def platform(method, path, body=None, expect=200):
            return api(method, path, body, expect, origin='http://platform-api:3001/api', headers={'authorization': 'Bearer ' + token})
        created = platform('POST', '/teams', {'name': 'Recovery team'}, expect=201)
        team_id = created['team']['teamId']
        assert len(created['channels']) == 1, created
        compose('kill', '-s', 'SIGKILL', 'platform-api', 'dynamodb')
        up('dynamodb', 'platform-api', replace=True)
        teams = platform('GET', '/teams')['teams']
        found = next((team for team in teams if team['teamId'] == team_id), None)
        assert found and len(found['channels']) == 1, teams
        ownership_config = json.loads(compose('exec', '-T', 'gateway', 'node', '-e',
            "console.log(JSON.stringify({routing:process.env.WSG_ENABLE_OWNERSHIP_ROUTING,replicas:process.env.WSG_EXPECTED_CLUSTER_SIZE}))"))
        assert ownership_config == {'routing': 'true', 'replicas': '1'}, ownership_config
        written = json.loads(compose('exec', '-T', 'gateway', 'node', 'document-probe.cjs', 'write'))
        probe = subprocess.Popen([*base, 'exec', '-T', 'gateway', 'node', 'document-probe.cjs', 'fail-save', written['documentId']],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(probe.stdout, selectors.EVENT_READ)
                assert selector.select(25), 'Document probe did not subscribe before outage'
                assert json.loads(probe.stdout.readline())['readyForOutage']
            compose('kill', '-s', 'SIGKILL', 'dynamodb')
            output, error = probe.communicate('save\n', timeout=30)
            assert probe.returncode == 0, error
            assert json.loads(output)['saveRejected']
        finally:
            if probe.poll() is None:
                probe.kill()
                probe.communicate()
        up('dynamodb')
        compose('exec', '-T', 'gateway', 'node', 'document-probe.cjs', 'checkpoint', written['documentId'])
        compose('kill', '-s', 'SIGKILL', 'gateway', 'dynamodb')
        compose('exec', '-T', 'redis', 'redis-cli', 'DEL', 'crdt:snapshot:doc:' + written['documentId'])
        up('dynamodb', 'gateway', replace=True)
        recovered = json.loads(compose('exec', '-T', 'gateway', 'node', 'document-probe.cjs', 'read', written['documentId']))
        assert recovered['contentVerified']
        # Keep metadata available but corrupt this test document's durable bytes.
        # After a cold restart, the library must reject loading rather than expose
        # an empty editable document. Repair the bytes and retry without restart.
        snapshot_program = """
          const {DynamoDBClient, QueryCommand, PutItemCommand} = require('@aws-sdk/client-dynamodb');
          const ddb = new DynamoDBClient({region:'us-east-1',endpoint:'http://dynamodb:8000',
            credentials:{accessKeyId:'local',secretAccessKey:'local'}});
          const table = 'crdt-snapshots';
        """
        read_program = snapshot_program + f"""
          const result = await ddb.send(new QueryCommand({{TableName:table,
            KeyConditionExpression:'documentId = :id',ExpressionAttributeValues:{{':id':{{S:{json.dumps('doc:' + written['documentId'])}}}}},
            ScanIndexForward:false,Limit:1}}));
          const item=result.Items[0];
          const original=Buffer.from(item.snapshot.B).toString('base64');
          item.snapshot.B=Buffer.from('corrupt test snapshot');
          await ddb.send(new PutItemCommand({{TableName:table,Item:item}}));
          item.snapshot.B=original;
          console.log(JSON.stringify(item)); ddb.destroy();
        """
        def snapshot_exec(program):
            return compose('exec', '-T', 'message-queue', 'node', '-e',
                           '(async()=>{' + program + '})().catch(e=>{console.error(e);process.exitCode=1})')
        original = json.loads(snapshot_exec(read_program))
        compose('kill', '-s', 'SIGKILL', 'gateway')
        compose('exec', '-T', 'redis', 'redis-cli', 'DEL', 'crdt:snapshot:doc:' + written['documentId'])
        up('gateway', replace=True)
        failed_load = json.loads(compose('exec', '-T', 'gateway', 'node', 'document-probe.cjs', 'fail-load', written['documentId']))
        assert failed_load['loadRejected']
        snapshot_exec(snapshot_program + f"""
          const item={json.dumps(original)}; item.snapshot.B=Buffer.from(item.snapshot.B,'base64');
          await ddb.send(new PutItemCommand({{TableName:table,Item:item}})); ddb.destroy();
        """)
        retried = json.loads(compose('exec', '-T', 'gateway', 'node', 'document-probe.cjs', 'read', written['documentId']))
        assert retried['contentVerified']
        application_checks = {'teamAndChannelSurvivedReplacement': True,
                              'documentRecoveredWithoutHotCache': True, 'documentSaveOutageRejected': True,
                              'namedSnapshotKeyRetrievable': True, 'corruptColdLoadRejected': True,
                              'coldLoadRetryRecoveredContent': True, 'catalogRegistrySurvivedReplacement': True, 'catalogMutationAuthentication': True, 'catalogMissingProductionTokenRefused': True,
                              'catalogAcknowledgementFailureRedelivered': True,
                              'documentOwnershipRoutingEnabled': True, 'gatewayReplicas': 1}

    print(json.dumps({'images': images, **application_checks, 'publishSurvivedReplacement': True,
                      'recoveredReceiptDeletedBody': True, 'deleteSurvivedReplacement': True,
                      'storeOutageRejectedAck': True, 'mqReadinessTracksStorage': True,
                      'mqGracefulShutdownCompleted': True, 'publishSurvivedGracefulStop': True, 'sameReceiptRetriedAfterOutage': True,
                      'applicationSchemaInitializedTwice': True, 'initializedTables': len(schema['tables']), 'mqServiceAuthentication': True, 'mqMissingProductionSecretRefused': True, 'mqWebSocketAuthentication': True, 'mqReplicas': 1, 'storeVoters': 1, 'hostPorts': False,
                      'externalNetwork': False}, indent=2))
except Exception:
    try:
        print(compose('logs', '--no-color', '--tail', '30'), file=sys.stderr)
    except Exception as log_error:
        print(f'Could not collect logs for {project}: {log_error}', file=sys.stderr)
    raise
finally:
    # Only this script's UUID-named project; never touches an existing stack.
    failing = sys.exc_info()[0] is not None
    try:
        compose('down', '--volumes', '--timeout', '10')
    except Exception as cleanup_error:
        print(f'Cleanup incomplete for owned project {project}: {cleanup_error}', file=sys.stderr)
        if not failing:
            raise
