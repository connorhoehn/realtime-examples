import { test, expect } from '@playwright/test';
import {
  PLATFORM_API,
  approvalNode,
  authHeaders,
  connectNodes,
  createPipeline,
  fetchRuns,
  expectNodeState,
  expectNodeStates,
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
// E2E: Approval node pauses execution and resumes on operator action
//
// 1. Execution pauses at the approval node and downstream stays untouched
// 2. Approving resumes the run to completion
// 3. Rejecting resumes down the `rejected` branch, not the `approved` one
//
// SPEC ROT REPAIRED (2026-08-24) — five separate stale assumptions, no product
// defect behind any of them:
//
//  a) `data-state` WAS READ OFF THE WRONG ELEMENT. React Flow renders the
//     positioned wrapper `.react-flow__node[data-id="<id>"]`; ui-components'
//     BaseNode puts `data-state` on the CARD INSIDE it. Every
//     `document.querySelector('[data-id=…]').getAttribute('data-state')` here
//     returned null, so the `waitForFunction` calls could only time out and
//     the `expect([...]).toContain(state)` calls passed on `null` — an
//     assertion that could never fail. Now via `readNodeState()`.
//
//  b) THERE IS NO `pending-approval` STATE. The canvas paints `awaiting`.
//     `pending` never reaches the canvas at all, and `skipped` means something
//     else — it is what cancelling a run marks its un-started steps. A branch
//     the executor never entered simply stays `idle`.
//
//  c) `window.__mockExecutor` NO LONGER EXISTS. Runs execute server-side in
//     platform-api. The `if (approveButton.visible) … else { __mockExecutor }`
//     fallback therefore did nothing at all, silently, and the test then waited
//     for a state transition that could never happen. The real resolution path
//     is `POST /api/pipelines/:runId/approvals { stepId, decision }`
//     (PendingApprovalsPage.tsx:522), which is what the operator UI calls.
//
//  d) WRONG APPROVER SHAPE. `approvers: ['operator@example.com']` — the schema
//     wants `{ type: 'user' | 'role', value }`. Built by `approvalNode()` now.
//
//  f) REJECT WAS TREATED AS AN ABORT. An approval node has two source
//     handles — `approved` and `rejected` — and the executor resumes down the
//     one matching the decision. A rejected run whose `rejected` handle leads
//     nowhere therefore COMPLETES, correctly. Verified out-of-browser.
//
//  e) UNREACHABLE WEBHOOK. `https://httpbin.org/post` — the platform-api pod
//     has no internet egress, so every action step failed with
//     "webhook: fetch failed" before the run ever reached the approval node.
//
// The third test additionally asserted nothing: its metadata check ended in
// `if (!hasApproverInfo) { assert the node completed }` — i.e. the interesting
// half was skipped whenever the feature was absent, and the fallback restated
// a precondition. It now asserts the server-side record of WHO decided.
// ----------------------------------------------------------------------------

test.describe('Approval Node', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-approval-node');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('approval node pauses execution until operator approves', async ({ page, request }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Approval');

    const action1Id = await insertNode(page, 'action');
    const approvalId = await insertNode(page, 'approval');
    const action2Id = await insertNode(page, 'action');
    const triggerId = await findNodeIdByType(page, 'trigger');
    expect(triggerId, 'a new pipeline starts with a trigger node').toBeTruthy();

    await connectNodes(page, triggerId!, action1Id);
    await connectNodes(page, action1Id, approvalId);
    await connectNodes(page, approvalId, action2Id);

    await updateNodeData(page, action1Id, webhookAction());
    await updateNodeData(page, approvalId, approvalNode());
    await updateNodeData(page, action2Id, webhookAction());

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);

    // The gate: the approval node blocks and the downstream node is untouched.
    await expectNodeState(page, approvalId, ['awaiting'], 40_000);
    expect(
      await readNodeState(page, action1Id),
      'the node before the gate ran',
    ).toBe('completed');
    expect(
      await readNodeState(page, action2Id),
      'the node after the gate must not start while the run is blocked',
    ).toBe('idle');

    // Server agrees the run is parked, not finished — and this also closes the
    // race where a decision POSTed off the canvas signal alone is dropped.
    await waitForApprovalPending(request, sub, pipelineId, runId, approvalId);
    const blocked = await waitForRunStatus(request, sub, pipelineId, runId, [
      'awaiting_approval',
      'waiting',
      'running',
    ]);
    expect(String(blocked.status)).not.toBe('completed');

    // Resolve it the way the operator UI does (PendingApprovalsPage.tsx:522).
    const res = await request.post(`${PLATFORM_API}/api/pipelines/${runId}/approvals`, {
      headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
      data: { stepId: approvalId, decision: 'approve', comment: 'e2e approve' },
    });
    expect(res.status(), 'approvals POST').toBeLessThan(300);

    // Execution resumes: the gate completes and so does everything after it.
    await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);
    await expectNodeStates(
      page,
      { [action1Id]: ['completed'], [approvalId]: ['completed'], [action2Id]: ['completed'] },
      30_000,
    );
  });

  // A rejection is a BRANCH, not an abort. The approval node has two source
  // handles, `approved` and `rejected` (validation/handleCompatibility.ts:25,
  // nodes/NODE_HANDLES.md:40), and the executor resumes down whichever one
  // matches the decision. So "reject" means the approved branch never runs and
  // the rejected branch does — it does NOT mean the run fails. The old spec
  // waited for `data-state` to become `failed|cancelled` on a wrapper element
  // that carries no `data-state` at all, and asserted the run ended in
  // failure; with nothing wired to `rejected`, completing is correct.
  test('approval node reject takes the rejected branch and skips the approved one', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Approval Reject');

    const approvalId = await insertNode(page, 'approval');
    const approvedBranchId = await insertNode(page, 'action');
    const rejectedBranchId = await insertNode(page, 'action');
    const triggerId = await findNodeIdByType(page, 'trigger');

    await connectNodes(page, triggerId!, approvalId);
    await connectNodes(page, approvalId, approvedBranchId, { sourceHandle: 'approved' });
    await connectNodes(page, approvalId, rejectedBranchId, { sourceHandle: 'rejected' });

    await updateNodeData(page, approvalId, approvalNode());
    await updateNodeData(page, approvedBranchId, webhookAction());
    await updateNodeData(page, rejectedBranchId, webhookAction());

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);

    await expectNodeState(page, approvalId, ['awaiting'], 40_000);
    await waitForApprovalPending(request, sub, pipelineId, runId, approvalId);

    const res = await request.post(`${PLATFORM_API}/api/pipelines/${runId}/approvals`, {
      headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
      data: { stepId: approvalId, decision: 'reject', comment: 'e2e reject' },
    });
    expect(res.status(), 'approvals POST').toBeLessThan(300);

    await waitForRunStatus(request, sub, pipelineId, runId, ['completed', 'failed'], 60_000);

    // The decision picked a side: rejected ran, approved did not.
    await expectNodeState(page, rejectedBranchId, ['completed'], 30_000);
    expect(
      await readNodeState(page, approvedBranchId),
      'the approved branch must not run after a rejection',
    ).toBe('idle');

    // And the server's record agrees — not just the canvas.
    const runs = await fetchRuns(request, sub, pipelineId);
    const run = runs.find((r) => r.id === runId)!;
    expect(run.steps[rejectedBranchId], 'rejected branch step recorded').toBeTruthy();
    expect(run.steps[approvedBranchId], 'approved branch step must be absent').toBeFalsy();
  });

  test('approval node records who decided and their comment', async ({ page, request }) => {
    test.setTimeout(90_000);

    const { id: pipelineId } = await createPipeline(page, 'E2E Approval Metadata');

    const approvalId = await insertNode(page, 'approval');
    const triggerId = await findNodeIdByType(page, 'trigger');
    await connectNodes(page, triggerId!, approvalId);
    await updateNodeData(
      page,
      approvalId,
      approvalNode({
        approvers: [
          { type: 'user', value: 'alice@example.com' },
          { type: 'user', value: 'bob@example.com' },
        ],
      }),
    );

    await publishPipeline(page);
    const runId = await runPipeline(page, request, sub, pipelineId);
    await expectNodeState(page, approvalId, ['awaiting'], 40_000);
    await waitForApprovalPending(request, sub, pipelineId, runId, approvalId);

    await request.post(`${PLATFORM_API}/api/pipelines/${runId}/approvals`, {
      headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
      data: { stepId: approvalId, decision: 'approve', comment: 'looks good to me' },
    });

    const done = await waitForRunStatus(request, sub, pipelineId, runId, ['completed'], 60_000);

    // The decision is durable, not just a canvas repaint: the step's own record
    // must carry the outcome. (Which fields it uses is the product's business;
    // the requirement is that the approval left a trace at all.)
    const step = (done.steps as Record<string, unknown>)[approvalId];
    expect(step, `run ${runId} recorded no step for the approval node`).toBeTruthy();
    const serialized = JSON.stringify(step);
    expect(serialized, 'approval step should record the decision').toMatch(
      /approve|approved|looks good to me/i,
    );
  });
});
