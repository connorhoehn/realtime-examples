import { describe, expect, it, vi } from 'vitest';
import { createWorkGraphApiClient, parsePreviewBatch, WorkGraphApiError } from '../api';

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
    // A v1 request carries no v2 keys at all.
    expect(url).not.toContain('schemaVersion');
    expect(url).not.toContain('windowStart');
  });

  it('stops a run at its own cancel route, authenticated, with the retry key when given', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ runId: 'r 1', status: 'cancelled' }));
    const api = createWorkGraphApiClient({ baseUrl: 'https://platform.test/', getAccessToken: () => 'jwt-token', fetchImpl });
    await api.cancelRun('r 1', 'stop-r 1');
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://platform.test/api/pipelines/r%201/cancel');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer jwt-token');
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe('stop-r 1');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
  });

  it('asks one transcript and reports a null answer as a real result', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ answer: 'Before noon.', grounding: 'transcript-extract', citations: [{ segmentId: 's1', at: '2026-09-21T12:42:00.000Z', speaker: 'Connor', text: 'Before noon.' }] }))
      .mockResolvedValueOnce(response({ answer: null, grounding: 'transcript-extract', citations: [] }))
      .mockResolvedValueOnce(response({ grounding: 'transcript-extract' }));
    const api = createWorkGraphApiClient({ baseUrl: 'https://platform.test', getAccessToken: () => 'jwt-token', fetchImpl });
    const body = { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York', question: 'when?' };

    const answered = await api.askTranscript('wg_node_1', body);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://platform.test/api/work-graph/transcripts/wg_node_1/ask');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer jwt-token');
    expect(answered.answer).toBe('Before noon.');
    expect(answered.citations).toEqual([{ segmentId: 's1', at: '2026-09-21T12:42:00.000Z', speaker: 'Connor', text: 'Before noon.' }]);

    // "The transcript does not say" is an answer, not a failure.
    await expect(api.askTranscript('wg_node_1', body)).resolves.toMatchObject({ answer: null, citations: [] });
    // A malformed body is refused rather than shown as an answer.
    await expect(api.askTranscript('wg_node_1', body)).rejects.toThrow('invalid-response');
  });

  it('sends the opt-in v2 query exactly as the platform route names it', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(response({ ok: true })));
    const api = createWorkGraphApiClient({ baseUrl: 'https://platform.test', getAccessToken: () => 'jwt-token', fetchImpl });

    await api.getGraph(
      { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York' },
      undefined,
      undefined,
      {
        schemaVersion: 2,
        windowStart: '2026-09-21T04:00:00.000Z',
        windowEnd: '2026-09-22T04:00:00.000Z',
        mode: 'live',
      },
    );

    const [url] = fetchImpl.mock.calls[0] as [string];
    const query = new URLSearchParams(url.slice(url.indexOf('?')));
    expect(query.get('schemaVersion')).toBe('2');
    expect(query.get('windowStart')).toBe('2026-09-21T04:00:00.000Z');
    expect(query.get('windowEnd')).toBe('2026-09-22T04:00:00.000Z');
    expect(query.get('mode')).toBe('live');
    expect(query.get('day')).toBe('2026-09-21');
    expect(query.get('timezone')).toBe('America/New_York');
    expect(query.has('viewBase')).toBe(false);

    // NFR #85: a hook that can seed its stream from the snapshot asks for its view hash.
    await api.getGraph(
      { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York' },
      undefined,
      undefined,
      { schemaVersion: 2, windowStart: '2026-09-21T04:00:00.000Z', windowEnd: '2026-09-22T04:00:00.000Z', mode: 'live', viewBase: 1 },
    );
    const [asked] = fetchImpl.mock.calls[1] as [string];
    expect(new URLSearchParams(asked.slice(asked.indexOf('?'))).get('viewBase')).toBe('1');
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

    const rejected = api.getNode({ personId: 'owner', day: '2026-09-19', timezone: 'UTC' }, 'opaque');
    await expect(rejected).rejects.toMatchObject({ failure, status });
    await expect(rejected).rejects.not.toThrow('must not surface');
  });

  it('binds node and edge detail requests to the same person/day/timezone scope', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(response({ id: 'opaque' })));
    const api = createWorkGraphApiClient({ baseUrl: '', getAccessToken: () => 'token', fetchImpl });
    const scope = { personId: 'owner', day: '2026-09-19', timezone: 'America/New_York' };
    await api.getNode(scope, 'node/1');
    await api.getEdge(scope, 'edge/1');
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      '/api/work-graph/nodes/node%2F1?personId=owner&day=2026-09-19&timezone=America%2FNew_York',
      '/api/work-graph/edges/edge%2F1?personId=owner&day=2026-09-19&timezone=America%2FNew_York',
    ]);
  });

  it('does not issue an unauthenticated request', async () => {
    const fetchImpl = vi.fn();
    const api = createWorkGraphApiClient({ baseUrl: '', getAccessToken: () => null, fetchImpl });
    await expect(api.listPeople()).rejects.toEqual(new WorkGraphApiError('unauthenticated', null));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('loads owner sharing grants and incoming collaboration requests with bearer auth', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(response([])));
    const api = createWorkGraphApiClient({
      baseUrl: 'https://platform.test',
      getAccessToken: () => 'owner-token',
      fetchImpl,
    });

    await api.listSharingGrants();
    await api.listCollaborationRequests();

    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      'https://platform.test/api/work-graph/sharing-grants',
      'https://platform.test/api/work-graph/collaboration-requests',
    ]);
    expect(fetchImpl.mock.calls.every(([, init]) => (
      new Headers(init.headers).get('Authorization') === 'Bearer owner-token'
    ))).toBe(true);
  });

  it('posts an authenticated action exchange and validates its requested capability', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({
      kind: 'route', capability: 'view-document', path: '/documents/doc-1',
    }));
    const api = createWorkGraphApiClient({ baseUrl: 'https://platform.test', getAccessToken: () => 'jwt', fetchImpl });
    const result = await api.exchangeAction({
      target: { kind: 'node', id: 'opaque-node' }, capability: 'view-document',
    });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://platform.test/api/work-graph/actions');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer jwt');
    expect(JSON.parse(init.body as string)).toEqual({
      target: { kind: 'node', id: 'opaque-node' }, capability: 'view-document',
    });
    expect(result).toEqual({ kind: 'route', capability: 'view-document', path: '/documents/doc-1' });
  });

  it.each([
    { kind: 'route', capability: 'view-run', path: '/documents/doc-1' },
    { kind: 'route', capability: 'view-document', path: 'https://evil.test/doc-1' },
    { kind: 'route', capability: 'view-document', path: '//evil.test/doc-1' },
    { kind: 'route', capability: 'view-document', path: '/documents/doc-1?token=secret' },
    { kind: 'source-session', capability: 'control-terminal', sessionId: 'session', connectPath: '/compute/session', expiresAt: '2026-09-19T18:00:00.000Z' },
  ])('rejects an unsafe or mismatched action exchange response', async (action) => {
    const fetchImpl = vi.fn().mockResolvedValue(response(action));
    const api = createWorkGraphApiClient({ baseUrl: '', getAccessToken: () => 'jwt', fetchImpl });
    await expect(api.exchangeAction({
      target: { kind: 'node', id: 'opaque-node' }, capability: 'view-document',
    })).rejects.toMatchObject({ failure: 'invalid-response', status: 200 });
  });

  it('authenticates and encodes compute session get/use/close requests', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({
        sessionId: 'session/1', capability: 'observe-terminal',
        expiresAt: '2026-09-19T18:00:00.000Z', active: true,
      }))
      .mockResolvedValueOnce(response({
        capability: 'observe-terminal', result: { status: 'running' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const api = createWorkGraphApiClient({
      baseUrl: 'https://platform.test/', getAccessToken: () => 'compute-jwt', fetchImpl,
    });
    const target = { personId: 'person/a', requestKey: 'request:b', sessionId: 'session/1' };

    await api.getComputeSession(target);
    await api.useComputeSession(target, 'observe-terminal');
    await api.closeComputeSession(target);

    const expected = 'https://platform.test/api/work-graph/compute-sessions/person%2Fa/request%3Ab/session%2F1';
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([expected, `${expected}/use`, expected]);
    expect(fetchImpl.mock.calls.map(([, init]) => new Headers(init.headers).get('Authorization')))
      .toEqual(['Bearer compute-jwt', 'Bearer compute-jwt', 'Bearer compute-jwt']);
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body as string)).toEqual({ capability: 'observe-terminal' });
    expect(fetchImpl.mock.calls[2][1]).toMatchObject({ method: 'DELETE' });
  });

  it('rejects mismatched capabilities and unrecognized source status at the API boundary', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ capability: 'control-terminal', result: { status: 'cancelled' } }))
      .mockResolvedValueOnce(response({ capability: 'observe-terminal', result: { status: 'private-owner-state' } }));
    const api = createWorkGraphApiClient({ baseUrl: '', getAccessToken: () => 'jwt', fetchImpl });
    const target = { personId: 'owner', requestKey: 'request', sessionId: 'session' };

    await expect(api.useComputeSession(target, 'observe-terminal'))
      .rejects.toMatchObject({ failure: 'invalid-response' });
    await expect(api.useComputeSession(target, 'observe-terminal'))
      .rejects.toMatchObject({ failure: 'invalid-response' });
  });
});

