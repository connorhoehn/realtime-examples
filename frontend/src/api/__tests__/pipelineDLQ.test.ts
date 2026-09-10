// frontend/src/api/__tests__/pipelineDLQ.test.ts

import { PLATFORM_API_URL } from '../../utils/platformApi';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  awaitRedrivenBy,
  getRunRedrivenBy,
  listDLQEntries,
  purgeDLQEntries,
  redriveDLQEntries,
  runRetriggerPayload,
  toDlqEntry,
} from '../pipelineDLQ';
import type { RawDLQEntry } from '../pipelineDLQ';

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
// Fixture: the shape GET /api/pipelines/dlq really sends (platform-api
// enrichEntry over a distributed-core DLQ entry).
// ---------------------------------------------------------------------------

const FAILED_RUN_ID = '4b1c2d3e-0000-4000-8000-000000000001';

const RAW_RETRIGGER: RawDLQEntry = {
  envelope: {
    id: `run-failed:${FAILED_RUN_ID}`,
    body: {
      id: 'evt-1',
      type: 'pipeline:run:retrigger',
      payload: {
        pipelineId: 'call-transcription',
        failedRunId: FAILED_RUN_ID,
        triggerPayload: { recordingId: 'retry-demo-1' },
        triggeredBy: { triggerType: 'api' },
        error: { nodeId: 'transcribe', message: 'no composed file to transcribe yet' },
      },
      timestamp: 1_757_400_000_000,
      sourceNodeId: 'node-a',
    },
    enqueuedAtMs: 1_757_400_000_500,
    attemptCount: 2,
  },
  lastError: 'PipelineRunFailed: [transcribe] no composed file to transcribe yet',
  failedAtMs: 1_757_400_001_000,
  totalAttempts: 3,
  errorKind: 'PipelineRunFailed',
};

// ---------------------------------------------------------------------------
// toDlqEntry()
// ---------------------------------------------------------------------------

describe('toDlqEntry()', () => {
  it('maps the envelope shape into the inspector view model', () => {
    const e = toDlqEntry(RAW_RETRIGGER);
    expect(e.id).toBe(`run-failed:${FAILED_RUN_ID}`);
    expect(e.eventType).toBe('pipeline:run:retrigger');
    expect(e.payload).toEqual(RAW_RETRIGGER.envelope.body.payload);
    expect(e.failedAt).toBe(new Date(1_757_400_001_000).toISOString());
    expect(e.attempts).toBe(3);
    expect(e.lastError).toMatch(/^PipelineRunFailed: \[transcribe\]/);
    expect(e.errorKind).toBe('PipelineRunFailed');
  });

  it('falls back to envelope.attemptCount and enqueuedAtMs when the enrichment fields are absent', () => {
    const e = toDlqEntry({
      envelope: RAW_RETRIGGER.envelope,
      lastError: RAW_RETRIGGER.lastError,
      errorKind: RAW_RETRIGGER.errorKind,
    });
    expect(e.attempts).toBe(2);
    expect(e.failedAt).toBe(new Date(1_757_400_000_500).toISOString());
  });

  it('never yields an invalid date or a missing string', () => {
    const e = toDlqEntry({ envelope: { id: 'x', body: { type: 'y', payload: null } } });
    expect(Number.isFinite(new Date(e.failedAt).getTime())).toBe(true);
    expect(e.lastError).toBe('');
    expect(e.errorKind).toBeNull();
    expect(e.attempts).toBe(0);
  });
});

