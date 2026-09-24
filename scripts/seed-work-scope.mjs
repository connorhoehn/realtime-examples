#!/usr/bin/env node
// scripts/seed-work-scope.mjs
//
// Documents redesign, WS-G: seeds the data the two Codex mockups show, through
// public routes only (gateway sockets + platform-api REST — never DynamoDB).
//
// A. Work view (Status grouping). A parent-document scope, "Observability
//    Platform" (type `initiative`), with 11 child work items. Each child is a
//    page whose `parentId` is the scope (crdt `updateDocumentMeta`), so opening
//    any child makes the explorer's Status view scope to the parent — a parent
//    scope is also the only one that shows type chips, which is how the
//    "Fix dropped span exports" row gets its red "Bug" chip (its type is
//    `bug`; the others are `story` / `decision`). Work fields go through
//    `PATCH /api/documents/:id/work` with `expectedRevision` from a fresh GET:
//    status (next / in_progress / in_review / done), points (52 in all, 18
//    done), owners (dev-connor, dev-frank, dev-carol, dev-alice), priority,
//    rank, outcome, acceptance criteria and depends-on / decided-by links.
//    "Cost-aware retention" is submitted for review through the lifecycle
//    route, so its row reads "Awaiting review".
// B. Run drafts. "Decommission legacy StatsD bridge" gets `ws-g-statsd-probe`,
//    SAVED only (the Work mockup's "Not started" pane) — never dispatched.
//    "Span-metrics connector" (`ws-g-span-metrics-probe`,
//    pipeline `audit-rollup-probe` — the only pipeline this script may run).
//    The draft is always saved (PUT, idempotent); it is dispatched only with
//    `--dispatch`, and only while it is still a `draft`, so no plain re-run
//    starts a run. The probe finishes in under a second, so the row's
//    `activeRun.status` is `completed` rather than a durable "Agent running".
// C. Folders view. The Active Now seed makes a dated "Sprint review" and
//    "Release plan" every day, and the folder seed files every copy, so
//    Meetings and Release assets each list three identical titles. Choice:
//    MOVE the older copies into "Sprint planning › Archive" (document-folders
//    `createFolder` + `moveDocuments`), instead of date-stamping titles.
//    Moving is non-destructive and reversible, leaves every title as the
//    mockup shows it, and does not rewrite the whole `crdt-documents` row the
//    way a rename does. "Current" = the newest date among the copies.
//    `seed-documents-folders.mjs` leaves a copy that is already in an
//    "Archive" folder where it is, so either script can be re-run.
// D. Today's Release plan page gets the mockup's content (title heading,
//    subtitle, Outcome, Release checklist, Risks & owners table, and a
//    "Sources:" line with in-app `/documents/<id>` links). It is written as a
//    Yjs update over the gateway's crdt `update` — the path the editor uses —
//    and ONLY when the page still holds the Active Now seed's placeholder
//    body; someone's edits are never replaced. The Sources targets,
//    "Planning sync transcript" and "Auth architecture", did not exist, so
//    this script creates them (pages) and files them into Meetings and
//    Auth migration, as in the Folders mockup.
//
// Ownership. Only seed-owned documents are touched: `active-now-*` rows, and
// the documents this script creates. The gateway's `createDocument` always
// mints a random id (no public route takes a fixed id), so a created
// document is recognised on later runs by its exact title + creator + type.
// Nothing is deleted; no chat message is posted.
//
// Idempotent: a re-run creates nothing, PATCHes nothing, moves nothing and
// writes no content when everything already matches (see the summary counts).
//
//   node scripts/seed-work-scope.mjs [--owner dev-connor] [--dry-run] [--dispatch]
//
// Env: WS_URL (default ws://localhost:18080), PLATFORM_API_URL (default
// http://localhost:13001), WORK_GRAPH_ORG (default dev-org).

import WebSocket from 'ws';
import * as Y from 'yjs';
import { pageSnapshotBase64 } from './seed/pageSnapshot.mjs';

const WS = process.env.WS_URL || 'ws://localhost:18080';
const API = process.env.PLATFORM_API_URL || 'http://localhost:13001';
const ORG = process.env.WORK_GRAPH_ORG || 'dev-org';
for (const url of [WS, API]) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) throw new Error('This seed is restricted to local development.');
}
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };
const OWNER = flag('owner', 'dev-connor');
const DRY = process.argv.includes('--dry-run');
const DISPATCH = process.argv.includes('--dispatch');
const PIPELINE = 'audit-rollup-probe';
const DRAFT_ID = 'ws-g-span-metrics-probe';
const SEED_REV = 'seed-work-scope:page:v1';

// ── What the seed produces ──────────────────────────────────────────────────

