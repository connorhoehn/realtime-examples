// The card's status from what the run says — live frames and the snapshot —
// including the two things that are new: a run paused for approval (with the
// step a decision goes to) and a step being retried.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { statusFromEvent, statusFromSnapshot, approveRun, retryLabel, stepLabelFor } from '../useAgentRunStatus';
import { PLATFORM_API_URL } from '../../utils/platformApi';

afterEach(() => vi.restoreAllMocks());

describe('statusFromEvent', () => {
  it('narrates the document pipeline step by step', () => {
    expect(statusFromEvent('pipeline.run.started', { runId: 'r' }, undefined)).toEqual({ phase: 'running' });
    expect(statusFromEvent('pipeline.step.started', { runId: 'r', stepId: 'review' }, undefined)).toEqual({ phase: 'running', stepLabel: 'Checking the plan' });
    expect(statusFromEvent('pipeline.step.started', { runId: 'r', stepId: 'plan' }, undefined, 'diagram-generate')).toEqual({ phase: 'running', stepLabel: 'Sketching the diagram (Haiku)…' });
    expect(statusFromEvent('pipeline.step.started', { runId: 'r', stepId: 'read-history' }, undefined, 'conversation-summarize')).toEqual({ phase: 'running', stepLabel: 'Reading the conversation' });
  });

  it('a review that needs a person keeps its reason, and the approval request pauses the card on the approval step', () => {
    const afterReview = statusFromEvent('pipeline.step.completed', { runId: 'r', stepId: 'review', output: { needsApproval: true, reason: 'The plan deletes 1 block.', opCount: 1 } }, undefined);
    expect(afterReview).toEqual({ phase: 'running', stepLabel: 'Waiting for approval', detail: 'The plan deletes 1 block.' });
    expect(statusFromEvent('pipeline.step.completed', { runId: 'r', stepId: 'review', output: { needsApproval: false } }, undefined)).toBeUndefined();
    expect(statusFromEvent('pipeline.approval.requested', { runId: 'r', stepId: 'approve', approvers: [] }, afterReview))
      .toEqual({ phase: 'awaiting_approval', approvalStepId: 'approve', detail: 'The plan deletes 1 block.' });
  });

  it('a retry is narrated as one; the first attempt is not', () => {
    expect(statusFromEvent('pipeline.step.attempt.started', { runId: 'r', stepId: 'apply', attemptNumber: 1 }, undefined)).toBeUndefined();
    expect(statusFromEvent('pipeline.step.attempt.started', { runId: 'r', stepId: 'apply', attemptNumber: 2 }, undefined))
      .toEqual({ phase: 'running', stepLabel: 'Applying the edit as a collaborator… · Retrying — attempt 2' });
    expect(statusFromEvent('pipeline.step.attempt.started', { runId: 'r', stepId: 'apply', attemptNumber: 3, maxAttempts: 3 }, undefined)?.stepLabel).toContain('attempt 3 of 3');
  });

  it('a rejected run names who rejected it', () => {
    expect(statusFromEvent('pipeline.run.completed', { runId: 'r', status: 'rejected', rejection: { stepId: 'approve', userId: 'dev-grace', at: 't' } }, undefined))
      .toEqual({ phase: 'rejected', detail: 'Rejected by dev-grace' });
    expect(statusFromEvent('pipeline.run.completed', { runId: 'r', status: 'rejected', rejection: { userId: 'system:timeout' } }, undefined)?.detail).toBe('Rejected — nobody approved in time');
    expect(statusFromEvent('pipeline.run.completed', { runId: 'r', status: 'rejected' }, undefined)?.detail).toBe('Rejected');
    expect(statusFromEvent('pipeline.run.completed', { runId: 'r', output: { steps: { apply: { applied: 1 } } } }, undefined)).toEqual({ phase: 'completed', detail: '1 change applied' });
  });
});

describe('statusFromSnapshot', () => {
  const steps = { trigger: { status: 'completed' }, read: { status: 'completed' }, plan: { status: 'completed' }, review: { status: 'completed', output: { needsApproval: true, reason: 'The plan deletes 1 block.', opCount: 1 } }, approve: { status: 'awaiting' } };

  it('a run waiting for approval says why and where the decision goes', () => {
    expect(statusFromSnapshot({ status: 'awaiting_approval', currentStepIds: ['approve'], steps }))
      .toEqual({ phase: 'awaiting_approval', approvalStepId: 'approve', detail: 'The plan deletes 1 block.' });
  });

  it('a retrying step shows attempt N of M when the definition snapshot knows M', () => {
    const snap = {
      status: 'running', currentStepIds: ['apply'],
      steps: { apply: { status: 'running', attempts: [{ attemptNumber: 1, error: 'boom' }, { attemptNumber: 2 }] } },
      pipelineDefinitionSnapshot: { nodes: [{ id: 'apply', data: { retryPolicy: { maxAttempts: 3 } } }] },
    };
    expect(statusFromSnapshot(snap)?.stepLabel).toBe('Applying the edit as a collaborator… · Retrying — attempt 2 of 3');
    expect(statusFromSnapshot({ ...snap, pipelineDefinitionSnapshot: undefined })?.stepLabel).toBe('Applying the edit as a collaborator… · Retrying — attempt 2');
    expect(statusFromSnapshot({ status: 'running', currentStepIds: ['apply'], steps: { apply: { status: 'running', attempts: [{ attemptNumber: 1 }] } } })).toEqual({ phase: 'running', stepLabel: 'Applying the edit as a collaborator…' });
  });

  it('terminal states', () => {
    expect(statusFromSnapshot({ status: 'rejected', rejection: { userId: 'dev-grace', comment: 'not now' } })).toEqual({ phase: 'rejected', detail: 'Rejected by dev-grace — not now' });
    expect(statusFromSnapshot({ status: 'completed', steps: { apply: { status: 'completed', output: { applied: 0, reason: 'nothing to do' } } } })).toEqual({ phase: 'completed', detail: 'nothing to do' });
    expect(statusFromSnapshot({ status: 'failed', error: { message: 'gateway down' } })).toEqual({ phase: 'failed', detail: 'gateway down' });
    expect(statusFromSnapshot({ status: 'pending' })).toBeUndefined();
  });
});

describe('approveRun', () => {
  it('POSTs the decision to platform-api with the bearer', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 204 }));
    await approveRun('tok', { runId: 'r1', stepId: 'approve', decision: 'approve' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/r1/approvals`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ stepId: 'approve', decision: 'approve' });
  });

  it('surfaces the server\'s reason on failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ error: 'not an approver' }), { status: 403 }));
    await expect(approveRun('tok', { runId: 'r1', stepId: 'approve', decision: 'reject', comment: 'no' })).rejects.toThrow('not an approver');
  });
});

describe('labels', () => {
  it('retryLabel and stepLabelFor', () => {
    expect(retryLabel(2)).toBe('Retrying — attempt 2');
    expect(retryLabel(2, 3)).toBe('Retrying — attempt 2 of 3');
    expect(stepLabelFor('approve')).toBe('Waiting for approval');
    expect(stepLabelFor('unknown-step')).toBe('unknown-step');
    expect(stepLabelFor('publish', 'conversation-summarize')).toBe('Posting to the conversation');
    expect(stepLabelFor('publish')).toBe('Publishing the transcript');
  });
});
