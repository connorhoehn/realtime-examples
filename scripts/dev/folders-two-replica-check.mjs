#!/usr/bin/env node
// scripts/dev/folders-two-replica-check.mjs
//
// documents-folders R1.5 acceptance: a folder move made through gateway
// replica A reaches an explorer subscribed on replica B within 1 s.
//
// Connects the mover to WS_A and the watcher to WS_B (port-forward each pod
// separately so the two sockets really land on different replicas), moves a
// seeded document to another seeded folder and back — the tree ends as it
// started — and prints the delivery latency of each `documentsMoved` signal on B
// and of B's per-viewer re-read (`read {documentIds}`, answered by B's own pod)
// that turns the id-only signal into the new placement. It also checks the
// signal carries ids and versions only — no folder name, no placement.
//
//   WS_A=ws://localhost:18081 WS_B=ws://localhost:18082 \
//     node scripts/dev/folders-two-replica-check.mjs [--doc audit-ws1-diagram-id] [--to Research]

import WebSocket from 'ws';

const WS_A = process.env.WS_A || 'ws://localhost:18081';
const WS_B = process.env.WS_B || 'ws://localhost:18082';
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const DOC = flag('doc', '120bc350-b09c-4cd8-b9b8-785ca6296c28'); // audit-ws1-diagram
const TO = flag('to', 'Research');

function token(sub) {
  const payload = Buffer.from(JSON.stringify({ sub, email: `${sub}@local.dev`, org_id: ORG, exp: 9999999999 })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

function connect(url, sub) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url}?userId=${encodeURIComponent(sub)}`, ['bearer-token-v1', token(sub)]);
    const waiters = new Set();
    let node = null;
    socket.on('message', (raw) => {
      const at = performance.now();
      let frame; try { frame = JSON.parse(raw.toString()); } catch { return; }
      if (frame.type === 'session' && frame.status === 'connected') { node = frame.nodeId ?? frame.node ?? null; resolve(api); }
      for (const w of [...waiters]) if (w.test(frame)) { waiters.delete(w); clearTimeout(w.timer); w.resolve({ frame, at }); }
    });
    socket.on('error', reject);
    const api = {
      get node() { return node; },
      send: (f) => socket.send(JSON.stringify(f)),
      wait: (test, ms = 5000) => new Promise((res, rej) => { const w = { test, resolve: res, timer: setTimeout(() => { waiters.delete(w); rej(new Error('timeout')); }, ms) }; waiters.add(w); }),
      close: () => socket.close(),
    };
  });
}

const rid = (tag) => `two-replica-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function main() {
  const a = await connect(WS_A, 'dev-connor');
  const b = await connect(WS_B, 'dev-alice');
  const subId = rid('sub');
  const listB = b.wait((f) => f.type === 'document-folders:list' && f.requestId === subId);
  b.send({ service: 'document-folders', action: 'subscribe', requestId: subId });
  const listId = rid('list');
  const listA = a.wait((f) => f.type === 'document-folders:list' && f.requestId === listId);
  a.send({ service: 'document-folders', action: 'list', requestId: listId });
  const [{ frame: viewA }] = await Promise.all([listA, listB]);
  const target = viewA.folders.find((f) => f.name === TO);
  const start = viewA.documents.find((p) => p.documentId === DOC);
  if (!target || !start) throw new Error(`need folder "${TO}" and document ${DOC} (run scripts/seed-documents-folders.mjs)`);
  console.log(`replica A node=${a.node ?? '?'} · replica B node=${b.node ?? '?'} · doc ${DOC} starts in ${start.folderId}`);

  const results = [];
  let version = start.version;
  for (const [step, folderId] of [['there', target.id], ['back', start.folderId]]) {
    const requestId = rid(step);
    const seen = b.wait((f) => f.type === 'document-folders:event' && f.requestId === requestId);
    const answered = a.wait((f) => f.type === 'document-folders:result' && f.requestId === requestId);
    const t0 = performance.now();
    a.send({ service: 'document-folders', action: 'moveDocuments', requestId, moves: [{ documentId: DOC, folderId, expectedVersion: version }] });
    const [{ frame: result, at: tResult }, { frame: event, at: tEvent }] = await Promise.all([answered, seen]);
    if (!result.ok) throw new Error(`move ${step} refused: ${JSON.stringify(result.results ?? result)}`);
    version = result.placements[0].version;
    const raw = JSON.stringify(event);
    const idOnly = !('moves' in event) && !('folder' in event) && !raw.includes(JSON.stringify(TO)) && Array.isArray(event.documentIds);
    if (!idOnly) throw new Error(`signal is not id-only: ${raw}`);
    // B's client re-reads what the signal named, through its own socket/pod.
    const readId = rid(`read-${step}`);
    const reread = b.wait((f) => f.type === 'document-folders:read' && f.requestId === readId);
    b.send({ service: 'document-folders', action: 'read', requestId: readId, documentIds: event.documentIds });
    const { frame: view, at: tRead } = await reread;
    const placed = view.documents.find((p) => p.documentId === DOC);
    if (!placed || (placed.folderId ?? null) !== (folderId ?? null)) throw new Error(`re-read on B did not show the move: ${JSON.stringify(view)}`);
    results.push({ step, folderId, ackMs: +(tResult - t0).toFixed(1), crossReplicaEventMs: +(tEvent - t0).toFixed(1), rereadMs: +(tRead - t0).toFixed(1), namedInReread: view.folders.some((f) => f.id === (folderId ?? '') && typeof f.name === 'string'), eventVersion: event.versions[0], idOnly });
  }
  a.close(); b.close();
  console.table(results);
  const worst = Math.max(...results.map((r) => r.rereadMs));
  console.log(worst < 1000 ? `PASS: worst cross-replica signal + re-read ${worst} ms (< 1000 ms)` : `FAIL: ${worst} ms`);
  process.exit(worst < 1000 ? 0 : 1);
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
