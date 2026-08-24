// frontend/e2e/pipeline-runs-remote.spec.ts
//
// GATE: /pipelines/:id/runs must read from platform-api, not localStorage.
//
// The bug this locks down: PipelineRunsPage resolved BOTH the definition and
// the run history from localStorage, so a fresh browser — same user, same
// server data — rendered "Pipeline not found" with zero run cards while the
// sidebar (server-backed) happily listed the pipeline. It only looked healthy
// because PipelineRunsContext writes terminal runs into localStorage while the
// editor is open, i.e. the app was reading back its own cache.
//
// The load-bearing detail in every test below is that the browser context's
// localStorage is COLD at first paint. A spec that lets the app warm its own
// cache first (create in the editor → run → navigate) proves nothing, because
// that is exactly the path that masked the bug. `assertColdCacheAtBoot()`
// captures `localStorage.length` at document-start and fails the test if the
// page had anything to fall back on.
//
// Each test mints its own dev subject (`useIsolatedIdentity`) — pipeline reads
// are rate-limited at 200 GET/min keyed on the subject, and sharing one causes
// 429s that look like product failures.

import { test, expect, type Page } from '@playwright/test';
import {
  PLATFORM_API,
  authHeaders,
  seedPipelineViaApi,
  tolerateBackendErrors,
  uniquePipelineName,
  useIsolatedIdentity,
  waitForRuns,
  type ApiRequest,
} from './helpers/pipelines';

/**
 * Record how much localStorage the page had available before any app code
 * ran. Must be installed BEFORE the first `page.goto`.
 */
async function assertColdCacheAtBoot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __lsAtBoot?: number };
    if (w.__lsAtBoot === undefined) {
      try {
        w.__lsAtBoot = localStorage.length;
      } catch {
        w.__lsAtBoot = 0;
      }
    }
  });
}

/** Fail loudly if the browser had a warm cache to read from. */
async function expectBootedCold(page: Page): Promise<void> {
  const atBoot = await page.evaluate(
    () => (window as unknown as { __lsAtBoot?: number }).__lsAtBoot ?? -1,
  );
  expect(atBoot, 'localStorage must be EMPTY at first paint — that is the whole point').toBe(0);
}

/**
 * Kick off a run server-side.
 *
 * Mirrors `useTriggerRun` (POST /api/pipelines/:id/runs, 202 + `{ runId }`).
 * Deliberately inlined rather than added to helpers/pipelines.ts so this spec
 * does not collide with concurrent edits to the shared helper.
 */
async function triggerRunViaApi(
  request: ApiRequest & {
    post: (
      url: string,
      opts: { headers?: Record<string, string>; data?: unknown },
    ) => Promise<{ status: () => number; ok: () => boolean; json: () => Promise<unknown>; text: () => Promise<string> }>;
  },
  sub: string,
  pipelineId: string,
): Promise<string> {
  const res = await request.post(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs`, {
    headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
    data: {},
  });
  expect(res.ok(), `trigger -> ${res.status()} ${await res.text()}`).toBe(true);
  const body = (await res.json()) as { runId: string };
  expect(body.runId).toBeTruthy();
  return body.runId;
}

test.describe('pipeline runs page reads the server, not localStorage', () => {
  test('renders a server-recorded run in a browser with an empty localStorage', async ({
    page,
    request,
  }) => {
    tolerateBackendErrors(page, 'runs-remote');
    const sub = await useIsolatedIdentity(page, 'runs-remote-render');
    const { id, name } = await seedPipelineViaApi(
      request,
      sub,
      uniquePipelineName('Runs Remote'),
    );

    // Seed a real run through the API — nothing touches the browser yet, so
    // the app has no chance to populate its own cache.
    const runId = await triggerRunViaApi(request, sub, id);
    const runs = await waitForRuns(request, sub, id, 1);
    expect(runs.map((r) => r.id)).toContain(runId);

    await assertColdCacheAtBoot(page);
    await page.goto(`/pipelines/${id}/runs`);

    // The page must resolve the DEFINITION from the API…
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();
    await expect(page.getByTestId('pipeline-runs-not-found')).toHaveCount(0);
    await expect(page.getByText(name, { exact: false }).first()).toBeVisible();

    // …and the RUN HISTORY from the API.
    await expect(page.getByTestId(`run-card-${runId}`)).toBeVisible();
    await expect(page.getByText(/1 run persisted/i)).toBeVisible();

    await expectBootedCold(page);
  });

  test('a pipeline with no runs shows the empty state, not "not found"', async ({
    page,
    request,
  }) => {
    tolerateBackendErrors(page, 'runs-remote');
    const sub = await useIsolatedIdentity(page, 'runs-remote-empty');
    const { id } = await seedPipelineViaApi(request, sub, uniquePipelineName('Runs Remote Empty'));

    await assertColdCacheAtBoot(page);
    await page.goto(`/pipelines/${id}/runs`);

    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();
    await expect(page.getByTestId('pipeline-runs-empty')).toBeVisible();
    await expect(page.getByTestId('pipeline-runs-not-found')).toHaveCount(0);

    await expectBootedCold(page);
  });

  test('"Pipeline not found" means the server said 404', async ({ page }) => {
    tolerateBackendErrors(page, 'runs-remote');
    await useIsolatedIdentity(page, 'runs-remote-404');

    await assertColdCacheAtBoot(page);
    await page.goto('/pipelines/00000000-0000-4000-8000-000000000000/runs');

    await expect(page.getByTestId('pipeline-runs-not-found')).toBeVisible();
    await expect(page.getByTestId('pipeline-runs-page')).toHaveCount(0);

    await expectBootedCold(page);
  });
});
