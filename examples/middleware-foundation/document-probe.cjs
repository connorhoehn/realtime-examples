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
  if ((frame.type === 'error' || frame.action === 'error') && mode !== 'fail-save' && mode !== 'fail-load') failure = Error(JSON.stringify(frame));
  for (const wake of waiters) wake();
});
ws.on('error', error => { failure = error; for (const wake of waiters) wake(); });
function wait(predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('Timed out; frames=' + JSON.stringify(frames.slice(-6).map(({ type, action, channel }) => ({ type, action, channel }))))), 15000);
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
  if (mode === 'fail-load') {
    await wait(f => f.type === 'error' && f.service === 'crdt');
    assert(!frames.some(f => f.channel === channel && (f.action === 'subscribed' || f.type === 'crdt:snapshot')));
    console.log(JSON.stringify({ documentId, loadRejected: true }));
    return;
  }
  await wait(f => f.action === 'subscribed' && f.channel === channel);
  const initial = await wait(f => f.type === 'crdt:snapshot' && f.channel === channel);
  if (mode === 'write' || mode === 'checkpoint' || mode === 'fail-save') {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(initial.snapshot, 'base64'));
    if (mode === 'write') {
      doc.getText('content').insert(0, expected);
      send('update', { channel, update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') });
    }
    if (mode === 'fail-save') {
      // Subscribe while storage is available; then the orchestrator kills it.
      // Otherwise subscription's metadata lookup fails before save is exercised.
      const proceed = new Promise(resolve => process.stdin.once('data', resolve));
      console.log(JSON.stringify({ readyForOutage: true }));
      await proceed;
      process.stdin.pause();
    }
    send('saveVersion', { channel, name: 'Recovery checkpoint' });
    if (mode === 'fail-save') {
      await wait(f => f.type === 'error' && f.service === 'crdt');
      assert(!frames.some(f => f.action === 'versionSaved'));
    } else {
      const saved = await wait(f => f.action === 'versionSaved' && f.channel === channel);
      // The acknowledged version key must retrieve the bytes that were saved.
      send('getSnapshotAtVersion', { channel, timestamp: saved.timestamp });
      const persisted = await wait(f => f.action === 'snapshot' && f.channel === channel && f.version);
      const checked = new Y.Doc();
      Y.applyUpdate(checked, Buffer.from(persisted.update, 'base64'));
      assert.equal(checked.getText('content').toString(), expected);
      checked.destroy();
    }
    doc.destroy();
  } else {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(initial.snapshot, 'base64'));
    assert.equal(doc.getText('content').toString(), expected);
    doc.destroy();
    send('listDocuments', {});
    const listed = await wait(f => f.action === 'documentList');
    assert(listed.documents.some(d => d.id === documentId), 'Document metadata missing');
  }
  console.log(JSON.stringify({ documentId, contentVerified: mode !== 'fail-save', saveRejected: mode === 'fail-save', mode }));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => ws.terminate());
