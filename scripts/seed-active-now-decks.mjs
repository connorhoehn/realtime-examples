#!/usr/bin/env node
/**
 * Local demo only. Makes the seeded Active Now "Sprint review" presentation
 * REAL: it calls the platform's own deck generator instead of writing
 * fabricated `revisionPreviews` SVGs and `document` `revision-saved` events
 * the way `seed-active-now-scenario.mjs` used to (see BRIEF.md §10/§12).
 *
 * WHY THIS IS A SEPARATE SCRIPT. The scenario seed's job is to declare source
 * events and let platform-api's own projection derive the graph from them —
 * it never calls a generative route itself. The deck routes
 * (`POST /api/deck/fixture`, `POST /api/documents/:id/revisions`) are a
 * different kind of call: they read real local material (the seeded "Release
 * plan" document and "Planning sync" recording/transcript), optionally ask a
 * model for a `DeckSpec`, render a real `.pptx` + per-slide SVGs, and persist
 * a revision. Keeping that in its own script means the scenario seed stays a
 * pure event-declaration script, and this one is idempotent and safe to
 * re-run on its own to pick up a rebuilt platform image.
 *
 * Run AFTER `seed-active-now-scenario.mjs` (it needs the Release plan
 * document and Planning sync recording that script writes), or let that
 * script call it for you with `--decks`:
 *
 *   node scripts/seed-active-now-scenario.mjs --decks
 *   node scripts/seed-active-now-decks.mjs
 *   node scripts/seed-active-now-decks.mjs --owner dev-connor
 *   node scripts/seed-active-now-decks.mjs --force
 *
 * Same local-day anchoring as `seed-active-now-scenario.mjs`'s `R.deck` /
 * `R.releasePlan` / `R.recording`, so this script agrees on resource ids
 * without importing that one when run standalone (see
 * `seed-active-now-compute.mjs` for the same pattern and why).
 *
 * Idempotent, with one caveat platform-api's `d70261c` (slide SVG now lives
 * inline on the row, read before the blob store — a pod replacement can take
 * the blob volume and leave a revision naming files that no longer exist)
 * made visible: a `v1`/`v2` written before that fix has `hasSpec: true` but
 * no `svg` on its slides, so its per-slide previews 404 even though the
 * revision "exists". So the skip rule is:
 *
 *   - v1 and v2 both exist, both have a stored spec, AND every one of their
 *     slides carries inline `svg`  -> real no-op, nothing is called.
 *   - v1 and v2 exist but some slide has no inline `svg`               -> a
 *     warning is printed (which slides, why) and nothing is touched UNLESS
 *     `--force` is given.
 *   - neither exists yet                                               -> the
 *     normal fixture -> v1 -> v2 build runs.
 *
 * `--force` does NOT re-POST the stored specs as a new v3 — revisions are
 * immutable, and the pending third attempt is the scenario seed's own
 * `pipeline-runs` story, not a real document revision, so a v3 here would be
 * a lie the UI doesn't expect. Instead it reads back v1's and v2's own
 * stored specs (`GET .../revisions/:rev/spec`), drops `revisions` /
 * `revisionSlides` / `revisionPreviews` from the row (DynamoDB direct, same
 * table the scenario seed writes), and re-renders those exact two specs —
 * so `v1` and `v2` come back as the same labels with the same slide content,
 * this time with `svg` inline. It never touches `v3`.
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { fileURLToPath } from 'node:url';

const API = process.env.API_URL || 'http://127.0.0.1:13001';
const DDB = process.env.DDB_ENDPOINT || 'http://localhost:18000';
for (const url of [API, DDB]) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('This seed is restricted to local development.');
  }
}

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}

/**
 * Delivery-progress numbers the old fabricated `deckSlideSvg` bars in
 * `seed-active-now-scenario.mjs` drew (0.35, 0.55, 0.8, 1), carried over as
 * the seed's own numbers for the real "Release readiness" chart slide v2
 * adds — so the real deck tells the same story the fake preview used to.
 */
export const RELEASE_READINESS_LABELS = ['Tests', 'Docs', 'Rollback plan', 'Support'];
export const RELEASE_READINESS_VALUES = [35, 55, 80, 100];