describe('parsePreviewBatch', () => {
  it('answers every asked handle, strictly, and never with another handle\'s bytes', async () => {
    const svg = btoa('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const answers = parsePreviewBatch({
      previews: [
        { handle: 'deck.v1', status: 'ok', contentType: 'image/svg+xml', body: svg },
        { handle: 'deck.v2', status: 'unavailable' },
        { handle: 'deck.v3', status: 'denied' },
        { handle: 'deck.v4', status: 'ok', contentType: 'text/html', body: svg },
        { handle: 'other', status: 'ok', contentType: 'image/svg+xml', body: svg },
      ],
    }, ['deck.v1', 'deck.v2', 'deck.v3', 'deck.v4', 'deck.v5']);
    expect(answers.map((answer) => `${answer.handle}:${answer.status}`)).toEqual([
      'deck.v1:ready', 'deck.v2:absent', 'deck.v3:failed', 'deck.v4:failed', 'deck.v5:failed',
    ]);
    const first = answers[0]!;
    expect(first.status === 'ready' && first.blob.type).toBe('image/svg+xml');
    expect(first.status === 'ready' && await first.blob.text()).toContain('<svg');
    expect(parsePreviewBatch(null, ['a.v1'])).toEqual([{ handle: 'a.v1', status: 'failed' }]);
  });
});
