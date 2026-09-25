// test/call-card.test.ts
//
// The call card's lifecycle helpers (src/call/call-card.ts): one card per
// call across replicas, posted live and patched to ended in place.

import {
  callCardText,
  endedCallPatch,
  findCallCard,
  liveCallMetadata,
  makeCallCardIndex,
  missedCallMetadata,
  unionParticipants,
} from '../src/call/call-card';

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    async set(key: string, value: string, opts: { NX?: true; EX: number }) {
      if (opts.NX && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    async get(key: string) { return store.get(key) ?? null; },
    async del(keys: string | string[]) { for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k); return 1; },
  };
}

describe('makeCallCardIndex', () => {
  // Two replicas can see the same accept; only one may post the card.
  it('claims a call once across nodes', async () => {
    const redis = fakeRedis();
    const a = makeCallCardIndex(redis);
    const b = makeCallCardIndex(redis);
    expect(await a.claim('c1')).toBe(true);
    expect(await b.claim('c1')).toBe(false);
    expect(await a.claim('c1')).toBe(false);
  });

  // The end may land on the node that never saw the start.
  it('finds a card remembered by another node, with who it named', async () => {
    const redis = fakeRedis();
    const a = makeCallCardIndex(redis);
    const b = makeCallCardIndex(redis);
    const alice = { userId: 'u-alice', displayName: 'Alice Chen' };
    await a.remember('c1', { channel: 'chat:dm:x:y', messageId: 'm1', participants: [alice] });
    expect(await b.lookup('c1')).toEqual({ channel: 'chat:dm:x:y', messageId: 'm1', participants: [alice] });
    await b.forget('c1');
    expect(await a.lookup('c1')).toBeNull();
    expect(await a.claim('c1')).toBe(true);
  });

  it('works without redis, per process', async () => {
    const idx = makeCallCardIndex(null);
    expect(await idx.claim('c1')).toBe(true);
    expect(await idx.claim('c1')).toBe(false);
    await idx.remember('c1', { channel: 'ch', messageId: 'm' });
    expect(await idx.lookup('c1')).toEqual({ channel: 'ch', messageId: 'm' });
    expect(await idx.lookup('c2')).toBeNull();
  });

  // A Redis that is down must not stop a card from being posted.
  it('falls back to the local guard when redis throws', async () => {
    const broken = { set: async () => { throw new Error('down'); }, get: async () => { throw new Error('down'); }, del: async () => { throw new Error('down'); } };
    const warn = jest.fn();
    const idx = makeCallCardIndex(broken, { warn });
    expect(await idx.claim('c1')).toBe(true);
    expect(await idx.claim('c1')).toBe(false);
    await idx.remember('c1', { channel: 'ch', messageId: 'm' });
    expect(await idx.lookup('c1')).toEqual({ channel: 'ch', messageId: 'm' });
    expect(warn).toHaveBeenCalled();
  });
});

describe('card metadata', () => {
  const alice = { userId: 'u-alice', displayName: 'Alice Chen' };
  const bob = { userId: 'u-bob', displayName: 'Bob Martinez' };

  it('a live card is live, with a clock start and the people in it', () => {
    const meta = liveCallMetadata({ callId: 'c1', lobbyName: 'dm:u-alice:u-bob', startedAt: 1_700_000_000_000, participants: [alice, bob], starter: 'Alice Chen' });
    expect(meta).toMatchObject({ kind: 'call', callId: 'c1', live: true, startedAt: '2023-11-14T22:13:20.000Z', displayName: 'Alice Chen' });
    expect(meta.participants).toEqual([alice, bob]);
  });

  // Merged over the live card: the ended patch says only what changed, and
  // never drops the start it counts from.
  it('the ended patch turns live off and carries the final roster and duration', () => {
    const patch = endedCallPatch({ endedAt: 1_700_000_024_000, durationMs: 24_000, participants: [alice, bob], recordingFields: { recorded: false, notRecordedReason: 'room-setting-off' } });
    expect(patch).toEqual({
      live: false,
      endedAt: '2023-11-14T22:13:44.000Z',
      durationMs: 24_000,
      participants: [alice, bob],
      recorded: false,
      notRecordedReason: 'room-setting-off',
    });
    expect('startedAt' in patch).toBe(false);
    expect('callId' in patch).toBe(false);
  });

  it('omits a duration it does not have rather than saying zero', () => {
    expect('durationMs' in endedCallPatch({ endedAt: 1, participants: [] })).toBe(false);
  });

  it('a missed card is never live and names its outcome', () => {
    const meta = missedCallMetadata({ callId: 'c1', lobbyName: 'dm:u-alice:u-bob', invitedAt: 1_700_000_000_000, endedAt: 1_700_000_030_000, reason: 'no-answer', starter: 'Alice Chen' });
    expect(meta).toMatchObject({ kind: 'call', callId: 'c1', live: false, outcome: 'no-answer', participants: [], displayName: 'Alice Chen' });
  });

  it('words a client without cards can still read', () => {
    expect(callCardText('live', 'Alice Chen')).toBe('Alice Chen started a call');
    expect(callCardText('missed', 'Alice Chen')).toBe('Missed call from Alice Chen');
    expect(callCardText('live')).toBe('Someone started a call');
  });
});

describe('findCallCard', () => {
  it('finds the card for a call among a channel history, newest first', () => {
    const history = [
      { id: 'm1', metadata: { kind: 'call', callId: 'old' } },
      { id: 'm2', metadata: { kind: 'document', documentId: 'd' } },
      { id: 'm3', metadata: { kind: 'call', callId: 'c1' } },
      { id: 'm4', metadata: null },
    ];
    expect(findCallCard(history, 'c1')).toBe('m3');
    expect(findCallCard(history, 'nope')).toBeNull();
  });
});

describe('unionParticipants', () => {
  // The end may be seen after the sockets are gone, when nobody resolves.
  it('keeps who the live card named and adds who still resolves, once each', () => {
    const live = [{ userId: 'u-alice', displayName: 'Alice Chen' }, { userId: 'u-bob' }];
    const now = [{ userId: 'u-bob', displayName: 'Bob Martinez' }, { userId: 'u-carol', displayName: 'Carol' }];
    expect(unionParticipants(live, now)).toEqual([
      { userId: 'u-alice', displayName: 'Alice Chen' },
      { userId: 'u-bob', displayName: 'Bob Martinez' },
      { userId: 'u-carol', displayName: 'Carol' },
    ]);
    expect(unionParticipants(undefined, [])).toEqual([]);
  });
});
