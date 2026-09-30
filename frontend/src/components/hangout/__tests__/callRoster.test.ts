// callRoster.test.ts — the in-call roster's two halves (A15).
import { describe, it, expect } from 'vitest';
import { applyRosterFrame, dropOwnMembership, type CallRoster } from '../callRoster';

const activeCall = (lobbyName: string, participantUserIds: string[], active = true) => ({
  type: 'call', action: 'active-call', data: { lobbyName, callId: 'c1', active, participantUserIds },
});

describe('applyRosterFrame', () => {
  it('seeds everyone an active-call lists, the local user included', () => {
    const r = applyRosterFrame(new Map(), activeCall('dm:a:me', ['me', 'a']));
    expect([...r.keys()].sort()).toEqual(['a', 'me']);
  });

  it('an inactive answer clears that lobby only', () => {
    let r: CallRoster = applyRosterFrame(new Map(), activeCall('dm:a:me', ['me', 'a']));
    r = applyRosterFrame(r, activeCall('room:x', ['b']));
    r = applyRosterFrame(r, activeCall('dm:a:me', [], false));
    expect([...r.keys()]).toEqual(['b']);
  });

  it('user-status adds and removes one person', () => {
    let r: CallRoster = applyRosterFrame(new Map(), { type: 'call', action: 'user-status', data: { userId: 'a', inCall: true, lobbyName: 'L', callId: 'c' } });
    expect(r.get('a')).toEqual({ lobbyName: 'L', callId: 'c' });
    r = applyRosterFrame(r, { type: 'call', action: 'user-status', data: { userId: 'a', inCall: false } });
    expect(r.size).toBe(0);
  });

  it('returns the same map for frames it does not read', () => {
    const prev: CallRoster = new Map();
    expect(applyRosterFrame(prev, { type: 'chat', action: 'message' })).toBe(prev);
    expect(applyRosterFrame(prev, { type: 'call', action: 'ended', data: { lobbyName: 'L' } })).toBe(prev);
  });
});

describe('dropOwnMembership', () => {
  it('removes our entry for the lobby our session left', () => {
    const r = applyRosterFrame(new Map(), activeCall('dm:a:me', ['me', 'a']));
    const next = dropOwnMembership(r, 'me', 'dm:a:me');
    expect([...next.keys()]).toEqual(['a']);
  });

  it('keeps our entry for a different lobby, and is a no-op without a user or lobby', () => {
    const r = applyRosterFrame(new Map(), activeCall('dm:b:me', ['me', 'b']));
    expect(dropOwnMembership(r, 'me', 'dm:a:me')).toBe(r);
    expect(dropOwnMembership(r, null, 'dm:b:me')).toBe(r);
    expect(dropOwnMembership(r, 'me', null)).toBe(r);
  });
});
