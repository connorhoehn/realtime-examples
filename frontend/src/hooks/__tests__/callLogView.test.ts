import { describe, expect, it } from 'vitest';
import { counterpartsOf, formatCallDuration, isPlaceLobby, placeLabelOf, type CallLogEntry } from '../useCallLog';

const row = (over: Partial<CallLogEntry>): CallLogEntry => ({ userId: 'me', callId: 'c', direction: 'incoming', callerId: 'ana', targetUserIds: ['me'], lobbyName: 'dm:ana:me', audioOnly: false, outcome: 'missed', startedAt: '2026-09-09T10:00:00Z', ...over });

describe('call log view helpers', () => {
  it('formats a duration like a phone does, and a dash for a call never answered', () => {
    expect(formatCallDuration(undefined)).toBe('—');
    expect(formatCallDuration(65_000)).toBe('1:05');
    expect(formatCallDuration(3_725_000)).toBe('1:02:05');
  });
  it('names the other party from either direction', () => {
    expect(counterpartsOf(row({}), 'me')).toEqual(['ana']);
    expect(counterpartsOf(row({ direction: 'outgoing', callerId: 'me', targetUserIds: ['bob', 'cy'] }), 'me')).toEqual(['bob', 'cy']);
  });
  it('names nobody for a call you joined — the place is the other end', () => {
    // Falling through to `callerId` here would print your own name in the
    // With column, since a join is reported by whoever joined.
    expect(counterpartsOf(row({ direction: 'joined', callerId: 'me', targetUserIds: [] }), 'me')).toEqual([]);
  });
});

describe('naming the place a call happened in', () => {
  it('turns a lobby into something a person would recognise', () => {
    // This is what the With column shows instead of "Unknown" for every row
    // with no counterpart — a room, the shared hangout, an ambient invite.
    expect(placeLabelOf('global-hangout')).toBe('Shared hangout');
    expect(placeLabelOf('room:design-standup')).toBe('Design standup');
    expect(placeLabelOf('dm:ana:me')).toBeNull();
  });
  it('knows which lobbies anyone may walk into', () => {
    expect(isPlaceLobby('global-hangout')).toBe(true);
    expect(isPlaceLobby('room:design-standup')).toBe(true);
    expect(isPlaceLobby('dm:ana:me')).toBe(false);
    expect(isPlaceLobby('dmg:abc123')).toBe(false);
  });
});