const SCOPE = {
  key: 'scope', title: 'Observability Platform', type: 'initiative',
  description: 'Metrics, traces and alerts on OpenTelemetry',
  body: 'Move every service onto OpenTelemetry: one collector fleet, sampled traces, and alerts that match the old dashboards.',
  work: { status: 'in_progress', ownerId: OWNER, priority: 'high', outcome: 'Every service reports metrics and traces through OpenTelemetry, with dashboard and alert parity.' },
};

// Sources for the Release plan (D). Pages, filed like the Folders mockup.
const SOURCES = [
  { key: 'transcript', title: 'Planning sync transcript', type: 'page', folder: ['Sprint planning', 'Meetings'],
    description: 'Planning sync · recorded', body: 'Transcript of the planning sync: launch scope, owners, and the rollback path for the gateway release.' },
  { key: 'auth', title: 'Auth architecture', type: 'page', folder: ['Auth migration'],
    description: 'Token flow and session boundaries', body: 'How the gateway verifies tokens, where sessions end, and what the migration changes.' },
];

// Rank: base-62, one per item, in list order (the list sorts by rank).
const ITEMS = [
  { key: 'statsd', title: 'Decommission legacy StatsD bridge', type: 'story', description: 'Service-by-service migration',
    work: { status: 'next', points: 5, ownerId: 'dev-connor', priority: 'high', rank: 'a0',
      outcome: 'Move service metrics to OpenTelemetry without losing dashboard or alert coverage.' },
    criteria: [['statsd-c1', 'Route metrics through the collector'], ['statsd-c2', 'Verify dashboard and alert parity'], ['statsd-c3', 'Keep a rollback path during migration']],
    links: [['statsd-l1', 'collector', 'depends-on'], ['statsd-l2', 'adr', 'decided-by']] },
  { key: 'slo', title: 'Set SLO alert thresholds', type: 'story', description: 'Burn-rate alerts per service',
    work: { status: 'next', points: 5, ownerId: 'dev-frank', priority: 'medium', rank: 'a1',
      outcome: 'Each tier-1 service pages on a two-window burn rate instead of static thresholds.' },
    criteria: [['slo-c1', 'Agree SLO targets with service owners'], ['slo-c2', 'Alert on fast and slow burn windows']],
    links: [['slo-l1', 'otel-sdk', 'depends-on']] },
  { key: 'retention', title: 'Configure retention policies', type: 'story', description: 'Hot, warm and archive tiers',
    work: { status: 'next', points: 3, ownerId: 'dev-connor', priority: 'medium', rank: 'a2',
      outcome: 'Metrics and traces keep 14 days hot and 90 days archived.' } },
  { key: 'bug', title: 'Fix dropped span exports', type: 'bug', description: 'Exporter queue overflows under load',
    work: { status: 'next', points: 5, ownerId: 'dev-frank', priority: 'urgent', rank: 'a3',
      outcome: 'No spans are dropped at peak load; the exporter queue has headroom and a metric.' },
    criteria: [['bug-c1', 'Reproduce the overflow in staging'], ['bug-c2', 'Size the batch queue for peak load'], ['bug-c3', 'Alert on dropped spans']],
    links: [['bug-l1', 'collector', 'depends-on']] },
  { key: 'spanmetrics', title: 'Span-metrics connector', type: 'story', description: 'RED metrics from traces',
    work: { status: 'in_progress', points: 8, ownerId: 'dev-connor', priority: 'high', rank: 'a4',
      outcome: 'Request, error and duration metrics come from spans, so services stop emitting them twice.' },
    criteria: [['spanm-c1', 'Enable the connector on the collector'], ['spanm-c2', 'Compare RED metrics with the StatsD series']],
    links: [['spanm-l1', 'collector', 'depends-on']] },
  { key: 'tailsampling', title: 'Tune tail sampling', type: 'story', description: 'Keep errors and slow traces',
    work: { status: 'in_progress', points: 5, ownerId: 'dev-frank', priority: 'medium', rank: 'a5',
      outcome: 'Keep every error and slow trace while holding ingest under budget.' },
    links: [['tail-l1', 'adr', 'decided-by']] },
  { key: 'costretention', title: 'Cost-aware retention', type: 'story', description: 'Retention by value, not by age',
    lifecycle: 'in_review',
    work: { status: 'in_review', points: 3, ownerId: 'dev-carol', priority: 'medium', rank: 'a6',
      outcome: 'Low-value series expire early, so storage cost falls without losing what alerts read.' },
    links: [['costr-l1', 'retention', 'depends-on']] },
  { key: 'collector', title: 'Collector fleet rollout', type: 'story', description: 'One collector per node',
    work: { status: 'done', points: 8, ownerId: 'dev-connor', priority: 'high', rank: 'a7',
      outcome: 'Every node runs the OpenTelemetry collector as a daemon set.' },
    criteria: [['coll-c1', 'Deploy the collector daemon set', true], ['coll-c2', 'Load-test at peak traffic', true]] },
  { key: 'adr', title: 'ADR: tail-sampling policy', type: 'decision', description: 'What we keep, and why',
    work: { status: 'done', points: 2, ownerId: 'dev-carol', priority: 'medium', rank: 'a8',
      outcome: 'Keep all errors, traces over 2 s, and 5% of the rest.' } },
  { key: 'otel-sdk', title: 'Instrument the gateway with OpenTelemetry', type: 'story', description: 'SDK, context propagation',
    work: { status: 'done', points: 5, ownerId: 'dev-frank', priority: 'high', rank: 'a9',
      outcome: 'The gateway emits traces with context carried across the socket hop.' } },
  { key: 'parity', title: 'Dashboard parity audit', type: 'story', description: 'Old versus new, panel by panel',
    work: { status: 'done', points: 3, ownerId: 'dev-alice', priority: 'low', rank: 'aA',
      outcome: 'Every StatsD dashboard panel has an OpenTelemetry twin.' } },
];