/**
 * The pure transform: v2's spec is v1's spec (whatever the fixture, or a
 * caller, produced) plus one more slide, `release-readiness-chart`, a bar
 * chart of the numbers above, cited against the same sources the deck's own
 * title slide already cites (nothing invented — `spec.slides[0].sources` is
 * exactly what `buildDeckFixture` validated its own slides against).
 */
/**
 * The fixture model is free to pick a theme, and picked `engineering` (dark,
 * `#0F1117`) for this deck — the prototype's card and canvas thumbnail
 * (`docs/design/active-now/reference/NODES.md`) show a WHITE deck with an
 * indigo accent, which is theme `product` (`src/deck/theme.ts`). Forced here
 * rather than left to the model so the seed always matches the prototype.
 */
export function withProductTheme(spec) {
  return { ...spec, theme: 'product' };
}

export function addReleaseReadinessSlide(spec) {
  const cite = spec.slides[0]?.sources ?? [];
  return {
    ...spec,
    slides: [
      ...spec.slides,
      {
        id: 'release-readiness-chart',
        layout: 'chart',
        title: 'Release readiness',
        eyebrow: 'Delivery progress',
        chart: {
          kind: 'bar',
          labels: RELEASE_READINESS_LABELS,
          series: [{ name: 'Readiness %', values: RELEASE_READINESS_VALUES }],
        },
        notes: 'Delivery progress by area, from the release plan tracked at the planning sync.',
        sources: cite,
      },
    ],
  };
}

/**
 * True when the deck row already has a `v1` or a `v2` (whichever of
 * `revisionIds` it holds) whose stored slides are missing `svg` — the shape
 * `d70261c` inlines going forward, but which older revisions (or ones whose
 * blob copy was lost) never got. Pure: takes the row as read, not a client.
 */
export function anySlideMissingSvg(row, revisionIds) {
  if (!row?.revisions) return false;
  return revisionIds.some((revisionId) => {
    const revision = row.revisions.find((candidate) => candidate.id === revisionId);
    if (!revision) return false;
    return (revision.slides ?? []).some((slide) => !slide.svg);
  });
}

/** Same shape as `seed-active-now-scenario.mjs`'s own `api()` helper, so a
 * caller that already has one (the scenario seed, with `--decks`) can hand
 * it straight to `seedDecks` instead of this script re-deriving a token. */
