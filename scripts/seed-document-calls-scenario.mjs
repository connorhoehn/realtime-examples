#!/usr/bin/env node
// scripts/seed-document-calls-scenario.mjs
//
// The scene every in-document call mockup (docs/design/document-calls/mockups/
// 01–06) is drawn over:
//
//   Auth migration                    (root folder)
//     Auth architecture   page, H1 + subtitle + rule, "Session flow" (one
//                         paragraph), "Migration checklist" (three unchecked
//                         tasks) — exactly the mockup's body
//     Migration brief     page
//
// Owner `dev-connor`; shared with dev-alice, dev-frank, dev-bob, dev-carol
// (written as `editors` on the documents row — platform-api's `document:read`
// policy reads that list; there is no ACL endpoint to call).
//
// Idempotent: documents are found by exact title + creator + type and reused;
// the Auth architecture body is rewritten only when it differs from the
// mockup's (the replaced body is printed first); folder placement and the
// share list are only written when they differ. Documents, bodies and folders
// go through the gateway (crdt + document-folders services, the same frames
// the editor sends); only the share list goes straight to DynamoDB-local.
//
//   node scripts/seed-document-calls-scenario.mjs [--owner dev-connor] [--dry-run]
//
// Prints AUTH_DOC_ID=… and BRIEF_DOC_ID=… on the last two lines, so
//   eval "$(node scripts/seed-document-calls-scenario.mjs | tail -2)"
// exports them for the compare loop in PLAN.md §6.
//
// Env: WS_URL (ws://localhost:18080), DDB_ENDPOINT (http://localhost:18000),
// DDB_TABLE_PREFIX (''), WORK_GRAPH_ORG (dev-org).

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The worktree has no root node_modules; frontend/'s has ws + yjs (the same
// resolution mockup-compare.mjs uses for Playwright).
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(repo, 'frontend', 'package.json'));
const WebSocket = require('ws');
const Y = require('yjs');

const WS = process.env.WS_URL || 'ws://localhost:18080';
const DDB = process.env.DDB_ENDPOINT || 'http://localhost:18000';
const PREFIX = process.env.DDB_TABLE_PREFIX || '';
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const OWNER = flag('owner', 'dev-connor');
const DRY = process.argv.includes('--dry-run');
const SHARED_WITH = ['dev-alice', 'dev-frank', 'dev-bob', 'dev-carol'];
const FOLDER = 'Auth migration';

const AUTH = {
  title: 'Auth architecture',
  subtitle: 'How the gateway verifies tokens, where sessions end, and what the migration changes.',
  description: 'Token flow and session boundaries',
  session: 'Sign-in creates a session. Requests validate the token and refresh the session before it expires.',
  checklist: ['Keep existing sessions signed in', 'Verify the new callback URL', 'Keep the SAML fallback available'],
};
const BRIEF = {
  title: 'Migration brief',
  description: 'Tenant migration plan and release rollback requirements.',
  body: 'Why the auth migration, what moves when, and how we roll back.',
};

// ── Y.Doc body ─────────────────────────────────────────────────────────────
function el(name, attrs, children = []) {
  const node = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs ?? {})) node.setAttribute(k, v);
  if (children.length) node.insert(0, children);
  return node;
}
const text = (value) => { const t = new Y.XmlText(); t.insert(0, value); return t; };
const para = (value) => el('paragraph', {}, value ? [text(value)] : []);
const heading = (level, value) => el('heading', { level }, [text(value)]);

function authNodes() {
  return [
    heading(1, AUTH.title),
    para(AUTH.subtitle),
    el('horizontalRule', {}),
    heading(2, 'Session flow'),
    para(AUTH.session),
    heading(2, 'Migration checklist'),
    el('taskList', {}, AUTH.checklist.map((t) => el('taskItem', { checked: false }, [para(t)]))),
  ];
}
/** The body as a comparable string (node names lowercased by Yjs toString). */
// The editor keeps a trailing empty paragraph (Tiptap's trailing node); that
// is not a difference worth rewriting the body for.
const trimTrailing = (s) => s.replace(/(<paragraph><\/paragraph>)+$/, '');
function bodySignature(fragment) { return trimTrailing(fragment.toString()); }
function targetSignature() {
  const d = new Y.Doc();
  const f = d.getXmlFragment('body');
  f.insert(0, authNodes());
  const s = trimTrailing(f.toString());
  d.destroy();
  return s;
}
function briefNodes() { return [heading(1, BRIEF.title), para(BRIEF.body)]; }

function metaInit(doc, id, title) {
  const meta = doc.getMap('meta');
  const defaults = {
    id, title, sourceType: 'notes', sourceId: '', createdBy: OWNER, createdAt: new Date().toISOString(),
    aiModel: '', status: 'draft', documentType: 'page', templateApplied: true, schemaVersion: 2,
  };
  for (const [k, v] of Object.entries(defaults)) meta.set(k, v);
}