const SPAN_DRAFT = { draftId: DRAFT_ID, itemKey: 'spanmetrics', pipelineId: PIPELINE, instruction: 'Compare span-metrics RED series with the StatsD bridge for the gateway and report gaps.', dispatchable: true };
// The Work mockup's open item shows a saved, not-started draft. Saved only —
// never dispatched, whatever the flags say.
const STATSD_DRAFT = { draftId: 'ws-g-statsd-probe', itemKey: 'statsd', pipelineId: PIPELINE, instruction: 'Remove the legacy StatsD bridge. Migrate one service at a time; keep a tested rollback path.', dispatchable: false };

// ── Transport ───────────────────────────────────────────────────────────────

function token(sub) {
  const name = sub.replace(/^dev-/, '');
  const payload = Buffer.from(JSON.stringify({
    sub, email: `${name}@local.dev`, given_name: name.charAt(0).toUpperCase() + name.slice(1), family_name: 'Local', org_id: ORG, exp: 9999999999,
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
      for (const w of [...waiters]) {
        if (frame.type === 'error' && w.failOnError) { waiters.delete(w); clearTimeout(w.timer); w.reject(new Error(frame.message || JSON.stringify(frame))); continue; }
        if (w.test(frame)) { waiters.delete(w); clearTimeout(w.timer); w.resolve(frame); }
      }
    });
    socket.on('error', reject);
    const api = {
      send: (frame) => socket.send(JSON.stringify(frame)),
      wait: (test, { ms = 15_000, failOnError = false } = {}) => new Promise((res, rej) => {
        const w = { test, failOnError, resolve: res, reject: rej, timer: setTimeout(() => { waiters.delete(w); rej(new Error('timed out waiting for the gateway')); }, ms) };
        waiters.add(w);
      }),
      request: (frame, test, opts) => { const p = api.wait(test, opts); api.send(frame); return p; },
      close: () => socket.close(),
    };
  });
}

async function http(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token(OWNER)}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json, text };
}

async function health(label) {
  const out = {};
  for (const [name, url] of [['gateway', WS.replace(/^ws/, 'http')], ['platform-api', `${API}/health`]]) {
    try { out[name] = (await fetch(url)).status; } catch (e) { out[name] = `down (${e.message})`; }
  }
  console.log(`health ${label}:`, JSON.stringify(out));
  if (out.gateway !== 200 || out['platform-api'] !== 200) throw new Error(`health check failed ${label}`);
}

// ── Documents (gateway crdt service) ───────────────────────────────────────

const summary = {
  created: [], metaUpdated: [], pageSeeded: [], workPatched: [], workUnchanged: 0, lifecycle: [],
  draft: [], dispatch: null, foldersCreated: [], moved: [], alreadyFiled: 0, content: null, warnings: [],
};

async function listDocuments(gw) {
  const answer = await gw.request({ service: 'crdt', action: 'listDocuments' }, (f) => f.type === 'crdt' && f.action === 'documentList');
  return answer.documents ?? [];
}

/** The Y.Doc as the server holds it (subscribe → snapshot → unsubscribe). */
async function readDoc(gw, id) {
  const channel = `doc:${id}`;
  const frame = await gw.request({ service: 'crdt', action: 'subscribe', channel }, (f) => f.type === 'crdt:snapshot' && f.channel === channel, { failOnError: true });
  gw.send({ service: 'crdt', action: 'unsubscribe', channel });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(frame.snapshot, 'base64'));
  return doc;
}

