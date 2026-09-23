// frontend/src/components/pipelines/__tests__/pipelineStorageRemote.test.ts
//
// Unit coverage for the Phase 4 remote persistence stub. Exercises every
// public function against a mocked `global.fetch` — no network, no timers.
//
// Framework: Vitest (jest-compatible API, jsdom env from vite.config.ts).

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  listPipelinesRemote,
  loadPipelineRemote,
  savePipelineRemote,
  deletePipelineRemote,
  publishPipelineRemote,
} from '../persistence/pipelineStorageRemote';
import type { PipelineDefinition } from '../../../types/pipeline';
import { getPlatformIdToken, setPlatformIdToken } from '../../../api/platformAuth';

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function makeDef(overrides: Partial<PipelineDefinition> = {}): PipelineDefinition {
  return {
    id: 'pl-1',
    name: 'Remote Pipeline',
    status: 'draft',
    updatedAt: '2026-04-20T10:00:00.000Z',
    createdAt: '2026-04-20T09:00:00.000Z',
    version: 1,
    nodes: [],
    edges: [],
    ...overrides,
  } as PipelineDefinition;
}

function mockFetchResponse(body: unknown, init: Partial<Response> = {}): Response {
  const status = (init.status as number | undefined) ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

// Access the most recent call args for assertions.
function lastCallArgs(
  spy: ReturnType<typeof vi.spyOn>,
): [string, RequestInit | undefined] {
  const calls = (spy.mock.calls as unknown[][]);
  const last = calls[calls.length - 1] as [string, RequestInit | undefined];
  return last;
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(global, 'fetch');
});

afterEach(() => {
  fetchSpy.mockRestore();
});

// ---------------------------------------------------------------------------
// listPipelinesRemote
// ---------------------------------------------------------------------------

describe('listPipelinesRemote', () => {
  test('fetches /api/pipelines/defs with credentials:include and maps server shape', async () => {
    const serverBody = {
      pipelines: [
        makeDef({ id: 'a', name: 'A', icon: 'star', tags: ['x', 'y'] }),
        makeDef({ id: 'b', name: 'B', status: 'published' }),
      ],
    };
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(serverBody));

    const entries = await listPipelinesRemote();

    const [url, init] = lastCallArgs(fetchSpy);
    expect(url).toContain('/api/pipelines/defs');
    expect(init?.credentials).toBe('include');

    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      id: 'a',
      name: 'A',
      status: 'draft',
      updatedAt: '2026-04-20T10:00:00.000Z',
      icon: 'star',
      tags: ['x', 'y'],
    });
    // entry b has no icon/tags, so those keys must be absent (not undefined).
    expect(entries[1]).toEqual({
      id: 'b',
      name: 'B',
      status: 'published',
      updatedAt: '2026-04-20T10:00:00.000Z',
    });
    expect('icon' in entries[1]).toBe(false);
    expect('tags' in entries[1]).toBe(false);
  });

  test('tolerates missing `pipelines` key by returning an empty array', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}));
    const entries = await listPipelinesRemote();
    expect(entries).toEqual([]);
  });

  test('throws on non-2xx', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({ error: 'boom' }, { status: 500 }));
    await expect(listPipelinesRemote()).rejects.toThrow(/listPipelinesRemote failed \(500\)/);
  });

  test('propagates network errors rather than crashing silently', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('network down'));
    await expect(listPipelinesRemote()).rejects.toThrow('network down');
  });
});

// ---------------------------------------------------------------------------
// loadPipelineRemote
// ---------------------------------------------------------------------------

describe('loadPipelineRemote', () => {
  test('GETs /api/pipelines/defs/:id and returns the body', async () => {
    const def = makeDef({ id: 'p-77' });
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(def));

    const result = await loadPipelineRemote('p-77');

    const [url, init] = lastCallArgs(fetchSpy);
    expect(url).toContain('/api/pipelines/defs/p-77');
    expect(init?.method).toBeUndefined(); // GET is default
    expect(init?.credentials).toBe('include');
    // `toMatchObject`: the normaliser adds the directory metadata a legacy
    // definition lacks (`workType`/`kind`/`route`, PLAN §2.3) on the way in.
    expect(result).toMatchObject(def);
  });

  test('URL-encodes the id', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(makeDef()));
    await loadPipelineRemote('hello world/slash');
    const [url] = lastCallArgs(fetchSpy);
    expect(url).toContain('hello%20world%2Fslash');
  });

  test('returns null on 404', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 404 }));
    const result = await loadPipelineRemote('missing');
    expect(result).toBeNull();
  });

  test('throws on other non-2xx', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 500 }));
    await expect(loadPipelineRemote('x')).rejects.toThrow(/loadPipelineRemote failed \(500\)/);
  });

  test('propagates network errors', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('offline'));
    await expect(loadPipelineRemote('x')).rejects.toThrow('offline');
  });
});

