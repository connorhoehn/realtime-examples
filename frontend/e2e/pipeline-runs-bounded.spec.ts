// ----------------------------------------------------------------------------
// E2E: /pipelines/runs fan-out is BOUNDED and 429s degrade instead of cascade.
//
// AUDIT REGRESSION (2026-08): AllRunsPage fired one parallel run-history GET
// per pipeline (~95 at once), blew the 200-GET/min read budget, and the
// exhausted budget then broke /pipelines itself with an unhandled
// `loadPipelineRemote failed (429)` PAGEERROR.
//
// Pinned here:
//   1. With many pipelines in the local index, /pipelines/runs issues at most
//      RUN_FETCH_PIPELINE_LIMIT (25) run-history requests, in batches.
//   2. When the API answers 429, fetching STOPS after the current batch
//      (shared rate-limit gate), the page renders a degraded notice, and no
//      unhandled pageerror escapes.
//   3. /pipelines renders a handled, retryable failure state on 429 instead
//      of a PAGEERROR.
//
// Fully hermetic: the pipeline index is seeded straight into localStorage and
// the runs/defs endpoints are route-mocked, so no server state or budget is
// consumed and counts are exact.
// ----------------------------------------------------------------------------

import { test, expect, type Page } from '@playwright/test';
import {
  clearPipelineCache,
  tolerateBackendErrors,
  useIsolatedIdentity,
} from './helpers/pipelines';

const SEEDED_PIPELINES = 60;
const RUN_FETCH_PIPELINE_LIMIT = 25; // must match AllRunsPage.tsx

/** Seed N pipelines into the localStorage index AllRunsPage lists from. */
async function seedLocalPipelineIndex(page: Page, count: number): Promise<void> {
  await page.evaluate((n) => {
    const entries = Array.from({ length: n }, (_, i) => ({
      id: `seed-${String(i).padStart(3, '0')}`,
      name: `Seeded ${i}`,
      status: 'published',
      updatedAt: new Date(Date.now() - i * 60_000).toISOString(),
    }));
    localStorage.setItem('ws_pipelines_v1_index', JSON.stringify(entries));
  }, count);
}

function collectPageErrors(page: Page): Error[] {
  const errors: Error[] = [];
  page.on('pageerror', (err) => errors.push(err));
  return errors;
}

test.describe('Bounded runs fan-out + 429 degradation', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page);
    await useIsolatedIdentity(page, testInfo.title.slice(0, 24));
    await clearPipelineCache(page);
  });

  test('runs page issues a bounded number of run-history requests', async ({ page }) => {
    const pageErrors = collectPageErrors(page);
    const runRequests = new Set<string>();
    await page.route('**/api/pipelines/*/runs*', async (route) => {
      const m = /\/api\/pipelines\/([^/]+)\/runs/.exec(route.request().url());
      if (m) runRequests.add(m[1]);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ runs: [] }) });
    });

    await page.goto('/pipelines'); // same-origin page so localStorage is writable
    await seedLocalPipelineIndex(page, SEEDED_PIPELINES);
    await page.goto('/pipelines/runs');
    await expect(page.getByTestId('all-runs-page')).toBeVisible();

    // Give the loader time to (wrongly) fan out further before counting.
    await page.waitForTimeout(1500);

    expect(runRequests.size).toBeGreaterThan(0); // the page did load run history
    expect(runRequests.size).toBeLessThanOrEqual(RUN_FETCH_PIPELINE_LIMIT); // ← the bound
    // The audited failure signature — unhandled fetch/429 rejections. (Scoped
    // so an unrelated first-compile hiccup can't flake this bound assertion.)
    expect(
      pageErrors.filter((e) => /429|Failed to list runs|loadPipelineRemote|rate.?limit/i.test(e.message)),
    ).toHaveLength(0);
  });

  test('429s stop the fan-out after one batch and render a degraded notice', async ({ page }) => {
    const pageErrors = collectPageErrors(page);
    let runRequestCount = 0;
    await page.route('**/api/pipelines/*/runs*', async (route) => {
      runRequestCount += 1;
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'retry-after': '60' },
        body: JSON.stringify({ error: 'rate_limited' }),
      });
    });

    await page.goto('/pipelines');
    await seedLocalPipelineIndex(page, SEEDED_PIPELINES);
    await page.goto('/pipelines/runs');
    await expect(page.getByTestId('all-runs-page')).toBeVisible();

    // The first 429 opens the shared cool-down; the loader must stop after
    // the in-flight batch (5) instead of marching through all 25/60.
    await expect(page.getByTestId('runs-degraded-notice')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(1000);
    expect(runRequestCount).toBeLessThanOrEqual(10);
    expect(
      pageErrors.filter((e) => /429|Failed to list runs|loadPipelineRemote|rate.?limit/i.test(e.message)),
    ).toHaveLength(0); // the audited failure was a PAGEERROR
  });

  test('/pipelines renders a handled, retryable failure state on 429', async ({ page }) => {
    const pageErrors = collectPageErrors(page);
    await page.route('**/api/pipelines/defs/', async (route) => {
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'retry-after': '60' },
        body: JSON.stringify({ error: 'rate_limited' }),
      });
    });

    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    // The audited behavior: unhandled `loadPipelineRemote failed (429)`
    // PAGEERROR. Now: a rendered banner with a Retry affordance.
    await expect(page.getByTestId('pipelines-load-error')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('pipelines-load-retry')).toBeVisible();
    expect(
      pageErrors.filter((e) => /loadPipelineRemote|listPipelinesRemote|429/.test(e.message)),
    ).toHaveLength(0);

    // Recovery: lift the 429 and reload (the cool-down window is per page
    // load) — the banner clears and the page loads normally.
    await page.unroute('**/api/pipelines/defs/');
    await page.reload();
    await expect(page.getByTestId('pipelines-page')).toBeVisible();
    await expect(page.getByTestId('pipelines-load-error')).toHaveCount(0);
  });
});
