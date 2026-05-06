// frontend/src/api/__tests__/pipelineRetry.test.ts

import { describe, it, expect, vi, afterEach } from 'vitest';
import { forceFail, retryFromNode } from '../pipelineRetry';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// forceFail()
// ---------------------------------------------------------------------------

describe('forceFail()', () => {
  it('POST to the correct force-fail URL', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ runId: 'r1', status: 'interrupted', hint: 'retry from failed step', at: '2026-01-01T00:00:00Z' }),
    );

    await forceFail('p1', 'r1');

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/pipelines/p1/runs/r1/force-fail');
    expect(init.method).toBe('POST');
  });

  it('returns the parsed response body', async () => {
    const body = { runId: 'r1', status: 'interrupted', hint: 'Use retry', at: '2026-01-01T00:00:00Z' };
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(body));

    const result = await forceFail('p1', 'r1');

    expect(result.runId).toBe('r1');
    expect(result.status).toBe('interrupted');
    expect(result.hint).toBe('Use retry');
  });

  it('throws on non-ok response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Run not found', { status: 404 }),
    );

    await expect(forceFail('p1', 'missing')).rejects.toThrow(/Force-fail failed: 404/);
  });

  it('throws on 400 (run not stuck)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Run has not been flagged as stuck', { status: 400 }),
    );

    await expect(forceFail('p1', 'r1')).rejects.toThrow(/Force-fail failed: 400/);
  });
});

// ---------------------------------------------------------------------------
// retryFromNode()
// ---------------------------------------------------------------------------

describe('retryFromNode()', () => {
  it('POST to the correct retry URL', async () => {
    const body = { newRunId: 'new-1', originalRunId: 'r1', pipelineId: 'p1', retryFromNodeId: 'n1', skippedNodes: [], at: '' };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(body));

    await retryFromNode('p1', 'r1', 'n1');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/pipelines/p1/runs/r1/retry/n1');
    expect(init.method).toBe('POST');
  });

  it('includes snapshotInput in body when set to true', async () => {
    const responseBody = { newRunId: 'new-1', originalRunId: 'r1', pipelineId: 'p1', retryFromNodeId: 'n1', skippedNodes: [], at: '' };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(responseBody));

    await retryFromNode('p1', 'r1', 'n1', undefined, true);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent.snapshotInput).toBe(true);
  });

  it('omits snapshotInput from body when not set', async () => {
    const responseBody = { newRunId: 'new-1', originalRunId: 'r1', pipelineId: 'p1', retryFromNodeId: 'n1', skippedNodes: [], at: '' };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(responseBody));

    await retryFromNode('p1', 'r1', 'n1');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent.snapshotInput).toBeUndefined();
  });

  it('passes custom inputs in the body', async () => {
    const responseBody = { newRunId: 'new-1', originalRunId: 'r1', pipelineId: 'p1', retryFromNodeId: 'n1', skippedNodes: [], at: '' };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(responseBody));

    await retryFromNode('p1', 'r1', 'n1', { key: 'value' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent.inputs).toEqual({ key: 'value' });
  });

  it('returns the parsed response body', async () => {
    const responseBody = { newRunId: 'new-run', originalRunId: 'r1', pipelineId: 'p1', retryFromNodeId: 'n1', skippedNodes: ['n0'], at: '2026-01-01T00:00:00Z' };
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(responseBody));

    const result = await retryFromNode('p1', 'r1', 'n1');

    expect(result.newRunId).toBe('new-run');
    expect(result.skippedNodes).toEqual(['n0']);
  });

  it('throws on non-ok response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Node not found', { status: 400 }),
    );

    await expect(retryFromNode('p1', 'r1', 'missing-node')).rejects.toThrow(/Failed to retry from node missing-node: 400/);
  });
});
