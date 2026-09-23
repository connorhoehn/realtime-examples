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
//
// Carrying the same repair to the other seventeen specs turned up four more
// causes, each of which had broken several files at once. Each has its own
// section below; in short:
//
//  4. `data-state` IS NOT ON THE `[data-id]` ELEMENT. Roughly half the family
//     read it off React Flow's wrapper, where it is always `null`. See
//     "Canvas: node state" — use `readNodeState()` / `expectNodeState()`.
//
//  5. A NODE'S CENTRE IS NOT ALWAYS CLICKABLE. React Flow auto-fits, so a
//     sparse canvas renders at ~2x zoom and a node's right half slides under
//     the editor sidebar; a failed run also anchors an `error-overlay` beside
//     the node. Use `selectNode()`.
//
//  6. THE CANVAS IS LIVE-EVENTS-ONLY. Node states arrive over the WebSocket and
//     are NOT rehydrated on reload (verified: reloading a finished run repaints
//     every node `idle`). A run triggered before the app's pipeline `subscribe`
//     frame is registered loses its events irrecoverably. `runPipeline()` gates
//     on that; see "Realtime readiness".
//
//  7. THE SERVER IS THE AUTHORITY ON A RUN. The canvas mirrors it. Where a spec
//     needs to know what actually happened — a branch decision, a failure, an
//     approval, a duration — read `waitForRunStatus()` / `fetchRuns()`, which
//     no amount of stale UI can fool.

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
  watchPipelineSubscribe(page);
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
  await page.getByTestId('pipelines-list-start-blank').click();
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
// Canvas: node state
// ---------------------------------------------------------------------------
//
// WHERE `data-state` ACTUALLY LIVES. React Flow renders the positioned wrapper
// `.react-flow__node[data-id="<id>"]`; the state attribute is on the CARD
// INSIDE it — ui-components' BaseNode emits
// `data-state` / `data-node-state` / `data-pipeline-node="true"` on its own
// root div (dist/pipelines.js, the BaseNode render). So
//
//     page.locator(`[data-id="${id}"][data-state="completed"]`)   // never matches
//     document.querySelector(`[data-id="${id}"]`).getAttribute('data-state')  // null
//
// are both spec rot, not product defects: the compound selector asks for one
// element carrying both attributes and no such element exists. Roughly half
// this family was written that way and therefore either timed out or read
// `null` and compared it against a string. Always go through the helpers below.
//
// THE STATE VOCABULARY (types/pipeline.ts StepStatus, plus `idle` for a node
// with no step at all):
//   idle       — no step was ever recorded for this node. THIS is what an
//                untaken condition/approval branch shows; it is NOT `skipped`.
//   running / completed / failed / awaiting — the ordinary lifecycle.
//   skipped    — set deliberately when a run is CANCELLED: the steps that had
//                not started are marked skipped rather than left idle.
// `pending` never reaches the canvas. Specs that expected `skipped` for an
// untaken branch, or `pending` for a not-yet-started node, were wrong on both
// counts.

/** The React Flow wrapper for a node id (position + selection live here). */
export function nodeLocator(page: Page, nodeId: string) {
  return page.locator(`.react-flow__node[data-id="${nodeId}"]`);
}

/** The BaseNode card inside a node — this is what carries `data-state`. */
export function nodeCard(page: Page, nodeId: string) {
  return page.locator(`.react-flow__node[data-id="${nodeId}"] [data-pipeline-node="true"]`);
}

/** Read a node's current canvas state, or null if the node is not rendered. */
export async function readNodeState(page: Page, nodeId: string): Promise<string | null> {
  return page.evaluate((id) => {
    const wrapper = document.querySelector(`.react-flow__node[data-id="${id}"]`);
    const card = wrapper?.querySelector('[data-pipeline-node="true"]');
    return card?.getAttribute('data-state') ?? null;
  }, nodeId);
}

