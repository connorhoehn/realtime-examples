// frontend/src/api/__tests__/pipelineRuns.test.ts

import { describe, it, expect, vi, afterEach } from 'vitest';
import { listPipelineRuns, getPipelineRun } from '../pipelineRuns';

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
// listPipelineRuns()
// ---------------------------------------------------------------------------

describe('listPipelineRuns()', () => {
  it('fetches from the correct URL with no options', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ runs: [] }),
    );
    await listPipelineRuns('p1');
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/pipelines/p1/runs');
  });

  it('appends limit and cursor query params', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ runs: [] }),
    );
    await listPipelineRuns('p1', { limit: 10, cursor: 'tok123' });
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('limit=10');
    expect(url).toContain('cursor=tok123');
  });

  it('maps runId → id at the boundary', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        runs: [
          { runId: 'r1', status: 'succeeded', startedAt: '2026-01-01T00:01:00Z' },
          { runId: 'r2', status: 'failed', startedAt: '2026-01-01T00:00:00Z' },
        ],
      }),
    );

    const result = await listPipelineRuns('p1');

    expect(result.runs[0].id).toBe('r1');
    expect(result.runs[1].id).toBe('r2');
  });

  it('sorts runs most-recent first by startedAt', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        runs: [
          { runId: 'older', status: 'succeeded', startedAt: '2026-01-01T00:00:00Z' },
          { runId: 'newer', status: 'succeeded', startedAt: '2026-01-02T00:00:00Z' },
        ],
      }),
    );

    const result = await listPipelineRuns('p1');
    expect(result.runs[0].id).toBe('newer');
    expect(result.runs[1].id).toBe('older');
  });

  it('returns empty list on API error (graceful fallback)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network error'));
    const result = await listPipelineRuns('p1');
    expect(result.runs).toEqual([]);
  });

  it('returns empty list on non-ok response (graceful fallback)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Server Error', { status: 500 }),
    );
    const result = await listPipelineRuns('p1');
    expect(result.runs).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// getPipelineRun()
// ---------------------------------------------------------------------------

describe('getPipelineRun()', () => {
  it('fetches the v2 single-run endpoint and maps runId → id at the boundary', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        runId: 'r2',
        pipelineId: 'p1',
        status: 'failed',
        startedAt: '2026-01-01T00:00:00Z',
        triggeredBy: { userId: 'u1', triggerType: 'manual' },
      }),
    );
    const run = await getPipelineRun('p1', 'r2');
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v2/pipelines/p1/runs/r2');
    expect(run?.id).toBe('r2');
  });

  it('returns null on 404 response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('not found', { status: 404 }),
    );
    const run = await getPipelineRun('p1', 'not-here');
    expect(run).toBeNull();
  });

  it('returns null on fetch error (graceful fallback)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network error'));
    const run = await getPipelineRun('p1', 'r1');
    expect(run).toBeNull();
  });
});
