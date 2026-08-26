// GATE (2026-08-25): approving a pipeline run RESUMES it; rejecting HALTS it.
//
// Before this gate, the approval feature was entirely decorative while
// reporting success. `PipelineExecutor.execApproval` completed with
// `sourceHandle: 'approved' | 'rejected'`, but the traversal matched outgoing
// edges with a strict `e.sourceHandle === handle`. Any pipeline wiring the
// approval onward with a plain `'out'` edge — which is what every
// programmatic builder emits by default — matched NOTHING. The branch died
// silently, the run settled `completed`, and approve and reject produced
// byte-identical outcomes: two steps, no downstream work, green either way.
//
// This spec bites on the SIDE EFFECT, not the status. It builds
// trigger → approval → post-comment twice, approves one and rejects the
// other, and asserts a real comment row exists after the approve and does
// NOT exist after the reject. It also pins the second half of the bug: a
// rejected run must carry its own terminal `rejected` status with the
// decision attached, or the Runs list calls it "Completed".
//
// API-only: no browser page. platform-api direct at :13001.

import { expect, test } from '@playwright/test';
import { mintDevJwt } from '../../fixtures/identity';

const PLATFORM_API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';

interface DocComment {
  commentId?: string;
  text: string;
  userId?: string;
  sectionId?: string;
}

interface PendingApprovalRow {
  runId: string;
  pipelineId: string;
  stepId: string;
  pipelineName?: string;
  stepName?: string;
  upstream?: { stepId: string; name: string; type: string; output?: unknown }[];
}

interface RunSnapshot {
  status?: string;
  steps?: Record<string, { status?: string; output?: unknown }>;
  rejection?: { stepId: string; userId: string; comment?: string; at: string };
}

const APPROVAL_STEP_ID = 'n-approval';
const COMMENT_STEP_ID = 'n-comment';

/**
 * trigger → approval → post-comment.
 *
 * `approvalEdgeHandle` is the load-bearing knob: 'out' reproduces the exact
 * wiring that used to dead-end, 'approved' is the explicitly-labelled form.
 */
function buildDefinition(opts: {
  pipelineId: string;
  documentId: string;
  marker: string;
  approvalEdgeHandle: 'out' | 'approved';
}) {
  const now = new Date().toISOString();
  return {
    id: opts.pipelineId,
    name: 'e2e approval resume/halt gate',
    version: 1,
    status: 'draft',
    nodes: [
      {
        id: 'n-trigger',
        type: 'trigger',
        position: { x: 0, y: 0 },
        data: { type: 'trigger', triggerType: 'manual' },
      },
      {
        id: APPROVAL_STEP_ID,
        type: 'approval',
        position: { x: 260, y: 0 },
        data: {
          type: 'approval',
          approvers: [{ type: 'role', value: 'operator' }],
          requiredCount: 1,
          message: 'Approve the e2e gate?',
        },
      },
      {
        id: COMMENT_STEP_ID,
        type: 'action',
        position: { x: 520, y: 0 },
        data: {
          type: 'action',
          actionType: 'post-comment',
          config: { documentId: opts.documentId, sectionId: 'general', body: opts.marker },
        },
      },
    ],
    edges: [
      {
        id: 'e-1',
        source: 'n-trigger',
        sourceHandle: 'out',
        target: APPROVAL_STEP_ID,
        targetHandle: 'in',
      },
      {
        id: 'e-2',
        source: APPROVAL_STEP_ID,
        sourceHandle: opts.approvalEdgeHandle,
        target: COMMENT_STEP_ID,
        targetHandle: 'in',
      },
    ],
    createdAt: now,
    updatedAt: now,
    createdBy: 'e2e',
  };
}

async function publishPipeline(
  authed: Record<string, string>,
  idToken: string,
  def: ReturnType<typeof buildDefinition>,
): Promise<void> {
  const putRes = await fetch(`${PLATFORM_API}/api/pipelines/defs/${def.id}`, {
    method: 'PUT',
    headers: authed,
    body: JSON.stringify(def),
  });
  expect(putRes.ok, `definition PUT failed: ${putRes.status}`).toBe(true);

  const pubRes = await fetch(`${PLATFORM_API}/api/pipelines/defs/${def.id}/publish`, {
    method: 'POST',
    headers: authed,
  });
  expect(pubRes.ok, `definition publish failed: ${pubRes.status}`).toBe(true);

  await expect
    .poll(
      async () => {
        const r = await fetch(`${PLATFORM_API}/api/pipelines/defs/${def.id}`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!r.ok) return 'missing';
        return ((await r.json()) as { status?: string }).status ?? 'unknown';
      },
      { timeout: 10_000 },
    )
    .toBe('published');
}

