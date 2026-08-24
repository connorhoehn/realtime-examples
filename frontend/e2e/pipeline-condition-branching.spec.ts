import { test, expect } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  expectNodeState,
  findNodeIdByType,
  insertNode,
  publishPipeline,
  readNodeState,
  runPipeline,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRealtime,
  waitForRunStatus,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Condition node branching
//
//   1. A condition that evaluates TRUE runs the `true` branch only
//   2. A condition that evaluates FALSE runs the `false` branch only
//   3. A node downstream of both branches still runs after the taken one
//
// SPEC ROT REPAIRED (2026-08-24). Three stale assumptions, no product defect:
//
//  a) THE EXPRESSIONS WERE NOT REAL. `1 === 1`, `1 === 2` and `true` are all
//     outside the executor's grammar, which is
//     `context.<path> === <string|number|boolean literal>`. An unsupported
//     expression now FAILS the step deterministically rather than being
//     guessed at, so these three tests were asking for branch outcomes the
//     executor would never produce.
//
//  b) THE EXPRESSION WAS NEVER SET ANYWAY. It was typed into
//     `configPanel.locator('textarea, input[type=text]').first()` behind
//     `if (await field.isVisible())` — when that locator missed, the whole
//     configuration step was silently skipped and the test ran an unconfigured
//     condition node. The expression goes in through the dev bridge now, where
//     a wrong field is a hard failure.
//
//  c) AN UNTAKEN BRANCH IS `idle`, NOT `skipped` OR `pending`. `pending` never
//     reaches the canvas, and `skipped` is what cancelling a run marks its
//     un-started steps — neither describes a branch the condition simply did
//     not choose. Combined with reading `data-state` off the React Flow
//     wrapper (which never carries it — the BaseNode card inside does), the
//     old `expect(['skipped','pending']).toContain(state)` was comparing
//     against `null` and could never fail.
//
// HOW A TRUE BRANCH IS PRODUCED. A manual run from the toolbar sends no
// payload, so any `context.x === …` comparison is deterministically false —
// which is exactly what test 2 uses. To get a genuine TRUE, the pipeline has
// to declare a trigger input: a `{{context.branch}}` reference in a transform
// expression makes the editor prompt for `branch` before running
// (extractTriggerInputKeys, PipelineEditorPage.tsx:121), and the submitted
// value lands at `context.trigger.branch`
// (handleTriggerInputSubmit, PipelineEditorPage.tsx:1004).
// ----------------------------------------------------------------------------

