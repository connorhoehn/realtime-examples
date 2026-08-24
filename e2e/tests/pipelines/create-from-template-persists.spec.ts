// e2e/tests/pipelines/create-from-template-persists.spec.ts
//
// Regression gate for the "create-from-template silently doesn't persist" bug.
//
// What broke: PipelinesPage.handleSelectTemplate spawned a pipeline straight
// from `template.build()`, which ships `version: 1` as template metadata. The
// remote storage layer forwards `def.version` as the `expectedVersion`
// optimistic lock, and platform-api reports a not-yet-stored pipeline as
// version 0 — so every template spawn was rejected with
// `409 version_conflict`. The rejection was swallowed (`void savePipeline`),
// the page navigated to the editor anyway, and the editor read the optimistic
// localStorage cache and rendered "✓ Saved" for a pipeline the server had
// never accepted. `GET /api/pipelines/defs/<id>` returned 404 forever.
//
// This spec pins BOTH halves:
//   1. persistence  — spawn a template, then read the definition back from
//      platform-api over HTTP and assert it exists with the right node count.
//      The read deliberately bypasses the browser so localStorage cannot
//      make a failed save look successful.
//   2. honesty      — force the save to fail (routed 409) and assert the UI
//      surfaces an error toast and does NOT navigate into the editor.
//
// REQUIRES the Tilt stack: frontend at PLAYWRIGHT_BASE_URL (default
// http://localhost:15174) and platform-api at PLATFORM_API_URL (default
// http://localhost:13001). Nothing is mocked in test 1.

import { expect, test } from '@playwright/test';

const PLATFORM_API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';

// "Document Summary" — trigger → llm → action. Stable 3-node shape; if the
// template is ever re-shaped, assert against the count the modal advertises
// rather than loosening this test.
const TEMPLATE_ID = 'document-summary';
const EXPECTED_NODE_COUNT = 3;

const DEFS_PATH = '**/api/pipelines/defs/**';

test.describe('pipelines/create-from-template-persists', () => {
  test.setTimeout(45_000);

  test('a template spawn is readable back from platform-api', async ({ page, request }) => {
    await page.goto('/pipelines?as=hank');

    await page.getByTestId('templates-btn').click();
    await expect(page.getByTestId('templates-grid')).toBeVisible({ timeout: 10_000 });

    // The modal advertises the node count it is about to spawn; capture it so
    // the assertion below compares the served definition against what the user
    // was shown, not just a hard-coded number.
    const metaText = await page.getByTestId(`template-meta-${TEMPLATE_ID}`).innerText();
    const advertisedNodes = Number(/(\d+)\s+node/.exec(metaText)?.[1]);
    expect(advertisedNodes).toBe(EXPECTED_NODE_COUNT);

    await page.getByTestId(`template-use-${TEMPLATE_ID}`).click();

    // Navigation into the editor is the UI's claim of success…
    await page.waitForURL(/\/pipelines\/[0-9a-f-]{36}/, { timeout: 15_000 });
    const pipelineId = /\/pipelines\/([0-9a-f-]{36})/.exec(page.url())?.[1];
    expect(pipelineId, 'editor URL should carry the new pipeline id').toBeTruthy();

    // …and this is the independent check of it. Out-of-browser HTTP read, so
    // the localStorage write-through cache cannot mask a rejected save.
    const res = await request.get(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`);
    expect(
      res.status(),
      `GET /api/pipelines/defs/${pipelineId} — template spawn must be persisted server-side`,
    ).toBe(200);

    const def = (await res.json()) as { id: string; nodes: unknown[]; version: number };
    expect(def.id).toBe(pipelineId);
    expect(def.nodes).toHaveLength(advertisedNodes);
    // The server owns the version and bumps from 0 on first write.
    expect(def.version).toBe(1);
  });

  test('a rejected save surfaces an error and does not enter the editor', async ({ page }) => {
    await page.goto('/pipelines?as=hank');

    // Force the create to fail exactly the way the bug did.
    await page.route(DEFS_PATH, async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'version_conflict',
          detail: 'pipeline was modified by another writer; reload before saving',
          currentVersion: 0,
        }),
      });
    });

    await page.getByTestId('templates-btn').click();
    await expect(page.getByTestId('templates-grid')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId(`template-use-${TEMPLATE_ID}`).click();

    // ui-components toasts render with role="alert".
    await expect(page.getByRole('alert').filter({ hasText: /could not create/i })).toBeVisible({
      timeout: 10_000,
    });

    // Still on the list page — no editor showing "✓ Saved" for a pipeline that
    // was never stored.
    expect(page.url()).not.toMatch(/\/pipelines\/[0-9a-f-]{36}/);
  });
});
