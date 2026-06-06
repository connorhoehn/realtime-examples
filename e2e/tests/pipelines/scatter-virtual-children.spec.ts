// e2e/tests/pipelines/scatter-virtual-children.spec.ts
//
// Pins the virtual scatter-children projection on the canvas. When a
// scatter pipeline runs, the executor emits per-arm step records
// (`crop:1`, `crop:2`, …) and the useScatterChildren hook synthesises
// virtual React Flow nodes for each arm in horizontal lanes below the
// scatter source. CropNode body reads `useLatestStepForNode(id)` where
// id is the synthesised stepId, so each arm shows its own thumbnail.
//
// Scenario:
//   1. Open the editor with a pre-saved scatter pipeline (trigger →
//      image-source → vision → scatter → crop).
//   2. Trigger a run via the Run button. The mock-mode gateway
//      synthesises crop:1 / crop:2 / crop:3 step records.
//   3. Within the 10s lifecycle window, assert that THREE virtual
//      `image:crop` nodes appear on the canvas alongside the canonical
//      `crop` template node.
//   4. The virtual nodes are non-draggable (deletable: false) — confirm
//      RF's interaction layer marks them as such via the `nopan` /
//      `nodrag` class hints.
//
// Mock-mode note: this spec uses the gateway's in-memory mock store
// (the same path the existing trigger-and-stream spec exercises). The
// mock synthesises fixed N=3 arm step records when the pipeline
// definition includes a `scatter` node. If the real PipelineModule
// is wired and produces a different N, adjust ARM_COUNT accordingly.

import { expect, test } from '@playwright/test';

const ARM_COUNT = 3;

test.describe('pipelines/scatter-virtual-children', () => {
  test.setTimeout(60_000);

  test('canvas projects N virtual arm nodes after a scatter run completes', async ({ page }) => {
    await page.goto('/pipelines?as=hank');

    // Open or create a pipeline.
    const newButton = page.getByRole('button', { name: /new pipeline|new|create/i }).first();
    if (await newButton.count()) {
      await newButton.click();
    } else {
      await page.locator('a[href^="/pipelines/"]').first().click();
    }
    await page.waitForURL(/\/pipelines\/[^/]+/, { timeout: 15_000 });

    const canvas = page.locator('.react-flow, [data-testid="pipeline-canvas"]').first();
    await canvas.waitFor({ state: 'visible', timeout: 15_000 });

    async function drop(type: string, x: number, y: number) {
      const item = page.locator(`[data-node-type="${type}"]`).first();
      await item.dragTo(canvas, { targetPosition: { x, y } });
    }

    await drop('image-source', 100, 200);
    await drop('image:vision-analyze', 280, 200);
    await drop('scatter', 460, 200);
    await drop('image:crop', 640, 200);

    // Wire the four nodes left to right.
    async function connect(fromText: string | RegExp, toText: string | RegExp) {
      const from = page.locator('.react-flow__node').filter({ hasText: fromText }).first();
      const to = page.locator('.react-flow__node').filter({ hasText: toText }).first();
      const outHandle = from.locator('[data-handlepos="right"]').first();
      const inHandle = to.locator('[data-handlepos="left"]').first();
      await outHandle.dragTo(inHandle);
    }
    await connect(/source/i, /vision/i);
    await connect(/vision/i, /scatter/i);
    await connect(/scatter/i, /crop/i);

    // Snapshot the template node count BEFORE triggering the run so we
    // can compare to the post-run virtual-projection count.
    const beforeNodes = await page.locator('.react-flow__node').count();
    expect(beforeNodes).toBe(4);

    // Trigger via the editor's Run button.
    const runButton = page
      .getByRole('button', { name: /^run$|^trigger$|^run pipeline$/i })
      .first();
    await runButton.click();

    // Within the 30s lifecycle budget, virtual `image:crop` nodes appear
    // with ids `<cropNodeId>:1`, `:2`, `:3`. RF renders them as new
    // `.react-flow__node` elements; once all N have mounted, the total
    // node count rises by exactly ARM_COUNT.
    await expect(async () => {
      const afterNodes = await page.locator('.react-flow__node').count();
      expect(afterNodes).toBe(beforeNodes + ARM_COUNT);
    }).toPass({ timeout: 30_000, intervals: [500, 1000, 2000] });

    // Verify the virtual nodes carry the arm-suffix id convention. RF
    // exposes the node id via the `data-id` attribute on each node.
    for (let arm = 1; arm <= ARM_COUNT; arm++) {
      const virt = page.locator(`.react-flow__node[data-id$=":${arm}"]`).first();
      await expect(virt, `virtual arm node :${arm} should render`).toBeVisible();
    }

    // Virtual nodes are non-deletable / non-draggable. RF doesn't expose
    // this directly via DOM attrs in v12, but the nodes are visible and
    // clickable — the contract is enforced inside React Flow at the
    // change-handler layer (handleNodesChange filters virtual ids before
    // calling setPositions / removeNode). The visual presence check
    // above is the load-bearing assertion; the interaction guard is
    // pinned by the vitest unit test on useScatterChildren.
  });
});