/** Wait until a node's card reports one of `states`. */
export async function expectNodeState(
  page: Page,
  nodeId: string,
  states: string[],
  timeoutMs = 30_000,
): Promise<void> {
  await expect(async () => {
    const actual = await readNodeState(page, nodeId);
    expect(states, `node ${nodeId} state`).toContain(actual);
  }).toPass({ timeout: timeoutMs });
}

/** Wait until every node in the map reports one of its allowed states. */
export async function expectNodeStates(
  page: Page,
  wanted: Record<string, string[]>,
  timeoutMs = 30_000,
): Promise<void> {
  await expect(async () => {
    const actual: Record<string, string | null> = {};
    for (const id of Object.keys(wanted)) actual[id] = await readNodeState(page, id);
    for (const [id, allowed] of Object.entries(wanted)) {
      expect(allowed, `node ${id} state (all: ${JSON.stringify(actual)})`).toContain(actual[id]);
    }
  }).toPass({ timeout: timeoutMs });
}

/**
 * Select a node on the canvas and open its config panel.
 *
 * WHY THIS IS NOT JUST `.click()`. React Flow auto-fits the view, so a canvas
 * with two or three nodes renders them at ~2x zoom — a 200px BaseNode becomes
 * 400px wide — and the rightmost node's CENTRE can land underneath the editor's
 * right sidebar (`right-sidebar`, ~350px). Playwright happily clicks the
 * geometric centre, the sidebar swallows it, nothing is selected, and the spec
 * fails on a missing `config-panel` as though the panel were broken. It is
 * pure layout, and it moves with the node count.
 *
 * So: find a point that is genuinely inside the node's own card
 * (`document.elementFromPoint` agrees), then click that.
 *
 * The editor also parks the sidebar on its Runs tab after a trigger
 * (PipelineEditorPage.tsx `setSidebarTab('runs')`), so this switches back to
 * Config when the tab row is showing.
 */
export async function selectNode(page: Page, nodeId: string): Promise<void> {
  const card = nodeCard(page, nodeId);
  await expect(card).toBeVisible({ timeout: 10_000 });
  // Near the top-left corner, NOT the centre. Two things sit over a node's
  // middle: the right sidebar (a zoomed-in node's right half slides under it)
  // and, after a failed run, the `error-overlay` drill-down the editor anchors
  // beside the failed node. Both silently eat a centre click.
  await card.click({ position: { x: 24, y: 16 } });
  const tab = page.getByTestId('sidebar-tab-config');
  if (await tab.count()) await tab.click();
  await expect(page.getByTestId('config-panel')).toBeVisible({ timeout: 5_000 });
}

// ---------------------------------------------------------------------------
// Running a pipeline
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Realtime readiness — the cold-start race that makes a first test flake
// ---------------------------------------------------------------------------
//
// Step transitions reach the canvas ONLY over the WebSocket. The canvas is
// live-events-only: reloading the editor on a finished run repaints every node
// `idle` (verified), so a missed event is not recoverable — the spec just sits
// there watching an idle node until it times out.
//
// Two gates have to be open before a run is triggered:
//   1. the socket is connected (AppLayout swaps the testid to
//      `connected-indicator` at that point, AppLayout.tsx:270), and
//   2. the app has SENT its `{service:'pipeline', action:'subscribe'}` frame
//      for the run channel (WebSocketEventAdapter.ts:106) AND the gateway has
//      registered it.
//
// (1) does not imply (2): the subscribe is fired from a React effect that runs
// after the connection state flips, so there is a window in which the page
// looks connected and is not yet listening. On a cold start — first navigation
// of a session, Vite still compiling — that window is wide enough to swallow a
// whole run's events. That is what made the first test of a whole-family run
// fail intermittently while passing alone.
//
// `useIsolatedIdentity()` installs the frame watcher below before any
// navigation; `waitForRealtime()` waits for both gates.

/** Pages whose outbound pipeline `subscribe` frame has been seen. */
const pipelineSubscribed = new WeakMap<Page, { sent: boolean }>();

