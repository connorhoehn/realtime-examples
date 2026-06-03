// frontend/src/api/__tests__/judgments.test.ts
//
// Unit tests for the judgment data-plane API client.

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  fetchJudgmentRawText,
  fetchJudgmentAggregates,
  judgmentApi,
} from '../judgments';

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
// fetchJudgmentRawText
// ---------------------------------------------------------------------------

describe('fetchJudgmentRawText()', () => {
  it('hits /api/judgments/:id/raw-text and returns the body', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ judgmentId: 'jdg_1', rawModelText: 'the body' }),
    );
    const body = await fetchJudgmentRawText('jdg_1');
    expect(body).toBe('the body');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/judgments/jdg_1/raw-text');
    expect(init.credentials).toBe('include');
  });

  it('URL-encodes the judgmentId', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ judgmentId: 'a/b', rawModelText: '' }),
    );
    await fetchJudgmentRawText('a/b');
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/judgments/a%2Fb/raw-text');
  });

  it('returns null on 404 (no body available)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('', { status: 404 }),
    );
    expect(await fetchJudgmentRawText('jdg_missing')).toBeNull();
  });

  it('throws on 500 / other transport errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('', { status: 500, statusText: 'Server Error' }),
    );
    await expect(fetchJudgmentRawText('jdg_1')).rejects.toThrow(/500/);
  });
});

// ---------------------------------------------------------------------------
// fetchJudgmentAggregates
// ---------------------------------------------------------------------------

describe('fetchJudgmentAggregates()', () => {
  it('builds the URL with pipelineId + since/until/limit query params', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ items: [] }),
    );
    await fetchJudgmentAggregates({
      pipelineId: 'pl_1',
      since: '2026-06-01',
      until: '2026-06-07',
      limit: 7,
    });
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/judgments/aggregates?pipelineId=pl_1&since=2026-06-01&until=2026-06-07&limit=7');
  });

  it('builds the URL with rubricId only', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ items: [] }),
    );
    await fetchJudgmentAggregates({ rubricId: 'rubric.helpfulness' });
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/judgments/aggregates?rubricId=rubric.helpfulness');
  });

  it('returns the parsed response envelope', async () => {
    const items = [
      {
        aggregateKey: 'k',
        pipelineId: 'pl_1',
        rubricId: 'r1',
        dayBucket: '2026-06-01',
        numJudgments: 1,
        numPassed: 1,
        numFailed: 0,
        sumOverallScore: 0.8,
        sumTokensIn: 100,
        sumTokensOut: 20,
        sumCostUsd: 0.001,
        firstJudgedAt: 't',
        lastJudgedAt: 't',
      },
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ items }));
    const result = await fetchJudgmentAggregates({ pipelineId: 'pl_1' });
    expect(result.items).toEqual(items);
  });

  it('surfaces the server error message on 400', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ error: 'one of `pipelineId` or `rubricId` is required' }, 400),
    );
    await expect(fetchJudgmentAggregates({})).rejects.toThrow(/pipelineId/);
  });

  it('throws with status when server returns non-JSON error body', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('not json', { status: 500 }),
    );
    await expect(fetchJudgmentAggregates({ pipelineId: 'pl_1' })).rejects.toThrow(/500/);
  });
});

// ---------------------------------------------------------------------------
// judgmentApi singleton (satisfies JudgmentApi contract)
// ---------------------------------------------------------------------------

describe('judgmentApi', () => {
  it('exposes both fetcher methods bound to the module exports', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ judgmentId: 'jdg_1', rawModelText: 'x' }),
    );
    expect(await judgmentApi.fetchRawText('jdg_1')).toBe('x');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ items: [] }));
    const r = await judgmentApi.fetchAggregates({ pipelineId: 'pl_1' });
    expect(r.items).toEqual([]);
  });
});