// ---------------------------------------------------------------------------
// savePipelineRemote
// ---------------------------------------------------------------------------

describe('savePipelineRemote', () => {
  test('PUTs with JSON body, content-type, and credentials:include', async () => {
    const def = makeDef({ id: 'save-me' });
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}));

    await savePipelineRemote(def);

    const [url, init] = lastCallArgs(fetchSpy);
    expect(url).toContain('/api/pipelines/defs/save-me');
    expect(init?.method).toBe('PUT');
    const headers = init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(init?.credentials).toBe('include');
    expect(init?.body).toBe(JSON.stringify(def));
  });

  test('throws on non-2xx', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 400 }));
    await expect(savePipelineRemote(makeDef())).rejects.toThrow(/savePipelineRemote failed \(400\)/);
  });
});

// ---------------------------------------------------------------------------
// deletePipelineRemote
// ---------------------------------------------------------------------------

describe('deletePipelineRemote', () => {
  test('sends DELETE with credentials:include and resolves on 200', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 200 }));
    await expect(deletePipelineRemote('id-1')).resolves.toBeUndefined();

    const [url, init] = lastCallArgs(fetchSpy);
    expect(url).toContain('/api/pipelines/defs/id-1');
    expect(init?.method).toBe('DELETE');
    expect(init?.credentials).toBe('include');
  });

  test('tolerates 204 No Content', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse('', { status: 204 }));
    await expect(deletePipelineRemote('id-2')).resolves.toBeUndefined();
  });

  test('tolerates 404 (idempotent delete)', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 404 }));
    await expect(deletePipelineRemote('gone')).resolves.toBeUndefined();
  });

  test('throws on 500', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 500 }));
    await expect(deletePipelineRemote('bad')).rejects.toThrow(/deletePipelineRemote failed \(500\)/);
  });
});

// ---------------------------------------------------------------------------
// publishPipelineRemote
// ---------------------------------------------------------------------------

describe('publishPipelineRemote', () => {
  test('POSTs to /:id/publish with credentials:include and returns the updated def', async () => {
    const def = makeDef({ id: 'to-publish', status: 'published' });
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(def));

    const result = await publishPipelineRemote('to-publish');

    const [url, init] = lastCallArgs(fetchSpy);
    expect(url).toContain('/api/pipelines/defs/to-publish/publish');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('include');
    // `toMatchObject`: the normaliser adds the directory metadata a legacy
    // definition lacks (`workType`/`kind`/`route`, PLAN §2.3) on the way in.
    expect(result).toMatchObject(def);
  });

  test('returns null on 404', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 404 }));
    const result = await publishPipelineRemote('nope');
    expect(result).toBeNull();
  });

  test('throws on other non-2xx', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({}, { status: 502 }));
    await expect(publishPipelineRemote('x')).rejects.toThrow(/publishPipelineRemote failed \(502\)/);
  });
});

// ---------------------------------------------------------------------------
// Rate-limit backoff (429) — audit finding: a 429 out of any pipeline fetch
// used to escape as an unhandled rejection (PAGEERROR on /pipelines) and
// nothing backed off, so one page's fan-out cascaded into every other page.
// ---------------------------------------------------------------------------

import { listPipelines, listPipelinesFull, publishPipeline, PublishBlockedError } from '../persistence/pipelineStorageRemote';
import { isRateLimited, resetRateLimitGate, RateLimitedError } from '../../../api/rateLimitGate';

function mock429(retryAfter?: string): Response {
  return {
    ok: false,
    status: 429,
    headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? retryAfter ?? null : null) },
    json: async () => ({ error: 'rate_limited' }),
  } as unknown as Response;
}

