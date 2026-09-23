import { test, expect } from '@playwright/test';
import { tolerateBackendErrors, useIsolatedIdentity } from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: /pipelines sub-routes mount
//
// A smoke test: each route paints its own page, not an error boundary.
//
// REPAIRED (2026-08-24), two things:
//
//  a) IT ASSERTED ALMOST NOTHING. Both mount tests read
//     `body.innerText().length > 0` — true of a blank error page, a crash
//     screen, or a 404, so neither test could fail for the reason it existed.
//     They now assert the page's own testid, which only that page renders.
//
//  b) The header claimed "NO backend — platform-api calls will fail". That is
//     no longer the environment: the Tilt stack runs platform-api and these
//     pages are server-backed. The spec takes its own server identity for the
//     read budget like the rest of the family.
// ----------------------------------------------------------------------------

test.describe('Pipelines sub-routes', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipelines-detail');
    await useIsolatedIdentity(page, testInfo.title);
  });

  test('/pipelines mounts the pipelines page', async ({ page }) => {
    await page.goto('/pipelines');
    await expect(page).toHaveURL(/\/pipelines$/);
    await expect(page.getByTestId('pipelines-page')).toBeVisible();
    await expect(page.getByTestId('pipelines-list-start-blank')).toBeVisible();
  });

  test('/pipelines/approvals mounts the pending-approvals page', async ({ page }) => {
    await page.goto('/pipelines/approvals');
    await expect(page).toHaveURL(/\/pipelines\/approvals$/);
    await expect(page.getByTestId('pending-approvals-page')).toBeVisible();
    // The count chip is the page's own control, and it renders whether or not
    // there is anything to approve.
    await expect(page.getByTestId('pending-count')).toBeVisible();
  });

  test('can navigate from pipelines to observability', async ({ page }) => {
    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();
    await page.getByRole('button', { name: /^Observability$/ }).click();
    await expect(page).toHaveURL(/\/observability$/);
    await expect(page.getByTestId('observability-dashboard')).toBeVisible();
  });
});