// ── gateway ────────────────────────────────────────────────────────────────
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
    const api = {
      send: (frame) => socket.send(JSON.stringify(frame)),
      wait: (test, ms = 15_000) => new Promise((res, rej) => {
        const w = { test, resolve: res, timer: setTimeout(() => { waiters.delete(w); rej(new Error('timed out waiting for the gateway')); }, ms) };
        waiters.add(w);
      }),
      request(frame, test, ms) { const p = api.wait(test, ms); api.send(frame); return p; },
      close: () => socket.close(),
    };
    socket.on('message', (raw) => {
      let frame; try { frame = JSON.parse(raw.toString()); } catch { return; }
      if (frame.type === 'session' && frame.status === 'connected') resolve(api);
      for (const w of [...waiters]) if (w.test(frame)) { waiters.delete(w); clearTimeout(w.timer); w.resolve(frame); }
    });
    socket.on('error', reject);
  });
}

async function listDocuments(gw) {
  return (await gw.request({ service: 'crdt', action: 'listDocuments' }, (f) => f.type === 'crdt' && f.action === 'documentList')).documents ?? [];
}

async function readDoc(gw, id) {
  const channel = `doc:${id}`;
  const frame = await gw.request({ service: 'crdt', action: 'subscribe', channel }, (f) => f.type === 'crdt:snapshot' && f.channel === channel);
  gw.send({ service: 'crdt', action: 'unsubscribe', channel });
  const doc = new Y.Doc();
  if (frame.snapshot) Y.applyUpdate(doc, Buffer.from(frame.snapshot, 'base64'));
  return doc;
}

async function writeUpdate(gw, id, update, tag) {
  const channel = `doc:${id}`;
  const updateId = `seed-document-calls-${tag}-${Date.now()}`;
  await gw.request({ service: 'crdt', action: 'subscribe', channel }, (f) => f.type === 'crdt:snapshot' && f.channel === channel);
  const ack = await gw.request({ service: 'crdt', action: 'update', channel, update: Buffer.from(update).toString('base64'), updateId },
    (f) => (f.type === 'crdt:persisted' || f.type === 'crdt:persistence-error') && f.updateId === updateId);
  gw.send({ service: 'crdt', action: 'unsubscribe', channel });
  if (ack.type !== 'crdt:persisted') throw new Error(`${id}: update not persisted: ${JSON.stringify(ack)}`);
}

async function ensurePage(gw, documents, spec, nodes, log) {
  const matches = documents.filter((d) => d.title === spec.title && d.createdBy === OWNER && d.type === 'page')
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  if (matches.length > 1) log.push(`${matches.length} documents titled "${spec.title}"; using the oldest (${matches[0].id})`);
  if (matches[0]) return matches[0];
  if (DRY) { log.push(`would create ${spec.title}`); return { id: `dry-${spec.title}`, title: spec.title }; }
  const created = gw.wait((f) => f.type === 'crdt' && f.action === 'documentCreated' && f.document?.title === spec.title && f.document?.createdBy === OWNER);
  gw.send({ service: 'crdt', action: 'createDocument', meta: { title: spec.title, type: 'page', description: spec.description } });
  const doc = (await created).document;
  const ydoc = new Y.Doc();
  ydoc.transact(() => { metaInit(ydoc, doc.id, spec.title); ydoc.getXmlFragment('body').insert(0, nodes()); });
  const channel = `doc:${doc.id}`;
  const seeded = gw.wait((f) => f.type === 'crdt:seeded' && f.channel === channel);
  gw.send({ service: 'crdt', action: 'seedDocument', channel, sourceRevision: 'seed-document-calls:page:v1', title: spec.title, type: 'page',
    snapshot: Buffer.from(Y.encodeStateAsUpdate(ydoc)).toString('base64') });
  await seeded;
  ydoc.destroy();
  log.push(`created ${spec.title} (${doc.id})`);
  documents.push(doc);
  return doc;
}

async function ensureAuthBody(gw, id, log) {
  if (DRY && id.startsWith('dry-')) return;
  const ydoc = await readDoc(gw, id);
  try {
    if (ydoc.getMap('meta').get('schemaVersion') !== 2) { log.push(`${AUTH.title} is not a page (schemaVersion ≠ 2); body left alone`); return; }
    const body = ydoc.getXmlFragment('body');
    const want = targetSignature();
    if (bodySignature(body) === want) { log.push(`${AUTH.title} body already matches the mockup`); return; }
    log.push(`${AUTH.title} body differs; replacing. Previous body:\n    ${bodySignature(body)}`);
    if (DRY) return;
    const before = Y.encodeStateVector(ydoc);
    ydoc.transact(() => { body.delete(0, body.length); body.insert(0, authNodes()); });
    await writeUpdate(gw, id, Y.encodeStateAsUpdate(ydoc, before), 'auth-body');
    log.push(`${AUTH.title} body written (persisted)`);
  } finally { ydoc.destroy(); }
}

