#!/usr/bin/env python3
"""Test the real MQ -> MNS container contract in an owned temporary Compose project.

Requires MNS_IMAGE, MQ_IMAGE and REDIS_IMAGE pointing at locally present images.
No application services, host ports, credentials or cloud resources are used.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid

project = 'middleware-gate-' + uuid.uuid4().hex[:12]
compose_file = str(Path(__file__).with_name('compose.yml'))
base = ['docker', 'compose', '-p', project, '-f', compose_file]


def compose(*args):
    return subprocess.check_output([*base, *args], text=True, stderr=subprocess.PIPE).strip()


def api(method, path, body=None, expect=200):
    program = (
        f'const r=await fetch("http://127.0.0.1:3000/api/v1"+{json.dumps(path)},'
        f'{{method:{json.dumps(method)},headers:{{"content-type":"application/json"}},'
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
for key in ('MNS_IMAGE', 'MQ_IMAGE', 'REDIS_IMAGE'):
    image = os.environ[key]
    images[key] = subprocess.check_output(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], text=True).strip()

try:
    up()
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
    ack(retry_receipt, expect=500)
    up('dynamodb')
    ack(retry_receipt)
    compose('kill', '-s', 'SIGKILL', 'message-queue', 'dynamodb')
    up('dynamodb', 'message-queue', replace=True)
    assert receive() == []
    print(json.dumps({'images': images, 'publishSurvivedReplacement': True,
                      'recoveredReceiptDeletedBody': True, 'deleteSurvivedReplacement': True,
                      'storeOutageRejectedAck': True, 'sameReceiptRetriedAfterOutage': True,
                      'mqReplicas': 1, 'storeVoters': 1, 'hostPorts': False,
                      'externalNetwork': False}, indent=2))
except Exception:
    print(compose('logs', '--no-color', '--tail', '30'), file=sys.stderr)
    raise
finally:
    # Only this script's UUID-named project; never touches an existing stack.
    compose('down', '--volumes', '--timeout', '10')