/** Finds this script's document by exact title + creator + type, or creates it as a page. */
async function ensureDocument(gw, documents, spec) {
  const matches = documents
    .filter((d) => d.title === spec.title && d.createdBy === OWNER && d.type === spec.type)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  if (matches.length > 1) summary.warnings.push(`${matches.length} documents titled "${spec.title}"; using the oldest (${matches[0].id})`);
  let doc = matches[0];
  let fresh = false;
  if (!doc) {
    if (DRY) { summary.created.push(`${spec.title} (dry run)`); return null; }
    const created = await gw.request(
      { service: 'crdt', action: 'createDocument', meta: { title: spec.title, type: spec.type, description: spec.description } },
      (f) => f.type === 'crdt' && f.action === 'documentCreated' && f.document?.title === spec.title && f.document?.createdBy === OWNER,
      { failOnError: true },
    );
    doc = created.document;
    documents.push(doc);
    summary.created.push(`${spec.title} (${doc.id})`);
    fresh = true;
  }
  // A page, not the deprecated sectioned format. Seeded only while the Y.Doc is
  // still empty (a crash between create and seed is repaired on the next run).
  const ydoc = fresh ? null : await readDoc(gw, doc.id);
  const empty = fresh || Y.encodeStateVector(ydoc).byteLength <= 1;
  ydoc?.destroy();
  if (empty && !DRY) {
    const channel = `doc:${doc.id}`;
    await gw.request({
      service: 'crdt', action: 'seedDocument', channel, sourceRevision: SEED_REV, title: spec.title, type: spec.type,
      snapshot: pageSnapshotBase64({ id: doc.id, title: spec.title, createdBy: OWNER, type: spec.type, blocks: [{ heading: spec.title, level: 1, text: spec.body ?? spec.description }] }),
    }, (f) => f.type === 'crdt:seeded' && f.channel === channel, { failOnError: true });
    summary.pageSeeded.push(spec.title);
  }
  return doc;
}

async function ensureParent(gw, doc, parentId) {
  if (!doc || (doc.parentId ?? null) === parentId) return;
  if (DRY) { summary.metaUpdated.push(`${doc.title} parentId (dry run)`); return; }
  await gw.request(
    { service: 'crdt', action: 'updateDocumentMeta', documentId: doc.id, meta: { parentId } },
    (f) => f.type === 'crdt' && f.action === 'documentMetaUpdated' && f.documentId === doc.id,
    { failOnError: true },
  );
  doc.parentId = parentId;
  summary.metaUpdated.push(`${doc.title} parentId`);
}

// ── Work fields (platform-api) ─────────────────────────────────────────────

function workPatch(current, desired) {
  const set = {};
  for (const [k, v] of Object.entries(desired.set)) if (current[k] !== v) set[k] = v;
  // `backfilled` status/owner come from the lifecycle, not the row: write them explicitly.
  for (const f of current.backfilled ?? []) if (f in desired.set && !(f in set)) set[f] = desired.set[f];
  const criteria = [];
  for (const [id, text, done] of desired.criteria) {
    const cur = current.criteria?.[id];
    if (!cur) criteria.push({ op: 'add', id, text });
    if (done && !cur?.done) criteria.push({ op: 'check', id, done: true });
  }
  const links = [];
  for (const [id, documentId, relation] of desired.links) {
    const cur = current.links?.[id];
    if (!cur) links.push({ op: 'add', id, documentId, relation });
    else if (cur.documentId !== documentId) summary.warnings.push(`link ${id} points at ${cur.documentId}, not ${documentId}; left alone`);
  }
  if (!Object.keys(set).length && !criteria.length && !links.length) return null;
  return { set, criteria, links };
}

async function ensureWork(doc, desired) {
  if (!doc) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const got = await http(`/api/documents/${encodeURIComponent(doc.id)}/work`);
    if (got.status !== 200) throw new Error(`GET work ${doc.id}: ${got.status} ${got.text}`);
    const patch = workPatch(got.json.work, desired);
    if (!patch) { summary.workUnchanged += 1; return; }
    if (DRY) { summary.workPatched.push(`${doc.title} (dry run: ${JSON.stringify(patch).length} bytes)`); return; }
    const res = await http(`/api/documents/${encodeURIComponent(doc.id)}/work`, { method: 'PATCH', body: { expectedRevision: got.json.work.revision, ...patch } });
    if (res.status === 200) { summary.workPatched.push(`${doc.title} rev ${res.json.work.revision} [${res.json.changed.join(',')}]`); return; }
    if (res.status !== 409) throw new Error(`PATCH work ${doc.id}: ${res.status} ${res.text}`);
  }
  throw new Error(`PATCH work ${doc.id}: still conflicting after 3 attempts`);
}