function watchPipelineSubscribe(page: Page): void {
  if (pipelineSubscribed.has(page)) return;
  const flag = { sent: false };
  pipelineSubscribed.set(page, flag);
  page.on('websocket', (ws) => {
    ws.on('framesent', (f) => {
      const payload = typeof f.payload === 'string' ? f.payload : f.payload.toString('utf8');
      if (payload.includes('"service":"pipeline"') && payload.includes('"action":"subscribe"')) {
        flag.sent = true;
      }
    });
  });
}

/**
 * Wait until the app's realtime socket is up.
 *
 * ALWAYS do this before clicking Run when the assertion is about the CANVAS.
 * Step transitions reach the canvas over the WebSocket; a run triggered before
 * the socket attaches executes fine server-side but its early
 * `pipeline.step.*` events land on nobody, so nodes sit at `idle` forever and
 * the spec fails looking like a product bug. It is a cold-start race — the
 * first navigation in a session pays Vite's compile — and it is why the first
 * test of a freshly-edited file can fail once and then pass on every rerun.
 *
 * AppLayout swaps the testid to `connected-indicator` only when the connection
 * state is actually `connected` (AppLayout.tsx:270).
 */
export async function waitForRealtime(page: Page, timeoutMs = 30_000): Promise<void> {
  await expect(page.getByTestId('connected-indicator')).toBeVisible({ timeout: timeoutMs });
  const flag = pipelineSubscribed.get(page);
  if (!flag) return; // spec did not go through useIsolatedIdentity
  await expect(async () => {
    expect(flag.sent, 'the app has not sent its pipeline subscribe frame yet').toBe(true);
  }).toPass({ timeout: timeoutMs });
  // The frame is on the wire; give the gateway a beat to register the channel
  // before anything starts emitting into it.
  await page.waitForTimeout(250);
}

/**
 * Click Run and return the run id platform-api recorded.
 *
 * The run button doubles as the stop control while a run is in flight
 * ("Run" -> "Stop" -> "Re-run"); there is no separate Cancel button. The
 * authoritative outcome is the server's, so callers should follow up with
 * `waitForRunStatus` rather than trusting the canvas alone.
 */
export async function runPipeline(
  page: Page,
  request: ApiRequest,
  sub: string,
  pipelineId: string,
  opts: { previousRuns?: number } = {},
): Promise<string> {
  const before = opts.previousRuns ?? (await fetchRuns(request, sub, pipelineId)).length;
  await waitForRealtime(page);
  await page.getByTestId('run-button').click();
  const runs = await waitForRuns(request, sub, pipelineId, before + 1);
  return runs[0].id;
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
  await page.getByTestId('pipelines-list-search').fill(nameOrToken);
  // Render settle — the list re-filters on the controlled input.
  await expect(async () => {
    const n = await pipelineCards(page).count();
    expect(n).toBeLessThan(50);
  }).toPass({ timeout: 5_000 });
}

/** All pipeline rows currently rendered in the grouped list (`GroupedList` rows). */
export function pipelineCards(page: Page) {
  return page.locator('[data-testid^="pipelines-list-groups-row-"]');
}

/** One pipeline's row in the grouped list. */
export function pipelineRow(page: Page, id: string) {
  return page.getByTestId(`pipelines-list-groups-row-${id}`);
}

/**
 * Open a row's "⋯" menu and click one of its items by label. The trigger is
 * revealed on hover; the menu is the library's `DropdownMenu`.
 */
