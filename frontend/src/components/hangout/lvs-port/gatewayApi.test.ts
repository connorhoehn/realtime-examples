// frontend/src/components/hangout/lvs-port/gatewayApi.test.ts
//
// The platform-api video-session calls a call surface makes mid-call:
// stage-token refresh, the host's grant/revoke of a participant's publishing,
// and reading who the call's host is. Asserted against platform-api's
// contract (openapi/video.yaml): what each request carries, and how each
// refusal comes back so a caller can tell "retry later" from "never".

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  refreshToken,
  grantPublish,
  revokePublish,
  fetchCallHost,
  joinHangout,
  VideoSessionApiError,
} from './gatewayApi';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function stubFetch(...responses: Response[]) {
  const fn = vi.fn();
  for (const r of responses) fn.mockResolvedValueOnce(r);
  vi.stubGlobal('fetch', fn);
  return fn;
}

function bodyOf(fn: ReturnType<typeof vi.fn>, call = 0): Record<string, unknown> {
  const init = fn.mock.calls[call][1] as RequestInit;
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

async function rejection(p: Promise<unknown>): Promise<VideoSessionApiError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(VideoSessionApiError);
    return err as VideoSessionApiError;
  }
  throw new Error('expected a rejection');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('refreshToken', () => {
  it('sends the participantId from join and no role', async () => {
    const fetchFn = stubFetch(jsonResponse(200, {
      token: 'fresh', expiresAt: '2026-01-01T00:00:00Z', participantId: 'p-1', role: 'publisher',
    }));
    const out = await refreshToken('sess-1', { lobbyName: 'room:abc', participantId: 'p-1' }, 'id-tok');
    expect(out).toEqual({ token: 'fresh', expiresAt: '2026-01-01T00:00:00Z', participantId: 'p-1', role: 'publisher' });
    expect(fetchFn.mock.calls[0][0]).toBe('http://platform-api.test/api/video/sessions/sess-1/refresh-token');
    const body = bodyOf(fetchFn);
    expect(body).toEqual({ lobbyName: 'room:abc', participantId: 'p-1' });
    expect(body).not.toHaveProperty('role');
    const headers = (fetchFn.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer id-tok');
  });

  it('never falls back to a fresh join when the session is gone', async () => {
    // A new join mints a different participant; handing that token to the
    // SDK mid-call would publish as someone else.
    const fetchFn = stubFetch(jsonResponse(410, { error: 'session ended' }));
    const err = await rejection(refreshToken('sess-1', { lobbyName: 'l', participantId: 'p-1' }, null));
    expect(err.status).toBe(410);
    expect(err.code).toBe('call-ended');
    expect(err.final).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('a 409 is the recorded role, final, with the role LVS reported', async () => {
    stubFetch(jsonResponse(409, { error: 'Your role in this call is subscriber; only the host can change it', role: 'subscriber' }));
    const err = await rejection(refreshToken('s', { lobbyName: 'l', participantId: 'p' }, null));
    expect(err.code).toBe('role-locked');
    expect(err.final).toBe(true);
    expect(err.role).toBe('subscriber');
    expect(err.message).toMatch(/only the host/);
  });

  it('a 403 publish_revoked is told apart from other refusals', async () => {
    stubFetch(jsonResponse(403, { error: 'Publishing was revoked for this participant', reason: 'publish_revoked' }));
    const err = await rejection(refreshToken('s', { lobbyName: 'l', participantId: 'p' }, null));
    expect(err.code).toBe('publish-revoked');
    expect(err.reason).toBe('publish_revoked');
    expect(err.final).toBe(true);
  });

  it('an outage is retryable', async () => {
    stubFetch(jsonResponse(502, { error: 'Video service unavailable' }));
    const err = await rejection(refreshToken('s', { lobbyName: 'l', participantId: 'p' }, null));
    expect(err.code).toBe('unavailable');
    expect(err.final).toBe(false);
  });

  it('a refusal with no JSON body still carries its status', async () => {
    stubFetch(new Response('upstream exploded', { status: 404 }));
    const err = await rejection(refreshToken('s', { lobbyName: 'l', participantId: 'p' }, null));
    expect(err.status).toBe(404);
    expect(err.code).toBe('not-found');
  });
});

describe('grantPublish / revokePublish', () => {
  const result = {
    sessionId: 'sess-1',
    participantId: 'p-2',
    userId: 'bob',
    role: 'subscriber',
    changed: true,
    publishPermission: { state: 'revoked', reason: 'off topic', by: 'svc', at: '2026-01-01T00:00:00Z' },
  };

  it('revoke posts the lobby and reason to the participant route', async () => {
    const fetchFn = stubFetch(jsonResponse(200, result));
    const out = await revokePublish('sess-1', 'p-2', { lobbyName: 'room:abc', reason: 'off topic' }, 'id-tok');
    expect(out).toEqual(result);
    expect(fetchFn.mock.calls[0][0]).toBe('http://platform-api.test/api/video/sessions/sess-1/participants/p-2/revoke-publish');
    expect((fetchFn.mock.calls[0][1] as RequestInit).method).toBe('POST');
    expect(bodyOf(fetchFn)).toEqual({ lobbyName: 'room:abc', reason: 'off topic' });
  });

  it('grant posts to grant-publish and leaves out an empty reason', async () => {
    const fetchFn = stubFetch(jsonResponse(200, { ...result, role: 'publisher', publishPermission: null }));
    const out = await grantPublish('sess-1', 'p-2', { lobbyName: 'room:abc' }, null);
    expect(out.role).toBe('publisher');
    expect(out.publishPermission).toBeNull();
    expect(fetchFn.mock.calls[0][0]).toBe('http://platform-api.test/api/video/sessions/sess-1/participants/p-2/grant-publish');
    expect(bodyOf(fetchFn)).toEqual({ lobbyName: 'room:abc' });
  });

  it('escapes ids in the path', async () => {
    const fetchFn = stubFetch(jsonResponse(200, result));
    await revokePublish('s/1', 'p 2', { lobbyName: 'l' }, null);
    expect(fetchFn.mock.calls[0][0]).toBe('http://platform-api.test/api/video/sessions/s%2F1/participants/p%202/revoke-publish');
  });

  it('403: only the host may do this', async () => {
    stubFetch(jsonResponse(403, { error: 'Only the host can change who may publish' }));
    const err = await rejection(revokePublish('s', 'p', { lobbyName: 'l' }, null));
    expect(err.code).toBe('not-host');
    expect(err.message).toBe('Only the host can change who may publish');
    expect(err.final).toBe(true);
  });

  it('404: the participant is not in this call', async () => {
    stubFetch(jsonResponse(404, { error: 'Participant not found in this call' }));
    const err = await rejection(grantPublish('s', 'p', { lobbyName: 'l' }, null));
    expect(err.code).toBe('not-found');
  });

  it('409: the call is no longer active', async () => {
    stubFetch(jsonResponse(409, { error: 'This call has ended' }));
    const err = await rejection(grantPublish('s', 'p', { lobbyName: 'l' }, null));
    expect(err.code).toBe('call-ended');
    expect(err.final).toBe(true);
  });

  it('a refusal without a message gets a readable one', async () => {
    stubFetch(new Response('', { status: 403 }));
    const err = await rejection(revokePublish('s', 'p', { lobbyName: 'l' }, null));
    expect(err.message).toMatch(/host/i);
  });
});

describe('fetchCallHost', () => {
  it('is the document-review host when there is one', async () => {
    const fetchFn = stubFetch(jsonResponse(200, { sessionId: 's', hostUserId: 'alice', startedBy: 'bob' }));
    expect(await fetchCallHost('s', 'doc-1', null)).toBe('alice');
    expect(fetchFn.mock.calls[0][0]).toBe('http://platform-api.test/api/video/sessions/s?lobbyName=doc-1');
  });

  it('else whoever started the session', async () => {
    stubFetch(jsonResponse(200, { sessionId: 's', startedBy: 'bob' }));
    expect(await fetchCallHost('s', 'room:x', null)).toBe('bob');
  });

  it('null when the record names neither', async () => {
    stubFetch(jsonResponse(200, { sessionId: 's' }));
    expect(await fetchCallHost('s', 'room:x', null)).toBeNull();
  });

  it('rejects with the mapped error on a refusal', async () => {
    stubFetch(jsonResponse(404, { error: 'Session not found' }));
    const err = await rejection(fetchCallHost('s', 'room:x', null));
    expect(err.code).toBe('not-found');
  });
});

describe('joinHangout', () => {
  it('returns the platform-api session id beside the token, for later refreshes', async () => {
    stubFetch(
      jsonResponse(201, { sessionId: 'sess-9' }),
      jsonResponse(200, { token: 'tok', participantId: 'p-9', userId: 'me' }),
    );
    const out = await joinHangout('arn:x', { userId: 'me', displayName: 'Me' }, null);
    expect(out).toEqual({ token: 'tok', participantId: 'p-9', sessionId: 'sess-9' });
  });
});