async function ensureInReview(doc) {
  if (!doc) return;
  const got = await http(`/api/documents/${encodeURIComponent(doc.id)}/lifecycle`);
  const status = got.json?.lifecycle?.status;
  if (status === 'in_review') return;
  if (status !== 'draft') { summary.warnings.push(`${doc.title}: lifecycle is ${status}, not submitting`); return; }
  if (DRY) { summary.lifecycle.push(`${doc.title} submit_for_review (dry run)`); return; }
  // A document created over the gateway has no lifecycle owner on record, so
  // no one may submit it. This script created it, so it claims it — the
  // explicit ownership route, only for its own documents, never as a
  // reflex to some other 403.
  if (got.json?.lifecycle?.ownerId !== OWNER && doc.createdBy === OWNER) {
    const claim = await http(`/api/documents/${encodeURIComponent(doc.id)}/lifecycle/ownership`, { method: 'POST' });
    if (claim.status !== 200) throw new Error(`claim ownership ${doc.id}: ${claim.status} ${claim.text}`);
    if (claim.json.claimed) summary.lifecycle.push(`${doc.title} ownership claimed`);
  }
  const res = await http(`/api/documents/${encodeURIComponent(doc.id)}/lifecycle/transitions`, { method: 'POST', body: { action: 'submit_for_review', reason: 'Ready for review' } });
  if (res.status !== 200) throw new Error(`lifecycle ${doc.id}: ${res.status} ${res.text}`);
  summary.lifecycle.push(`${doc.title} ${res.json.from} → ${res.json.to}`);
}

async function ensureRunDraft(doc, spec) {
  if (!doc) return;
  const DRAFT_ID = spec.draftId;
  const SPAN_DRAFT = spec;
  const base = `/api/documents/${encodeURIComponent(doc.id)}/run-drafts/${DRAFT_ID}`;
  const got = await http(base);
  let draft = got.status === 200 ? got.json.draft : null;
  if (draft && (draft.pipelineId !== SPAN_DRAFT.pipelineId || draft.instruction !== SPAN_DRAFT.instruction)) {
    summary.warnings.push(`run draft ${DRAFT_ID} differs from the seed (status ${draft.status}); left alone`);
  } else if (!draft) {
    if (DRY) { summary.draft.push(`${DRAFT_ID} would be saved (dry run)`); return; }
    const res = await http(base, { method: 'PUT', body: { pipelineId: SPAN_DRAFT.pipelineId, instruction: SPAN_DRAFT.instruction } });
    if (res.status !== 201 && res.status !== 200) throw new Error(`PUT run draft: ${res.status} ${res.text}`);
    draft = res.json.draft;
    summary.draft.push(`${DRAFT_ID} saved (${res.status})`);
  } else summary.draft.push(`${DRAFT_ID} unchanged (${draft.status}${draft.runId ? ` · run ${draft.runId}` : ''})`);

  if (!DISPATCH || !spec.dispatchable) return;
  if (draft.status !== 'draft') { summary.dispatch = `not dispatched: draft is already ${draft.status}`; return; }
  if (DRY) { summary.dispatch = 'would dispatch (dry run)'; return; }
  const res = await http(`${base}/dispatch`, { method: 'POST' });
  if (res.status !== 200) throw new Error(`dispatch: ${res.status} ${res.text}`);
  summary.dispatch = `dispatched run ${res.json.runId} (replayed ${res.json.replayed})`;
}

// ── Folders (gateway document-folders service) ──────────────────────────────

async function folders(gw, action, body) {
  return gw.request({ service: 'document-folders', action, ...body }, (f) => (f.type === 'document-folders:result' || f.type === 'document-folders:list') && f.requestId === body.requestId);
}

