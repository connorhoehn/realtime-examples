import { describe, expect, it, vi } from 'vitest';
import { createWorkGraphApiClient, WorkGraphApiError } from '../api';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('work graph API client', () => {
  it('builds an encoded graph URL and authenticates without sending viewer identity', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ cursor: 'signed' }));
    const api = createWorkGraphApiClient({
      baseUrl: 'https://platform.test/',
      getAccessToken: () => 'jwt-token',
      fetchImpl,
    });

    await api.getGraph({ personId: 'person/a b', day: '2026-09-19', timezone: 'America/New_York' });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://platform.test/api/work-graph/people/person%2Fa%20b/graph?day=2026-09-19&timezone=America%2FNew_York');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer jwt-token');
    expect(url).not.toContain('viewer');
  });

  it('sends sharing, reference, and collaboration bodies exactly', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(response({ ok: true })));
    const api = createWorkGraphApiClient({ baseUrl: '', getAccessToken: () => 'token', fetchImpl });
    const reference = {
      version: 1 as const,
      personId: 'owner',
      day: '2026-09-19',
      timezone: 'UTC',
      target: { kind: 'edge' as const, id: 'edge-1' },
    };

    await api.createSharingGrant({
      audience: { kind: 'people', personIds: ['reader'] },
      selection: { nodeIds: ['node-1'], edgeIds: ['edge-1'], disclosure: 'summary' },
      expiresAt: '2026-09-20T00:00:00.000Z',
    });
    await api.resolveReferences([reference]);
    await api.createCollaborationRequest({
      target: reference.target,
      capability: 'observe-terminal',
      expiresAt: '2026-09-19T18:00:00.000Z',
    });

    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      '/api/work-graph/sharing-grants',
      '/api/work-graph/references/resolve',
      '/api/work-graph/collaboration-requests',
    ]);
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body as string)).toEqual({ references: [reference] });
    expect(JSON.parse(fetchImpl.mock.calls[2][1].body as string)).toEqual({
      target: { kind: 'edge', id: 'edge-1' },
      capability: 'observe-terminal',
      expiresAt: '2026-09-19T18:00:00.000Z',
    });
  });

  it.each([
    [404, 'unavailable'],
    [409, 'conflict'],
    [503, 'source-unavailable'],
  ] as const)('maps HTTP %s to %s without consuming private error bodies', async (status, failure) => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ secret: 'must not surface' }, status));
    const api = createWorkGraphApiClient({ baseUrl: '', getAccessToken: () => 'token', fetchImpl });

    const rejected = api.getNode('opaque');
    await expect(rejected).rejects.toMatchObject({ failure, status });
    await expect(rejected).rejects.not.toThrow('must not surface');
  });

  it('does not issue an unauthenticated request', async () => {
    const fetchImpl = vi.fn();
    const api = createWorkGraphApiClient({ baseUrl: '', getAccessToken: () => null, fetchImpl });
    await expect(api.listPeople()).rejects.toEqual(new WorkGraphApiError('unauthenticated', null));
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
