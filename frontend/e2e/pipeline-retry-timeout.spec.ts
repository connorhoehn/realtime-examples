import { test, expect } from '@playwright/test';
import {
  approvalNode,
  connectNodes,
  createPipeline,
  expectNodeState,
  fetchStoredDefinition,
  findNodeIdByType,
  insertNode,
  publishPipeline,
  runPipeline,
  selectNode,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
  webhookAction,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: Retry policy and timeouts
//
//   1. A retryPolicy set in the editor is persisted on the node
//      (…and is then ignored by the executor — see the skipped test)
//   2. The retry-policy editor describes the schedule it will produce
//   3. An approval node's timeoutMs fires and applies its timeoutAction
//   4. …in both directions — `approve` and `reject` are honoured, and the
//      decision is attributed to `system:timeout`
//
// SPEC ROT REPAIRED (2026-08-24). The old file tested three things that do not
// exist and one that does, badly:
//
//  a) `_chaosConfig: { forceError, failAttempts, forceTimeout }` WAS A
//     MockExecutor FEATURE. Execution is server-side; the executor has never
//     seen that key. Failures were provoked instead by `https://httpbin.org`,
//     which the platform-api pod cannot reach — so every run failed for a
//     reason unrelated to the test.
//
//  b) THERE IS NO PER-STEP TIMEOUT. `timeoutMs` appears exactly once in the
//     node model — on ApprovalNodeData (types/pipeline.ts:168) — as the
//     approval GATE's deadline. Putting `timeoutMs` on an action node does
//     nothing: measured, a webhook action with `timeoutMs: 1` completes
//     normally after ~900ms. "Node with timeout configuration times out" was
//     asserting a feature the schema does not have; the real timeout is
//     covered by tests 3 and 4.
//
//  c) RETRIES DO NOT HAPPEN AT ALL. Chasing "retry count indicator visible
//     during retries" and "execution log shows timestamps with backoff
//     intervals" turned up a real product bug: the executor ignores
//     `retryPolicy` outright. The write-up and the measurements are on the
//     skipped test below. Neither an indicator nor a backoff interval can
//     exist while that is true, so those two tests have no subject; what does
//     hold — the policy reaching the stored definition, and the editor
//     describing the schedule — is asserted instead.
//
//  d) THE ASSERTIONS WERE OPTIONAL ANYWAY. Test 1 ended with
//     `if (hasRetryEvidence) { expect(hasRetryEvidence).toBe(true) } else
//     { expect(finalState).toBe('completed') }` — a tautology or a restatement
//     of the precondition. Test 3 computed `hasRetryUI` and never asserted on
//     it. Test 4's log check was wrapped in `if (rowCount > 0)`.
// ----------------------------------------------------------------------------

/** Refused instantly by the pod — a deterministic step failure to retry. */
const UNREACHABLE = { url: 'http://127.0.0.1:9/nope', method: 'GET' };

test.describe('Pipeline Retry/Timeout E2E', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-retry-timeout');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  // ==========================================================================
  // REAL PRODUCT BUG — skipped, not repaired. See the write-up below.
  //
  // `retryPolicy` IS NOT HONOURED BY THE EXECUTOR. The editor offers a retry
  // policy per node (RetryPolicyEditor, mounted by ActionConfig / LLMConfig /
  // TransformConfig), computes and displays the backoff schedule it will
  // produce, and the policy is persisted into the definition — and then the
  // executor runs the step exactly once.
  //
  // Measured out of browser (six runs of a webhook action pointed at a
  // refused port, three with `{maxAttempts: 5, backoffMs: 5000,
  // backoffMultiplier: 1}` and three with no policy at all). That policy
  // mandates four 5s waits, so a retried step cannot finish in under ~20s:
  //
  //   no policy   -> step durationMs 1417, 740, 823
  //   5 x 5000ms  -> step durationMs  524, 870, 1608
  //
  // The two groups are indistinguishable; the spread is just how long a
  // connection refusal takes. The step record also carries no `attempts[]`
  // (types/pipeline.ts:822, hub#1280) and the audit log shows a single
  // `pipeline.step.started` / `pipeline.step.failed` pair, so there is no
  // second signal suggesting retries happen invisibly — they do not happen.
  //
  // Impact: a failure is terminal on the first attempt no matter what the
  // author configured, and the UI actively tells them otherwise ("Retries up
  // to 3× with delays: 1.0s, 2.0s").
  //
  // UN-SKIP WHEN: the executor applies retryPolicy. This test then measures
  // the mandated backoff as an absolute floor on step duration.
  // ==========================================================================
  test.skip('a retryPolicy actually retries, and the backoff shows up as elapsed time', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Retry Applied');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, actionId);
    await updateNodeData(page, actionId, {
      ...webhookAction(UNREACHABLE),
      retryPolicy: { maxAttempts: 3, backoffMs: 1000, backoffMultiplier: 2 },
    });
    await publishPipeline(page);

    const runId = await runPipeline(page, request, sub, pipelineId);
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 60_000);
    const step = (run.steps as Record<string, { status: string; durationMs?: number }>)[actionId];
    expect(step?.status).toBe('failed');

    // 1000ms + 2000ms of mandated backoff — an absolute floor, whatever the
    // attempts themselves cost.
    expect(
      Number(step?.durationMs ?? 0),
      'the step should have spent the configured backoff between attempts',
    ).toBeGreaterThan(2500);
  });

  // The policy still has to REACH the definition, which is a separate claim
  // from the executor honouring it — and that half works, so it is asserted
  // unconditionally here and in the editor test below.
  test('a retryPolicy configured in the editor is persisted on the node', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Retry Persisted');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const actionId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, actionId);
    await updateNodeData(page, actionId, {
      ...webhookAction(UNREACHABLE),
      retryPolicy: { maxAttempts: 3, backoffMs: 1000, backoffMultiplier: 2 },
    });
    await publishPipeline(page);

    const stored = await fetchStoredDefinition(request, pipelineId, sub);
    expect(stored.status).toBe(200);
    const node = (
      stored.body as { nodes: Array<{ id: string; data: Record<string, unknown> }> }
    ).nodes.find((n) => n.id === actionId);
    expect(node?.data.retryPolicy).toEqual({
      maxAttempts: 3,
      backoffMs: 1000,
      backoffMultiplier: 2,
    });

    // And the step still fails (the executor ignores the policy — see the
    // skipped test above), which is what the run must report.
    const runId = await runPipeline(page, request, sub, pipelineId);
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['failed'], 60_000);
    expect(
      (run.steps as Record<string, { status: string }>)[actionId]?.status,
    ).toBe('failed');
  });

  test('the retry-policy editor describes the schedule it will produce', async ({ page }) => {
    test.setTimeout(60_000);

    await createPipeline(page, 'E2E Retry Editor');
    const actionId = await insertNode(page, 'action');
    await updateNodeData(page, actionId, webhookAction());

    await selectNode(page, actionId);
    const panel = page.getByTestId('config-panel');
    const editor = panel.getByTestId('retry-policy-editor');
    await expect(editor).toBeVisible();

    // Off by default, and it says so.
    const toggle = editor.getByRole('checkbox', { name: /Enable retries/i });
    await expect(toggle).not.toBeChecked();
    await expect(editor).toContainText(/No retries/i);
    await expect(editor.getByTestId('retry-policy-preview')).toHaveCount(0);

    // Turning it on reveals the computed schedule.
    await toggle.check();
    const preview = editor.getByTestId('retry-policy-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(/Retries up to 3× with delays/i);

    // The preview follows the inputs: `backoffMs * multiplier^(n-1)`.
    await editor.getByRole('spinbutton', { name: /Max attempts/i }).fill('4');
    await expect(preview).toContainText(/up to 4×/i);

    // Delays are capped at 30s per attempt (ADR D4), so a huge initial backoff
    // is clamped rather than promised.
    await editor.getByRole('spinbutton', { name: /Initial backoff in milliseconds/i }).fill('120000');
    await expect(preview).toContainText(/30s/);
    await expect(preview).not.toContainText(/2m/);

    // NOTE: `retry-policy-tail-warning` (">5min total backoff") is unreachable
    // through this form and is therefore NOT asserted. The inputs clamp
    // maxAttempts to 10 and each delay to 30s (MAX_BACKOFF_CAP_MS), so the
    // largest schedule the UI can express is 9 x 30s = 4m30s — below the 5m
    // threshold that renders the warning. Dead UI, not a test gap.

    // And the policy reached the node, not just the form.
    const stored = await page.evaluate((id) => {
      const bridge = (
        window as unknown as {
          __pipelineEditor: {
            getDefinition: () => { nodes: Array<{ id: string; data: Record<string, unknown> }> };
          };
        }
      ).__pipelineEditor;
      return bridge.getDefinition().nodes.find((n) => n.id === id)?.data.retryPolicy ?? null;
    }, actionId);
    expect(stored).toMatchObject({ maxAttempts: 4 });
  });

  test('an approval gate that times out applies its timeoutAction: reject', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Approval Timeout Reject');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const approvalId = await insertNode(page, 'approval');
    const approvedBranchId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, approvalId);
    await connectNodes(page, approvalId, approvedBranchId, { sourceHandle: 'approved' });
    await updateNodeData(
      page,
      approvalId,
      approvalNode({ timeoutMs: 4000, timeoutAction: 'reject' }),
    );
    await updateNodeData(page, approvedBranchId, webhookAction());

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);

    // It blocks first…
    await expectNodeState(page, approvalId, ['awaiting'], 30_000);

    // …then the deadline resolves it with nobody having clicked anything.
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    const step = (run.steps as Record<
      string,
      { approvals?: Array<{ userId: string; decision: string }>; output?: { decision?: string } }
    >)[approvalId];
    expect(step?.approvals?.[0]?.userId, 'the timeout decides, not a person').toBe(
      'system:timeout',
    );
    expect(step?.approvals?.[0]?.decision).toBe('reject');
    expect(step?.output?.decision).toBe('reject');

    // Rejected, so the approved branch was not taken.
    expect(Object.keys(run.steps as Record<string, unknown>)).not.toContain(approvedBranchId);
  });

  test('an approval gate that times out applies its timeoutAction: approve', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Approval Timeout Approve');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const approvalId = await insertNode(page, 'approval');
    const approvedBranchId = await insertNode(page, 'action');
    await connectNodes(page, triggerId!, approvalId);
    await connectNodes(page, approvalId, approvedBranchId, { sourceHandle: 'approved' });
    await updateNodeData(
      page,
      approvalId,
      approvalNode({ timeoutMs: 4000, timeoutAction: 'approve' }),
    );
    await updateNodeData(page, approvedBranchId, webhookAction());

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, approvalId, ['awaiting'], 30_000);

    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    const step = (run.steps as Record<
      string,
      { approvals?: Array<{ userId: string; decision: string }> }
    >)[approvalId];
    expect(step?.approvals?.[0]?.userId).toBe('system:timeout');
    expect(step?.approvals?.[0]?.decision).toBe('approve');

    // Approved this time, so the approved branch DID run — the same config
    // with the opposite action produces the opposite routing.
    expect(Object.keys(run.steps as Record<string, unknown>)).toContain(approvedBranchId);
    await expectNodeState(page, approvedBranchId, ['completed'], 30_000);
  });
});
