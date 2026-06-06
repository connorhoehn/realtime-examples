// e2e/tests/pipelines/scatter-schema-picker.spec.ts
//
// Pins the schema-aware itemsPath picker (Opus #5 refinement that landed
// in ui-components/68ddf24 + platform-api/18f111f). Before this work,
// scatter required users to type `$.steps.<id>.extracted.regions` into
// a bare text field — wrong path = silent zero-fanout. The picker walks
// the upstream node's output schema and renders a clickable tree.
//
// Scenario:
//   1. Open the editor, drop an image:vision-analyze node and a scatter
//      node, connect vision → scatter.
//   2. Select the scatter node — its config panel renders.
//   3. The ScatterPathPicker fetches GET /api/pipeline/output-schemas,
//      walks the vision output schema, and surfaces clickable rows for
//      each JSONPath the vision step exposes.
//   4. Verify at least one array-of-items path (the natural scatter
//      source) appears with the array-highlight chip.
//   5. Click an array path; verify the itemsPath input updates to match.
//
// Setup dependencies:
//   - frontend at http://localhost:15174 (Vite dev or built)
//   - platform-api reachable at the proxied /api path (Tilt cluster
//     forwards /api → http://platform-api:13001 via vite.config.ts).
//     The picker degrades to a plain input when /api/pipeline/output-schemas
//     returns non-200; this spec asserts the LOADED state so the route
//     must be live.

import { expect, test } from '@playwright/test';

test.describe('pipelines/scatter-schema-picker', () => {
  test.setTimeout(60_000);

  test('schema picker renders clickable paths when upstream is vision-analyze', async ({ page }) => {
    await page.goto('/pipelines?as=hank');

    // Open or create a pipeline.
    const newButton = page.getByRole('button', { name: /new pipeline|new|create/i }).first();
    if (await newButton.count()) {
      await newButton.click();
    } else {
      await page.locator('a[href^="/pipelines/"]').first().click();
    }
    await page.waitForURL(/\/pipelines\/[^/]+/, { timeout: 15_000 });

    // Wait for the canvas (a <div class="react-flow"> or [data-testid="pipeline-canvas"]).
    const canvas = page.locator('.react-flow, [data-testid="pipeline-canvas"]').first();
    await canvas.waitFor({ state: 'visible', timeout: 15_000 });

    // Helper: drag a palette item into the canvas. The wsg palette uses
    // native HTML5 drag; Playwright's drag/drop handles the DataTransfer
    // dance via locator.dragTo with a position offset.
    async function dragNode(type: string, offsetX: number, offsetY: number) {
      const item = page.locator(`[data-node-type="${type}"]`).first();
      await expect(item).toBeVisible({ timeout: 5_000 });
      await item.dragTo(canvas, { targetPosition: { x: offsetX, y: offsetY } });
    }

    await dragNode('image:vision-analyze', 200, 200);
    await dragNode('scatter', 480, 200);

    // Connect the vision node's source handle to the scatter node's target.
    // React Flow handles are positioned absolutely on each node; find them
    // via the standard `[data-handlepos="right"]` / `[data-handlepos="left"]`
    // attributes RF emits.
    const visionNode = page.locator('.react-flow__node').filter({ hasText: /vision|image:vision-analyze/i }).first();
    const scatterNode = page.locator('.react-flow__node').filter({ hasText: /scatter/i }).first();
    const visionOut = visionNode.locator('[data-handlepos="right"]').first();
    const scatterIn = scatterNode.locator('[data-handlepos="left"]').first();
    await visionOut.dragTo(scatterIn);

    // Click the scatter node to open its config panel in the right sidebar.
    await scatterNode.click();

    // The ScatterPathPicker renders a list of clickable paths. The most
    // load-bearing assertion: AT LEAST ONE row carrying an array-of-items
    // path appears (the natural scatter target). Vision-analyze's default
    // schema (detection-regions preset) emits `$.regions[*]`.
    const pickerRoot = page.locator('[data-testid="scatter-path-picker"]').first();
    await expect(pickerRoot, 'ScatterPathPicker should mount').toBeVisible({ timeout: 10_000 });

    // At least one array-items row.
    const arrayRows = pickerRoot.locator('[data-array-items="true"]');
    await expect(arrayRows.first(), 'At least one clickable array-of-items path should appear').toBeVisible({
      timeout: 10_000,
    });
    const arrayCount = await arrayRows.count();
    expect(arrayCount, 'Schema walker should surface ≥1 array path for vision-analyze').toBeGreaterThan(0);

    // Click the first array path; itemsPath input updates.
    const arrayPathText = await arrayRows.first().locator('[data-path]').first().getAttribute('data-path');
    expect(arrayPathText, 'Array row should carry a data-path attr').toBeTruthy();
    await arrayRows.first().click();

    // The picker writes the selected path into the existing JsonPathInput
    // for itemsPath; assert the input value matches.
    const itemsPathInput = page.locator('input[data-testid="scatter-items-path"], input[placeholder*="itemsPath"]').first();
    await expect(itemsPathInput).toHaveValue(new RegExp(arrayPathText!.replace(/[.[\]*$]/g, '\\$&')));
  });

  test('schema picker falls back gracefully when no upstream is connected', async ({ page }) => {
    await page.goto('/pipelines?as=hank');
    const newButton = page.getByRole('button', { name: /new pipeline|new|create/i }).first();
    if (await newButton.count()) {
      await newButton.click();
    } else {
      await page.locator('a[href^="/pipelines/"]').first().click();
    }
    await page.waitForURL(/\/pipelines\/[^/]+/, { timeout: 15_000 });

    const canvas = page.locator('.react-flow, [data-testid="pipeline-canvas"]').first();
    await canvas.waitFor({ state: 'visible', timeout: 15_000 });

    // Drop scatter with no upstream.
    const scatterItem = page.locator('[data-node-type="scatter"]').first();
    await scatterItem.dragTo(canvas, { targetPosition: { x: 240, y: 240 } });
    await page.locator('.react-flow__node').filter({ hasText: /scatter/i }).first().click();

    // The picker should fall back to a plain JsonPathInput when no schema
    // is available. The fallback surfaces the input field but NOT the
    // clickable rows.
    const fallback = page.locator('input[placeholder*="itemsPath"], [data-testid="scatter-items-path"]').first();
    await expect(fallback).toBeVisible({ timeout: 10_000 });
    const rows = page.locator('[data-array-items]');
    expect(await rows.count()).toBe(0);
  });
});