describe('429 handling — back off, fall back, never crash', () => {
  beforeEach(() => {
    resetRateLimitGate();
    localStorage.clear();
  });

  test('loadPipelineRemote throws RateLimitedError (not a bare Error) on 429', async () => {
    fetchSpy.mockResolvedValueOnce(mock429());
    await expect(loadPipelineRemote('p-1')).rejects.toBeInstanceOf(RateLimitedError);
  });

  test('a 429 opens the cool-down window', async () => {
    expect(isRateLimited()).toBe(false);
    fetchSpy.mockResolvedValueOnce(mock429('30'));
    await loadPipelineRemote('p-1').catch(() => undefined);
    expect(isRateLimited()).toBe(true);
  });

  test('while cooling down, fetch helpers short-circuit without a network call', async () => {
    fetchSpy.mockResolvedValueOnce(mock429());
    await loadPipelineRemote('p-1').catch(() => undefined);
    const callsAfterFirst = fetchSpy.mock.calls.length;
    await expect(loadPipelineRemote('p-2')).rejects.toBeInstanceOf(RateLimitedError);
    expect(fetchSpy.mock.calls.length).toBe(callsAfterFirst); // no new request
  });

  test('listPipelines falls back to localStorage on 429 instead of throwing (the /pipelines PAGEERROR)', async () => {
    fetchSpy.mockResolvedValueOnce(mock429());
    await expect(listPipelines()).resolves.toEqual([]);
  });

  test('listPipelinesFull falls back to localStorage cache on 429', async () => {
    fetchSpy.mockResolvedValueOnce(mock429());
    await expect(listPipelinesFull()).resolves.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Publish validation gate — audit finding: bulk publish let pipelines with
// blocking validation errors (empty prompt → MISSING_CONFIG) go live. Every
// publish path now funnels through validatePipeline.
// ---------------------------------------------------------------------------

describe('publishPipeline — validation gate', () => {
  beforeEach(() => {
    resetRateLimitGate();
    localStorage.clear();
  });

  const validDef = () =>
    makeDef({
      nodes: [
        { id: 't1', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', triggerType: 'manual' } },
      ],
      edges: [],
    } as Partial<PipelineDefinition>);

  const invalidDef = () =>
    makeDef({
      nodes: [
        { id: 't1', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', triggerType: 'manual' } },
        {
          id: 'llm1',
          type: 'llm',
          position: { x: 1, y: 0 },
          // Empty prompts → MISSING_CONFIG errors → publish must be blocked.
          data: { type: 'llm', provider: 'anthropic', model: 'claude', systemPrompt: '', userPromptTemplate: '' },
        },
      ],
      edges: [{ id: 'e1', source: 't1', sourceHandle: 'out', target: 'llm1', targetHandle: 'in' }],
    } as Partial<PipelineDefinition>);

  test('refuses to publish a definition with blocking validation errors', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(invalidDef())); // GET def
    await expect(publishPipeline('pl-1')).rejects.toBeInstanceOf(PublishBlockedError);
    // Crucially: the publish POST was never sent.
    const postCalls = fetchSpy.mock.calls.filter(
      (c) => (c[1] as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCalls).toHaveLength(0);
  });

  test('publishes a valid definition (gate is not over-eager)', async () => {
    const def = validDef();
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(def)); // GET def
    fetchSpy.mockResolvedValueOnce(mockFetchResponse({ ...def, status: 'published' })); // POST publish
    const published = await publishPipeline('pl-1');
    expect(published?.status).toBe('published');
    const postCalls = fetchSpy.mock.calls.filter(
      (c) => (c[1] as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCalls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Auth — every definition request carries the signed-in user's bearer.
// Without it platform-api's SKIP_AUTH fallback ran the editor as `dev-user`:
// the user's own pipelines 404'd and saves were attributed to dev-user.
// ---------------------------------------------------------------------------

describe('definition requests send the signed-in bearer', () => {
  afterEach(() => setPlatformIdToken(null));

  test('list, load, save, delete and publish all carry Authorization', async () => {
    setPlatformIdToken('tok-connor');
    const def = makeDef();
    fetchSpy.mockImplementation(async () => mockFetchResponse({ pipelines: [def], ...def }));
    await listPipelinesRemote();
    await loadPipelineRemote('pl-1');
    await savePipelineRemote(def);
    await deletePipelineRemote('pl-1');
    await publishPipelineRemote('pl-1');
    const calls = fetchSpy.mock.calls as unknown as [string, RequestInit | undefined][];
    expect(calls).toHaveLength(5);
    for (const [, init] of calls) {
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-connor');
    }
    // The save keeps its JSON content type alongside the bearer.
    expect((calls[2][1]?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  test('signed out: no Authorization header is invented', async () => {
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(makeDef()));
    await loadPipelineRemote('pl-1');
    const [, init] = lastCallArgs(fetchSpy);
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  test('IdentityProvider publishes the token before children mount', async () => {
    const { render } = await import('@testing-library/react');
    const { IdentityProvider } = await import('../../../contexts/IdentityContext');
    const seen: (string | null)[] = [];
    function Probe() { seen.push(getPlatformIdToken()); return null; }
    render(
      <IdentityProvider value={{ userId: 'dev-connor', displayName: 'Connor', userEmail: null, idToken: 'tok-render', onSignOut: () => {} }}>
        <Probe />
      </IdentityProvider>,
    );
    expect(seen[0]).toBe('tok-render');
  });
});
