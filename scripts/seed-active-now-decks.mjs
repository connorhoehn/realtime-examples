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
 *
 * Same local-day anchoring as `seed-active-now-scenario.mjs`'s `R.deck` /
 * `R.releasePlan` / `R.recording`, so this script agrees on resource ids
 * without importing that one when run standalone (see
 * `seed-active-now-compute.mjs` for the same pattern and why).
 *
 * Idempotent: if the presentation document already has a `v1` and a `v2`
 * revision that both carry a stored spec (`hasSpec: true`), this is a no-op —
 * it prints the existing summary and returns. It never appends a `v3`: the
 * pending (or, with `--variant failed`, failed) third attempt is the
 * scenario seed's own `pipeline-runs` story and this script does not touch
 * it.
 */

import { fileURLToPath } from 'node:url';

const API = process.env.API_URL || 'http://127.0.0.1:13001';
for (const url of [API]) {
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
 * The whole flow: fixture → v1 → v2 (+ the Release readiness chart slide).
 * `api` is a `(sub, path, body?, method?) => Promise<json>` function, exactly
 * `seed-active-now-scenario.mjs`'s own `api()` — pass that one when calling
 * from within the scenario seed; standalone runs build an equivalent one.
 */
export async function seedDecks({ api, owner, deckId, releasePlanId, recordingId, title = 'Sprint review' }) {
  const existing = await api(owner, `/api/documents/${deckId}/revisions`);
  const hasV1 = existing.revisions.some((r) => r.id === 'v1' && r.hasSpec);
  const hasV2 = existing.revisions.some((r) => r.id === 'v2' && r.hasSpec);
  if (hasV1 && hasV2) {
    console.log(`"${title}" (${deckId}) already has real v1/v2 revisions with stored specs; skipping.`);
    printRevisionsSummary(existing);
    return existing;
  }

  console.log(`Building a DeckSpec for "${title}" from ${releasePlanId} + ${recordingId}...`);
  const fixture = await api(owner, '/api/deck/fixture', {
    from: { documentId: releasePlanId, recordingId },
    title,
  });
  console.log(`  source: ${fixture.source}${fixture.reason ? ` — ${fixture.reason}` : ''}`);
  if (fixture.source === 'fixture') {
    console.log(`  (the model did not draft this deck; reason above. The offline fallback deck was used instead.)`);
  }
  console.log(`  ${fixture.spec.slides.length} slides drafted, citing ${JSON.stringify(fixture.material)}`);

  const v1 = await api(owner, `/api/documents/${deckId}/revisions`, { spec: fixture.spec, label: 'v1' });
  console.log(`Wrote ${v1.revision.id}: ${v1.revision.slideCount} slides, ${v1.revision.sizeBytes} bytes.`);
  if (v1.warnings?.length) console.log(`  warnings: ${v1.warnings.join('; ')}`);

  const v2Spec = addReleaseReadinessSlide(fixture.spec);
  const v2 = await api(owner, `/api/documents/${deckId}/revisions`, { spec: v2Spec, label: 'v2' });
  console.log(`Wrote ${v2.revision.id}: ${v2.revision.slideCount} slides, ${v2.revision.sizeBytes} bytes `
    + '(adds "Release readiness", a real bar chart).');
  if (v2.warnings?.length) console.log(`  warnings: ${v2.warnings.join('; ')}`);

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
  await seedDecks({ api, owner: OWNER, deckId, releasePlanId, recordingId, title });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().then(
    () => process.exit(0),
    (error) => { console.error(error.message); process.exit(1); },
  );
}