export async function clickRowMenuItem(page: Page, id: string, label: string | RegExp): Promise<void> {
  const row = pipelineRow(page, id);
  await row.hover();
  await row.locator('[data-grouped-list-menu] button[aria-haspopup="menu"]').click();
  await page.getByRole('menuitem', { name: label }).click();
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
 *
 * THE DEFAULT WAS WRONG FOR A LOCAL RUN (2026-09-08). It named
 * `http://localhost:3001/health` — platform-api's IN-POD port and a route that
 * does not exist. Run locally (which is what `playwright.config.ts` targets by
 * default: baseURL localhost:15174), platform-api listens on 13001 and its
 * health route is `/api/health`, so EVERY webhook action node failed with
 * "webhook: HTTP 404" and every spec asserting `['completed']` on an action
 * node failed with it. `PLATFORM_API_PORT` covers the in-pod case (set it to
 * 3001), `E2E_WEBHOOK_URL` still overrides outright.
 */
export const REACHABLE_WEBHOOK_URL =
  process.env.E2E_WEBHOOK_URL
  ?? `http://localhost:${process.env.PLATFORM_API_PORT ?? '13001'}/api/health`;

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

/**
 * Fetch a stored definition straight from platform-api.
 *
 * PASS `sub` WHENEVER THE SPEC USES `useIsolatedIdentity()`. Definitions are
 * stored per user, so an unauthenticated read resolves to the fallback
 * `dev-user` and returns 404 for a pipeline the spec's own identity owns —
 * which looks exactly like "the save never landed".
 */
export async function fetchStoredDefinition(
  request: {
    get: (
      url: string,
      opts?: { headers?: Record<string, string> },
    ) => Promise<{ status: () => number; json: () => Promise<unknown> }>;
  },
  pipelineId: string,
  sub?: string,
) {
  const res = await getWithRetry(() =>
    request.get(
      `${PLATFORM_API}/api/pipelines/defs/${pipelineId}`,
      sub ? { headers: authHeaders(sub) } : undefined,
    ),
  );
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

/**
 * GET with a couple of retries on TRANSPORT failures only.
 *
 * The dev stack recycles keep-alive connections (and Tilt restarts
 * platform-api on edit), so an out-of-browser read occasionally rejects with
 * `apiRequestContext.get: socket hang up` before any HTTP status exists. That
 * is the harness losing a socket, not the product answering wrongly — twice in
 * one whole-family run, in two unrelated specs. Retrying the transport keeps
 * the family's verdict about the PRODUCT.
 *
 * Only a thrown error is retried. A real HTTP response — 404, 429, 500 — is
 * returned untouched, so nothing the server actually says is ever hidden.
 */
async function getWithRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  delayMs = 400,
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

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
  const res = await getWithRetry(() =>
    request.get(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs`, {
      headers: authHeaders(sub),
    }),
  );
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
    try {
      runs = await fetchRuns(request, sub, pipelineId);
      if (runs.length >= min) return runs;
    } catch {
      /* transport blip — keep polling until the deadline */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`pipeline ${pipelineId} recorded ${runs.length} runs, expected >= ${min}`);
}

/**
 * Wait until the SERVER agrees a run is parked at a given approval node.
 *
 * Do this before POSTing a decision. The canvas paints `awaiting` from the
 * step event, which can arrive fractionally before platform-api has registered
 * the pending approval — and `POST /api/pipelines/:runId/approvals` answers
 * 204 whether or not it recognised the run, so a decision sent a beat too
 * early is silently dropped and the run then never completes. Gating on the
 * server's own view removes the race.
 */
export async function waitForApprovalPending(
  request: ApiRequest,
  sub: string,
  pipelineId: string,
  runId: string,
  stepId: string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let seen: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await request.get(
        `${PLATFORM_API}/api/pipelines/${pipelineId}/runs/${runId}`,
        { headers: authHeaders(sub) },
      );
      if (res.status() === 200) {
        const run = (await res.json()) as {
          status?: string;
          steps?: Record<string, { status?: string }>;
        };
        seen = { run: run.status, step: run.steps?.[stepId]?.status };
        if (run.steps?.[stepId]?.status === 'awaiting') return;
      }
    } catch {
      /* transport blip — keep polling */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(
    `run ${runId} never reported step ${stepId} as awaiting — last saw ${JSON.stringify(seen)}`,
  );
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
    try {
      const res = await request.get(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs/${runId}`, {
        headers: authHeaders(sub),
      });
      if (res.status() === 200) {
        last = (await res.json()) as Record<string, unknown>;
        if (statuses.includes(String(last.status))) return last;
      }
    } catch {
      /* transport blip — keep polling until the deadline */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(
    `run ${runId} never reached ${statuses.join('|')} — last status ${String(last.status)}`,
  );
}
