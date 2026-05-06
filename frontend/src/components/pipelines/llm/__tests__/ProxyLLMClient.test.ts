// frontend/src/components/pipelines/llm/__tests__/ProxyLLMClient.test.ts
//
// Tests for ProxyLLMClient.stream(): SSE line parsing, error response,
// error chunk, malformed JSON skip, trailing buffer flush, fetch body/headers,
// and no-response-body throw.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { ProxyLLMClient } from '../ProxyLLMClient';

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Helpers — build a mock fetch response from SSE lines
// ---------------------------------------------------------------------------

function encodeLines(lines: string[]): Uint8Array {
  return new TextEncoder().encode(lines.join('\n') + '\n');
}

function makeReader(chunks: Uint8Array[]) {
  let idx = 0;
  return {
    read: vi.fn(async () => {
      if (idx >= chunks.length) return { done: true, value: undefined };
      return { done: false, value: chunks[idx++] };
    }),
    releaseLock: vi.fn(),
  };
}

function mockFetch(lines: string[], status = 200) {
  const reader = makeReader([encodeLines(lines)]);
  const body = { getReader: () => reader };
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      text: vi.fn().mockResolvedValue('error body'),
      body,
    }),
  );
  return reader;
}

async function collectChunks(client: ProxyLLMClient, model = 'claude-sonnet-4-6', system = 'sys', user = 'hi') {
  const chunks = [];
  for await (const chunk of client.stream(model, system, user)) {
    chunks.push(chunk);
  }
  return chunks;
}

// ---------------------------------------------------------------------------
// Basic SSE parsing
// ---------------------------------------------------------------------------

describe('ProxyLLMClient.stream() — SSE parsing', () => {
  it('yields token chunks from data: lines', async () => {
    mockFetch([
      'data: {"done":false,"token":"Hello"}',
      'data: {"done":false,"token":" world"}',
      'data: {"done":true,"response":"Hello world","tokensIn":5,"tokensOut":3}',
    ]);

    const client = new ProxyLLMClient();
    const chunks = await collectChunks(client);

    const tokens = chunks.filter((c) => !c.done);
    expect(tokens).toHaveLength(2);
    expect(tokens[0].token).toBe('Hello');
    expect(tokens[1].token).toBe(' world');
  });

  it('yields the final done chunk', async () => {
    mockFetch([
      'data: {"done":true,"response":"Hi","tokensIn":2,"tokensOut":1}',
    ]);

    const client = new ProxyLLMClient();
    const chunks = await collectChunks(client);
    const last = chunks[chunks.length - 1];
    expect(last.done).toBe(true);
    expect(last.response).toBe('Hi');
  });

  it('skips lines that do not start with "data: "', async () => {
    mockFetch([
      ': comment',
      'event: message',
      'data: {"done":false,"token":"ok"}',
      'data: {"done":true,"response":"ok","tokensIn":1,"tokensOut":1}',
    ]);

    const client = new ProxyLLMClient();
    const chunks = await collectChunks(client);
    expect(chunks.filter((c) => !c.done)).toHaveLength(1);
  });

  it('skips blank lines', async () => {
    mockFetch([
      '',
      '  ',
      'data: {"done":false,"token":"x"}',
      'data: {"done":true,"response":"x","tokensIn":1,"tokensOut":1}',
    ]);

    const client = new ProxyLLMClient();
    const chunks = await collectChunks(client);
    expect(chunks.filter((c) => !c.done)).toHaveLength(1);
  });

  it('skips malformed JSON without throwing', async () => {
    mockFetch([
      'data: not-valid-json',
      'data: {"done":false,"token":"fine"}',
      'data: {"done":true,"response":"fine","tokensIn":1,"tokensOut":1}',
    ]);

    const client = new ProxyLLMClient();
    const chunks = await collectChunks(client);
    expect(chunks.filter((c) => !c.done).map((c) => c.token)).toEqual(['fine']);
  });
});

// ---------------------------------------------------------------------------
// Error cases
// ---------------------------------------------------------------------------

describe('ProxyLLMClient.stream() — error handling', () => {
  it('throws when HTTP response is not ok', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        text: vi.fn().mockResolvedValue('Internal error'),
      }),
    );

    const client = new ProxyLLMClient();
    await expect(collectChunks(client)).rejects.toThrow('LLM proxy returned 500');
  });

  it('throws when response body is null', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: null,
      }),
    );

    const client = new ProxyLLMClient();
    await expect(collectChunks(client)).rejects.toThrow('No response body');
  });

  it('throws on error chunk in the stream', async () => {
    mockFetch([
      'data: {"error":"rate limit exceeded"}',
    ]);

    const client = new ProxyLLMClient();
    await expect(collectChunks(client)).rejects.toThrow('LLM stream error: rate limit exceeded');
  });
});

// ---------------------------------------------------------------------------
// Trailing buffer flush
// ---------------------------------------------------------------------------

describe('ProxyLLMClient.stream() — trailing buffer', () => {
  it('flushes a final data line that lacks a trailing newline', async () => {
    const encoder = new TextEncoder();
    const reader = makeReader([
      encoder.encode('data: {"done":true,"response":"end","tokensIn":1,"tokensOut":1}'),
      // No trailing newline — lands in buffer
    ]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: { getReader: () => reader },
      }),
    );

    const client = new ProxyLLMClient();
    const chunks = await collectChunks(client);
    const last = chunks[chunks.length - 1];
    expect(last.done).toBe(true);
    expect(last.response).toBe('end');
  });
});

// ---------------------------------------------------------------------------
// Request shape
// ---------------------------------------------------------------------------

describe('ProxyLLMClient.stream() — request shape', () => {
  it('sends POST to /api/pipelines/llm/stream', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: { getReader: () => makeReader([encodeLines(['data: {"done":true,"response":"","tokensIn":1,"tokensOut":1}'])]) },
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new ProxyLLMClient();
    for await (const _ of client.stream('model', 'sys', 'hi')) { /* drain */ }

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/pipelines/llm/stream',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('sends JSON body with model, systemPrompt, userPrompt', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: { getReader: () => makeReader([encodeLines(['data: {"done":true,"response":"","tokensIn":1,"tokensOut":1}'])]) },
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new ProxyLLMClient();
    for await (const _ of client.stream('claude-opus-4-7', 'system text', 'user text')) { /* drain */ }

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('claude-opus-4-7');
    expect(body.systemPrompt).toBe('system text');
    expect(body.userPrompt).toBe('user text');
  });

  it('uses baseUrl prefix when provided', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: { getReader: () => makeReader([encodeLines(['data: {"done":true,"response":"","tokensIn":1,"tokensOut":1}'])]) },
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new ProxyLLMClient('http://localhost:3001');
    for await (const _ of client.stream('model', 'sys', 'hi')) { /* drain */ }

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe('http://localhost:3001/api/pipelines/llm/stream');
  });
});
