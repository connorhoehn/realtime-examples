// frontend/e2e/helpers/pipelines.ts
//
// Shared helpers for the pipeline E2E specs.
//
// These exist because the same three pieces of drift broke ~11 specs at once:
//
//  1. PUBLISH IS ONE CLICK NOW. The editor used to hide Publish behind the
//     overflow menu as "Publish…" and then show a confirmation modal whose
//     button was "Publish". It is now a single always-visible button
//     (`data-testid="publish-button"`, PipelineEditorPage.tsx:1546) that
//     performs a monotonic version bump with no dialog. Specs that walked the
//     old two-step path failed on a selector, not on a product defect.
//     `publishPipeline()` is the one place that knows the current shape.
//
//  2. THE PIPELINE LIST IS SERVER-BACKED. It used to be a pure localStorage
//     index, so clearing `ws_pipelines_v1*` gave every test an empty list and
//     specs could assert absolute counts ("expect 3 cards"). The list is now
//     served by platform-api and is shared across every run and every
//     developer, so the dev stack currently holds ~20 pipelines and clearing
//     localStorage only drops a write-through cache. Isolation now means
//     "name your pipelines uniquely and only assert about those" — see
//     `uniquePipelineName()` and `scopeListTo()`. Never assert a global count.
//
//  3. THE DEV BRIDGE STACKS NODES ON TOP OF EACH OTHER. `insertNode` without
//     an explicit position defaults to `{ x: 240, y: 80 + Math.random()*40 }`
//     (useDevEditorBridge.ts), so the 2nd and 3rd inserted node land in the
//     same 40px band as the 1st. React Flow then reports "subtree intercepts
//     pointer events" when a spec clicks a node to open its config panel.
//     `insertNode()` here hands the bridge a deterministic lane position so
//     nodes never overlap. This is a spec-side fix: the bridge already accepts
//     a position, the specs just never passed one.

import { expect, type Page } from '@playwright/test';

/** platform-api origin, for out-of-browser verification reads. */
export const PLATFORM_API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';

// ---------------------------------------------------------------------------
// Per-spec identity — the real isolation primitive
// ---------------------------------------------------------------------------
//
// THIS is what unique names could not buy. Two facts about the dev stack:
//
//  * Pipeline definitions are stored PER USER. `GET /api/pipelines/defs` is
//    `definitionsRepo.list(req.user.sub)` — a caller the server has never seen
//    gets `{"pipelines":[]}`. So a spec that owns its own user identity owns
//    an empty, private list and may assert absolute counts again.
//
//  * Pipeline READS are rate-limited per user: 200 GET/min, token bucket,
//    keyed on `req.user?.sub` (platform-api middleware/rateLimit.ts:279,
//    mounted in app.ts:105). `pipelineStorageRemote.ts` sends NO
//    Authorization header, so every browser in the dev stack authenticates as
//    the single fallback identity `dev-user` and they all draw on ONE bucket.
//    A full-file run burns 200 GETs long before the last spec starts and the
//    tail of the file fails with `loadPipelineRemote failed (429)` while the
//    same specs pass alone. That — not stale state — was the order dependence.
//
// `useIsolatedIdentity()` mints a per-spec dev subject and makes every request
// from that browser context carry it, two ways because the app uses two paths:
//   1. `extraHTTPHeaders` — covers the headerless fetches in
//      pipelineStorageRemote.ts (definitions CRUD).
//   2. sessionStorage `dev_identity` — the shape `useAuth.ts:118` reads, so
//      the app's own `idToken` (run triggers, metrics) is the SAME subject.
// Both are the documented dev-auth path: with SKIP_AUTH=true platform-api
// decodes the bearer and trusts its `sub` (middleware/auth.ts:35-52).

/** Mint an unsigned dev JWT the SKIP_AUTH path accepts. Mirrors useAuth.ts. */
export function mintDevIdentity(sub: string): { token: string; email: string } {
  const email = `${sub}@local.dev`;
  const payload = Buffer.from(
    JSON.stringify({ sub, email, given_name: 'E2E', family_name: 'Tester', exp: 9999999999 }),
  )
    .toString('base64')
    .replace(/=/g, '');
  return { token: `eyJhbGciOiJub25lIn0.${payload}.dev`, email };
}