test.describe('Condition Node Branching', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-condition-branching');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  const notifyAction = {
    type: 'action',
    actionType: 'notify',
    config: { channel: 'general', message: 'e2e' },
  };

  test('condition true: true-branch executes, false-branch stays idle', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Condition True');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const conditionId = await insertNode(page, 'condition');
    const trueBranchId = await insertNode(page, 'action');
    const falseBranchId = await insertNode(page, 'action');
    // Declares the `branch` trigger input, which is what makes a TRUE
    // comparison reachable from a toolbar run at all.
    const inputDeclaringId = await insertNode(page, 'transform');

    await connectNodes(page, triggerId!, inputDeclaringId);
    await connectNodes(page, inputDeclaringId, conditionId);
    await connectNodes(page, conditionId, trueBranchId, { sourceHandle: 'true' });
    await connectNodes(page, conditionId, falseBranchId, { sourceHandle: 'false' });

    await updateNodeData(page, inputDeclaringId, {
      type: 'transform',
      expression: '{{context.branch}}',
    });
    await updateNodeData(page, conditionId, {
      type: 'condition',
      expression: "context.trigger.branch === 'yes'",
    });
    await updateNodeData(page, trueBranchId, notifyAction);
    await updateNodeData(page, falseBranchId, notifyAction);

    await publishPipeline(page);

    // The Run button opens the trigger-inputs modal because the definition
    // references `{{context.branch}}`. Wait for the socket first — step events
    // reach the canvas over it and a run started before it attaches leaves
    // every node at `idle`.
    await waitForRealtime(page);
    await page.getByTestId('run-button').click();
    const modal = page.getByRole('dialog').filter({ hasText: 'Trigger inputs' });
    await expect(modal).toBeVisible({ timeout: 10_000 });
    await modal.locator('textarea').first().fill('yes');
    await modal.getByRole('button', { name: 'Run', exact: true }).click();

    await expectNodeState(page, trueBranchId, ['completed'], 40_000);
    await expectNodeState(page, conditionId, ['completed'], 10_000);
    expect(
      await readNodeState(page, falseBranchId),
      'the untaken branch must stay idle',
    ).toBe('idle');

    // The server's record, not just the canvas: only the taken branch has a step.
    const runs = await waitForRunStatusForPipeline(request, sub, pipelineId);
    expect(Object.keys(runs.steps)).toContain(trueBranchId);
    expect(Object.keys(runs.steps)).not.toContain(falseBranchId);
  });

  test('condition false: false-branch executes, true-branch stays idle', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Condition False');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const conditionId = await insertNode(page, 'condition');
    const trueBranchId = await insertNode(page, 'action');
    const falseBranchId = await insertNode(page, 'action');

    await connectNodes(page, triggerId!, conditionId);
    await connectNodes(page, conditionId, trueBranchId, { sourceHandle: 'true' });
    await connectNodes(page, conditionId, falseBranchId, { sourceHandle: 'false' });

    // No trigger payload on a manual run, so `context.branch` is undefined and
    // the comparison is deterministically false — a real evaluation, not a guess.
    await updateNodeData(page, conditionId, {
      type: 'condition',
      expression: "context.branch === 'yes'",
    });
    await updateNodeData(page, trueBranchId, notifyAction);
    await updateNodeData(page, falseBranchId, notifyAction);

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);

    await expectNodeState(page, falseBranchId, ['completed'], 40_000);
    await expectNodeState(page, conditionId, ['completed'], 10_000);
    expect(await readNodeState(page, trueBranchId), 'the untaken branch must stay idle').toBe(
      'idle',
    );

    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 40_000);
    const steps = run.steps as Record<string, unknown>;
    expect(Object.keys(steps)).toContain(falseBranchId);
    expect(Object.keys(steps)).not.toContain(trueBranchId);
  });

  test('a node downstream of both branches runs after the taken branch', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Condition Downstream');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const conditionId = await insertNode(page, 'condition');
    const trueBranchId = await insertNode(page, 'action');
    const falseBranchId = await insertNode(page, 'action');
    const downstreamId = await insertNode(page, 'action');

    await connectNodes(page, triggerId!, conditionId);
    await connectNodes(page, conditionId, trueBranchId, { sourceHandle: 'true' });
    await connectNodes(page, conditionId, falseBranchId, { sourceHandle: 'false' });
    await connectNodes(page, trueBranchId, downstreamId);
    await connectNodes(page, falseBranchId, downstreamId);

    await updateNodeData(page, conditionId, {
      type: 'condition',
      expression: "context.branch === 'yes'",
    });
    for (const id of [trueBranchId, falseBranchId, downstreamId]) {
      await updateNodeData(page, id, notifyAction);
    }

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);

    // The false branch is taken; the node after it still runs.
    await expectNodeState(page, downstreamId, ['completed'], 40_000);
    expect(await readNodeState(page, falseBranchId)).toBe('completed');
    expect(await readNodeState(page, trueBranchId), 'untaken branch').toBe('idle');

    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 40_000);
    expect(Object.keys(run.steps as Record<string, unknown>)).toContain(downstreamId);
  });
});

/** Latest run for a pipeline, once it has settled. */
async function waitForRunStatusForPipeline(
  request: Parameters<typeof waitForRunStatus>[0],
  sub: string,
  pipelineId: string,
): Promise<{ steps: Record<string, unknown> }> {
  const { waitForRuns } = await import('./helpers/pipelines');
  const runs = await waitForRuns(request, sub, pipelineId, 1, 30_000);
  const run = await waitForRunStatus(request, sub, pipelineId, runs[0].id, ['completed'], 40_000);
  return { steps: run.steps as Record<string, unknown> };
}
