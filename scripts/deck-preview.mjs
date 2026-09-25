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
 *   --check                with a preview: check the draft against the material it was built
 *                          from (the fixture returns it verbatim with includeMaterial) and list
 *                          every slide phrase whose number, date or name the material does not
 *                          contain (`check.flagged`), plus source problems (a slide citing
 *                          nothing, or an id that is not one of the material's). Exit code 2
 *                          when anything is flagged. Deterministic; no model call.
 *                          Also flags a status word (confirmed, verified, assigned, done …)
 *                          the material does not use.
 *   --deck <documentId> --check [--slides N]
 *                          check a SAVED deck's head revision against the documents it cites
 *                          (material only, no model call); with --revise, after the run.
 *                          Reports `slides` (content slides; the Sources slide is extra) and,
 *                          with --slides N, `measured` — a miss exits 2. A status flag
 *                          carries `sourceSays`: the source's own verb it replaced.
 *   --recheck <dir>        re-run the check on a saved --out dir (spec.json + material.txt);
 *                          no network, no model.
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
const CHECK = args.includes('--check');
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

/**
 * A platform that is restarting (a dead :13001 with the pod Running, ~40 s, or
 * a replica leaving the Service) is waited out on calls that are safe to
 * repeat: every GET, and `/api/deck/revise-run`, which is idempotent by its
 * requestId (a 409 there is that requestId still starting), and a run's GET
 * answering 404 just after it started. Anything else fails on the first
 * error, as before.
 */
const RETRY_FOR_MS = 180_000;
const repeatable = (path, method) => method === 'GET' || path === '/api/deck/revise-run';

async function api(path, body, method = body ? 'POST' : 'GET') {
  const t0 = Date.now();
  let res;
  for (let attempt = 0; ; attempt += 1) {
    try {
      res = await fetch(`${PLATFORM}${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      // 409 on revise-run: the same requestId is still being started (an
      // earlier attempt reached the platform). 404 on a run just started: its
      // row is not written yet, or its pod died and another is resuming it.
      const waitable = res.status === 502 || res.status === 503
        || (res.status === 409 && path === '/api/deck/revise-run')
        || (res.status === 404 && /^\/api\/pipelines\/[^/]+\/runs\//.test(path));
      // 429: the per-user read limit (twenty helpers polling as one person
      // share it) — wait the Retry-After it names, then ask again.
      if (res.status === 429 && repeatable(path, method) && Date.now() - t0 <= RETRY_FOR_MS) {
        const after = Number(res.headers.get('retry-after')) || 1;
        await res.text().catch(() => '');
        await new Promise((r) => setTimeout(r, after * 1000 + Math.floor(Math.random() * 500)));
        continue;
      }
      if (!waitable || !repeatable(path, method) || Date.now() - t0 > RETRY_FOR_MS) break;
    } catch (err) {
      if (!repeatable(path, method) || Date.now() - t0 > RETRY_FOR_MS) throw err;
    }
    if (attempt === 0) log(`platform unavailable on ${method} ${path.replace(/\?.*/, '')} (${res?.status ?? 'no answer'}); waiting for it (up to ${RETRY_FOR_MS / 1000} s)`);
    await new Promise((r) => setTimeout(r, 2000));
  }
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

const MONTHS = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|yesterday|q[1-4]|h[12])\b/gi;
// A status the source does not give: "tracked" drafted as "verified", "needs an owner" as "owner assigned".
// Kept in step with STATUS_WORD in platform-api src/deck/draftRequest.ts (the drafter's own check).
const STATUS = /\b(confirmed|verified|completed?|done|approved|reviewed|signed[ -]off|shipped|finished|resolved|assigned|defined|decided|launched|delivered|released|deployed|landed|fixed|passed|achieved|secured|finali[sz]ed|in place)\b/gi;
let DICT;
/** Lower-case English words (macOS/Linux word list) — a capitalised word that is one is not a name. */
function commonWord(word) {
  if (!DICT) {
    DICT = new Set();
    try {
      for (const w of readFileSync('/usr/share/dict/words', 'utf8').split('\n')) if (w && w === w.toLowerCase()) DICT.add(w);
    } catch { /* no word list: every capitalised word absent from the source is flagged */ }
  }
  const w = word.toLowerCase();
  // Inflections the word list leaves out: plans, planned, planning (doubled consonant), reviews, owners.
  return [w, w.replace(/(es|s|ed|ing|er)$/, ''), w.replace(/s$/, ''), w.replace(/(\w)\1(ing|ed|er)$/, '$1'), w.replace(/(ing|ed)$/, 'e')].some((x) => DICT.has(x));
}

/**
 * Deterministic grounding check (loop 33): every number, date word and name on a
 * slide must appear in the material the draft was built from. The requester's
 * name and the deck title are allowed too (the prompt carries both).
 */
export function checkDeck(spec, materialText, allowed = []) {
  // Ids are not content: a uuid's digits would excuse any number.
  const source = `${materialText.replace(/^documentId: .*$/gm, '')}\n${allowed.join('\n')}`.toLowerCase();
  const sourceNumbers = new Set((source.match(/\d+(?:[.,:]\d+)*/g) ?? []).map((n) => n.replace(/,/g, '')));
  const sourceWords = new Set(source.match(/[\p{L}][\p{L}'’-]*/gu) ?? []);
  const flagged = [];
  const flag = (slideId, field, kind, token, text) => flagged.push({ slideId, field, kind, token, text: text.slice(0, 140) });
  // A substituted status verb names the source's own ("delivered" where the source says "shipped").
  const sourceStatus = [...new Set((source.match(STATUS) ?? []).map((w) => w.toLowerCase()))];
  const texts = [];
  if (spec.subtitle) texts.push(['(deck)', 'subtitle', spec.subtitle]);
  for (const s of spec.slides ?? []) {
    const add = (field, v) => { if (typeof v === 'string' && v.trim()) texts.push([s.id, field, v]); };
    add('title', s.title); add('eyebrow', s.eyebrow); add('notes', s.notes);
    (s.bullets ?? []).forEach((b, i) => add(`bullet ${i + 1}`, b));
    (s.columns ?? []).forEach((col, c) => (col ?? []).forEach((b, i) => add(`column ${c + 1}.${i + 1}`, b)));
    if (s.quote) { add('quote', s.quote.text); add('quote.by', s.quote.by); }
    if (s.chart) {
      (s.chart.labels ?? []).forEach((l, i) => add(`chart label ${i + 1}`, String(l)));
      for (const series of s.chart.series ?? []) { add('chart series', series.name); (series.values ?? []).forEach((v, i) => add(`chart value ${i + 1}`, String(v))); }
    }
  }
  for (const [slideId, field, text] of texts) {
    for (const n of text.match(/\d+(?:[.,:]\d+)*/g) ?? []) {
      if (!sourceNumbers.has(n.replace(/,/g, ''))) flag(slideId, field, 'number', n, text);
    }
    for (const m of text.match(STATUS) ?? []) {
      if (!new RegExp(`\\b${m.toLowerCase()}\\b`).test(source)) {
        flag(slideId, field, 'status', m, text);
        if (sourceStatus.length) flagged.at(-1).sourceSays = sourceStatus;
      }
    }
    for (const m of text.match(MONTHS) ?? []) {
      if (!source.includes(m.toLowerCase())) flag(slideId, field, 'date', m, text);
    }
    // Two capitalised words in a row outside a title ("Sam Patel", "New York") read
    // as a full name or place: flagged when either is absent from the source, even
    // when the word list knows it ("Frank" is also an adjective).
    if (field !== 'title') {
      for (const pair of text.matchAll(/(?<![\p{L}])([\p{Lu}][\p{L}'’-]+)\s+([\p{Lu}][\p{L}'’-]+)/gu)) {
        const missing = [pair[1], pair[2]].map((x) => x.replace(/['’]s$/, '')).filter((x) => !sourceWords.has(x.toLowerCase()));
        if (missing.length) flag(slideId, field, 'name', `${pair[1]} ${pair[2]}`, text);
      }
    }
    // A capitalised word that is not the first of its sentence, not in the source
    // and not an ordinary English word is taken as a name (person, team, place, product).
    const words = [...text.matchAll(/(^|[.!?:;]\s+|\s|["“(])([\p{Lu}][\p{L}'’-]+)/gu)];
    for (const w of words) {
      const token = w[2].replace(/['’]s$/, '');
      const sentenceStart = w.index === 0 || /[.!?:;]\s+$|^["“(]$/.test(w[1]);
      if (sourceWords.has(token.toLowerCase())) continue;
      if (sentenceStart && commonWord(token)) continue;
      if (field === 'eyebrow' && w.index === 0 && token === text.trim()) continue; // a one-word label ("Timeline")
      if (commonWord(token)) continue;
      // "Pre-release", "Follow-up": a compound of ordinary words is not a name.
      if (token.includes('-') && token.split('-').every((part) => /^(pre|post|non|re|co|multi|sub|self|cross)$/i.test(part) || sourceWords.has(part.toLowerCase()) || commonWord(part))) continue;
      flag(slideId, field, 'name', token, text);
    }
  }
  return flagged;
}

function checkSources(spec, citable) {
  const ids = new Set(citable);
  const problems = [];
  for (const s of spec.slides ?? []) {
    if (!s.sources?.length) problems.push({ slideId: s.id, problem: 'cites nothing' });
    for (const src of s.sources ?? []) if (!ids.has(src.documentId)) problems.push({ slideId: s.id, problem: `cites ${src.documentId}, not in the material` });
  }
  const cited = new Set((spec.slides ?? []).flatMap((s) => (s.sources ?? []).map((x) => x.documentId)));
  for (const id of ids) if (!cited.has(id)) problems.push({ slideId: '(deck)', problem: `never cites ${id}` });
  return problems;
}

/**
 * `--deck <id> --check` (Loop 34): the saved head revision against the text of
 * what it cites — the documents in its stored `sources`, read with
 * `materialOnly` (no model call, no draft). A hand edit or a revise run is
 * checked the same way as a fresh draft. Transcript sources are listed, not read.
 */
async function checkSavedDeck(documentId) {
  const list = await api(`/api/documents/${documentId}/revisions?limit=1`);
  const head = typeof list.total === 'number' ? list.revisions?.[0] : list.revisions?.at(-1);
  if (!head) throw new Error(`--check: ${documentId} has no revision to check`);
  const stored = await api(`/api/documents/${documentId}/revisions/${head.id}/spec`);
  const cited = [...new Map((stored.sources ?? []).map((src) => [src.documentId, src])).values()];
  const documents = cited.filter((src) => (src.kind ?? 'document') === 'document');
  const texts = await Promise.all(documents.map((src) => api('/api/deck/fixture', { from: { documentId: src.documentId }, materialOnly: true })
    .then((r) => r.materialText).catch((err) => { log(`--check: ${src.documentId} unreadable (${err.status ?? err.message})`); return ''; })));
  const material = texts.join('\n\n');
  const dir = opt('out') ?? mkdtempSync(join(tmpdir(), 'deck-check-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(stored.spec, null, 2));
  writeFileSync(join(dir, 'material.txt'), material);
  const flagged = checkDeck(stored.spec, material, [PERSON.displayName, stored.spec.title ?? '', ...cited.map((src) => src.title ?? '')]);
  const sources = checkSources(stored.spec, cited.map((src) => src.documentId));
  // Content slides (the rendered Sources slide is extra); --slides N measures them against an asked count.
  const slides = stored.spec.slides?.length ?? 0;
  const asked = opt('slides') ? Number(opt('slides')) : undefined;
  const slideMiss = asked !== undefined && slides !== asked;
  if (flagged.length || sources.length || slideMiss) process.exitCode = 2;
  return {
    revisionId: head.id, label: head.label, cites: cited.map((src) => `${src.kind ?? 'document'}:${src.documentId}`),
    slides, ...(asked !== undefined ? { measured: `slides ${slides} (asked ${asked})${slideMiss ? ' — MISSED' : ''}` } : {}),
    ...(cited.length > documents.length ? { unread: cited.length - documents.length } : {}),
    dir, flagged: flagged.length, sourceProblems: sources.length, items: flagged, sources,
  };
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
  const runStarted = Date.now();
  // Up to 10 minutes: a run may wait its turn for a model slot (platform
  // DECK_MODEL_SLOT_WAIT_MS, 120 s) and ride out a platform restart. Polled
  // every 150 ms for the first 5 s, so a fail-fast (breaker open) reads as one.
  for (const until = Date.now() + 600_000; Date.now() < until;) {
    run = await api(`/api/pipelines/deck-revise/runs/${start.runId}`);
    const status = run.status ?? run.run?.status;
    if (['completed', 'failed', 'cancelled'].includes(status)) break;
    await new Promise((r) => setTimeout(r, Date.now() - runStarted < 5000 ? 150 : 1000));
  }
  const r = run.run ?? run;
  const write = r.steps?.write?.output ?? null;
  const error = r.error ?? r.steps?.propose?.error ?? r.steps?.check?.error ?? null;
  const unavailable = modelUnavailable(typeof error === 'string' ? error : error?.message);
  if (unavailable) {
    log(`MODEL UNAVAILABLE — ${unavailable} (the run failed fast; nothing was changed)`);
    process.exitCode = 3;
  }
  return {
    runId: start.runId, requestId, status: r.status, baseRevisionId: head, ms: Date.now() - runStarted,
    error, ...(unavailable ? { modelUnavailable: unavailable } : {}), write,
    runUrl: `${FRONTEND}/pipelines/deck-revise/runs/${start.runId}?as=${AS}`,
  };
}

/** "Model unavailable: <reason>" anywhere in an error → the reason (NFR #225). */
function modelUnavailable(text) {
  const m = /Model unavailable\s*[:—–-]\s*(.+?)(?:\. Nothing was changed\.|$)/s.exec(String(text ?? ''));
  return m ? m[1].trim() : null;
}

/** The platform's /health `model` check: say so up front when the model is down. */
async function modelStatus() {
  const body = await fetch(`${PLATFORM}/health`).then((r) => r.json()).catch(() => null);
  const check = body?.checks?.find?.((c) => c.name === 'model');
  if (check?.degraded) log(`MODEL UNAVAILABLE — ${String(check.details ?? '').replace(/^Model unavailable — /, '')} (from ${PLATFORM}/health; drafts will be the offline fixture, revises fail fast)`);
  return check ?? null;
}

async function main() {
  const out = {};
  const model = await modelStatus();
  if (model?.degraded) out.modelUnavailable = String(model.details ?? '');
  const deck = opt('deck');
  const instruction = opt('revise');
  const recheck = opt('recheck');
  if (recheck) {
    const spec = JSON.parse(readFileSync(join(recheck, 'spec.json'), 'utf8'));
    const material = readFileSync(join(recheck, 'material.txt'), 'utf8');
    const citable = [...material.matchAll(/^documentId: (.+)$/gm)].map((m) => m[1].trim());
    const flagged = checkDeck(spec, material, [PERSON.displayName, spec.title ?? '']);
    const sources = checkSources(spec, citable);
    out.check = { flagged: flagged.length, sourceProblems: sources.length, items: flagged, sources };
    if (flagged.length || sources.length) process.exitCode = 2;
  } else if (deck && (instruction || CHECK)) {
    if (instruction) out.revise = await revise(deck, instruction);
    out.editorUrl = `${FRONTEND}/documents/${deck}?as=${AS}`;
    if (CHECK) out.check = await checkSavedDeck(deck);
  } else {
    const kind = opt('from', 'doc');
    const id = opt('id', kind === 'recording' ? `active-now-${localDay()}-planning-recording` : `active-now-${localDay()}-release-plan`);
    const from = kind === 'recording' ? { recordingId: id } : { documentId: id };
    const title = opt('title');
    let draft;
    try {
      draft = await api('/api/deck/fixture', { from, ...(title ? { title } : {}), ...(CHECK ? { includeMaterial: true } : {}) });
    } catch (err) {
      if (err.status === 400 || err.status === 404) err.message += `\n  → seed the mock material: node scripts/seed-active-now-scenario.mjs --no-chat`;
      throw err;
    }
    log(`draft: source=${draft.source}${draft.reason ? ` reason=${draft.reason}` : ''} "${draft.spec.title}" ${draft.spec.slides.length} spec slides`);
    if (modelUnavailable(draft.reason)) log(`MODEL UNAVAILABLE — ${modelUnavailable(draft.reason)} (this draft is the offline fixture, not the model's)`);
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
    if (CHECK) {
      if (typeof draft.materialText !== 'string') throw new Error('--check: the fixture route did not return materialText (platform-api older than loop 33)');
      writeFileSync(join(dir, 'material.txt'), draft.materialText);
      const citable = [draft.material?.document?.documentId, draft.material?.transcript?.transcriptId].filter(Boolean);
      const flagged = checkDeck(draft.spec, draft.materialText, [PERSON.displayName, title ?? '', draft.material?.document?.title ?? '', draft.material?.transcript?.title ?? '']);
      const sources = checkSources(draft.spec, citable);
      out.check = { flagged: flagged.length, sourceProblems: sources.length, items: flagged, sources };
      if (flagged.length || sources.length) process.exitCode = 2;
    }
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