/**
 * Give this spec its own server-side user.
 *
 * Call it FIRST in the spec (or in `beforeEach`), before any `page.goto`.
 * Returns the subject so the caller can do out-of-browser verification reads
 * as the same user.
 *
 * Consequences the specs rely on:
 *   - the pipelines list starts EMPTY, so the empty state and absolute card
 *     counts are assertable again;
 *   - nothing another spec created is visible, in any order;
 *   - this spec has its own 200 GET/min budget.
 */
export async function useIsolatedIdentity(page: Page, label: string): Promise<string> {
  const sub = `e2e-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;
  const { token, email } = mintDevIdentity(sub);
  await page.context().setExtraHTTPHeaders({ Authorization: `Bearer ${token}` });
  await page.addInitScript(
    ({ t, e }) => {
      try {
        sessionStorage.setItem('dev_identity', JSON.stringify({ token: t, email: e }));
      } catch {
        /* ignore */
      }
    },
    { t: token, e: email },
  );
  return sub;
}

/** Authorization header for out-of-browser reads as a given dev subject. */
export function authHeaders(sub: string): Record<string, string> {
  return { Authorization: `Bearer ${mintDevIdentity(sub).token}` };
}

/** Legacy localStorage keys — a write-through cache, NOT the source of truth. */
const PIPELINE_INDEX_KEY = 'ws_pipelines_v1_index';
const PIPELINE_KEY_PREFIX = 'ws_pipelines_v1:';

/**
 * A name no other run will collide with.
 *
 * This is the isolation primitive now that the list is server-backed: a spec
 * cannot own the list, but it can own a name. Pair with `scopeListTo()` when a
 * spec needs to count cards.
 */
export function uniquePipelineName(prefix: string): string {
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix} ${stamp}-${rand}`;
}

/**
 * Drop the local write-through cache so the page reloads definitions from
 * platform-api.
 *
 * This does NOT empty the list — the server still has every pipeline anyone
 * ever created. It only guarantees the browser is not showing a stale local
 * copy. Do not follow this with an empty-list assertion.
 */
export async function clearPipelineCache(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(
    ({ idxKey, prefix }) => {
      try {
        const remove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (!k) continue;
          if (k === idxKey || k.startsWith(prefix)) remove.push(k);
        }
        remove.forEach((k) => localStorage.removeItem(k));
      } catch {
        /* ignore — incognito or quota errors */
      }
    },
    { idxKey: PIPELINE_INDEX_KEY, prefix: PIPELINE_KEY_PREFIX },
  );
}

/** Swallow the WS/fetch pageerrors the dev stack produces during navigation. */
export function tolerateBackendErrors(page: Page, tag = 'pipelines'): void {
  page.on('pageerror', (err) => {
    if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
    // eslint-disable-next-line no-console
    console.warn(`[e2e/${tag}] pageerror:`, err.message);
  });
}

// ---------------------------------------------------------------------------
// Editor: dev bridge (window.__pipelineEditor, DEV-only, useDevEditorBridge.ts)
// ---------------------------------------------------------------------------

/** Per-page insert counter so each node gets its own lane on the canvas. */
const laneCursor = new WeakMap<Page, number>();

function nextLanePosition(page: Page): { x: number; y: number } {
  const i = laneCursor.get(page) ?? 0;
  laneCursor.set(page, i + 1);
  // Trigger sits near x=40; start well clear of it and step wide enough that
  // node bodies (≈220px) never touch. Wrap to a second row after 5 so nodes
  // stay inside the 1920px viewport React Flow renders into.
  return { x: 320 + (i % 5) * 300, y: 100 + Math.floor(i / 5) * 220 };
}

/**
 * Insert a node at a deterministic, non-overlapping position.
 *
 * Always prefer this over calling the bridge directly: the bridge's default
 * position randomises within a 40px band and makes node clicks flaky.
 */
