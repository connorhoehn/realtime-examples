// ----------------------------------------------------------------------------
// E2E: /recordings list failure is retryable, not terminal.
//
// AUDIT REGRESSION (2026-08): a failed recordings-list fetch rendered a bare
// "Failed to fetch" with no retry affordance — the page never self-healed
// short of a full reload. The rooms page already had an alert + Retry
// pattern; recordings now mirrors it.
//
// Hermetic: the list endpoint is route-mocked (500 first, then healthy), so
// this needs no LVS/call seeding and bites purely on the FE contract:
//   fail → role=alert banner + Retry button → click → healthy list state.
// ----------------------------------------------------------------------------

import { test, expect } from '@playwright/test';
import { tolerateBackendErrors, useIsolatedIdentity } from './helpers/pipelines';

test.describe('Recordings list retry', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'recordings');
    await useIsolatedIdentity(page, testInfo.title.slice(0, 24));
  });

  test('failed list fetch renders a Retry banner and retrying recovers', async ({ page }) => {
    let failNext = true;
    await page.route('**/api/recordings*', async (route) => {
      if (failNext) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], cursor: null }) });
    });

    await page.goto('/recordings');

    // Failure state: a real alert with a retry affordance — not a terminal
    // bare error string.
    const banner = page.getByTestId('recordings-list-error');
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText(/couldn't load recordings/i);
    const retry = page.getByTestId('recordings-list-retry');
    await expect(retry).toBeVisible();

    // Heal the backend and click Retry — the page must recover in place.
    failNext = false;
    await retry.click();
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText(/no recordings yet/i)).toBeVisible();
  });
});
