// The adapter over realtime-modules' usePipelineRunStatus: the app's socket
// goes in as the transport, platform-api's origin as the snapshot source, and
// the library's untyped `result` comes out as the card's typed one. The step
// narration and the frame/snapshot merge are the library's and tested there.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { approveRun, requestAgentEdit, toAgentRunStatus, useAgentRunStatus } from '../useAgentRunStatus';
import { PLATFORM_API_URL } from '../../utils/platformApi';

const h = vi.hoisted(() => ({
  usePipelineRunStatus: vi.fn(),
  socket: null as null | { sendMessage: ReturnType<typeof vi.fn>; onMessage: ReturnType<typeof vi.fn> },
}));

vi.mock('@connorhoehn/realtime-modules/client/pipelines', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePipelineRunStatus: (...args: unknown[]) => h.usePipelineRunStatus(...args),
}));
vi.mock('../../contexts/WebSocketContext', () => ({
  useWebSocketContextOptional: () => h.socket,
}));

afterEach(() => {
  vi.restoreAllMocks();
  h.usePipelineRunStatus.mockReset();
  h.socket = null;
});

describe('useAgentRunStatus', () => {
  it('hands the library the app socket as its transport and platform-api as the snapshot source', () => {
    h.socket = { sendMessage: vi.fn(), onMessage: vi.fn() };
    h.usePipelineRunStatus.mockReturnValue(() => undefined);
    const runs = [{ runId: 'r1', pipelineId: 'document-agent-edit' }];
    renderHook(() => useAgentRunStatus(runs, 'tok'));
    const [passedRuns, opts] = h.usePipelineRunStatus.mock.calls[0] as [unknown, { apiBaseUrl: string; idToken: string | null; transport: { send: unknown; onMessage: unknown } | null }];
    expect(passedRuns).toBe(runs);
    expect(opts.apiBaseUrl).toBe(PLATFORM_API_URL);
    expect(opts.idToken).toBe('tok');
    expect(opts.transport?.send).toBe(h.socket.sendMessage);
    expect(opts.transport?.onMessage).toBe(h.socket.onMessage);
  });

  it('passes a NULL transport without a socket, so the library does not reach for a provider the app never mounts', () => {
    h.usePipelineRunStatus.mockReturnValue(() => undefined);
    renderHook(() => useAgentRunStatus([], null));
    const [, opts] = h.usePipelineRunStatus.mock.calls[0] as [unknown, { transport: unknown }];
    expect(opts.transport).toBeNull();
  });

  it('types the result the library reports as unknown, and drops one the card cannot open', () => {
    h.usePipelineRunStatus.mockReturnValue((runId: string) => (
      runId === 'r1'
        ? { phase: 'completed', detail: 'Done', result: { kind: 'document', documentId: 'doc-1' } }
        : runId === 'r2'
          ? { phase: 'completed', result: { kind: 'mystery' } }
          : undefined
    ));
    const { result } = renderHook(() => useAgentRunStatus([{ runId: 'r1', pipelineId: 'p' }], 'tok'));
    expect(result.current('r1')).toEqual({ phase: 'completed', detail: 'Done', result: { kind: 'document', documentId: 'doc-1' } });
    expect(result.current('r2')).toEqual({ phase: 'completed' });
    expect(result.current('r3')).toBeUndefined();
  });
});

