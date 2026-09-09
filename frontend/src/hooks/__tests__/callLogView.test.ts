import { describe, expect, it } from 'vitest';
import { counterpartsOf, formatCallDuration, type CallLogEntry } from '../useCallLog';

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
});