async function ensureFolders(gw, docsByKey, documents) {
  let view = await folders(gw, 'list', { requestId: `seed-work-scope-list-${Date.now()}` });
  if (view.ok === false) throw new Error(`folders unavailable: ${view.code} ${view.message}`);
  const find = (name, parentId) => view.folders.find((f) => f.name === name && (f.parentFolderId ?? null) === parentId);
  const path = (names) => names.reduce((parent, name) => (parent === undefined ? undefined : find(name, parent)?.id), null);

  async function ensureFolder(name, parentFolderId) {
    const existing = find(name, parentFolderId);
    if (existing) return existing.id;
    if (DRY) { summary.foldersCreated.push(`${name} (dry run)`); return null; }
    const r = await folders(gw, 'createFolder', { requestId: `seed-work-scope:${ORG}:${parentFolderId ?? 'root'}:${name}`, name, parentFolderId });
    // The id is derived from the requestId: `conflict` with `current` means the
    // folder an earlier run made here has since moved (seed-documents-folders.mjs
    // files Sprint planning › Archive under Research). Use it where it is now.
    if (!r.ok && r.code === 'conflict' && r.current?.name === name) {
      if (!view.folders.some((f) => f.id === r.current.id)) view.folders.push({ ...r.current, count: 0, directCount: 0 });
      return r.current.id;
    }
    if (!r.ok) throw new Error(`createFolder ${name}: ${r.code} ${r.message}`);
    view.folders.push({ ...r.folder, count: 0, directCount: 0 });
    summary.foldersCreated.push(name);
    return r.folder.id;
  }

  const wanted = []; // [documentId, folderId, label]
  // C. Older dated copies → Sprint planning › Archive; the newest stays put.
  const sprintPlanning = path(['Sprint planning']);
  if (!sprintPlanning) summary.warnings.push('no "Sprint planning" folder (run seed-documents-folders.mjs first); archive skipped');
  else {
    const archive = await ensureFolder('Archive', sprintPlanning);
    for (const kind of ['sprint-review', 'release-plan']) {
      const copies = documents.filter((d) => new RegExp(`^active-now-(\\d{4}-\\d{2}-\\d{2})-${kind}$`).test(d.id)).sort((a, b) => b.id.localeCompare(a.id));
      for (const old of copies.slice(1)) wanted.push([old.id, archive, `${old.title} (${old.id}) → Archive`]);
    }
  }
  // D. The Release plan's sources, where the mockup files them.
  for (const s of SOURCES) {
    const fid = path(s.folder);
    if (!fid) { summary.warnings.push(`folder ${s.folder.join(' › ')} missing; ${s.title} left unfiled`); continue; }
    if (docsByKey[s.key]) wanted.push([docsByKey[s.key].id, fid, `${s.title} → ${s.folder.join(' › ')}`]);
  }
  // A. The scope and its items, together, so they stay out of Unfiled.
  const obs = await ensureFolder('Observability', null);
  for (const spec of [SCOPE, ...ITEMS]) if (docsByKey[spec.key]) wanted.push([docsByKey[spec.key].id, obs, `${spec.title} → Observability`]);

  const placements = new Map(view.documents.map((p) => [p.documentId, p]));
  let position = 1000;
  for (const [documentId, folderId, label] of wanted) {
    position += 1;
    const current = placements.get(documentId);
    if (current?.folderId === folderId) { summary.alreadyFiled += 1; continue; }
    if (DRY || !folderId) { summary.moved.push(`${label} (dry run)`); continue; }
    const version = current?.version ?? 0;
    const r = await folders(gw, 'moveDocuments', {
      requestId: `seed-work-scope:move:${documentId}:${folderId}:v${version}`,
      moves: [{ documentId, folderId, expectedVersion: version, position }],
    });
    if (r.ok) summary.moved.push(label);
    else summary.warnings.push(`move refused: ${label}: ${r.results?.[0]?.code ?? r.code}`);
  }
}

// ── D. Release plan page content ───────────────────────────────────────────

/** The Active Now seed's placeholder body — the only body this script replaces. */
const PLACEHOLDER_HEADINGS = ['Release plan', 'Readiness', 'Open risks', 'Rollback plan'];
const TARGET_HEADING = 'Release plan — Q4 launch';

function el(name, attrs, children) {
  const node = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs ?? {})) node.setAttribute(k, v);
  node.insert(0, children);
  return node;
}
const text = (value) => { const t = new Y.XmlText(); t.insert(0, value); return t; };
const para = (value) => el('paragraph', {}, [text(value)]);
const heading = (level, value) => el('heading', { level }, [text(value)]);
const cell = (name, value) => el(name, { colspan: 1, rowspan: 1 }, [para(value)]);
const link = (label, documentId) => ({ insert: label, attributes: { link: { href: `/documents/${documentId}`, target: '_blank', rel: 'noopener noreferrer nofollow', class: null, title: null } } });

