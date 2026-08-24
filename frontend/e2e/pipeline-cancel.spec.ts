import { test, expect } from '@playwright/test';
import {
  approvalNode,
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
  waitForApprovalPending,
  waitForRunStatus,
  webhookAction,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Cancelling a run (hub task #368)
//
// Build Trigger → Approval → Action, run it, let it block at the approval
// gate, then stop it from the toolbar. The run must end as cancelled and the
// node past the gate must never execute.
//
// SPEC ROT REPAIRED (2026-08-24):
//
//  a) THERE IS NO "CANCEL" BUTTON. The run control is a single button that
//     relabels itself: `⏹ Stop` while a run is active, `↻ Re-run` afterwards
//     (PipelineEditorPage.tsx:1305-1308). The spec asserted
//     `toContainText(/Cancel/i)` before clicking and
//     `not.toContainText(/Cancel/i)` after — the first could never pass.
//
//  b) THE CENTRAL ASSERTION WAS OPTIONAL. Waiting for
//     `data-state="cancelled"` sat inside a `try { … } catch { … }` whose
//     catch branch checked the button label and, if it had changed, pushed a
//     TODO annotation and carried on. So the test reported success whether or
//     not cancellation did anything, and the annotation blamed "MockExecutor",
//     which no longer exists. The run's server-side status is the authority
//     now and it is asserted unconditionally.
//
//  c) THE TAIL WAS WRAPPED IN `if (match)`. The runs-page check only ran when
//     a URL regex matched, and silently vanished when it did not.
//
//  d) `cancelled` IS NOT A CANVAS STATE. Cancelling marks the steps that had
//     not started as `skipped` (StepStatus, types/pipeline.ts:773-780) and
//     leaves the gate node where it was; nothing on the canvas reads
//     `cancelled`. The spec asserts what the canvas does show — the node past
//     the gate went `skipped`, never `running` or `completed` — and takes the
//     verdict on the run itself from the server.
// ----------------------------------------------------------------------------

test.describe('Pipeline Cancel E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-cancel');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('cancelling a run blocked at an approval node ends it as cancelled', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Cancel');

    const triggerId = await findNodeIdByType(page, 'trigger');
    const approvalId = await insertNode(page, 'approval');
    const afterGateId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, approvalId);
    await connectNodes(page, approvalId, afterGateId, { sourceHandle: 'approved' });
    await updateNodeData(page, approvalId, approvalNode());
    await updateNodeData(page, afterGateId, webhookAction());

    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await publishPipeline(page);

    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, approvalId, ['awaiting'], 40_000);
    await waitForApprovalPending(request, sub, pipelineId, runId, approvalId);

    // While a run is active the run control reads "Stop".
    const runBtn = page.getByTestId('run-button');
    await expect(runBtn).toContainText(/Stop/i, { timeout: 10_000 });
    await runBtn.click();

    // The server is the authority on the outcome.
    const run = await waitForRunStatus(
      request,
      sub,
      pipelineId,
      runId,
      ['cancelled', 'canceled'],
      40_000,
    );
    expect(String(run.status)).toMatch(/cancell?ed/);

    // The button leaves its active state…
    await expect(runBtn).not.toContainText(/Stop/i, { timeout: 15_000 });
    // …and the step past the gate never ran, on the canvas or on the server.
    expect(
      await readNodeState(page, afterGateId),
      'cancelling marks the un-started step skipped, never run',
    ).toBe('skipped');
    const afterGateStep = (run.steps as Record<string, { status?: string } | undefined>)[
      afterGateId
    ];
    expect(
      afterGateStep?.status ?? 'absent',
      'the step past the gate must never have completed',
    ).not.toBe('completed');
  });
});
