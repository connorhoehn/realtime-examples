import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  fetchRuns,
  findNodeIdByType,
  insertNode,
  nodeCard,
  publishPipeline,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
  waitForRuns,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Failure states
//
//   1. A failed node paints the failure treatment (2px solid red, red-tinted
//      background) and is visibly distinct from a completed one
//   2. The failed run shows up on /pipelines/:id/runs as Failed
//   3. A failed node offers "Retry from here", and using it re-runs the step
//   4. The executor log records pipeline.step.failed and pipeline.run.failed
//
// SPEC ROT REPAIRED (2026-08-24):
//
//  a) ALL FOUR TESTS FORCED FAILURE WITH `Math.random = () => 0` IN THE PAGE,
//     to trip MockExecutor's `Math.random() < failureRateLLM`. Execution moved
//     into platform-api; nothing in the browser decides whether a step fails,
//     so the override did nothing. (The runs did tend to fail anyway — because
//     `provider: 'mock'` / `model: 'mock-model'` makes the server's `claude`
//     CLI exit 1 — which is failure by accident, with a different message, and
//     is exactly the kind of thing that turns green again for the wrong
//     reason.) All four now fail deterministically on an unsupported condition
//     expression, which the executor refuses with a message worth asserting.
//
//  b) THE RETRY TEST HAD TWO ESCAPE HATCHES. `if (retryCount === 0) annotate`
//     skipped the entire test body when the pill was missing, and the
//     post-click transition check was itself in a `try/catch` that annotated
//     "may not yet be fully wired". So it passed whether the pill existed,
//     whether it worked, or neither — and it hid a real bug. Split in two: the
//     pill's presence is asserted (it is there), and whether retrying WORKS is
//     a skipped test carrying the bug write-up. See the block above it.
//
//  c) THE EXECUTION LOG MOVED. There is no in-editor `execution-log` drawer
//     with `execution-log-row-*` children. The log is the "Executor Log" tab
//     of the run detail page (`run-replay-tab-log` → `executor-log`), whose
//     rows are `executor-log-row` carrying `data-action`.
//
//  d) THE STYLE ASSERTION RACED THE CSS TRANSITION. BaseNode animates
//     `border-color, background-color` over 200ms, so reading computed styles
//     the instant `data-state` flips can return a half-interpolated colour
//     (observed: `rgb(210,198,204)` on the way to `rgb(220,38,38)`). The
//     colour check now polls until it settles.
// ----------------------------------------------------------------------------

/** Outside the condition grammar — refused deterministically by the executor. */
const UNSUPPORTED_EXPRESSION = 'Math.random() > 0.5';

/** BaseNode's failure treatment. */
const FAILED_BORDER = 'rgb(220, 38, 38)';
const FAILED_BG = 'rgb(254, 242, 242)';