function releasePlanNodes(sources) {
  const sourcesLine = new Y.XmlText();
  sourcesLine.applyDelta([{ insert: 'Sources: ' }, link('Planning sync transcript', sources.transcript.id), { insert: ' · ' }, link('Auth architecture', sources.auth.id)]);
  return [
    heading(1, TARGET_HEADING),
    para('Product & Engineering · September 23'),
    heading(2, 'Outcome'),
    para('Launch the updated gateway with reliable metrics, clear ownership, and a tested rollback path.'),
    heading(2, 'Release checklist'),
    el('taskList', {}, ['Validate the migration in staging', 'Confirm launch owners and support coverage', 'Publish the rollback procedure']
      .map((t) => el('taskItem', { checked: false }, [para(t)]))),
    heading(2, 'Risks & owners'),
    el('table', {}, [
      el('tableRow', {}, ['Risk', 'Owner', 'Mitigation'].map((t) => cell('tableHeader', t))),
      el('tableRow', {}, ['Migration regressions', 'Connor', 'Staged rollout'].map((t) => cell('tableCell', t))),
      el('tableRow', {}, ['Missing telemetry', 'Frank', 'Compare dashboard coverage'].map((t) => cell('tableCell', t))),
    ]),
    el('paragraph', {}, [sourcesLine]),
  ];
}

async function ensureReleasePlanContent(gw, documents, docsByKey) {
  const plan = documents.filter((d) => /^active-now-\d{4}-\d{2}-\d{2}-release-plan$/.test(d.id)).sort((a, b) => b.id.localeCompare(a.id))[0];
  if (!plan) { summary.content = 'no active-now release plan'; return; }
  if (!docsByKey.transcript || !docsByKey.auth) { summary.content = `${plan.id}: sources not created yet (dry run)`; return; }
  const ydoc = await readDoc(gw, plan.id);
  try {
    if (ydoc.getMap('meta').get('schemaVersion') !== 2) { summary.content = `${plan.id} is not a page (legacy sectioned); left alone`; return; }
    const body = ydoc.getXmlFragment('body');
    const headings = body.toArray().filter((n) => n instanceof Y.XmlElement && n.nodeName === 'heading').map((n) => n.toArray().map((t) => t.toString()).join(''));
    if (headings[0] === TARGET_HEADING) { summary.content = `${plan.id} already matches the mockup`; return; }
    if (headings.join('|') !== PLACEHOLDER_HEADINGS.join('|')) { summary.content = `${plan.id} has been edited (headings: ${headings.join(' / ')}); left alone`; return; }
    if (DRY) { summary.content = `${plan.id} would get the mockup content (dry run)`; return; }
    const before = Y.encodeStateVector(ydoc);
    ydoc.transact(() => {
      body.delete(0, body.length);
      body.insert(0, releasePlanNodes(docsByKey));
    });
    const update = Buffer.from(Y.encodeStateAsUpdate(ydoc, before)).toString('base64');
    const channel = `doc:${plan.id}`;
    const updateId = `seed-work-scope-release-plan-${Date.now()}`;
    // Subscribed while writing, as the editor is; `updateId` asks for a persisted ack.
    await gw.request({ service: 'crdt', action: 'subscribe', channel }, (f) => f.type === 'crdt:snapshot' && f.channel === channel, { failOnError: true });
    const ack = await gw.request({ service: 'crdt', action: 'update', channel, update, updateId },
      (f) => (f.type === 'crdt:persisted' || f.type === 'crdt:persistence-error') && f.updateId === updateId, { failOnError: true });
    gw.send({ service: 'crdt', action: 'unsubscribe', channel });
    if (ack.type !== 'crdt:persisted') throw new Error(`release plan update not persisted: ${JSON.stringify(ack)}`);
    summary.content = `${plan.id} content written (persisted)`;
  } finally {
    ydoc.destroy();
  }
}

// ── Main ────────────────────────────────────────────────────────────────────

