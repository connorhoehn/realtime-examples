#!/usr/bin/env node
/**
 * deck-preview.mjs — the deck-preview skill's agentic path in one command.
 * (`.claude/skills/deck-preview/SKILL.md`; routes in platform-api
 * `src/routes/deck.ts` and `src/routes/documentRevisions.ts`.)
 *
 *   node scripts/deck-preview.mjs                          # today's Release plan → draft → preview
 *   node scripts/deck-preview.mjs --from recording         # today's planning call instead
 *   node scripts/deck-preview.mjs --from doc --save audit-q4-plan
 *   node scripts/deck-preview.mjs --deck <documentId> --revise "Make the title one word shorter"
 *
 * Options
 *   --from doc|recording   material (default doc). Ids follow the seed's local-day ids
 *                          (`active-now-<YYYY-MM-DD>-release-plan` / `…-planning-recording`);
 *   --id <id>              …or name the document / recording yourself.
 *   --title <text>         passed to the fixture route.
 *   --as <name>            dev identity (default frank → sub dev-frank). The deck's owner.
 *   --out <dir>            where slide SVGs + index.html go (default: a new dir under os.tmpdir()).
 *   --save <title>         also create the presentation as a real gateway document (WebSocket
 *                          crdt createDocument, the same call the New document dialog makes)
 *                          and save the draft as its v1. Use an `audit-` title for test decks.
 *   --channel <name>       with --save: share the deck with a chat channel's members (e.g.
 *                          general) — the only way to give a second `?as=` viewer access
 *                          (presence #7): there is no permissions store, and
 *                          `updateDocumentMeta` does not take a channel or viewers afterwards.
 *                          Files it in the channel with `meta.announce: false`
 *                          (realtime-modules 0.95.4): NO chat message is posted.
 *   --post                 with --channel: also post the "created <title>" card in the
 *                          channel. Loops and audits must not use it (never post chat).
 *   --deck <documentId> --revise "<instruction>" [--slide <slideId>]
 *                          start a deck-revise run on a saved deck (fresh requestId, base = head),
 *                          follow it to completed/failed, print the write step's facts.
 *   --platform <url>       default http://localhost:13001
 *   --gateway <url>        default ws://localhost:18080
 *
 * Writes nothing unless --save or --revise is given. Prints one JSON object on stdout.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const PLATFORM = opt('platform', 'http://localhost:13001');
const GATEWAY = opt('gateway', 'ws://localhost:18080');
const CHANNEL = opt('channel');
const POST = args.includes('--post');
const FRONTEND = 'http://localhost:15174';
const AS = (opt('as', 'frank') ?? 'frank').replace(/^dev-/, '');
const SUB = `dev-${AS}`;
const started = Date.now();
const timings = {};
const log = (m) => process.stderr.write(`[deck-preview +${((Date.now() - started) / 1000).toFixed(1)}s] ${m}\n`);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** The dev identity's name + email, from the same directory `?as=` reads, so the deck's byline says "Frank Davis". */
function devPerson(name) {
  try {
    const src = readFileSync(new URL('../frontend/src/data/userDirectory.ts', import.meta.url), 'utf8');
    const m = src.match(new RegExp(`userId: '${name}', displayName: '([^']+)', email: '([^']+)'`));
    if (m) return { displayName: m[1], email: m[2] };
  } catch { /* fall through */ }
  return { displayName: name, email: `${name}@local.dev` };
}
const PERSON = devPerson(AS);
const [GIVEN, ...FAMILY] = PERSON.displayName.split(' ');
const TOKEN = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: SUB, email: PERSON.email, given_name: GIVEN, family_name: FAMILY.join(' '), 'custom:orgId': 'dev-org' })}.x`;

async function api(path, body, method = body ? 'POST' : 'GET') {
  const t0 = Date.now();
  const res = await fetch(`${PLATFORM}${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  timings[`${method} ${path.replace(/\?.*/, '')}`] = Date.now() - t0;
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  if (!res.ok) {
    const err = new Error(`${method} ${path} → ${res.status}: ${json.error?.message ?? json.message ?? json.error ?? text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function localDay() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Creates the presentation row through the gateway, as the New document dialog does. */
function createGatewayDocument(title) {
  return new Promise((resolve, reject) => {
    // SKIP_AUTH reads the dev JWT from the subprotocol, as the app does (gateway
    // `src/middleware/auth-middleware.ts`); `?token=` alone gets a random dev-user-xxxx.
    const ws = new WebSocket(GATEWAY, ['bearer-token-v1', TOKEN]);
    const timer = setTimeout(() => { ws.close(); reject(new Error(`gateway did not report "${title}" within 15 s`)); }, 15_000);
    ws.on('open', () => ws.send(JSON.stringify({
      service: 'crdt', action: 'createDocument', meta: { title, type: 'presentation', icon: '📊', ...(CHANNEL ? { channel: CHANNEL, announce: POST } : {}) },
    })));
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'error') { clearTimeout(timer); ws.close(); reject(new Error(`gateway: ${msg.message ?? JSON.stringify(msg)}`)); return; }
      if (msg.type === 'crdt' && msg.action === 'documentCreated' && msg.document?.title === title && msg.document?.createdBy === SUB) {
        clearTimeout(timer); ws.close(); resolve(msg.document);
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

function writePreview(dir, preview) {
  mkdirSync(dir, { recursive: true });
  const files = preview.slides.map((s, i) => {
    const file = join(dir, `slide-${String(i + 1).padStart(2, '0')}-${s.id}.svg`);
    writeFileSync(file, s.svg);
    return file;
  });
  const cells = preview.slides.map((s, i) => `<figure><img src="${files[i].split('/').pop()}"><figcaption>${i + 1}. ${s.title ?? s.id}</figcaption></figure>`).join('');
  writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>${preview.title}</title><style>body{font:14px system-ui;margin:16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:12px}img{width:100%;border:1px solid #ccc}</style>${cells}`);
  return join(dir, 'index.html');
}

async function revise(documentId, instruction) {
  // The head only: a one-revision page (newest first, no older slide lists —
  // platform 4989ced) instead of the whole history, which grows with every edit.
  const list = await api(`/api/documents/${documentId}/revisions?limit=1`);
  const head = typeof list.total === 'number' ? list.revisions?.[0]?.id : list.revisions?.at(-1)?.id;
  const slideId = opt('slide');
  const requestId = randomUUID();
  const start = await api('/api/deck/revise-run', { documentId, instruction, requestId, ...(head ? { baseRevisionId: head } : {}), ...(slideId ? { slideId } : {}) });
  log(`run ${start.runId} started on ${documentId} (base ${head})`);
  let run;
  for (let i = 0; i < 120; i += 1) {
    run = await api(`/api/pipelines/deck-revise/runs/${start.runId}`);
    const status = run.status ?? run.run?.status;
    if (['completed', 'failed', 'cancelled'].includes(status)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const r = run.run ?? run;
  const write = r.steps?.write?.output ?? null;
  return {
    runId: start.runId, requestId, status: r.status, baseRevisionId: head,
    error: r.error ?? r.steps?.check?.error ?? null, write,
    runUrl: `${FRONTEND}/pipelines/deck-revise/runs/${start.runId}?as=${AS}`,
  };
}

async function main() {
  const out = {};
  const deck = opt('deck');
  const instruction = opt('revise');
  if (deck && instruction) {
    out.revise = await revise(deck, instruction);
    out.editorUrl = `${FRONTEND}/documents/${deck}?as=${AS}`;
  } else {
    const kind = opt('from', 'doc');
    const id = opt('id', kind === 'recording' ? `active-now-${localDay()}-planning-recording` : `active-now-${localDay()}-release-plan`);
    const from = kind === 'recording' ? { recordingId: id } : { documentId: id };
    const title = opt('title');
    let draft;
    try {
      draft = await api('/api/deck/fixture', { from, ...(title ? { title } : {}) });
    } catch (err) {
      if (err.status === 400 || err.status === 404) err.message += `\n  → seed the mock material: node scripts/seed-active-now-scenario.mjs --no-chat`;
      throw err;
    }
    log(`draft: source=${draft.source}${draft.reason ? ` reason=${draft.reason}` : ''} "${draft.spec.title}" ${draft.spec.slides.length} spec slides`);
    const preview = await api('/api/deck/preview', { spec: draft.spec });
    const dir = opt('out') ?? mkdtempSync(join(tmpdir(), 'deck-preview-'));
    out.preview = {
      source: draft.source, ...(draft.reason ? { reason: draft.reason } : {}),
      from, title: preview.title, slideCount: preview.slideCount,
      slides: preview.slides.map((s) => s.title ?? s.id),
      warnings: [...(draft.warnings ?? []), ...(preview.warnings ?? [])],
      material: draft.material, contactSheet: writePreview(dir, preview),
    };
    writeFileSync(join(dir, 'spec.json'), JSON.stringify(draft.spec, null, 2));
    const saveTitle = opt('save');
    if (saveTitle) {
      const doc = await createGatewayDocument(saveTitle);
      log(`gateway created ${doc.id} "${doc.title}" owner ${doc.createdBy}`);
      const saved = await api(`/api/documents/${doc.id}/revisions`, { spec: draft.spec, label: 'v1', ...(draft.transcriptIds?.length ? { transcriptIds: draft.transcriptIds } : {}) });
      out.saved = {
        documentId: doc.id, ...(CHANNEL ? { sharedWith: CHANNEL, postedToChat: POST } : {}), revisionId: saved.revision?.id, slideCount: saved.revision?.slideCount, sizeBytes: saved.revision?.sizeBytes,
        editorUrl: `${FRONTEND}/documents/${doc.id}?as=${AS}`,
        pptx: `${PLATFORM}/api/documents/${doc.id}/revisions/${saved.revision?.id}/file`,
      };
    }
  }
  out.as = SUB;
  out.ms = Date.now() - started;
  out.calls = timings;
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

main().catch((err) => { process.stderr.write(`deck-preview: ${err.message}\n`); process.exit(1); });
