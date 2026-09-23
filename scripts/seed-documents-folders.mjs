#!/usr/bin/env node
// scripts/seed-documents-folders.mjs
//
// Seeds the folders from the Documents folders-view mockup
// (docs/design/documents-folders/REQUIREMENTS.md R1) and files the existing
// seeded documents into them:
//
//   Sprint planning
//     Meetings          ← Sprint review (active-now-*-sprint-review), Planning sync transcript
//     Release assets    ← Release plan (active-now-*-release-plan)
//   Auth migration      ← the NFR audit decks (audit-nfr*)
//   Audit Renderers     ← every other audit-* deck, diagram and page
//   Research            ← the legacy seed checks (audit-legacy-*)
//
// Through the gateway's `document-folders` service — the same conditional,
// request-id writes and live events the explorer uses — never straight to the
// table. Idempotent: an existing folder (same name, same parent) is reused and
// a document already in its folder is left alone. Only seeded documents are
// touched (id `audit-…` / `active-now-…`, or a title starting "audit"); no
// document row is written at all — filing is a placement in the folders table.
//
//   node scripts/seed-documents-folders.mjs [--owner dev-connor] [--dry-run]
//
// Env: WS_URL (default ws://localhost:18080), WORK_GRAPH_ORG (default dev-org).

import WebSocket from 'ws';

const WS = process.env.WS_URL || 'ws://localhost:18080';
const API = process.env.PLATFORM_API_URL || 'http://localhost:13001';
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const OWNER = flag('owner', 'dev-connor');
const DRY = process.argv.includes('--dry-run');

const TREE = [
  { name: 'Sprint planning', children: [
    { name: 'Meetings', match: (d) => /^active-now-.*-sprint-review$/.test(d.id) || /^planning sync transcript/i.test(d.title) },
    { name: 'Release assets', match: (d) => /^active-now-.*-release-plan$/.test(d.id) },
  ] },
  { name: 'Auth migration', match: (d) => /^audit-nfr/.test(d.id) },
  { name: 'Audit Renderers', match: (d) => isSeeded(d) && !/^audit-nfr/.test(d.id) && !/^audit-legacy/i.test(d.title) && !/^active-now-/.test(d.id) },
  { name: 'Research', match: (d) => /^audit-legacy/i.test(d.title) },
];

function isSeeded(d) {
  return /^audit-/.test(d.id) || /^active-now-/.test(d.id) || /^audit/i.test(d.title || '');
}

