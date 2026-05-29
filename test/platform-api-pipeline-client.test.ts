// test/platform-api-pipeline-client.test.ts
//
// Covers the runId → pipelineId caching behaviour of
// PlatformApiPipelineClient (resolves Week 3 reliability TODO in
// src/pipeline-bridge/platform-api-pipeline-client.ts).
//
// Before: getRun / getHistory always sent '/api/pipelines/_/runs/:runId...'
// because the gateway's PipelineService only plumbs runId. If platform-api
// ever validates :pipelineId against the stored run, that path 500s.
//
// After: the client remembers pipelineId from trigger() and from getRun()
// snapshot responses, and uses the real pipelineId in subsequent calls.
// Falls back to '_' only when truly unknown — preserving existing
// behaviour for callers that don't go through trigger first.

import { PlatformApiPipelineClient } from '../src/pipeline-bridge/platform-api-pipeline-client';

type FetchCall = { url: string; init?: RequestInit };

function makeFetchStub(responder: (url: string, init?: RequestInit) => {
  status?: number;
  body?: any;
}) {
  const calls: FetchCall[] = [];
  const stub = (async (url: any, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const { status = 200, body = {} } = responder(String(url), init);
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return body; },
      async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
    } as any;
  }) as unknown as typeof fetch;
  return { stub, calls };
}

describe('PlatformApiPipelineClient — pipelineId routing', () => {
  test('trigger() caches pipelineId, getRun() uses real pipelineId in URL', async () => {
    const { stub, calls } = makeFetchStub((url) => {
      if (url.endsWith('/runs') && url.includes('/pipelines/pipe-42/runs')) {
        return { status: 200, body: { runId: 'run-7' } };
      }
      if (url.includes('/pipelines/pipe-42/runs/run-7') && !url.endsWith('/history')) {
        return { status: 200, body: { runId: 'run-7', pipelineId: 'pipe-42', status: 'running' } };
      }
      return { status: 404, body: 'not found' };
    });

    const client = new PlatformApiPipelineClient({
      platformApiUrl: 'http://platform-api:3000',
      _fetch: stub,
    });

    const { runId } = await client.trigger('pipe-42', { steps: [] }, {}, 'user-1');
    expect(runId).toBe('run-7');

    const run = await client.getRun('run-7');
    expect(run.pipelineId).toBe('pipe-42');

    // The follow-up getRun MUST use the real pipelineId, not '_'.
    const getRunCall = calls.find(c =>
      c.init?.method === 'GET' && c.url.includes('/runs/run-7') && !c.url.endsWith('/history'),
    );
    expect(getRunCall).toBeDefined();
    expect(getRunCall!.url).toBe('http://platform-api:3000/api/pipelines/pipe-42/runs/run-7');
    expect(getRunCall!.url).not.toContain('/pipelines/_/');
  });

  test('getHistory() uses cached pipelineId from prior trigger()', async () => {
    const { stub, calls } = makeFetchStub((url) => {
      if (url.endsWith('/runs') && url.includes('/pipelines/pipe-99/runs')) {
        return { status: 200, body: { runId: 'run-h' } };
      }
      if (url.includes('/history')) {
        return { status: 200, body: [{ version: 1, eventType: 'pipeline.run.started' }] };
      }
      return { status: 404, body: '' };
    });

    const client = new PlatformApiPipelineClient({
      platformApiUrl: 'http://platform-api:3000',
      _fetch: stub,
    });

    await client.trigger('pipe-99', {}, {}, 'user-1');
    const events = await client.getHistory('run-h', 0);
    expect(events).toHaveLength(1);

    const historyCall = calls.find(c => c.url.includes('/history'));
    expect(historyCall).toBeDefined();
    expect(historyCall!.url).toBe(
      'http://platform-api:3000/api/pipelines/pipe-99/runs/run-h/history?fromVersion=0',
    );
    expect(historyCall!.url).not.toContain('/pipelines/_/');
  });

  test('getHistory() falls back to "_" when runId is unknown to cache', async () => {
    const { stub, calls } = makeFetchStub(() => ({
      status: 200,
      body: [],
    }));

    const client = new PlatformApiPipelineClient({
      platformApiUrl: 'http://platform-api:3000',
      _fetch: stub,
    });

    // No prior trigger() — cache is cold for this runId.
    await client.getHistory('orphan-run', 5);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'http://platform-api:3000/api/pipelines/_/runs/orphan-run/history?fromVersion=5',
    );
  });

  test('getRun() snapshot response populates cache for subsequent getHistory()', async () => {
    const { stub, calls } = makeFetchStub((url) => {
      if (url.includes('/runs/run-x') && !url.endsWith('/history')) {
        // First call: gateway doesn't know pipelineId yet, so it asks via '_'.
        // Response carries the real pipelineId.
        return { status: 200, body: { runId: 'run-x', pipelineId: 'pipe-xyz' } };
      }
      if (url.includes('/history')) {
        return { status: 200, body: [] };
      }
      return { status: 404, body: '' };
    });

    const client = new PlatformApiPipelineClient({
      platformApiUrl: 'http://platform-api:3000',
      _fetch: stub,
    });

    await client.getRun('run-x');       // cold call uses '_'
    await client.getHistory('run-x', 0); // should now use 'pipe-xyz'

    expect(calls[0].url).toBe('http://platform-api:3000/api/pipelines/_/runs/run-x');
    expect(calls[1].url).toBe(
      'http://platform-api:3000/api/pipelines/pipe-xyz/runs/run-x/history?fromVersion=0',
    );
  });

  test('_rememberPipelineId ignores empty/placeholder values', async () => {
    const { stub } = makeFetchStub(() => ({ status: 200, body: {} }));
    const client = new PlatformApiPipelineClient({
      platformApiUrl: 'http://platform-api:3000',
      _fetch: stub,
    });

    client._rememberPipelineId('run-1', '');
    client._rememberPipelineId('run-1', '_');
    client._rememberPipelineId('', 'pipe-1');

    // All three should be no-ops — internal lookup still returns '_'.
    // (Indirectly verified via getRun routing.)
    const { stub: stub2, calls: calls2 } = makeFetchStub(() => ({ status: 200, body: { runId: 'run-1' } }));
    (client as any).fetchImpl = stub2;
    await client.getRun('run-1');
    expect(calls2[0].url).toContain('/pipelines/_/runs/run-1');
  });
});