describe('runRetriggerPayload()', () => {
  it('returns the typed payload for pipeline:run:retrigger entries', () => {
    const run = runRetriggerPayload(toDlqEntry(RAW_RETRIGGER));
    expect(run?.pipelineId).toBe('call-transcription');
    expect(run?.failedRunId).toBe(FAILED_RUN_ID);
    expect(run?.error?.nodeId).toBe('transcribe');
  });

  it('returns null for other event types', () => {
    const e = toDlqEntry({ ...RAW_RETRIGGER, envelope: { ...RAW_RETRIGGER.envelope, body: { type: 'image:analyze', payload: { a: 1 } } } });
    expect(runRetriggerPayload(e)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// listDLQEntries()
// ---------------------------------------------------------------------------

describe('listDLQEntries()', () => {
  it('fetches from the correct URL with no options', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ items: [] }),
    );
    await listDLQEntries();
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/dlq`);
  });

  it('appends limit and cursor query params', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ items: [] }),
    );
    await listDLQEntries({ limit: 20, cursor: 'tok99' });
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('limit=20');
    expect(url).toContain('cursor=tok99');
  });

  it('appends errorKind and sinceMs query params', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ items: [] }),
    );
    await listDLQEntries({ errorKind: 'llm_auth', sinceMs: 86400000 });
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('errorKind=llm_auth');
    expect(url).toContain('sinceMs=86400000');
  });

  it('returns { items: [] } on 503 (graceful fallback)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 }),
    );
    const result = await listDLQEntries();
    expect(result.items).toEqual([]);
  });

  it('throws on non-ok, non-503 response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Unauthorized', { status: 401 }),
    );
    await expect(listDLQEntries()).rejects.toThrow(/Failed to fetch DLQ: 401/);
  });

  it('maps every item through toDlqEntry and carries nextCursor', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ items: [RAW_RETRIGGER], nextCursor: 'tok2' }),
    );
    const result = await listDLQEntries();
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe(`run-failed:${FAILED_RUN_ID}`);
    expect(result.items[0].eventType).toBe('pipeline:run:retrigger');
    expect(result.nextCursor).toBe('tok2');
  });
});

// ---------------------------------------------------------------------------
// redriveDLQEntries()
// ---------------------------------------------------------------------------

describe('redriveDLQEntries()', () => {
  it('POSTs to the correct URL', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: 0, failed: [] }),
    );
    await redriveDLQEntries(['m1']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/dlq/redrive`);
    expect(init.method).toBe('POST');
  });

  it('includes ids in the request body', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: 2, failed: [] }),
    );
    await redriveDLQEntries(['m1', 'm2']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.ids).toEqual(['m1', 'm2']);
  });

  it('includes resetAttempts: true when set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: 0, failed: [] }),
    );
    await redriveDLQEntries(['m1'], { resetAttempts: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.resetAttempts).toBe(true);
  });

  it('omits resetAttempts when not set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: 0, failed: [] }),
    );
    await redriveDLQEntries(['m1']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.resetAttempts).toBeUndefined();
  });

  it('includes preview: true when set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: 0, failed: [] }),
    );
    await redriveDLQEntries(['m1'], { preview: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.preview).toBe(true);
  });

  it('returns the count and the per-id failures (distributed-core RedriveResult)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: 1, failed: [{ id: 'missing', reason: 'not found' }] }),
    );
    const result = await redriveDLQEntries(['m1', 'missing']);
    expect(result.redriven).toBe(1);
    expect(result.failed).toEqual([{ id: 'missing', reason: 'not found' }]);
  });

  it('throws on non-ok response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Forbidden', { status: 403 }),
    );
    await expect(redriveDLQEntries(['m1'])).rejects.toThrow(/Redrive failed: 403/);
  });
});

// ---------------------------------------------------------------------------
// purgeDLQEntries()
// ---------------------------------------------------------------------------

describe('purgeDLQEntries()', () => {
  it('POSTs to the correct URL', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: 0 }),
    );
    await purgeDLQEntries(['m1']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/dlq/purge`);
    expect(init.method).toBe('POST');
  });

  it('includes ids in the request body', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: 1 }),
    );
    await purgeDLQEntries(['m1']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.ids).toEqual(['m1']);
  });

  it('includes preview: true when set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: 0 }),
    );
    await purgeDLQEntries(['m1'], { preview: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.preview).toBe(true);
  });

  it('omits preview when not set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: 0 }),
    );
    await purgeDLQEntries(['m1']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.preview).toBeUndefined();
  });

  it('returns the purged count (distributed-core PurgeResult)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: 2 }),
    );
    const result = await purgeDLQEntries(['m1', 'm2', 'gone']);
    expect(result.purged).toBe(2);
  });

  it('throws on non-ok response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );
    await expect(purgeDLQEntries(['m1'])).rejects.toThrow(/Purge failed: 500/);
  });
});

// ---------------------------------------------------------------------------
// getRunRedrivenBy() / awaitRedrivenBy()
// ---------------------------------------------------------------------------

describe('getRunRedrivenBy()', () => {
  it('GETs the run detail and returns redrivenBy', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ runId: FAILED_RUN_ID, status: 'failed', redrivenBy: ['new-1'] }),
    );
    const list = await getRunRedrivenBy('call-transcription', FAILED_RUN_ID);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/call-transcription/runs/${FAILED_RUN_ID}`);
    expect(list).toEqual(['new-1']);
  });

  it('unwraps a { run } envelope and returns [] on a non-ok response', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ run: { redrivenBy: ['a', 'b'] } }))
      .mockResolvedValueOnce(new Response('nope', { status: 404 }));
    expect(await getRunRedrivenBy('p', 'r')).toEqual(['a', 'b']);
    expect(await getRunRedrivenBy('p', 'r')).toEqual([]);
  });
});

describe('awaitRedrivenBy()', () => {
  it('polls until redrivenBy grows past the prior count and returns the newest id', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ redrivenBy: ['old'] }))
      .mockResolvedValueOnce(jsonResponse({ redrivenBy: ['old'] }))
      .mockResolvedValueOnce(jsonResponse({ redrivenBy: ['old', 'new-run'] }));
    const id = await awaitRedrivenBy('p', 'r', 1, { attempts: 5, intervalMs: 1 });
    expect(id).toBe('new-run');
  });

  it('returns null when the redriven run never appears', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ redrivenBy: [] }));
    const id = await awaitRedrivenBy('p', 'r', 0, { attempts: 3, intervalMs: 1 });
    expect(id).toBeNull();
  });
});