async function folders(gw, action, body) {
  const requestId = body.requestId;
  return gw.request({ service: 'document-folders', action, ...body },
    (f) => (f.type === 'document-folders:result' || f.type === 'document-folders:list') && f.requestId === requestId);
}

async function ensureFiled(gw, docs, log) {
  const view = await folders(gw, 'list', { requestId: `seed-document-calls-list-${Date.now()}` });
  if (view.ok === false) throw new Error(`folders unavailable: ${view.code} ${view.message}`);
  let folder = view.folders.find((f) => f.name === FOLDER && (f.parentFolderId ?? null) === null);
  if (!folder) {
    if (DRY) { log.push(`would create folder ${FOLDER}`); return; }
    const r = await folders(gw, 'createFolder', { requestId: `seed-documents-folders:${ORG}:root:${FOLDER}`, name: FOLDER, parentFolderId: null });
    if (!r.ok && !(r.code === 'conflict' && r.current?.name === FOLDER)) throw new Error(`createFolder ${FOLDER}: ${r.code} ${r.message}`);
    folder = r.folder ?? r.current;
    log.push(`created folder ${FOLDER}`);
  }
  const placements = new Map(view.documents.map((p) => [p.documentId, p]));
  for (const [i, doc] of docs.entries()) {
    const position = i + 1;
    const cur = placements.get(doc.id);
    if (cur?.folderId === folder.id && cur.position === position) { log.push(`${doc.title} already in ${FOLDER} @${position}`); continue; }
    if (DRY) { log.push(`would file ${doc.title} → ${FOLDER} @${position}`); continue; }
    const version = cur?.version ?? 0;
    const r = await folders(gw, 'moveDocuments', {
      requestId: `seed-document-calls:move:${doc.id}:${folder.id}:p${position}:v${version}`,
      moves: [{ documentId: doc.id, folderId: folder.id, expectedVersion: version, position }],
    });
    log.push(r.ok ? `filed ${doc.title} → ${FOLDER} @${position}` : `refused filing ${doc.title}: ${r.results?.[0]?.code ?? r.code}`);
  }
}

// ── share list (DynamoDB-local, raw JSON API: the worktree has no aws-sdk) ──
async function ddb(target, body) {
  const res = await fetch(DDB, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.0',
      'X-Amz-Target': `DynamoDB_20120810.${target}`,
      Authorization: 'AWS4-HMAC-SHA256 Credential=local/20260101/us-east-1/dynamodb/aws4_request, SignedHeaders=host, Signature=00',
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`DynamoDB ${target}: ${json.message ?? JSON.stringify(json)}`);
  return json;
}

async function ensureShared(doc, log) {
  if (doc.id.startsWith('dry-')) return;
  const TableName = `${PREFIX}crdt-documents`;
  const got = await ddb('GetItem', { TableName, Key: { documentId: { S: doc.id } }, ProjectionExpression: 'editors' });
  const have = (got.Item?.editors?.L ?? []).map((v) => v.S).filter(Boolean);
  const missing = SHARED_WITH.filter((u) => !have.includes(u));
  if (!got.Item) { log.push(`${doc.title}: no documents row (${doc.id}); not shared`); return; }
  if (missing.length === 0) { log.push(`${doc.title} already shared with ${SHARED_WITH.join(', ')}`); return; }
  if (DRY) { log.push(`would share ${doc.title} with ${missing.join(', ')}`); return; }
  await ddb('UpdateItem', {
    TableName, Key: { documentId: { S: doc.id } },
    UpdateExpression: 'SET editors = :e',
    ConditionExpression: 'attribute_exists(documentId)',
    ExpressionAttributeValues: { ':e': { L: [...have, ...missing].map((S) => ({ S })) } },
  });
  log.push(`shared ${doc.title} with ${missing.join(', ')}`);
}

async function main() {
  const log = [];
  const gw = await connect(OWNER);
  try {
    const documents = await listDocuments(gw);
    const auth = await ensurePage(gw, documents, AUTH, authNodes, log);
    const brief = await ensurePage(gw, documents, BRIEF, briefNodes, log);
    await ensureAuthBody(gw, auth.id, log);
    await ensureFiled(gw, [auth, brief], log);
    for (const d of [auth, brief]) await ensureShared(d, log);
    for (const line of log) console.log(`- ${line}`);
    console.log(`AUTH_DOC_ID=${auth.id}`);
    console.log(`BRIEF_DOC_ID=${brief.id}`);
  } finally { gw.close(); }
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