export async function insertNode(
  page: Page,
  nodeType: string,
  position?: { x: number; y: number },
): Promise<string> {
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __pipelineEditor?: unknown }).__pipelineEditor),
  );
  const pos = position ?? nextLanePosition(page);
  return page.evaluate(
    ({ type, p }) => {
      const bridge = (
        window as unknown as {
          __pipelineEditor: { insertNode: (t: string, p?: { x: number; y: number }) => string };
        }
      ).__pipelineEditor;
      return bridge.insertNode(type, p);
    },
    { type: nodeType, p: pos },
  );
}

export async function connectNodes(
  page: Page,
  sourceId: string,
  targetId: string,
  opts?: { sourceHandle?: string; targetHandle?: string },
): Promise<string> {
  return page.evaluate(
    ({ s, t, o }) => {
      const bridge = (
        window as unknown as {
          __pipelineEditor: {
            connect: (
              s: string,
              t: string,
              o?: { sourceHandle?: string; targetHandle?: string },
            ) => string;
          };
        }
      ).__pipelineEditor;
      return bridge.connect(s, t, o);
    },
    { s: sourceId, t: targetId, o: opts },
  );
}

export async function findNodeIdByType(page: Page, nodeType: string): Promise<string | undefined> {
  return page.evaluate((type) => {
    const bridge = (
      window as unknown as {
        __pipelineEditor: { findNodeIdByType: (t: string) => string | undefined };
      }
    ).__pipelineEditor;
    return bridge.findNodeIdByType(type);
  }, nodeType);
}

export async function updateNodeData(
  page: Page,
  nodeId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(
    ({ id, p }) => {
      const bridge = (
        window as unknown as {
          __pipelineEditor: { updateNodeData: (id: string, patch: Record<string, unknown>) => void };
        }
      ).__pipelineEditor;
      bridge.updateNodeData(id, p);
    },
    { id: nodeId, p: patch },
  );
}

/** Read the working definition straight out of the editor. */
export async function getDefinition(page: Page): Promise<{
  id: string;
  name: string;
  version: number;
  status: string;
  nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>;
  edges: Array<{ id: string; source: string; target: string; sourceHandle?: string }>;
} | null> {
  return page.evaluate(() => {
    const bridge = (
      window as unknown as { __pipelineEditor?: { getDefinition: () => unknown } }
    ).__pipelineEditor;
    return (bridge?.getDefinition() ?? null) as never;
  });
}

// ---------------------------------------------------------------------------
// Editor: lifecycle
// ---------------------------------------------------------------------------

/**
 * Create a pipeline from the list page and land in the editor.
 *
 * Returns the generated name and the pipeline id parsed from the editor URL,
 * so callers can scope list assertions and do out-of-browser verification
 * reads without ever trusting localStorage.
 */
