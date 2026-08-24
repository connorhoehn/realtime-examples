// ----------------------------------------------------------------------------
// E2E: palette preview types must never crash the editor.
//
// AUDIT REGRESSION (2026-08): the ui-components palette ships node types this
// host has no executor (or defaultNodeData factory) for — knowledge-base,
// graph-query, memory, guardrail, policy. Inserting any of them created a
// node with `data: undefined`, `checkNodeConfigs` threw
// `TypeError: Cannot read properties of undefined (reading 'type')`, and the
// ErrorBoundary replaced the ENTIRE editor. Reproduced 6/6.
//
// The fix is two-layered and this spec pins both:
//   1. The host now declares `executableNodeTypes`, so the palette renders a
//      "preview" badge on every type it cannot run.
//   2. `addNode` refuses types without a data factory, and `validatePipeline`
//      treats a malformed node as a MALFORMED_NODE error instead of crashing.
//
// The insertion attempt uses synthetic in-page DragEvents against the REAL
// palette item and canvas drop handler (the same `application/reactflow`
// hand-off the audit exercised) — not the dev bridge — so a regression in the
// drop path itself also fails here. A control case proves the simulation
// actually inserts (llm), so the survival assertions are not vacuous.
// ----------------------------------------------------------------------------

import { test, expect, type Page } from '@playwright/test';
import {
  clearPipelineCache,
  createPipeline,
  tolerateBackendErrors,
  useIsolatedIdentity,
} from './helpers/pipelines';

const PREVIEW_TYPES = ['knowledge-base', 'graph-query', 'memory', 'guardrail', 'policy'] as const;

/** Drag a palette item onto the canvas center using in-page DragEvents. */
async function dragPaletteItemToCanvas(page: Page, nodeType: string): Promise<void> {
  await page.evaluate((t) => {
    const item = document.querySelector(`[data-testid="palette-item-${t}"]`);
    const canvas = document.querySelector('.react-flow');
    if (!item || !canvas) throw new Error(`palette item or canvas missing for ${t}`);
    const dt = new DataTransfer();
    const rect = canvas.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    item.dispatchEvent(
      new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
    canvas.dispatchEvent(
      new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }),
    );
    canvas.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }),
    );
    item.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  }, nodeType);
}

test.describe('Palette preview types', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page);
    await useIsolatedIdentity(page, testInfo.title.slice(0, 24));
    await clearPipelineCache(page);
  });

  test('control: the drag simulation really inserts an executable type', async ({ page }) => {
    await createPipeline(page, 'E2E Palette Control');
    await expect(page.locator('.react-flow__node')).toHaveCount(1); // trigger
    await dragPaletteItemToCanvas(page, 'llm');
    // If this fails, the simulation is broken and the preview-type
    // assertions below prove nothing — fix this first.
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
  });

  for (const nodeType of PREVIEW_TYPES) {
    test(`'${nodeType}' is marked preview and inserting it cannot kill the editor`, async ({ page }) => {
      const pageErrors: Error[] = [];
      page.on('pageerror', (err) => pageErrors.push(err));

      await createPipeline(page, `E2E Preview ${nodeType}`);
      await expect(page.locator('.react-flow__node')).toHaveCount(1); // trigger only

      // Layer 1 — the palette tells the truth: no executor here ⇒ preview badge.
      await expect(page.getByTestId(`palette-item-${nodeType}`)).toBeVisible();
      await expect(page.getByTestId(`palette-preview-${nodeType}`)).toBeVisible();

      // Layer 2 — attempting the insert anyway must be a no-op, not a crash.
      await dragPaletteItemToCanvas(page, nodeType);

      // The editor SURVIVES: its testid is still mounted…
      await expect(page.getByTestId('pipeline-editor')).toBeVisible();
      // …the ErrorBoundary fallback never rendered…
      await expect(page.getByText('Something went wrong')).toHaveCount(0);
      // …no node with undefined data was created…
      await expect(page.locator('.react-flow__node')).toHaveCount(1);
      // …and nothing escaped as an uncaught page error.
      expect(
        pageErrors.filter((e) => /Cannot read properties of undefined/.test(e.message)),
      ).toHaveLength(0);
    });
  }
});
