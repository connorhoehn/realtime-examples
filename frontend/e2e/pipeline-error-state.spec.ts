import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  findNodeIdByType,
  insertNode,
  selectNode,
  publishPipeline,
  readNodeState,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
  webhookAction,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Pipeline error states
//
// 1. A failing step goes `failed`, the step before it keeps `completed`, and
//    the step after it never starts
// 2. The failure's message reaches the UI, not just the server's record
//
// SPEC ROT REPAIRED (2026-08-24). Nothing here was a product defect:
//
//  a) THE FAILURE MECHANISM DOES NOT EXIST. Both tests forced a failure with
//     `_chaosConfig: { forceError: true, … }` on an LLM node whose provider
//     was `'mock'`. Runs execute server-side in platform-api now; there is no
//     in-browser MockExecutor to honour `_chaosConfig`, and `provider: 'mock'`
//     is not a provider. The deterministic failure available today is a
//     condition expression outside the executor's grammar, which is refused
//     with a clear message instead of being guessed at — so that is what these
//     tests use, and they assert the refusal message itself.
//
//  b) `[data-id="X"][data-state="failed"]` MATCHES NOTHING — `data-id` is on
//     React Flow's wrapper, `data-state` on the BaseNode card inside it. The
//     helper `getNodeDataState()` had the same bug and returned the string
//     `'unknown'` for every node, forever.
//
//  c) A NODE AFTER A FAILURE IS `idle`, NOT `skipped`. `skipped` is reserved
//     for the steps a CANCELLED run had not started; a failed run just stops,
//     leaving nothing recorded downstream. `expect(llm3State).toBe('skipped')`
//     could not pass.
//
//  d) `toHaveClass(/error|failed/)` — BaseNode styles state through Tailwind
//     utility classes (`border-danger`, `bg-danger-bg`), not semantic names.
//
//  e) THE ERROR ASSERTION WAS OPTIONAL. Test 1 ended in
//     `if (await errorPanel.isVisible()) { …assert… } else { …assert… }`, and
//     test 2 matched `document.body.textContent` — which on the editor page
//     also contains the node's own prompt text. Both now assert the message on
//     the run-detail page, where the executor's error is actually rendered.
// ----------------------------------------------------------------------------

/** Outside the supported grammar — the executor refuses it, deterministically. */
const UNSUPPORTED_EXPRESSION = 'Math.random() > 0.5';

test.describe('Pipeline Error State E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-error-state');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('a failed step keeps upstream success and never starts downstream', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Error State');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const upstreamId = await insertNode(page, 'action');
    const failingId = await insertNode(page, 'condition');
    const downstreamId = await insertNode(page, 'action');

    await connectNodes(page, triggerId!, upstreamId);
    await connectNodes(page, upstreamId, failingId);
    await connectNodes(page, failingId, downstreamId, { sourceHandle: 'true' });

    await updateNodeData(page, upstreamId, webhookAction());
    await updateNodeData(page, failingId, {
      type: 'condition',
      expression: UNSUPPORTED_EXPRESSION,
    });
    await updateNodeData(page, downstreamId, webhookAction());

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);

    await expectNodeState(page, failingId, ['failed'], 30_000);
    expect(await readNodeState(page, upstreamId), 'upstream keeps its success').toBe('completed');
    expect(await readNodeState(page, downstreamId), 'downstream never starts').toBe('idle');

    // The run itself failed, and the failure is attributed to the right node.
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 30_000);
    const steps = run.steps as Record<string, { status: string; error?: string }>;
    expect(steps[failingId]?.status).toBe('failed');
    expect(String(steps[failingId]?.error ?? ''), 'the executor explains the refusal').toMatch(
      /not supported/i,
    );
    expect(Object.keys(steps), 'the downstream step was never recorded').not.toContain(
      downstreamId,
    );
  });

  test('the failure message is shown on the run detail page', async ({ page, request }) => {
    test.setTimeout(60_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Error Details');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const failingId = await insertNode(page, 'condition');
    await connectNodes(page, triggerId!, failingId);
    await updateNodeData(page, failingId, {
      type: 'condition',
      expression: UNSUPPORTED_EXPRESSION,
    });

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 30_000);

    // The editor's own error drill-down (ErrorOverlay, anchored beside the
    // failed node) carries the executor's message, a category badge and a
    // retry — this is the UI surface the old spec was groping for with a
    // body-text regex.
    await expectNodeState(page, failingId, ['failed'], 30_000);
    const overlay = page.getByTestId('error-overlay');
    await expect(overlay).toBeVisible({ timeout: 20_000 });
    await expect(overlay).toContainText(/not supported/i);
    await expect(page.getByTestId('error-category-badge')).toBeVisible();

    // Dismiss it and the node is still selectable — the failure did not wedge
    // the canvas.
    await overlay.getByRole('button', { name: 'Dismiss error overlay' }).click();
    await selectNode(page, failingId);

    // The same message is on the run's own page, scoped to that page rather
    // than matched against the whole document.
    await page.goto(`/pipelines/${pipelineId}/runs/${runId}`);
    const replay = page.getByTestId('pipeline-replay');
    await expect(replay).toBeVisible({ timeout: 20_000 });
    await expect(replay).toContainText(/not supported/i, { timeout: 15_000 });
  });
});