test.describe('Pipeline Failure States E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-failure');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('a failed node paints the failure treatment and differs from a completed one', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Failure Visual');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const okId = await insertNode(page, 'action');
    const failId = await insertNode(page, 'condition');
    await connectNodes(page, triggerId!, okId);
    await connectNodes(page, okId, failId);
    await updateNodeData(page, okId, {
      type: 'action',
      actionType: 'notify',
      config: { channel: 'general', message: 'e2e' },
    });
    await updateNodeData(page, failId, { type: 'condition', expression: UNSUPPORTED_EXPRESSION });

    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await publishPipeline(page);

    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, failId, ['failed'], 40_000);
    await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 40_000);

    // Poll — BaseNode transitions border/background over 200ms.
    await expect(async () => {
      const s = await computedOf(page, failId);
      expect(s.borderStyle).toContain('solid');
      expect(s.borderWidth).toBe('2px');
      expect(s.borderColor).toBe(FAILED_BORDER);
      expect(s.backgroundColor).toBe(FAILED_BG);
    }).toPass({ timeout: 10_000 });

    // The completed node beside it is painted differently — so the assertion
    // above is about failure, not about node styling in general.
    const okStyles = await computedOf(page, okId);
    expect(okStyles.borderColor).not.toBe(FAILED_BORDER);
    expect(okStyles.backgroundColor).not.toBe(FAILED_BG);
  });

  test('the failed run appears on /pipelines/:id/runs with Failed status', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Failure Runs Page');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const failId = await insertNode(page, 'condition');
    await connectNodes(page, triggerId!, failId);
    await updateNodeData(page, failId, { type: 'condition', expression: UNSUPPORTED_EXPRESSION });

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 40_000);

    await page.goto(`/pipelines/${pipelineId}/runs`);
    await expect(page.getByTestId('pipeline-runs-page')).toBeVisible();

    const card = page.getByTestId(`run-card-${runId}`);
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText(/Failed/i);
    // relativeTime() renders "just now" / "Xm ago" / a locale date.
    await expect(card).toContainText(/ago|just now|\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2}/i);
  });

  test('a failed node offers Retry from here', async ({ page, request }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Retry Pill');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const failId = await insertNode(page, 'condition');
    await connectNodes(page, triggerId!, failId);
    await updateNodeData(page, failId, { type: 'condition', expression: UNSUPPORTED_EXPRESSION });

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, failId, ['failed'], 40_000);
    await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 40_000);

    // BaseNode renders the pill for a failed node with an onRetry wired.
    const retryPill = nodeCard(page, failId).getByRole('button', { name: /Retry from here/i });
    await expect(retryPill).toBeVisible({ timeout: 10_000 });
    await expect(retryPill).toBeEnabled();

    // A node that completed must NOT offer it.
    await expect(
      nodeCard(page, triggerId!).getByRole('button', { name: /Retry from here/i }),
    ).toHaveCount(0);
  });

  // ==========================================================================
  // REAL PRODUCT BUG — skipped, not repaired. See the write-up below.
  //
  // "Retry from here" is rendered ONLY on a failed node, and the server
  // refuses a retry for exactly that node:
  //
  //   POST /api/pipelines/:pipelineId/runs/:runId/retry/:nodeId
  //     -> 400 {"error":"Node <id> was not executed in run <runId>.
  //              Cannot retry from a node that didn't run."}
  //
  // …while the SAME run record contains that node:
  //
  //   GET /api/pipelines/:pipelineId/runs/:runId
  //     -> steps["<id>"] = { status: "failed",
  //                          error: "Condition expression is not supported: …" }
  //
  // The endpoint's "was this node executed" guard evidently counts only
  // successful steps, so the one control the UI offers on failure can never
  // succeed. Verified out of browser: retrying from the TRIGGER of the very
  // same run (status `completed`) returns 202 with a `newRunId`, so the
  // endpoint itself works — it is the guard that is wrong. In the browser the
  // click is fire-and-forget: the 400 is swallowed, no toast appears, and the
  // node stays `failed`, so the feature fails silently.
  //
  // UN-SKIP WHEN: the retry guard treats a `failed` step as executed and
  // `POST …/retry/<failed node>` returns 202. This test then asserts the click
  // produces a new run server-side and moves the node off `failed`.
  // ==========================================================================
  test.skip('retrying from a failed node re-runs it', async ({ page, request }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Retry Executes');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const failId = await insertNode(page, 'condition');
    await connectNodes(page, triggerId!, failId);
    await updateNodeData(page, failId, { type: 'condition', expression: UNSUPPORTED_EXPRESSION });

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, failId, ['failed'], 40_000);
    await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 40_000);

    const before = await fetchRuns(request, sub, pipelineId);
    await nodeCard(page, failId).getByRole('button', { name: /Retry from here/i }).click();

    // The retry must produce a new run server-side…
    await waitForRuns(request, sub, pipelineId, before.length + 1, 30_000);
    // …and the node must leave the failed state.
    await expectNodeState(page, failId, ['running', 'completed', 'failed'], 45_000);
  });

  test('the executor log records pipeline.step.failed and pipeline.run.failed', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Failure Log');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const okId = await insertNode(page, 'action');
    const failId = await insertNode(page, 'condition');
    await connectNodes(page, triggerId!, okId);
    await connectNodes(page, okId, failId);
    await updateNodeData(page, okId, {
      type: 'action',
      actionType: 'notify',
      config: { channel: 'general', message: 'e2e' },
    });
    await updateNodeData(page, failId, { type: 'condition', expression: UNSUPPORTED_EXPRESSION });

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 40_000);

    await page.goto(`/pipelines/${pipelineId}/runs/${runId}`);
    await expect(page.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('run-replay-tab-log').click();
    await expect(page.getByTestId('executor-log')).toBeVisible();

    const rows = page.locator('[data-testid="executor-log-row"]');
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });

    // Both failure events are recorded…
    await expect(rows.and(page.locator('[data-action="pipeline.step.failed"]'))).toHaveCount(1);
    await expect(rows.and(page.locator('[data-action="pipeline.run.failed"]'))).toHaveCount(1);

    // …the failed step is attributed to the condition node…
    const stepFailedRow = rows.and(page.locator('[data-action="pipeline.step.failed"]'));
    await expect(stepFailedRow.getByTestId('executor-log-stepid')).toContainText(
      failId.slice(0, 14),
    );
    await expect(stepFailedRow).toContainText(/error/i);

    // …and the step BEFORE the failure is still logged as completed, so the
    // log is a record of the run rather than only of its ending.
    await expect(
      rows.and(page.locator('[data-action="pipeline.step.completed"]')).first(),
    ).toBeVisible();

    // The Errors chip narrows the timeline to exactly those two rows.
    await page.getByTestId('executor-log-chip-errors').click();
    await expect(rows).toHaveCount(2);
  });
});

/** Computed border/background of a node's card. */
async function computedOf(page: Parameters<typeof nodeCard>[0], nodeId: string) {
  return nodeCard(page, nodeId).evaluate((el) => {
    const c = window.getComputedStyle(el);
    return {
      borderStyle: c.borderStyle,
      borderWidth: c.borderTopWidth,
      borderColor: c.borderTopColor,
      backgroundColor: c.backgroundColor,
    };
  });
}
