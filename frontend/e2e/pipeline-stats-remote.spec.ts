// frontend/e2e/pipeline-stats-remote.spec.ts
//
// GATE: /pipelines/:id/stats must read from platform-api, not localStorage.
//
// Exactly the bug that PipelineRunsPage had, in the sibling route: the stats
// page resolved BOTH the definition and the run history locally, so a fresh
// browser with the data sitting on the server was told "Pipeline not found".
// It only ever looked healthy because the editor writes terminal runs into
// localStorage while it is open — the page was reading back its own cache.
//
// The load-bearing detail is the same: the browser's localStorage is COLD at
// first paint. A spec that lets the app warm its own cache first (create in
// the editor, run, then navigate) proves nothing, because that is the exact
// path that masked the bug.
//
// Companion to pipeline-runs-remote.spec.ts; deliberately mirrors its shape.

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

async function assertColdCacheAtBoot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __lsAtBoot?: number }).__lsAtBoot = window.localStorage.length;
  });
}

async function expectBootedCold(page: Page): Promise<void> {
  const atBoot = await page.evaluate(
    () => (window as unknown as { __lsAtBoot?: number }).__lsAtBoot ?? -1,
  );
  expect(atBoot, 'localStorage must be EMPTY at first paint — that is the whole point').toBe(0);
}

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
  const body = (await res.json()) as { runId?: string; newRunId?: string };
  const runId = body.runId ?? body.newRunId ?? '';
  expect(runId, 'trigger response should carry a runId').toBeTruthy();
  return runId;
}

test.describe('pipeline stats page reads the server, not localStorage', () => {
  test('renders stats for a server-recorded run with an empty localStorage', async ({
    page,
    request,
  }) => {
    tolerateBackendErrors(page, 'stats-remote');
    const sub = await useIsolatedIdentity(page, 'stats-remote-render');
    const { id, name } = await seedPipelineViaApi(
      request,
      sub,
      uniquePipelineName('Stats Remote'),
    );

    // Seed server-side only — the browser never sees the editor, so it has no
    // opportunity to populate its own cache.
    const runId = await triggerRunViaApi(request, sub, id);
    const runs = await waitForRuns(request, sub, id, 1);
    expect(runs.map((r) => r.id)).toContain(runId);

    await assertColdCacheAtBoot(page);
    await page.goto(`/pipelines/${id}/stats`);

    // Assert something only THIS ROUTE can render. The pipeline's name is a
    // trap: the sidebar is server-backed and shows it even while the route
    // renders "not found" — that disagreement-in-one-paint is the bug itself,
    // so a name assertion passes with the page still broken.
    await expect(page.getByTestId('stats-kpis')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/pipeline not found/i)).toHaveCount(0);
    expect(name).toBeTruthy();

    await expectBootedCold(page);
  });

  test('"Pipeline not found" means the server said 404', async ({ page }) => {
    tolerateBackendErrors(page, 'stats-remote-404');
    await useIsolatedIdentity(page, 'stats-remote-404');

    await assertColdCacheAtBoot(page);
    await page.goto('/pipelines/definitely-not-a-real-pipeline-id/stats');

    await expect(page.getByText(/pipeline not found/i)).toBeVisible({ timeout: 15_000 });
    await expectBootedCold(page);
  });
});
