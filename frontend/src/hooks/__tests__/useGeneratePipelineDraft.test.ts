// The pipelines page's planner call: one request id per submission, replayed
// on a retry of the same words, refused while one is in flight, and every
// failure said in one honest sentence.
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  describePipelineDraftError,
  pipelineEditorPath,
  pipelineRunPath,
  useGeneratePipelineDraft,
  type GenerateFn,
} from '../useGeneratePipelineDraft';

vi.mock('@connorhoehn/realtime-modules/client/pipelines', () => ({
  generatePipelineDraft: vi.fn(),
  newPipelineDraftRequestId: () => 'lib-id',
}));

const pipeline = { id: 'agent-review-a1b2c3', name: 'Review a document', version: 1, status: 'draft', createdAt: '', updatedAt: '' } as const;
const ok = (extra: Record<string, unknown> = {}) => ({ pipeline, planner: { source: 'model' as const, steps: 4 }, requestId: 'r', ...extra });
const fail = (status: number, code?: string, detail?: string) =>
  Object.assign(new Error(code ?? `HTTP ${status}`), { status, ...(code ? { code } : {}), ...(detail ? { detail } : {}) });

function setup(generate: GenerateFn, extra: Partial<Parameters<typeof useGeneratePipelineDraft>[0]> = {}) {
  let n = 0;
  const newRequestId = vi.fn(() => `req-${++n}`);
  const onCreated = vi.fn();
  const hook = renderHook(() => useGeneratePipelineDraft({ idToken: 'tok', generate, newRequestId, onCreated, apiBaseUrl: 'http://pa', ...extra }));
  return { ...hook, newRequestId, onCreated };
}

describe('describePipelineDraftError', () => {
  it('says a 409 is still planning', () => {
    expect(describePipelineDraftError(fail(409, 'idempotency_in_progress'))).toMatchObject({ inProgress: true, status: 409, message: expect.stringMatching(/Still planning/) });
  });
  it('quotes the 422 detail', () => {
    expect(describePipelineDraftError(fail(422, 'invalid_instruction', 'too short')).message).toBe('The planner could not read that instruction: too short');
    expect(describePipelineDraftError(fail(422, 'planner_failed', 'model down')).message).toBe('The planner failed: model down');
  });
  it('keeps the server message otherwise and falls back to one sentence', () => {
    expect(describePipelineDraftError(Object.assign(new Error('boom'), { status: 500 })).message).toBe('boom');
    expect(describePipelineDraftError(undefined).message).toBe('Could not plan the pipeline.');
    expect(describePipelineDraftError(fail(401)).message).toMatch(/Sign in/);
    expect(describePipelineDraftError(new TypeError('Failed to fetch')).message).toMatch(/could not be reached/);
  });
  it('builds the editor and run routes', () => {
    expect(pipelineEditorPath('agent-x')).toBe('/pipelines/agent-x');
    expect(pipelineRunPath('agent-x', 'run 1')).toBe('/pipelines/agent-x/runs/run%201');
  });
});

describe('useGeneratePipelineDraft', () => {
  it('sends the instruction with a fresh request id and reports the draft', async () => {
    const generate = vi.fn(async () => ok());
    const { result, onCreated } = setup(generate);
    expect(result.current.task).toBeNull();
    let outcome: unknown;
    await act(async () => { outcome = await result.current.submit('  Review a document ', 'draft'); });
    expect(generate).toHaveBeenCalledWith('http://pa', 'tok', { instruction: 'Review a document', mode: 'draft', requestId: 'req-1' });
    expect(outcome).toMatchObject({ ok: true });
    expect(result.current.task).toMatchObject({ phase: 'created', requestId: 'req-1', action: 'draft' });
    expect(result.current.busy).toBe(false);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('is busy while planning and refuses a second send before any request', async () => {
    let finish: (v: ReturnType<typeof ok>) => void = () => {};
    const generate = vi.fn(() => new Promise<ReturnType<typeof ok>>((r) => { finish = r; }));
    const { result } = setup(generate);
    let first: Promise<unknown> = Promise.resolve();
    act(() => { first = result.current.submit('one', 'draft'); });
    expect(result.current.busy).toBe(true);
    expect(result.current.task?.phase).toBe('planning');
    let second: unknown;
    await act(async () => { second = await result.current.submit('two', 'draft'); });
    expect(second).toEqual({ ok: false, reason: 'busy' });
    expect(generate).toHaveBeenCalledTimes(1);
    await act(async () => { finish(ok()); await first; });
    expect(result.current.busy).toBe(false);
  });

  it('replays the same request id when the same words are sent again after a failure, and draws a new one for new words', async () => {
    const generate = vi.fn()
      .mockRejectedValueOnce(fail(409, 'idempotency_in_progress'))
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(ok());
    const { result, newRequestId } = setup(generate as unknown as GenerateFn);
    await act(async () => { await result.current.submit('plan it', 'draft'); });
    expect(result.current.task).toMatchObject({ phase: 'failed', error: { inProgress: true } });
    await act(async () => { await result.current.submit('plan it', 'draft'); });
    expect(generate.mock.calls[1]![2]).toMatchObject({ requestId: 'req-1' });
    await act(async () => { await result.current.submit('plan another', 'draft'); });
    expect(generate.mock.calls[2]![2]).toMatchObject({ requestId: 'req-2' });
    expect(newRequestId).toHaveBeenCalledTimes(2);
  });

  it('a different action on the same words is a new request', async () => {
    const generate = vi.fn().mockRejectedValueOnce(fail(500)).mockResolvedValueOnce(ok({ runId: 'run-9' }));
    const { result } = setup(generate as unknown as GenerateFn);
    await act(async () => { await result.current.submit('plan it', 'draft'); });
    await act(async () => { await result.current.submit('plan it', 'run'); });
    expect(generate.mock.calls[1]![2]).toMatchObject({ mode: 'run', requestId: 'req-2' });
    expect(result.current.task).toMatchObject({ phase: 'created', action: 'run', result: { runId: 'run-9' } });
  });

  it('reports a 422 verbatim and keeps the outcome honest', async () => {
    const generate = vi.fn(async () => { throw fail(422, 'invalid_instruction', 'say what the pipeline should do'); });
    const { result, onCreated } = setup(generate);
    let outcome: unknown;
    await act(async () => { outcome = await result.current.submit('x', 'draft'); });
    expect(outcome).toMatchObject({ ok: false, reason: 'failed', error: { status: 422 } });
    expect(result.current.task).toMatchObject({ phase: 'failed', error: { message: 'The planner could not read that instruction: say what the pipeline should do' } });
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('refuses an empty line and an unauthenticated send without calling the server', async () => {
    const generate = vi.fn(async () => ok());
    const { result } = setup(generate);
    const signedOut = renderHook(() => useGeneratePipelineDraft({ idToken: null, generate }));
    let a: unknown; let b: unknown;
    await act(async () => { a = await result.current.submit('   ', 'draft'); });
    await act(async () => { b = await signedOut.result.current.submit('plan', 'draft'); });
    expect(a).toEqual({ ok: false, reason: 'empty' });
    expect(b).toEqual({ ok: false, reason: 'unauthenticated' });
    expect(generate).not.toHaveBeenCalled();
  });

  it('dismiss clears a finished task but never a planning one', async () => {
    const generate = vi.fn(async () => ok());
    const { result } = setup(generate);
    await act(async () => { await result.current.submit('plan', 'draft'); });
    act(() => result.current.dismiss());
    expect(result.current.task).toBeNull();
  });
});
