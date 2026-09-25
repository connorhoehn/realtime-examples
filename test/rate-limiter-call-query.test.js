// test/rate-limiter-call-query.test.js
//
// Document calls lane C, 2026-09-25: every call frame shared one 5/sec bucket,
// so a client re-asking `status` in a loop (an RM hook echo) used it up and the
// gateway refused that person's `accepted` — "Frank never joined" in the 02
// scenes. Queries and live state now have their own bucket; the signalling
// edges keep the tight anti-abuse cap.

'use strict';

const RateLimiter = require('../src/middleware/rate-limiter');
const { RATE_LIMITS, PER_USER_RATE_LIMITS } = require('../src/config/constants');

class NoopLogger { debug() {} info() {} warn() {} error() {} }

describe('call rate buckets', () => {
    let rl;
    beforeEach(() => { rl = new RateLimiter(new NoopLogger()); });
    afterEach(() => { rl.destroy?.(); });

    it('classifies queries and live state apart from invites, answers and hang-ups', () => {
        expect(rl.detectMessageType({ service: 'call', action: 'status' })).toBe('call-status');
        for (const action of ['meta', 'participant-state', 'user-status']) {
            expect(rl.detectMessageType({ service: 'call', action })).toBe('call-query');
        }
        for (const action of ['invite', 'accepted', 'declined', 'cancelled', 'ended', 'present', 'set-documents', 'remove-participant']) {
            expect(rl.detectMessageType({ service: 'call', action })).toBe('call');
        }
    });

    it('an accept still goes through after a burst of status queries', async () => {
        const ctx = { userId: 'dev-frank' };
        for (let i = 0; i < 15; i++) await rl.checkLimit('c-frank', rl.detectMessageType({ service: 'call', action: 'status' }), ctx);
        const accept = await rl.checkLimit('c-frank', rl.detectMessageType({ service: 'call', action: 'accepted' }), ctx);
        expect(accept.allowed).toBe(true);
    });

    it('keeps the invite cap tight and bounds queries too', async () => {
        const invites = [];
        for (let i = 0; i < RATE_LIMITS.call + 1; i++) invites.push((await rl.checkLimit('c-x', 'call')).allowed);
        expect(invites.filter((a) => !a)).toHaveLength(1);
        const queries = [];
        for (let i = 0; i < RATE_LIMITS['call-query'] + 1; i++) queries.push((await rl.checkLimit('c-y', 'call-query')).allowed);
        expect(queries.filter((a) => !a)).toHaveLength(1);
        expect(PER_USER_RATE_LIMITS['call-query']).toBeGreaterThan(RATE_LIMITS['call-query']);
        // status stays tight so a non-converging status echo is cut off.
        const statuses = [];
        for (let i = 0; i < RATE_LIMITS['call-status'] + 1; i++) statuses.push((await rl.checkLimit('c-z', 'call-status')).allowed);
        expect(statuses.filter((a) => !a)).toHaveLength(1);
    });
});