function makeApi(apiBase) {
  function token(sub) {
    const name = sub.replace(/^dev-/, '') || sub;
    const given = name[0].toUpperCase() + name.slice(1);
    const payload = Buffer.from(JSON.stringify({
      sub, email: `${name}@local.dev`, given_name: given, family_name: 'Local',
      org_id: process.env.WORK_GRAPH_ORG || 'dev-org', exp: 9999999999,
    })).toString('base64url');
    return `eyJhbGciOiJub25lIn0.${payload}.dev`;
  }
  return async function api(sub, path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(`${apiBase}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token(sub)}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error(`${method} ${path} as ${sub}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  };
}

/** Same table-prefix convention as `seed-active-now-scenario.mjs`. */
function makeDdb() {
  const PREFIX = process.env.DDB_TABLE_PREFIX || '';
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({
    endpoint: DDB,
    region: process.env.AWS_REGION || 'us-east-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  }), { marshallOptions: { removeUndefinedValues: true } });
  const table = (name) => `${PREFIX}${name}`;
  return { ddb, table };
}

async function getDeckRow(ddb, table, deckId) {
  const result = await ddb.send(new GetCommand({ TableName: table('crdt-documents'), Key: { documentId: deckId } }));
  return result.Item ?? null;
}

/** Drops only the revision-bearing attributes, leaving title/type/outline/etc
 * to be rewritten by the next `appendRevision` (or by the scenario seed's own
 * re-run, which now preserves real revisions — see that script's comment). */
async function clearDeckRevisions(ddb, table, deckId) {
  await ddb.send(new UpdateCommand({
    TableName: table('crdt-documents'),
    Key: { documentId: deckId },
    UpdateExpression: 'REMOVE revisions, revisionSlides, revisionPreviews',
  }));
}

function printRevisionsSummary(row) {
  console.log(`\nGET /api/documents/${row.documentId}/revisions — "${row.title}" (${row.type}):`);
  for (const revision of row.revisions) {
    console.log(`  ${revision.id} (${revision.label}) — ${revision.slideCount} slides, `
      + `${revision.sizeBytes} bytes, hasSpec=${revision.hasSpec}`);
    for (const slide of revision.slides) {
      console.log(`    slide ${slide.index}: ${slide.title} — preview handle ${slide.previewHandle}`);
    }
  }
}

/**
 * Local dev only: this seed runs against a shared platform-api that other
 * agents rebuild/restart while it is working (observed directly — a
 * `--force` run's second POST 500'd because the server had restarted
 * between the first and second write, per its own startup log a moment
 * before the 500). A retry here is the difference between that being a
 * transient blip and it leaving the deck's row with only `v1` written and
 * `v2` gone (exactly the "no inline svg" 404 this whole fix is for).
 */
async function withRetry(fn, { attempts = 3, delayMs = 1500 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        console.warn(`  retrying after error (attempt ${attempt}/${attempts}): ${error.message}`);
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
      }
    }
  }
  throw lastError;
}

async function renderRevision(api, owner, deckId, spec, label) {
  const result = await withRetry(() => api(owner, `/api/documents/${deckId}/revisions`, { spec, label }));
  console.log(`Wrote ${result.revision.id}: ${result.revision.slideCount} slides, ${result.revision.sizeBytes} bytes.`);
  if (result.warnings?.length) console.log(`  warnings: ${result.warnings.join('; ')}`);
  return result;
}

/**
 * The whole flow: fixture → v1 → v2 (+ the Release readiness chart slide),
 * or — with `force` when v1/v2 exist but some slide lacks inline `svg` — drop
 * and re-render those same two specs in place. `api` is a
 * `(sub, path, body?, method?) => Promise<json>` function, exactly
 * `seed-active-now-scenario.mjs`'s own `api()` — pass that one when calling
 * from within the scenario seed. `ddb`/`table` are only needed to detect and
 * fix the missing-`svg` case; omit them to get the old hasSpec-only check.
 */
export async function seedDecks({
  api, ddb, table, owner, deckId, releasePlanId, recordingId, title = 'Sprint review', force = false,
}) {
  const existing = await api(owner, `/api/documents/${deckId}/revisions`);
  const hasV1 = existing.revisions.some((r) => r.id === 'v1' && r.hasSpec);
  const hasV2 = existing.revisions.some((r) => r.id === 'v2' && r.hasSpec);
  const complete = hasV1 && hasV2;
  const anyExisting = existing.revisions.length > 0;

  const row = complete && ddb ? await getDeckRow(ddb, table, deckId) : null;
  const staleSvg = complete && ddb ? anySlideMissingSvg(row, ['v1', 'v2']) : false;

  if (complete && !force) {
    if (!staleSvg) {
      console.log(`"${title}" (${deckId}) already has real v1/v2 revisions with stored specs and inline slide previews; skipping.`);
      printRevisionsSummary(existing);
      return existing;
    }
    console.warn(`"${title}" (${deckId}) has v1/v2, but at least one slide has no inline svg on the row `
      + '(a pre-d70261c revision, or one whose blob copy is gone) — per-slide previews may 404. '
      + 'Re-run with --force to drop and re-render v1/v2 from their own stored specs (keeps the pending v3 story).');
    printRevisionsSummary(existing);
    return existing;
  }

  if (force && anyExisting) {
    if (!ddb) throw new Error('--force needs DDB access to clear the row; pass ddb/table to seedDecks().');
    if (complete) {
      // The cheap path: both specs are known-good (they rendered before), so
      // re-render the SAME content rather than asking the model again.
      console.log(`--force: v1/v2 of "${title}" (${deckId}) exist${staleSvg ? ' with slides missing inline svg' : ''}; `
        + 'reading their stored specs before dropping the row\'s revisions.');
      const [v1Spec, v2Spec] = await Promise.all([
        api(owner, `/api/documents/${deckId}/revisions/v1/spec`),
        api(owner, `/api/documents/${deckId}/revisions/v2/spec`),
      ]);
      await clearDeckRevisions(ddb, table, deckId);
      await renderRevision(api, owner, deckId, withProductTheme(v1Spec.spec), 'v1');
      await renderRevision(api, owner, deckId, withProductTheme(v2Spec.spec), 'v2');
      const summary = await api(owner, `/api/documents/${deckId}/revisions`);
      printRevisionsSummary(summary);
      return summary;
    }
    // A PARTIAL row — some revision exists but not both v1 and v2 with a
    // stored spec. This is what a platform-api restart mid-force leaves
    // behind (observed live: v1 wrote, the v2 POST 500'd because the server
    // had just restarted, and nextRevisionId would then have minted the next
    // v1/v2 render as 'v2' regardless of which content it held — a
    // mismatched pair). There is no safe pair of specs to preserve here, so
    // clear the stray revision and fall through to a full fixture rebuild
    // below, which starts v1/v2 clean from `nextRevisionId`'s length-0 case.
    console.log(`--force: "${title}" (${deckId}) has a partial revision set (not both v1 and v2 with a stored `
      + 'spec) — likely a prior run interrupted mid-way. Clearing it and rebuilding both from the fixture.');
    await clearDeckRevisions(ddb, table, deckId);
  }

  console.log(`Building a DeckSpec for "${title}" from ${releasePlanId} + ${recordingId}...`);
  const fixture = await withRetry(() => api(owner, '/api/deck/fixture', {
    from: { documentId: releasePlanId, recordingId },
    title,
  }));
  console.log(`  source: ${fixture.source}${fixture.reason ? ` — ${fixture.reason}` : ''}`);
  if (fixture.source === 'fixture') {
    console.log('  (the model did not draft this deck; reason above. The offline fallback deck was used instead.)');
  }
  console.log(`  ${fixture.spec.slides.length} slides drafted, citing ${JSON.stringify(fixture.material)}`);

  // No label: the platform labels a revision with its own id. Hard-coding
  // 'v1'/'v2' here wrote "v1 v1 v2" onto a row that already held a revision
  // (someone's composer edit on the day's deck) — seen live 2026-09-23.
  if (anyExisting) {
    console.log(`  "${title}" already has ${existing.revisions.length} revision(s) without a v1/v2 pair; `
      + 'appending after them (use --force to rebuild the pair from scratch).');
  }
  const v1Spec = withProductTheme(fixture.spec);
  await renderRevision(api, owner, deckId, v1Spec);
  const v2Spec = addReleaseReadinessSlide(v1Spec);
  await renderRevision(api, owner, deckId, v2Spec);
  console.log('  v2 adds "Release readiness", a real bar chart.');

  const summary = await api(owner, `/api/documents/${deckId}/revisions`);
  printRevisionsSummary(summary);
  return summary;
}

/**
 * The routes may not exist yet on a platform-api image that has not picked up
 * `src/deck/` (see the caller's instructions). `POST /api/deck/preview` with
 * an empty body is the cheapest live probe: 400 (a validation error) means
 * the route is mounted and answering; 404 means it is not there yet. Polls
 * for up to `timeoutMs` (default 15 minutes) before giving up.
 */
export async function waitForDeckRoutes(apiBase, { timeoutMs = 15 * 60_000, intervalMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let status;
    try {
      const response = await fetch(`${apiBase}/api/deck/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      status = response.status;
    } catch {
      status = 0;
    }
    if (status === 400) return true;
    if (status === 404 && Date.now() >= deadline) return false;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function main() {
  const OWNER = flag('owner', 'dev-connor');
  const FORCE = process.argv.includes('--force');
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  const deckId = flag('deck-id', `active-now-${localDay}-sprint-review`);
  const releasePlanId = flag('release-plan-id', `active-now-${localDay}-release-plan`);
  const recordingId = flag('recording-id', `active-now-${localDay}-planning-recording`);
  const title = flag('title', 'Sprint review');

  const ready = await waitForDeckRoutes(API);
  if (!ready) {
    console.error(`/api/deck/preview is still 404 on ${API} after waiting; the deck routes are not on this `
      + 'platform-api build yet. Nothing was seeded — rebuild the platform image and re-run this script.');
    process.exitCode = 1;
    return;
  }

  const api = makeApi(API);
  const { ddb, table } = makeDdb();
  await seedDecks({ api, ddb, table, owner: OWNER, deckId, releasePlanId, recordingId, title, force: FORCE });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().then(
    () => process.exit(0),
    (error) => { console.error(error.message); process.exit(1); },
  );
}