// The Work mockup's "Planning notes" on the StatsD item: two document-level
// comments, posted once each through the comments REST route (the same way
// seed-documents-folders.mjs seeds the Release plan's). The named person posts
// when they may read the item; the item is the owner's and not shared, so
// today the route answers them 404 and the owner posts instead.
// Idempotent by text; never posts chat, deletes nothing.
const PLANNING_NOTES = [
  ['dev-carol', 'Start with low-risk services after the collector rollout.'],
  ['dev-frank', 'Keep the bridge available until dashboard parity is verified.'],
];
async function ensurePlanningNotes(doc) {
  summary.notes = [];
  if (!doc) return;
  const listed = await fetch(`${API}/api/documents/${doc.id}/comments`, { headers: { Authorization: `Bearer ${token(OWNER)}` } })
    .then((r) => (r.ok ? r.json() : { comments: [] })).catch(() => ({ comments: [] }));
  const have = new Set((listed.comments ?? []).map((c) => c.text));
  for (const [author, text] of PLANNING_NOTES) {
    if (have.has(text)) { summary.notes.push(`already: ${text.slice(0, 30)}…`); continue; }
    if (DRY) { summary.notes.push(`would post (${author}): ${text.slice(0, 30)}…`); continue; }
    const post = (who) => fetch(`${API}/api/documents/${doc.id}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token(who)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, scope: 'document' }),
    });
    let who = author;
    let r = await post(who);
    if (r.status === 404 && author !== OWNER) { who = OWNER; r = await post(who); }
    summary.notes.push(`${r.ok ? 'posted' : `refused ${r.status}`} (${who}): ${text.slice(0, 30)}…`);
  }
}

async function main() {
  await health('before');
  const gw = await connect(OWNER);
  try {
    const documents = await listDocuments(gw);
    const docsByKey = {};

    // Documents: the sources, the scope, then the items (parented to the scope).
    for (const s of SOURCES) docsByKey[s.key] = await ensureDocument(gw, documents, s);
    docsByKey.scope = await ensureDocument(gw, documents, SCOPE);
    for (const item of ITEMS) {
      docsByKey[item.key] = await ensureDocument(gw, documents, item);
      if (docsByKey.scope) await ensureParent(gw, docsByKey[item.key], docsByKey.scope.id);
    }

    // Work fields. The scope's own row has no scopeId (it heads the list, it is not in it).
    await ensureWork(docsByKey.scope, { set: SCOPE.work, criteria: [], links: [] });
    for (const item of ITEMS) {
      const doc = docsByKey[item.key];
      if (!doc || !docsByKey.scope) continue;
      const links = (item.links ?? []).map(([id, key, relation]) => [id, docsByKey[key]?.id, relation]).filter(([, id]) => id);
      await ensureWork(doc, { set: { ...item.work, scopeId: docsByKey.scope.id }, criteria: item.criteria ?? [], links });
      if (item.lifecycle === 'in_review') await ensureInReview(doc);
    }
    for (const spec of [SPAN_DRAFT, STATSD_DRAFT]) await ensureRunDraft(docsByKey[spec.itemKey], spec);
    await ensurePlanningNotes(docsByKey.statsd);

    await ensureFolders(gw, docsByKey, documents);
    await ensureReleasePlanContent(gw, documents, docsByKey);

    const counts = Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]));
    console.log(JSON.stringify(summary, null, 2));
    console.log('counts:', JSON.stringify(counts));

    // Verification: what the Status view and the Folders view read.
    if (docsByKey.scope) {
      const list = await http(`/api/document-work?scope=${encodeURIComponent(docsByKey.scope.id)}`);
      const byStatus = {};
      for (const r of list.json?.rows ?? []) byStatus[r.status ?? 'none'] = (byStatus[r.status ?? 'none'] ?? 0) + 1;
      console.log(`\nWork scope ${docsByKey.scope.id} (${SCOPE.title}):`, JSON.stringify(byStatus), 'rollup', JSON.stringify(list.json?.rollup));
      for (const r of list.json?.rows ?? []) {
        const doc = documents.find((d) => d.id === r.documentId);
        console.log(`  ${r.rank ?? '--'} ${String(r.status).padEnd(11)} ${String(r.points ?? '').padStart(2)} ${String(r.ownerId ?? '').padEnd(10)} ${doc?.type?.padEnd(9) ?? ''} ${doc?.title ?? r.documentId} ${r.documentId}`
          + `${r.lifecycleStatus ? ` · lifecycle ${r.lifecycleStatus}` : ''}${r.activeRun ? ` · activeRun ${r.activeRun.status} ${r.activeRun.runId}` : ''}`);
      }
      const open = docsByKey.statsd?.id ?? docsByKey.scope.id;
      console.log(`\nOpen: http://localhost:15174/documents/${open}?as=${OWNER.replace(/^dev-/, '')} (rail → Status)`);
    }
    const view = await folders(gw, 'list', { requestId: `seed-work-scope-after-${Date.now()}` });
    const titleOf = (id) => documents.find((d) => d.id === id)?.title ?? id;
    const byParent = (pid) => view.folders.filter((f) => (f.parentFolderId ?? null) === pid).sort((a, b) => a.position - b.position);
    console.log('\nFolders as', OWNER, 'sees them now:');
    const print = (pid, depth) => {
      for (const f of byParent(pid)) {
        console.log(`${'  '.repeat(depth)}${f.name} ${f.count}`);
        print(f.id, depth + 1);
        if (['Meetings', 'Release assets', 'Archive'].includes(f.name)) {
          for (const p of view.documents.filter((d) => d.folderId === f.id)) console.log(`${'  '.repeat(depth + 1)}- ${titleOf(p.documentId)} (${p.documentId})`);
        }
      }
    };
    print(null, 1);
    console.log(`  Unfiled ${view.unfiledCount} · Documents ${view.totalCount}`);
  } finally {
    gw.close();
  }
  await health('after');
}

main().catch((err) => { console.error(err.stack || err.message || err); process.exit(1); });
