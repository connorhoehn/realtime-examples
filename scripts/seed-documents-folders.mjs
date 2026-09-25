#!/usr/bin/env node
// scripts/seed-documents-folders.mjs
//
// Seeds the folders from the Documents folders-view mockup
// (docs/design/documents-folders/REQUIREMENTS.md R1) and files the existing
// seeded documents into them:
//
//   Sprint planning
//     Meetings          ← Planning sync transcript, Sprint notes
//     Release assets    ← Sprint review (active-now-*-sprint-review), Release plan
//                         (active-now-*-release-plan), Launch checklist
//   Auth migration      ← Auth architecture, Migration brief
//   Audit Renderers     ← audit-po-…, audit-e2e-…, audit-ws1-diagram (the mockup's three)
//     Archive           ← every other audit-* deck, diagram and page (the NFR decks too)
//   Research
//     Archive           ← older dated copies (seed-work-scope.mjs's Archive, moved here
//                         from Sprint planning) and the legacy seed checks (audit-legacy-*)
//
// An Archive folder starts folded in the explorer, and so does a folder that
// holds nothing but folded folders — so Research reads collapsed, as drawn.
//
// The mockup's rows are laid out in its order (document and root-folder
// positions). "Sprint notes", "Launch checklist" and "Migration brief" are
// created as pages when absent (exact title + creator + type); "Planning sync
// transcript" and "Auth architecture" come from seed-work-scope.mjs. Nothing is
// deleted.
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
// Also writes the one-line descriptions of the six "release" results of the
// All documents search mockup (exec-ac864c57) on those seeded documents.
//
// Env: WS_URL (default ws://localhost:18080), WORK_GRAPH_ORG (default dev-org).

import WebSocket from 'ws';
import { createRequire } from 'node:module';
import { pageSnapshotBase64 } from './seed/pageSnapshot.mjs';

const WS = process.env.WS_URL || 'ws://localhost:18080';
const API = process.env.PLATFORM_API_URL || 'http://localhost:13001';
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const OWNER = flag('owner', 'dev-connor');
const DRY = process.argv.includes('--dry-run');

// Pages this seed (or seed-work-scope.mjs) owns by exact title, created as
// pages when absent. `create: false` ones belong to seed-work-scope.mjs.
const OWNED_PAGES = [
  { title: 'Planning sync transcript', create: false },
  { title: 'Auth architecture', create: false },
  { title: 'Sprint notes', create: true, body: 'Notes from the sprint planning meeting: scope, owners and the open questions for the release.' },
  { title: 'Launch checklist', create: true, body: 'What has to be true before the Q4 launch: staging migration, owners on call, rollback rehearsed.' },
  { title: 'Migration brief', create: true, body: 'Why the auth migration, what moves when, and how we roll back.' },
];
const ownedTitle = (d) => d.createdBy === OWNER && (d.type === 'page') && OWNED_PAGES.some((p) => p.title === d.title);
const title = (t) => (d) => ownedTitle(d) && d.title === t;
const MOCKUP_AUDIT = [/^audit-po-/, /^audit-e2e-/, /^audit-ws1-diagram$/];

// `order`: the mockup's row order inside the folder (first match = first row).
const TREE = [
  { name: 'Sprint planning', children: [
    { name: 'Meetings', order: [title('Planning sync transcript'), title('Sprint notes')] },
    { name: 'Release assets', order: [(d) => /^active-now-.*-sprint-review$/.test(d.id), (d) => /^active-now-.*-release-plan$/.test(d.id), title('Launch checklist')] },
  ] },
  { name: 'Auth migration', order: [title('Auth architecture'), title('Migration brief')] },
  { name: 'Audit Renderers', order: MOCKUP_AUDIT.map((re) => (d) => /^audit/i.test(d.title || '') && re.test(d.title)), children: [
    { name: 'Archive', order: [(d) => isAudit(d) && !/^audit-legacy/i.test(d.title) && !MOCKUP_AUDIT.some((re) => re.test(d.title))] },
  ] },
  { name: 'Research', children: [
    { name: 'Archive', order: [(d) => /^audit-legacy/i.test(d.title)] },
  ] },
];
const ROOT_ORDER = ['Sprint planning', 'Auth migration', 'Audit Renderers', 'Research'];

