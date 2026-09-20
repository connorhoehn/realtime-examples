#!/usr/bin/env python3
"""Test the real MQ -> MNS container contract in an owned temporary Compose project.

Requires MNS_IMAGE, MQ_IMAGE and REDIS_IMAGE pointing at locally present images.
Optional application services use development identities on an isolated network.
No host ports or cloud resources are used.
"""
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
args = parser.parse_args()

project = 'middleware-gate-' + uuid.uuid4().hex[:12]
compose_file = str(Path(__file__).with_name('compose.yml'))
base = ['docker', 'compose', '-p', project, '-f', compose_file]
if args.application:
    base += ['--profile', 'application']


def compose(*args):
    try:
        return subprocess.check_output([*base, *args], text=True, stderr=subprocess.PIPE).strip()
    except subprocess.CalledProcessError as error:
        print(error.stderr, file=sys.stderr)
        raise


def api(method, path, body=None, expect=200, origin="http://127.0.0.1:3000/api/v1", headers=None):
    program = (
        f'const r=await fetch({json.dumps(origin)}+{json.dumps(path)},'
        f'{{method:{json.dumps(method)},headers:{json.dumps({"content-type": "application/json", **(headers or {})})},'
        + (f'body:JSON.stringify({json.dumps(body)}),' if body is not None else '')
        + 'signal:AbortSignal.timeout(12000)});'
        'console.log(JSON.stringify({status:r.status,body:await r.json()}));'
    )
    response = json.loads(compose('exec', '-T', 'message-queue', 'node', '--input-type=module', '-e', program))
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


# Refuse missing or remote images before creating any resources.
images = {}
for key in ('MNS_IMAGE', 'MQ_IMAGE', 'REDIS_IMAGE') + (('PLATFORM_API_IMAGE', 'GATEWAY_IMAGE') if args.application else ()):
    image = os.environ[key]
    images[key] = subprocess.check_output(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], text=True).strip()

try:
    up()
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
        application_checks = {'teamAndChannelSurvivedReplacement': True,
                              'documentRecoveredWithoutHotCache': True, 'documentSaveOutageRejected': True,
                              'namedSnapshotKeyRetrievable': True}

    print(json.dumps({'images': images, **application_checks, 'publishSurvivedReplacement': True,
                      'recoveredReceiptDeletedBody': True, 'deleteSurvivedReplacement': True,
                      'storeOutageRejectedAck': True, 'mqReadinessTracksStorage': True,
                      'mqGracefulShutdownCompleted': True, 'publishSurvivedGracefulStop': True, 'sameReceiptRetriedAfterOutage': True,
                      'applicationSchemaInitializedTwice': True, 'initializedTables': len(schema['tables']), 'mqReplicas': 1, 'storeVoters': 1, 'hostPorts': False,
                      'externalNetwork': False}, indent=2))
except Exception:
    print(compose('logs', '--no-color', '--tail', '30'), file=sys.stderr)
    raise
finally:
    # Only this script's UUID-named project; never touches an existing stack.
    compose('down', '--volumes', '--timeout', '10')