export async function createPipeline(
  page: Page,
  namePrefix: string,
): Promise<{ id: string; name: string }> {
  const name = uniquePipelineName(namePrefix);
  await page.goto('/pipelines');
  await expect(page.getByTestId('pipelines-page')).toBeVisible();
  await page.getByTestId('new-pipeline-btn').click();
  await page.getByTestId('new-pipeline-name').fill(name);
  await page.getByTestId('new-pipeline-confirm').click();
  await expect(page.getByTestId('pipeline-editor')).toBeVisible();
  await page.waitForURL(/\/pipelines\/[^/]+$/);
  laneCursor.set(page, 0);
  const id = /\/pipelines\/([^/?#]+)/.exec(page.url())?.[1] ?? '';
  expect(id, 'editor URL should carry the new pipeline id').toBeTruthy();
  return { id, name };
}

/**
 * Publish the pipeline currently open in the editor.
 *
 * One click, no confirm dialog (PipelineEditorPage.tsx:1546). The button reads
 * "Publish" while there are unpublished changes and settles to a disabled
 * "Published" afterwards; the version badge is the durable signal.
 */
export async function publishPipeline(page: Page): Promise<void> {
  const publishBtn = page.getByTestId('publish-button');
  await expect(publishBtn).toBeEnabled({ timeout: 10_000 });
  await publishBtn.click();
  await expect(page.getByTestId('version-badge')).toContainText(/Published/i, { timeout: 10_000 });
}

/** True when the editor considers the open pipeline publishable right now. */
export async function canPublish(page: Page): Promise<boolean> {
  return page.getByTestId('publish-button').isEnabled();
}

// ---------------------------------------------------------------------------
// List page
// ---------------------------------------------------------------------------

/**
 * Filter the pipelines list down to a single run's pipelines.
 *
 * The list is server-backed and shared, so this — not `localStorage.clear()` —
 * is how a spec gets a deterministic set of cards to count. Pass the unique
 * token returned by `uniquePipelineName()` / `createPipeline()`.
 */
export async function scopeListTo(page: Page, nameOrToken: string): Promise<void> {
  await expect(page.getByTestId('pipelines-page')).toBeVisible();
  await page.getByTestId('pipeline-search').fill(nameOrToken);
  // Debounce/render settle — the grid re-filters on the controlled input.
  await expect(async () => {
    const n = await pipelineCards(page).count();
    expect(n).toBeLessThan(50);
  }).toPass({ timeout: 5_000 });
}

/** All pipeline cards currently rendered in the grid. */
export function pipelineCards(page: Page) {
  return page.locator('[data-testid^="pipeline-card-"]');
}

// ---------------------------------------------------------------------------
// Node-data shapes (schemas/pipeline.schema.json is the contract)
// ---------------------------------------------------------------------------

/**
 * A webhook URL the pipeline executor can actually reach.
 *
 * Runs execute SERVER-SIDE in the platform-api pod now — there is no in-browser
 * MockExecutor any more. The pod has no internet egress in the dev stack, so
 * the `https://httpbin.org/post` these specs used to point at fails with
 * "webhook: fetch failed" every time. platform-api's own health endpoint is
 * reachable from inside the pod (it is the pod) and is a stable 200.
 *
 * NOTE: it answers GET only — POSTing to it returns 404 and fails the run
 * ("webhook: HTTP 404 Not Found"). The dev stack has no POST-accepting
 * endpoint the pod can reach, so webhook specs exercise GET. Point
 * E2E_WEBHOOK_URL at a real echo service to cover POST bodies.
 */
export const REACHABLE_WEBHOOK_URL =
  process.env.E2E_WEBHOOK_URL ?? 'http://localhost:3001/health';

/**
 * Valid `action` node data.
 *
 * ActionNodeData requires `{ type, actionType, config }` and the webhook's url
 * / method / headers / body live INSIDE `config` — the specs used to spread
 * them flat next to `actionType`, which made the executor fail with
 * "webhook: Cannot read properties of undefined (reading 'url')". Wrong shape,
 * not a product defect.
 */
export function webhookAction(
  overrides: { url?: string; method?: string; headers?: Record<string, string>; body?: string } = {},
): Record<string, unknown> {
  const { url, method, headers, body, ...rest } = overrides;
  return {
    type: 'action',
    actionType: 'webhook',
    config: {
      url: url ?? REACHABLE_WEBHOOK_URL,
      method: method ?? 'GET',
      ...(headers ? { headers } : {}),
      ...(body ? { body } : {}),
    },
    ...rest,
  };
}

/**
 * Valid `approval` node data. `approvers` is an array of
 * `{ type: 'user' | 'role', value: string }` — bare email strings do not
 * satisfy the Approver schema.
 */
export function approvalNode(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: 'approval',
    approvers: [{ type: 'user', value: 'e2e-tester' }],
    requiredCount: 1,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Out-of-browser verification (the gate that localStorage cannot fool)
// ---------------------------------------------------------------------------

/** Fetch a stored definition straight from platform-api. */
export async function fetchStoredDefinition(
  request: { get: (url: string) => Promise<{ status: () => number; json: () => Promise<unknown> }> },
  pipelineId: string,
) {
  const res = await request.get(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`);
  return { status: res.status(), body: res.status() === 200 ? await res.json() : null };
}

// ---------------------------------------------------------------------------
// Server-side seeding (the replacement for `window.__pipelineDemo.seed()`)
// ---------------------------------------------------------------------------
//
// `seedDemoData` writes to localStorage ONLY (seedDemoData.ts:29-34 imports
// the local `pipelineStorage` / `runHistory` helpers). The list page reads
// platform-api, so demo-seeded pipelines are invisible to it and any spec
// built on that seeder counts zero cards. Seed through the API instead —
// combined with `useIsolatedIdentity()` the spec knows the list holds exactly
// what it put there.

/** Minimal Playwright `APIRequestContext` surface these helpers need. */
export interface ApiRequest {
  get: (
    url: string,
    opts?: { headers?: Record<string, string> },
  ) => Promise<{ status: () => number; json: () => Promise<unknown>; text: () => Promise<string> }>;
  put: (
    url: string,
    opts: { headers?: Record<string, string>; data?: unknown },
  ) => Promise<{ status: () => number; ok: () => boolean; text: () => Promise<string> }>;
}

/**
 * Write a pipeline straight into platform-api as `sub`.
 *
 * The default body is a published, trigger-only pipeline — enough to show up
 * as a card on the list page. Pass `nodes`/`edges` for anything richer.
 */
export async function seedPipelineViaApi(
  request: ApiRequest,
  sub: string,
  name: string,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; name: string }> {
  const id = randomUuid();
  const now = new Date().toISOString();
  const def = {
    id,
    name,
    tags: [],
    icon: '🧪',
    version: 1,
    status: 'published',
    nodes: [
      {
        id: randomUuid(),
        type: 'trigger',
        position: { x: 40, y: 120 },
        data: { type: 'trigger', triggerType: 'manual' },
      },
    ],
    edges: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  const res = await request.put(`${PLATFORM_API}/api/pipelines/defs/${id}`, {
    headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
    data: def,
  });
  expect(res.ok(), `seed ${name} -> ${res.status()} ${await res.text()}`).toBe(true);
  return { id, name };
}

function randomUuid(): string {
  // Node 18+ has randomUUID on globalThis.crypto.
  return (globalThis.crypto as { randomUUID: () => string }).randomUUID();
}

/** Runs recorded server-side for a pipeline, newest first. */
export async function fetchRuns(
  request: ApiRequest,
  sub: string,
  pipelineId: string,
): Promise<Array<{ id: string; status: string; steps: Record<string, unknown> }>> {
  const res = await request.get(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs`, {
    headers: authHeaders(sub),
  });
  if (res.status() !== 200) return [];
  // The list route keys runs by `runId` while the single-run route uses `id`
  // (platform-api pipelineTriggers.ts). The app normalises the same way at its
  // own boundary (api/pipelineRuns.ts:41-46).
  const body = (await res.json()) as {
    runs?: Array<{ id?: string; runId?: string; status: string; steps: Record<string, unknown> }>;
  };
  return (body.runs ?? []).map((r) => ({
    ...r,
    id: (r.id ?? r.runId) as string,
  }));
}

/** Wait until platform-api has recorded at least `min` runs for a pipeline. */
export async function waitForRuns(
  request: ApiRequest,
  sub: string,
  pipelineId: string,
  min = 1,
  timeoutMs = 20_000,
): Promise<Array<{ id: string; status: string; steps: Record<string, unknown> }>> {
  const deadline = Date.now() + timeoutMs;
  let runs: Array<{ id: string; status: string; steps: Record<string, unknown> }> = [];
  while (Date.now() < deadline) {
    runs = await fetchRuns(request, sub, pipelineId);
    if (runs.length >= min) return runs;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`pipeline ${pipelineId} recorded ${runs.length} runs, expected >= ${min}`);
}

/**
 * Wait until platform-api reports a run in one of `statuses`.
 *
 * The server is the authority on a run's outcome — the canvas only mirrors it
 * — so this is the assertion to reach for when a spec needs to know what
 * actually happened rather than what the UI painted.
 */
export async function waitForRunStatus(
  request: ApiRequest,
  sub: string,
  pipelineId: string,
  runId: string,
  statuses: string[],
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    const res = await request.get(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs/${runId}`, {
      headers: authHeaders(sub),
    });
    if (res.status() === 200) {
      last = (await res.json()) as Record<string, unknown>;
      if (statuses.includes(String(last.status))) return last;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(
    `run ${runId} never reached ${statuses.join('|')} — last status ${String(last.status)}`,
  );
}
