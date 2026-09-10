// frontend/src/api/__tests__/pipelineDLQ.test.ts

import { PLATFORM_API_URL } from '../../utils/platformApi';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { listDLQEntries, redriveDLQEntries, purgeDLQEntries } from '../pipelineDLQ';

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
});

// ---------------------------------------------------------------------------
// redriveDLQEntries()
// ---------------------------------------------------------------------------

describe('redriveDLQEntries()', () => {
  it('POSTs to the correct URL', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: [], notFound: [] }),
    );
    await redriveDLQEntries(['m1']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/dlq/redrive`);
    expect(init.method).toBe('POST');
  });

  it('includes ids in the request body', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: ['m1', 'm2'], notFound: [] }),
    );
    await redriveDLQEntries(['m1', 'm2']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.ids).toEqual(['m1', 'm2']);
  });

  it('includes resetAttempts: true when set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: [], notFound: [] }),
    );
    await redriveDLQEntries(['m1'], { resetAttempts: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.resetAttempts).toBe(true);
  });

  it('omits resetAttempts when not set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: [], notFound: [] }),
    );
    await redriveDLQEntries(['m1']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.resetAttempts).toBeUndefined();
  });

  it('includes preview: true when set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: [], notFound: [] }),
    );
    await redriveDLQEntries(['m1'], { preview: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.preview).toBe(true);
  });

  it('returns the parsed response body', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ redriven: ['m1'], notFound: ['missing'] }),
    );
    const result = await redriveDLQEntries(['m1', 'missing']);
    expect(result.redriven).toEqual(['m1']);
    expect(result.notFound).toEqual(['missing']);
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
      jsonResponse({ purged: [], notFound: [] }),
    );
    await purgeDLQEntries(['m1']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PLATFORM_API_URL}/api/pipelines/dlq/purge`);
    expect(init.method).toBe('POST');
  });

  it('includes ids in the request body', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: ['m1'], notFound: [] }),
    );
    await purgeDLQEntries(['m1']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.ids).toEqual(['m1']);
  });

  it('includes preview: true when set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: [], notFound: [] }),
    );
    await purgeDLQEntries(['m1'], { preview: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.preview).toBe(true);
  });

  it('omits preview when not set', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: [], notFound: [] }),
    );
    await purgeDLQEntries(['m1']);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.preview).toBeUndefined();
  });

  it('returns the parsed response body', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ purged: ['m1', 'm2'], notFound: ['gone'] }),
    );
    const result = await purgeDLQEntries(['m1', 'm2', 'gone']);
    expect(result.purged).toEqual(['m1', 'm2']);
    expect(result.notFound).toEqual(['gone']);
  });

  it('throws on non-ok response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );
    await expect(purgeDLQEntries(['m1'])).rejects.toThrow(/Purge failed: 500/);
  });
});