function isAudit(d) {
  return /^audit-/.test(d.id) || /^audit/i.test(d.title || '');
}
function isSeeded(d) {
  return isAudit(d) || /^active-now-/.test(d.id) || ownedTitle(d);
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

// WS-J: each seeded Release plan comment points at the text it is about, the
// way a real one made from a selection does (a Y.js relative-position anchor +
// the quoted text). Re-anchored in place through PATCH { anchor } as the
// document's owner — nothing is deleted, and a comment that already carries an
// anchor is left alone, so a re-run is a no-op.
const ANCHOR_TARGETS = [
  { text: 'Can we confirm the staging migration window before Thursday?', quote: 'Validate the migration in staging' },
  { text: 'Rollback procedure needs an owner — I can take it if nobody has.', quote: 'Publish the rollback procedure' },
  // The table row: from its first cell to the end of its last.
  { text: 'Telemetry gap: the dashboard coverage check should land before launch.', quote: 'Missing telemetry', through: 'Compare dashboard coverage' },
];

async function anchorPlanComments(gw, documentId) {
  // CJS build, required by FILE: the package's exports map does not list the
  // canvas subpath. Y is required through the SAME (CJS) yjs it uses: an ESM
  // import would be a second Yjs instance and its instanceof checks would read
  // the body as empty.
  const require = createRequire(import.meta.url);
  const Y = require('yjs');
  const { createAnchor, canvasPlainText } = require(new URL('../node_modules/@connorhoehn/realtime-modules/dist/adapters/tiptap/canvas/anchors.js', import.meta.url).pathname);
  const auth = { Authorization: `Bearer ${token(OWNER)}` };
  const listed = await fetch(`${API}/api/documents/${documentId}/comments?limit=200`, { headers: auth }).then((r) => (r.ok ? r.json() : { comments: [] }));
  const byText = new Map((listed.comments ?? []).filter((c) => !c.parentCommentId).map((c) => [c.text, c]));
  const channel = `doc:${documentId}`;
  const snap = gw.wait((f) => f.type === 'crdt:snapshot' && f.channel === channel);
  gw.send({ service: 'crdt', action: 'subscribe', channel });
  const frame = await snap;
  gw.send({ service: 'crdt', action: 'unsubscribe', channel });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(frame.snapshot, 'base64'));
  const plain = canvasPlainText(doc, 'body');
  const out = [];
  for (const target of ANCHOR_TARGETS) {
    const comment = byText.get(target.text);
    if (!comment) { out.push(`missing comment: ${target.text.slice(0, 30)}…`); continue; }
    if (comment.anchor) { out.push(`already anchored: ${comment.anchor.quote}`); continue; }
    const from = plain.indexOf(target.quote);
    const end = target.through ? plain.indexOf(target.through, from) : from;
    if (from < 0 || end < 0) { out.push(`text not found: ${target.quote}`); continue; }
    const to = end + (target.through ?? target.quote).length;
    const anchor = createAnchor(doc, 'body', from, to);
    // A cross-cell snapshot runs the cells together; store it the way the card
    // shows the live text (one piece per cell, " · " between).
    if (target.through) anchor.quote = plain.slice(from, to).replace(target.quote, `${target.quote} · `).replace(target.through, ` · ${target.through}`).replace(/ · {1,2}· /g, ' · ').trim();
    if (DRY) { out.push(`would anchor → ${anchor.quote}`); continue; }
    const r = await fetch(`${API}/api/documents/${documentId}/comments/${comment.id ?? comment.commentId}`, {
      method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ anchor }),
    });
    out.push(`${r.ok ? 'anchored' : `refused ${r.status}`} → ${anchor.quote}`);
  }
  return out;
}

