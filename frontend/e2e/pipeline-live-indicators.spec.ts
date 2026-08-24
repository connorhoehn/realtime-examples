import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  findNodeIdByType,
  insertNode,
  nodeCard,
  publishPipeline,
  readNodeState,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Live running indicators
//
//   1. A running node pulses; a finished one stops
//   2. Every node on the canvas carries a state before any run
//
// SPEC ROT REPAIRED (2026-08-24):
//
//  a) THE RUN NEVER STARTED. The LLM node's prompt was
//     `Summarize: {{ context.input }}`, and a `{{context.…}}` reference makes
//     the Run button open the trigger-inputs modal instead of triggering
//     (extractTriggerInputKeys, PipelineEditorPage.tsx:121). The spec clicked
//     Run, a dialog opened, and it went on asserting against a canvas where
//     nothing was happening.
//
//  b) THE WHOLE ASSERTION BLOCK WAS INSIDE `try { … } catch { … }`. When the
//     running state was never observed — which, given (a), was always — the
//     catch pushed an annotation ("MockExecutor may not have fired") and the
//     test passed. Inside the try there was a second escape hatch: the pulse
//     check ran only `if (await pulsingDot.count())`, and if the computed
//     animation was `none` it annotated instead of failing. Three nested ways
//     to assert nothing, in one test.
//
//  c) `reducedMotion` WAS TREATED AS UNKNOWABLE. It is a Playwright context
//     option; pinning it to `no-preference` makes the pulse assertion
//     unconditional instead of "acceptable in CI".
// ----------------------------------------------------------------------------

// The pulse is the thing under test, so do not let the browser opt out of it.
test.use({ reducedMotion: 'no-preference' });

test.describe('Pipeline Live Running Indicators', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-live-indicators');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('a running node pulses and a finished one stops', async ({ page, request }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Live Indicators');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const llmId = await insertNode(page, 'llm');
    await connectNodes(page, triggerId!, llmId);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);

    // A fresh LLM node is already fully configured; replace only the
    // `{{context.input}}` placeholder so Run triggers instead of prompting.
    await updateNodeData(page, llmId, {
      type: 'llm',
      userPromptTemplate: 'Reply with the single word: ok',
    });

    // Idle before the run, and its dot is not animating.
    expect(await readNodeState(page, llmId)).toBe('idle');
    expect(await animationOf(page, llmId)).toBe('none');

    await publishPipeline(page);

    // Catch the running state as it happens, and the dot's animation with it.
    let pulseWhileRunning: string | null = null;
    const sampling = (async () => {
      const deadline = Date.now() + 100_000;
      while (Date.now() < deadline) {
        const state = await readNodeState(page, llmId).catch(() => null);
        if (state === 'running' && pulseWhileRunning === null) {
          pulseWhileRunning = await animationOf(page, llmId).catch(() => null);
        }
        if (state === 'completed' || state === 'failed') return state;
        await new Promise((r) => setTimeout(r, 120));
      }
      return null;
    })();

    const runId = await runPipeline(page, request, sub, pipelineId);
    const terminal = await sampling;

    expect(terminal, 'the LLM node should reach a terminal state').toBe('completed');
    expect(
      pulseWhileRunning,
      'a running node must pulse (BaseNode animates the state dot while running)',
    ).toBe('basenode-pulse');

    // …and the pulse stops once the node is done.
    await expectNodeState(page, llmId, ['completed'], 60_000);
    expect(await animationOf(page, llmId), 'a completed node must not pulse').toBe('none');
    expect(await animationOf(page, triggerId!), 'a completed node must not pulse').toBe('none');

    await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
  });

  test('every canvas node carries an idle state before any run', async ({ page }) => {
    await createPipeline(page, 'E2E State Attributes');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const llmId = await insertNode(page, 'llm');
    const transformId = await insertNode(page, 'transform');
    const conditionId = await insertNode(page, 'condition');

    await expect(page.locator('.react-flow__node')).toHaveCount(4);

    for (const nodeId of [triggerId!, llmId, transformId, conditionId]) {
      expect(await readNodeState(page, nodeId), `node ${nodeId} before any run`).toBe('idle');
      await expect(nodeCard(page, nodeId).locator('span[aria-label="state: idle"]')).toBeVisible();
    }
  });
});

/** Computed animation-name of a node's state dot. */
async function animationOf(
  page: Parameters<typeof nodeCard>[0],
  nodeId: string,
): Promise<string> {
  return nodeCard(page, nodeId)
    .locator('span[aria-label^="state:"]')
    .evaluate((el) => window.getComputedStyle(el).animationName);
}
