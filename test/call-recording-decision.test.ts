// test/call-recording-decision.test.ts
//
// The call card's recording statement is a tri-state read from platform-api
// at call end. Locks: the metadata shape for each state, that a failed or
// unconfigured lookup says NOTHING (never "not recorded"), and that a document
// call — whose lobby is a UUID the shared rule does not know — still has a
// conversation to land in, byte-for-byte the frontend's derivation.

import {
  callCardRecordingFields,
  callFeedChannelForLobby,
  channelForCallCard,
  fetchRecordingDecision,
} from '../src/call/recording-decision';

const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

describe('callCardRecordingFields', () => {
  it('is a tri-state', () => {
    expect(callCardRecordingFields(null)).toEqual({});
    expect(callCardRecordingFields({ enabled: true, reason: 'dm-both-opted-in' })).toEqual({ recorded: true });
    expect(callCardRecordingFields({ enabled: false, reason: 'room-setting-off' }))
      .toEqual({ recorded: false, notRecordedReason: 'room-setting-off' });
  });
});

describe('fetchRecordingDecision', () => {
  it('asks platform-api for the lobby, admin-authed, and returns the decision', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(okJson({ lobbyName: 'dm:a:b', recording: { enabled: false, reason: 'dm-not-opted-in:b' } }));
    const d = await fetchRecordingDecision('dm:a:b', { baseUrl: 'http://papi/', token: 'secret', fetchImpl });
    expect(d).toEqual({ enabled: false, reason: 'dm-not-opted-in:b' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://papi/api/admin/video/recording-decision?lobbyName=dm%3Aa%3Ab');
    expect((init as RequestInit).headers).toEqual({ Authorization: 'Bearer secret' });
  });

  it('returns null — say nothing — when it cannot ask or the row has no decision', async () => {
    expect(await fetchRecordingDecision('dm:a:b', { baseUrl: '', fetchImpl: jest.fn() })).toBeNull();
    expect(await fetchRecordingDecision('dm:a:b', { baseUrl: 'http://papi', fetchImpl: jest.fn().mockResolvedValue({ ok: false, status: 503 }) })).toBeNull();
    expect(await fetchRecordingDecision('dm:a:b', { baseUrl: 'http://papi', fetchImpl: jest.fn().mockRejectedValue(new Error('boom')) })).toBeNull();
    expect(await fetchRecordingDecision('dm:a:b', { baseUrl: 'http://papi', fetchImpl: jest.fn().mockResolvedValue(okJson({ recording: null })) })).toBeNull();
  });

  it('gives up on a slow platform-api instead of holding the call end', async () => {
    const fetchImpl = jest.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const d = await fetchRecordingDecision('room:x', { baseUrl: 'http://papi', fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 10 });
    expect(d).toBeNull();
  });
});

describe('channelForCallCard', () => {
  const shared = (l: string | null | undefined) => (l && (l.startsWith('dm:') || l.startsWith('room:')) ? (l.startsWith('dm:') ? `chat:${l}` : l) : null);

  it('defers to the shared rule when it has an answer', () => {
    expect(channelForCallCard('dm:a:b', shared)).toBe('chat:dm:a:b');
    expect(channelForCallCard('room:design', shared)).toBe('room:design');
  });

  it("sends a document call's card to the document chat panel's thread", () => {
    expect(channelForCallCard('6ea7c8fd-1234-4abc-8def-0123456789ab', shared)).toBe('chat:call:6ea7c8fd-1234-4abc-8def-0123456789ab');
  });

  it('still has no answer for a bare lobby', () => {
    expect(channelForCallCard('global-hangout', shared)).toBeNull();
    expect(channelForCallCard(null, shared)).toBeNull();
  });

  // Values produced by frontend/src/hooks/useShareToRoom.ts roomFeedChannel on 2026-09-09.
  it('matches the frontend derivation byte for byte, hash fallback included', () => {
    expect(callFeedChannelForLobby('x'.repeat(120))).toBe(`chat:call:${'x'.repeat(60)}-g55340`);
    expect(callFeedChannelForLobby(`a-very-long-lobby-${'q'.repeat(90)}`)).toBe(`chat:call:a-very-long-lobby-${'q'.repeat(42)}-bzuvnh`);
  });
});
