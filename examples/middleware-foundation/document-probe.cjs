#!/usr/bin/env node
// Real gateway wire protocol, using its installed ws/Yjs packages.
const WebSocket = require('ws');
const Y = require('yjs');
const assert = require('node:assert/strict');
const mode = process.argv[2];
const expected = 'Document saved before gateway replacement';
const ws = new WebSocket('ws://gateway:8080/?userId=foundation-user&org=foundation-org');
const frames = [];
const waiters = new Set();
let failure;
ws.on('message', raw => {
  const frame = JSON.parse(raw.toString());
  frames.push(frame);
  if (frame.type === 'error' || frame.action === 'error') failure = Error(JSON.stringify(frame));
  for (const wake of waiters) wake();
});
ws.on('error', error => { failure = error; for (const wake of waiters) wake(); });
function wait(predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('Timed out; frames=' + JSON.stringify(frames.slice(-6)))), 15000);
    const check = () => {
      if (failure) return finish(failure);
      const found = frames.findIndex(predicate);
      if (found >= 0) finish(null, frames.splice(found, 1)[0]);
    };
    const finish = (error, value) => {
      clearTimeout(timer); waiters.delete(check);
      if (error) reject(error); else resolve(value);
    };
    waiters.add(check); check();
  });
}
const send = (action, data) => ws.send(JSON.stringify({ service: 'crdt', action, ...data }));
(async () => {
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  let documentId = process.argv[3];
  if (mode === 'write') {
    send('createDocument', { meta: { title: 'Foundation recovery document' } });
    documentId = (await wait(f => f.action === 'documentCreated')).document.id;
    assert(documentId);
  }
  const channel = 'doc:' + documentId;
  send('subscribe', { channel });
  await wait(f => f.action === 'subscribed' && f.channel === channel);
  const initial = await wait(f => f.type === 'crdt:snapshot' && f.channel === channel);
  if (mode === 'write') {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(initial.snapshot, 'base64'));
    doc.getText('content').insert(0, expected);
    send('update', { channel, update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') });
    send('saveVersion', { channel, name: 'Recovery checkpoint' });
    await wait(f => f.action === 'versionSaved' && f.channel === channel);
    send('getSnapshot', { channel });
    const persisted = await wait(f => f.type === 'crdt:snapshot' && f.channel === channel);
    const checked = new Y.Doc();
    Y.applyUpdate(checked, Buffer.from(persisted.snapshot, 'base64'));
    assert.equal(checked.getText('content').toString(), expected);
    checked.destroy(); doc.destroy();
  } else {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(initial.snapshot, 'base64'));
    assert.equal(doc.getText('content').toString(), expected);
    doc.destroy();
    send('listDocuments', {});
    const listed = await wait(f => f.action === 'documentList');
    assert(listed.documents.some(d => d.id === documentId), 'Document metadata missing');
  }
  console.log(JSON.stringify({ documentId, contentVerified: true, mode }));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => ws.terminate());