async function main() {
  const gw = await connect(OWNER);
  const documents = await listDocuments(gw);
  let view = await call(gw, 'list', { requestId: `seed-folders-list-${Date.now()}` });
  if (view.ok === false) throw new Error(`folders unavailable: ${view.code} ${view.message}`);
  const summary = { createdFolders: [], reusedFolders: [], createdPages: [], foldersMoved: [], moved: [], alreadyFiled: [], refused: [] };

  // The mockup's pages that nothing else seeds, created once (never replaced).
  for (const spec of OWNED_PAGES.filter((p) => p.create)) {
    if (documents.some((d) => d.title === spec.title && d.createdBy === OWNER && d.type === 'page')) continue;
    if (DRY) { summary.createdPages.push(`${spec.title} (dry run)`); continue; }
    const created = gw.wait((f) => f.type === 'crdt' && f.action === 'documentCreated' && f.document?.title === spec.title && f.document?.createdBy === OWNER);
    gw.send({ service: 'crdt', action: 'createDocument', meta: { title: spec.title, type: 'page', description: spec.body } });
    const doc = (await created).document;
    const channel = `doc:${doc.id}`;
    const seeded = gw.wait((f) => f.type === 'crdt:seeded' && f.channel === channel);
    gw.send({
      service: 'crdt', action: 'seedDocument', channel, sourceRevision: 'seed-documents-folders:page:v1', title: spec.title, type: 'page',
      snapshot: pageSnapshotBase64({ id: doc.id, title: spec.title, createdBy: OWNER, type: 'page', blocks: [{ heading: spec.title, level: 1, text: spec.body }] }),
    });
    await seeded;
    documents.push(doc);
    summary.createdPages.push(`${spec.title} (${doc.id})`);
  }

  async function ensureFolder(name, parentFolderId) {
    const existing = view.folders.find((f) => f.name === name && (f.parentFolderId ?? null) === parentFolderId);
    if (existing) { summary.reusedFolders.push(name); return existing.id; }
    if (DRY) { summary.createdFolders.push(`${name} (dry run)`); return `dry:${name}`; }
    // The folder id is derived from the requestId, so if the folder an earlier
    // run made here was since moved or renamed, the same requestId answers
    // `conflict` with that folder as `current`. Reuse it when it still is this
    // folder; otherwise make a new one under the next suffix (nothing moved back,
    // nothing deleted).
    let r;
    for (let attempt = 0; attempt < 5; attempt++) {
      const suffix = attempt === 0 ? '' : `:r${attempt}`;
      r = await call(gw, 'createFolder', { requestId: `seed-documents-folders:${ORG}:${parentFolderId ?? 'root'}:${name}${suffix}`, name, parentFolderId });
      if (r.ok || r.code !== 'conflict') break;
      const cur = r.current;
      if (cur && cur.name === name && (cur.parentFolderId ?? null) === parentFolderId) { r = { ok: true, folder: cur }; break; }
    }
    if (!r.ok) throw new Error(`createFolder ${name}: ${r.code} ${r.message}`);
    summary.createdFolders.push(name);
    view.folders.push({ ...r.folder, count: 0, directCount: 0 });
    return r.folder.id;
  }

  async function placeFolder(name, parentFolderId, position) {
    const f = view.folders.find((x) => x.name === name);
    if (!f || DRY) return;
    if ((f.parentFolderId ?? null) === parentFolderId && (position === undefined || f.position === position)) return;
    const r = await call(gw, 'moveFolder', {
      requestId: `seed-documents-folders:placeFolder:${f.id}:${parentFolderId ?? 'root'}:${position ?? ''}:v${f.version}`,
      folderId: f.id, parentFolderId, expectedVersion: f.version, ...(position !== undefined ? { position } : {}),
    });
    if (r.ok) { Object.assign(f, r.folder); summary.foldersMoved.push(`${name} → ${parentFolderId ? view.folders.find((x) => x.id === parentFolderId)?.name : 'root'}${position !== undefined ? ` @${position}` : ''}`); }
    else summary.refused.push(`folder ${name}: ${r.code}`);
  }

  // Sprint planning's Archive (seed-work-scope.mjs's older copies) moves under
  // Research FIRST, so ensureFolder below reuses it rather than making another.
  const researchId = await ensureFolder('Research', null);
  const sprint = view.folders.find((x) => x.name === 'Sprint planning' && (x.parentFolderId ?? null) === null);
  const hasResearchArchive = view.folders.some((x) => x.name === 'Archive' && x.parentFolderId === researchId);
  const oldArchive = sprint && view.folders.find((x) => x.name === 'Archive' && x.parentFolderId === sprint.id);
  if (oldArchive && !hasResearchArchive && !DRY) {
    const r = await call(gw, 'moveFolder', {
      requestId: `seed-documents-folders:archive-to-research:${oldArchive.id}:v${oldArchive.version}`,
      folderId: oldArchive.id, parentFolderId: researchId, expectedVersion: oldArchive.version,
    });
    if (r.ok) { Object.assign(oldArchive, r.folder); summary.foldersMoved.push('Sprint planning › Archive → Research'); }
    else summary.refused.push(`folder Archive: ${r.code}`);
  }

  const targets = [];
  for (const node of TREE) {
    const id = await ensureFolder(node.name, null);
    if (node.order) targets.push({ id, name: node.name, order: node.order });
    for (const child of node.children ?? []) {
      const cid = await ensureFolder(child.name, id);
      targets.push({ id: cid, name: `${node.name} › ${child.name}`, order: child.order });
    }
  }
  // The mockup's root order; other root folders (Observability) follow.
  for (const [i, name] of ROOT_ORDER.entries()) {
    const f = view.folders.find((x) => x.name === name && (x.parentFolderId ?? null) === null);
    if (f && f.position !== i + 1) await placeFolder(name, null, i + 1);
  }

  const placements = new Map(view.documents.map((p) => [p.documentId, p]));
  // Older dated copies that seed-work-scope.mjs moved into an "Archive"
  // folder stay there: re-filing them would put three identical titles back
  // into Meetings / Release assets.
  const archiveIds = new Set(view.folders.filter((f) => f.name === 'Archive').map((f) => f.id));
  const moves = [];
  // The newest dated copy of a seeded Active Now row is the one filed; older
  // ones are Archive's.
  const newestFirst = documents.filter(isSeeded).sort((a, b) => (a.id < b.id ? 1 : -1));
  for (const target of targets) {
    let position = 0;
    const seen = new Set();
    for (const match of target.order) {
      for (const doc of newestFirst.filter(match)) {
        const current = placements.get(doc.id);
        if (current?.folderId && archiveIds.has(current.folderId) && current.folderId !== target.id) { summary.alreadyFiled.push(`${doc.title} → ${view.folders.find((f) => f.id === current.folderId)?.name ?? 'Archive'} (kept)`); continue; }
        if (/^active-now-/.test(doc.id) && seen.has(doc.title)) continue;
        seen.add(doc.title);
        position += 1;
        if (current?.folderId === target.id && current.position === position) { summary.alreadyFiled.push(`${doc.title} → ${target.name}`); continue; }
        moves.push({ doc, target, current, position });
      }
    }
  }
  for (const { doc, target, current, position } of moves) {
    if (DRY) { summary.moved.push(`${doc.title} → ${target.name} (dry run)`); continue; }
    const version = current?.version ?? 0;
    const r = await call(gw, 'moveDocuments', {
      requestId: `seed-documents-folders:move:${doc.id}:${target.id}:p${position}:v${version}`,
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
    summary.anchors = await anchorPlanComments(gw, plan.id);
  }

  // The All documents mockup (`exec-ac864c57`) shows a one-line summary under
  // each of the six "release" results. A page's summary is its opening
  // sentence (platform search, NFR #230) and falls back to the description;
  // a deck has only the description. These are seed-owned documents; the
  // line is written when the row does not already carry it, as the owner,
  // through the gateway's own updateDocumentMeta.
  const newest = (re) => documents.filter((d) => re.test(d.id)).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
  const DESCRIPTIONS = [
    [newest(/^active-now-.*-release-plan$/), 'Launch milestones, outstanding risks, and accountable owners.'],
    [documents.find(title('Planning sync transcript')), 'Release scope agreed; export performance needs a follow-up.'],
    [documents.find(title('Sprint notes')), 'What shipped this sprint, remaining work, and release blockers.'],
    [documents.find(title('Launch checklist')), 'Release checks for testing, rollout, and support readiness.'],
    [newest(/^active-now-.*-sprint-review$/), 'Previous release review: progress, risks, and next steps.'],
    [documents.find(title('Migration brief')), 'Tenant migration plan and release rollback requirements.'],
  ];
  summary.descriptions = [];
  for (const [doc, description] of DESCRIPTIONS) {
    if (!doc) { summary.descriptions.push(`missing: ${description.slice(0, 30)}…`); continue; }
    const current = (doc.description ?? '').trim();
    if (current === description) { summary.descriptions.push(`already: ${doc.title}`); continue; }
    if (DRY) { summary.descriptions.push(`would describe: ${doc.title}`); continue; }
    const echoed = gw.wait((f) => f.type === 'crdt' && f.action === 'documentMetaUpdated' && f.documentId === doc.id, 10_000).catch(() => null);
    gw.send({ service: 'crdt', action: 'updateDocumentMeta', documentId: doc.id, meta: { description } });
    summary.descriptions.push(`${(await echoed) ? 'described' : 'no echo'}: ${doc.title}`);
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
