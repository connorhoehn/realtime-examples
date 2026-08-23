import { describe, expect, it } from 'vitest';
import { summarizeActiveCall, type CallMembership } from '../activeCallSummary';

function memberships(entries: Array<[string, string]>): Map<string, CallMembership> {
    return new Map(
        entries.map(([userId, lobbyName]) => [userId, { lobbyName, callId: `call-${lobbyName}` }]),
    );
}

const names = new Map([
    ['dev-hank', 'Hank Anderson'],
    ['dev-carol', 'Carol Johnson'],
    ['dev-bob', 'Bob Martinez'],
]);

describe('summarizeActiveCall', () => {
    it('returns null when nobody is on a call', () => {
        expect(summarizeActiveCall(new Map(), names)).toBeNull();
    });

    it('summarizes the one call in progress', () => {
        const summary = summarizeActiveCall(
            memberships([['dev-hank', 'global-hangout'], ['dev-carol', 'global-hangout']]),
            names,
        );
        expect(summary?.lobbyName).toBe('global-hangout');
        expect(summary?.count).toBe(2);
        expect(summary?.participants.map((p) => p.name))
            .toEqual(['Hank Anderson', 'Carol Johnson']);
    });

    it('surfaces the busiest lobby when several calls are running', () => {
        const summary = summarizeActiveCall(
            memberships([
                ['dev-hank', 'dm:a:b'],
                ['dev-carol', 'global-hangout'],
                ['dev-bob', 'global-hangout'],
            ]),
            names,
        );
        expect(summary?.lobbyName).toBe('global-hangout');
        expect(summary?.count).toBe(2);
    });

    // The count is the honest number of people on the call; the face pile
    // only shows the ones we can name. A presence record that hasn't
    // landed yet must not make the badge read low.
    it('counts people whose display name has not resolved yet', () => {
        const summary = summarizeActiveCall(
            memberships([['dev-hank', 'global-hangout'], ['dev-stranger', 'global-hangout']]),
            names,
        );
        expect(summary?.count).toBe(2);
        expect(summary?.participants).toHaveLength(1);
    });

    it('ignores memberships with no lobby', () => {
        expect(summarizeActiveCall(memberships([['dev-hank', '']]), names)).toBeNull();
    });
});