describe('toAgentRunStatus', () => {
  it('keeps every phase the card knows, including approval and rejection', () => {
    expect(toAgentRunStatus({ phase: 'awaiting_approval', approvalStepId: 'approve', detail: 'The plan deletes 1 block.' }))
      .toEqual({ phase: 'awaiting_approval', approvalStepId: 'approve', detail: 'The plan deletes 1 block.' });
    expect(toAgentRunStatus({ phase: 'rejected', detail: 'Rejected by dev-grace' })).toEqual({ phase: 'rejected', detail: 'Rejected by dev-grace' });
    expect(toAgentRunStatus(undefined)).toBeUndefined();
  });

  it('passes the expanded card\'s details and a no-op flag straight through', () => {
    const details = {
      steps: [{ id: 'read', label: 'Reading the document', status: 'completed' as const }, { id: 'plan', label: 'Planning the edit', status: 'running' as const }],
      ops: [{ op: 'setTitle', text: 'Roadmap v2' }],
      document: { id: 'doc-1', title: 'Roadmap', snippet: 'Q3 goals…' },
      startedAt: '2026-09-10T10:00:00Z',
      completedAt: '2026-09-10T10:00:04Z',
      error: undefined,
    };
    const status = toAgentRunStatus({ phase: 'completed', detail: 'Nothing to change', noop: true, details, result: { kind: 'document', documentId: 'doc-1' } });
    expect(status?.noop).toBe(true);
    expect(status?.details).toBe(details);
    expect(status?.result).toEqual({ kind: 'document', documentId: 'doc-1' });
    // A run that reports neither leaves both off, so the card's two-line default stands.
    const bare = toAgentRunStatus({ phase: 'running', stepLabel: 'Reading…' });
    expect(bare).not.toHaveProperty('noop');
    expect(bare).not.toHaveProperty('details');
  });

  it('reads panel and link results', () => {
    expect(toAgentRunStatus({ phase: 'completed', result: { kind: 'panel', panel: { kind: 'graph', id: 'g1', title: 'Experts' } } })?.result)
      .toEqual({ kind: 'panel', panel: { kind: 'graph', id: 'g1', title: 'Experts' } });
    expect(toAgentRunStatus({ phase: 'completed', result: { kind: 'link', href: 'https://x/y' } })?.result).toEqual({ kind: 'link', href: 'https://x/y' });
  });
});

describe('requestAgentEdit', () => {
  it('POSTs the instruction to the document agent-edit route with the bearer', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ runId: 'r1', pipelineId: 'document-agent-edit', documentId: 'doc-1', agent: { userId: 'agent:haiku', displayName: 'Haiku' } }), { status: 202 }),
    );
    const run = await requestAgentEdit('tok', { documentId: 'doc-1', instruction: 'shorter', chatChannel: 'room:design', requestedByName: 'Ada' });
    expect(run.runId).toBe('r1');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/documents/doc-1/agent-edit`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ instruction: 'shorter', chatChannel: 'room:design', requestedByName: 'Ada' });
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

describe('reviewRun', () => {
  it('POSTs the suggestion decision to the run\'s review route, server-side apply asked for', async () => {
    const { reviewRun } = await import('../useAgentRunStatus');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ runId: 'r1', pipelineId: 'document-agent-edit', review: { decision: 'accept', by: 'u-ada', byName: 'Ada', at: 't', suggestionKey: 'agent:haiku@r1', documentId: 'doc-1' } }), { status: 200 }),
    );
    const out = await reviewRun('tok', { pipelineId: 'document-agent-edit', runId: 'r1', decision: 'accept', suggestionKey: 'agent:haiku@r1', documentId: 'doc-1', byName: 'Ada', applyServerSide: true });
    expect(out.review.decision).toBe('accept');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/document-agent-edit/runs/r1/review`);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'accept', suggestionKey: 'agent:haiku@r1', documentId: 'doc-1', byName: 'Ada', applyServerSide: true });
  });

  it('keeps a run\'s suggestion and review on the card status', () => {
    const status = toAgentRunStatus({ phase: 'completed', suggestion: { key: 'agent:haiku@r1', documentId: 'doc-1', applied: 3 }, review: { decision: 'reject', by: 'u-bob', at: 't' } });
    expect(status?.suggestion).toEqual({ key: 'agent:haiku@r1', documentId: 'doc-1', applied: 3 });
    expect(status?.review).toEqual({ decision: 'reject', by: 'u-bob', at: 't' });
  });
});