async function triggerRun(
  authed: Record<string, string>,
  pipelineId: string,
): Promise<string> {
  const res = await fetch(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs`, {
    method: 'POST',
    headers: authed,
    body: JSON.stringify({ triggerPayload: { source: 'e2e-approval-gate' } }),
  });
  expect(res.ok, `trigger failed: ${res.status}`).toBe(true);
  const { runId } = (await res.json()) as { runId: string };
  expect(runId, 'trigger returned no runId').toBeTruthy();
  return runId;
}

/** Block until the run is parked on its approval gate. */
async function waitForPendingApproval(
  idToken: string,
  runId: string,
): Promise<PendingApprovalRow> {
  let row: PendingApprovalRow | undefined;
  await expect
    .poll(
      async () => {
        const r = await fetch(`${PLATFORM_API}/api/pipelines/approvals`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!r.ok) return false;
        const body = (await r.json()) as { approvals?: PendingApprovalRow[] };
        row = (body.approvals ?? []).find((a) => a.runId === runId);
        return Boolean(row);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return row!;
}

async function resolveApproval(
  authed: Record<string, string>,
  runId: string,
  decision: 'approve' | 'reject',
  comment: string,
): Promise<void> {
  const res = await fetch(`${PLATFORM_API}/api/pipelines/${runId}/approvals`, {
    method: 'POST',
    headers: authed,
    body: JSON.stringify({ stepId: APPROVAL_STEP_ID, decision, comment }),
  });
  expect(res.ok, `${decision} POST failed: ${res.status}`).toBe(true);
}

async function fetchRun(
  idToken: string,
  pipelineId: string,
  runId: string,
): Promise<RunSnapshot> {
  const r = await fetch(
    `${PLATFORM_API}/api/pipelines/${pipelineId}/runs/${runId}`,
    { headers: { Authorization: `Bearer ${idToken}` } },
  );
  if (!r.ok) return {};
  return (await r.json()) as RunSnapshot;
}

async function findComment(
  idToken: string,
  documentId: string,
  marker: string,
): Promise<DocComment | null> {
  const r = await fetch(`${PLATFORM_API}/api/documents/${documentId}/comments`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!r.ok) return null;
  const body = (await r.json()) as { comments?: DocComment[] };
  return (body.comments ?? []).find((c) => c.text === marker) ?? null;
}

test.describe('pipelines/approval-resume-and-halt', () => {
  test.setTimeout(150_000);

  test('approve resumes the downstream action; reject halts it', async () => {
    const { idToken } = mintDevJwt('hank', { isolated: true });
    const stamp = Date.now().toString(36);
    const authed: Record<string, string> = {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    };

    // ONE pipeline, TWO runs. Using the same definition for both decisions is
    // the whole point: any difference in outcome has to come from the
    // decision, not from the graph.
    const pipelineId = `e2e-approval-gate-${stamp}`;
    const documentId = `e2e-approval-doc-${stamp}`;
    const marker = `approval gate side effect ${stamp}`;

    // 'out', not 'approved' — the wiring that used to dead-end silently.
    await publishPipeline(
      authed,
      idToken,
      buildDefinition({ pipelineId, documentId, marker, approvalEdgeHandle: 'out' }),
    );

    try {
      // ---- REJECT FIRST, so a stray comment can't be blamed on ordering ----
      const rejectRunId = await triggerRun(authed, pipelineId);
      await waitForPendingApproval(idToken, rejectRunId);
      await resolveApproval(authed, rejectRunId, 'reject', 'e2e says no');

      await expect
        .poll(async () => (await fetchRun(idToken, pipelineId, rejectRunId)).status, {
          timeout: 30_000,
        })
        // A rejected run is terminal but NOT a success. It used to land on
        // `completed`, indistinguishable from an approval.
        .toBe('rejected');

      const rejectedRun = await fetchRun(idToken, pipelineId, rejectRunId);
      expect(
        rejectedRun.steps?.[COMMENT_STEP_ID],
        'the downstream action RAN on a rejected approval — reject must halt, ' +
          'and a generic `out` edge is never a reject fallback',
      ).toBeUndefined();
      expect(rejectedRun.rejection?.comment).toBe('e2e says no');
      expect(rejectedRun.rejection?.stepId).toBe(APPROVAL_STEP_ID);
      expect(rejectedRun.rejection?.userId).toBeTruthy();

      // The approval step itself must say what was decided and by whom.
      const rejectedStep = rejectedRun.steps?.[APPROVAL_STEP_ID]?.output as
        | { decision?: string; decidedBy?: string; comment?: string }
        | undefined;
      expect(rejectedStep?.decision).toBe('reject');
      expect(rejectedStep?.decidedBy).toBeTruthy();
      expect(rejectedStep?.comment).toBe('e2e says no');

      // THE SIDE EFFECT THAT MUST NOT EXIST.
      expect(
        await findComment(idToken, documentId, marker),
        'a comment landed after a REJECTED approval',
      ).toBeNull();

      // ---- NOW APPROVE ----
      const approveRunId = await triggerRun(authed, pipelineId);
      const queueRow = await waitForPendingApproval(idToken, approveRunId);

      // The queue must be DECIDABLE: an approver seeing only raw uuids
      // ("Pipeline 4d8bb9fe / Step f85c44e2…") cannot make an informed call.
      expect(queueRow.pipelineName, 'approvals queue served no pipeline name').toBe(
        'e2e approval resume/halt gate',
      );
      expect(queueRow.stepName, 'approvals queue served no step name').toBeTruthy();
      expect(
        queueRow.upstream?.some((u) => u.type === 'trigger'),
        'approvals queue served no upstream step output to review',
      ).toBe(true);

      await resolveApproval(authed, approveRunId, 'approve', 'e2e says ship it');

      // THE SIDE EFFECT THAT MUST EXIST.
      let found: DocComment | null = null;
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline && !found) {
        found = await findComment(idToken, documentId, marker);
        if (!found) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      expect(
        found,
        'approving did NOT resume the run — the post-comment action never ran. ' +
          'This is the original bug: the approval branch dead-ended and the run ' +
          'went green having done nothing.',
      ).toBeTruthy();

      const approvedRun = await fetchRun(idToken, pipelineId, approveRunId);
      expect(approvedRun.status).toBe('completed');
      expect(approvedRun.rejection).toBeUndefined();
      expect(approvedRun.steps?.[COMMENT_STEP_ID]?.status).toBe('completed');
      const approvedStep = approvedRun.steps?.[APPROVAL_STEP_ID]?.output as
        | { decision?: string; comment?: string }
        | undefined;
      expect(approvedStep?.decision).toBe('approve');
      expect(approvedStep?.comment).toBe('e2e says ship it');
    } finally {
      await fetch(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`, {
        method: 'DELETE',
        headers: authed,
      }).catch(() => {});
    }
  });
});