function token(sub) {
  const payload = Buffer.from(JSON.stringify({
    sub, email: `${sub.replace(/^dev-/, '')}@local.dev`, given_name: sub.replace(/^dev-/, ''), family_name: 'Local', org_id: ORG, exp: 9999999999,
  })).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

function connect(sub) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${WS}?userId=${encodeURIComponent(sub)}`, ['bearer-token-v1', token(sub)]);
    const waiters = new Set();
    socket.on('message', (raw) => {
      let frame; try { frame = JSON.parse(raw.toString()); } catch { return; }
      if (frame.type === 'session' && frame.status === 'connected') resolve(api);
      for (const w of [...waiters]) if (w.test(frame)) { waiters.delete(w); clearTimeout(w.timer); w.resolve(frame); }
    });
    socket.on('error', reject);
    const api = {
      send: (frame) => socket.send(JSON.stringify(frame)),
      wait: (test, ms = 15_000) => new Promise((res, rej) => {
        const w = { test, resolve: res, timer: setTimeout(() => { waiters.delete(w); rej(new Error('timed out waiting for the gateway')); }, ms) };
        waiters.add(w);
      }),
      close: () => socket.close(),
    };
  });
}

async function call(gw, action, body) {
  const requestId = body.requestId;
  const answer = gw.wait((f) => (f.type === 'document-folders:result' || f.type === 'document-folders:list') && f.requestId === requestId);
  gw.send({ service: 'document-folders', action, ...body });
  return answer;
}

async function listDocuments(gw) {
  const answer = gw.wait((f) => f.type === 'crdt' && f.action === 'documentList');
  gw.send({ service: 'crdt', action: 'listDocuments' });
  return (await answer).documents ?? [];
}

async function main() {
  const gw = await connect(OWNER);
  const documents = await listDocuments(gw);
  let view = await call(gw, 'list', { requestId: `seed-folders-list-${Date.now()}` });
  if (view.ok === false) throw new Error(`folders unavailable: ${view.code} ${view.message}`);
  const summary = { createdFolders: [], reusedFolders: [], moved: [], alreadyFiled: [], refused: [] };

  async function ensureFolder(name, parentFolderId) {
    const existing = view.folders.find((f) => f.name === name && (f.parentFolderId ?? null) === parentFolderId);
    if (existing) { summary.reusedFolders.push(name); return existing.id; }
    if (DRY) { summary.createdFolders.push(`${name} (dry run)`); return `dry:${name}`; }
    const r = await call(gw, 'createFolder', { requestId: `seed-documents-folders:${ORG}:${parentFolderId ?? 'root'}:${name}`, name, parentFolderId });
    if (!r.ok) throw new Error(`createFolder ${name}: ${r.code} ${r.message}`);
    summary.createdFolders.push(name);
    view.folders.push({ ...r.folder, count: 0, directCount: 0 });
    return r.folder.id;
  }

  const targets = [];
  let position = 0;
  for (const node of TREE) {
    const id = await ensureFolder(node.name, null);
    if (node.match) targets.push({ id, name: node.name, match: node.match });
    for (const child of node.children ?? []) {
      const cid = await ensureFolder(child.name, id);
      targets.push({ id: cid, name: `${node.name} › ${child.name}`, match: child.match });
    }
  }

  const placements = new Map(view.documents.map((p) => [p.documentId, p]));
  // Older dated copies that seed-work-scope.mjs moved into an "Archive"
  // folder stay there: re-filing them would put three identical titles back
  // into Meetings / Release assets.
  const archiveIds = new Set(view.folders.filter((f) => f.name === 'Archive').map((f) => f.id));
  const moves = [];
  for (const doc of documents.filter(isSeeded)) {
    const target = targets.find((t) => t.match(doc));
    if (!target) continue;
    const current = placements.get(doc.id);
    if (current?.folderId && archiveIds.has(current.folderId)) { summary.alreadyFiled.push(`${doc.title} → Archive (kept)`); continue; }
    if (current?.folderId === target.id) { summary.alreadyFiled.push(`${doc.title} → ${target.name}`); continue; }
    moves.push({ doc, target, current });
  }
  for (const { doc, target, current } of moves) {
    position += 1;
    if (DRY) { summary.moved.push(`${doc.title} → ${target.name} (dry run)`); continue; }
    const version = current?.version ?? 0;
    const r = await call(gw, 'moveDocuments', {
      requestId: `seed-documents-folders:move:${doc.id}:${target.id}:v${version}`,
      moves: [{ documentId: doc.id, folderId: target.id, expectedVersion: version, position }],
    });
    if (r.ok) summary.moved.push(`${doc.title} → ${target.name}`);
    else summary.refused.push(`${doc.title}: ${r.results?.[0]?.code ?? r.code}`);
  }

  // The editor's Comments tab counts open threads, and the mockup shows three
  // on the Release plan: seed three document-level comments, once.
  const plan = documents.filter((d) => /^active-now-.*-release-plan$/.test(d.id)).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
  if (plan) {
    const COMMENTS = [
      ['dev-frank', 'Can we confirm the staging migration window before Thursday?'],
      ['dev-carol', 'Rollback procedure needs an owner — I can take it if nobody has.'],
      [OWNER, 'Telemetry gap: the dashboard coverage check should land before launch.'],
    ];
    const listed = await fetch(`${API}/api/documents/${plan.id}/comments`, { headers: { Authorization: `Bearer ${token(OWNER)}` } })
      .then((r) => (r.ok ? r.json() : { comments: [] })).catch(() => ({ comments: [] }));
    const have = new Set((listed.comments ?? []).map((c) => c.text));
    summary.comments = [];
    for (const [author, text] of COMMENTS) {
      if (have.has(text)) { summary.comments.push(`already: ${text.slice(0, 30)}…`); continue; }
      if (DRY) { summary.comments.push(`would post: ${text.slice(0, 30)}…`); continue; }
      const r = await fetch(`${API}/api/documents/${plan.id}/comments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token(author)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, scope: 'document' }),
      });
      summary.comments.push(`${r.ok ? 'posted' : `refused ${r.status}`} (${author}): ${text.slice(0, 30)}…`);
    }
  }

  view = await call(gw, 'list', { requestId: `seed-folders-list-after-${Date.now()}` });
  gw.close();
  console.log(JSON.stringify(summary, null, 2));
  console.log('\nFolders as', OWNER, 'sees them now:');
  const byParent = (pid) => view.folders.filter((f) => (f.parentFolderId ?? null) === pid).sort((a, b) => a.position - b.position);
  const print = (pid, depth) => { for (const f of byParent(pid)) { console.log(`${'  '.repeat(depth)}${f.name} ${f.count}`); print(f.id, depth + 1); } };
  print(null, 1);
  console.log(`  Unfiled ${view.unfiledCount} · Documents ${view.totalCount}`);
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
