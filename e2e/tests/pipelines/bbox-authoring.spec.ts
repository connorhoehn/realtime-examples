// e2e/tests/pipelines/bbox-authoring.spec.ts
//
// Pins the BBoxAuthoringCanvas integration inside the vision ConfigPanel.
// Wave B (ui-components 2f3b30e) shipped the canvas; VisionConfig mounts
// it conditionally when the outputSchema matches the detection-regions
// shape (a `properties.regions` field).
//
// Risk this spec guards: a refactor of VisionConfig or
// BBoxAuthoringCanvas could silently drop the preset-gated visibility OR
// break the pointer-drag → seedRegions write-back. Vitest already covers
// the canvas's pure-React gestures (12 tests in
// vision/__tests__/BBoxAuthoringCanvas.test.tsx); what's missing is the
// host-side integration: schema-shape detection + nodeData persistence.
//
// Flow:
//   1. Boot the editor, drag an image:vision-analyze node.
//   2. Click the node → ConfigPanel opens.
//   3. Paste a detection-regions JSON schema into the output-schema
//      textarea → BBoxAuthoringCanvas becomes visible.
//   4. Perform one pointer-drag over the canvas overlay.
//   5. Assert `bbox-region-count` reports "1 region defined" — proves
//      the drag wrote back through onSeedRegionsChange into node data.

import { expect, test, type Page } from '@playwright/test';

const DETECTION_REGIONS_SCHEMA = `{
  "type": "object",
  "properties": {
    "regions": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "label": { "type": "string" },
          "x1": { "type": "number" }, "y1": { "type": "number" },
          "x2": { "type": "number" }, "y2": { "type": "number" }
        }
      }
    }
  },
  "required": ["regions"]
}`;

/** Walk the list page → New Pipeline → editor; resolve once the canvas mounts. */
async function bootEditor(page: Page): Promise<void> {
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
}

/** Drag a palette item into the canvas at the given offset. */
async function dragNode(page: Page, nodeType: string, offsetX: number, offsetY: number): Promise<void> {
  const canvas = page.locator('.react-flow, [data-testid="pipeline-canvas"]').first();
  const item = page.locator(`[data-node-type="${nodeType}"]`).first();
  await expect(item).toBeVisible({ timeout: 5_000 });
  await item.dragTo(canvas, { targetPosition: { x: offsetX, y: offsetY } });
}

test('BBoxAuthoringCanvas — preset-gated visibility + drag writes seedRegions', async ({ page }) => {
  await bootEditor(page);
  await dragNode(page, 'image:vision-analyze', 320, 220);

  const visionNode = page
    .locator('.react-flow__node')
    .filter({ hasText: /vision-analyze/i })
    .first();
  await expect(visionNode).toBeVisible({ timeout: 10_000 });
  await visionNode.click();

  const configPanel = page.getByTestId('config-panel');
  await expect(configPanel, 'ConfigPanel mounts on node select').toBeVisible({
    timeout: 10_000,
  });

  // Canvas should be HIDDEN by default (no preset selected yet).
  await expect(page.getByTestId('bbox-authoring-canvas'), 'canvas hidden when no preset selected').toHaveCount(0);

  // Paste detection-regions schema — gates the canvas visible.
  const schemaTextarea = page.locator('#vision-output-schema');
  await schemaTextarea.fill(DETECTION_REGIONS_SCHEMA);

  const canvas = page.getByTestId('bbox-authoring-canvas');
  await expect(canvas, 'detection-regions schema reveals the canvas').toBeVisible({
    timeout: 5_000,
  });

  // Drag a single bbox via pointer events on the overlay. The overlay
  // translates page coords → image coords (canvas is sized to fill its
  // container; we use overlay-relative offsets large enough to clear the
  // 4px clamp).
  const overlay = page.getByTestId('bbox-authoring-overlay');
  await expect(overlay).toBeVisible();
  const box = await overlay.boundingBox();
  expect(box, 'overlay must have measurable bounds').not.toBeNull();
  if (!box) return;

  const startX = box.x + 40;
  const startY = box.y + 40;
  const endX = box.x + 180;
  const endY = box.y + 140;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 8 });
  await page.mouse.up();

  // Drag must commit a region — count footer flips from absent to "1 region defined".
  const countFooter = page.getByTestId('bbox-region-count');
  await expect(countFooter, 'one region written back to nodeData.seedRegions').toBeVisible({
    timeout: 3_000,
  });
  await expect(countFooter).toHaveText(/1 region defined/);
});
