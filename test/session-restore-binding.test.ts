// Security review 2026-11-07, package 17: session restore handed the stored
// clientId and subscriptions to whoever presented the token, without looking
// at who the fresh JWT says they are; and the token travelled in the URL
// query, where proxies and access logs keep it. Restore is now bound to the
// JWT subject, and the token moves to the first frame after connect (the
// query form stays accepted for one release, behind
// WSG_ACCEPT_QUERY_SESSION_TOKEN).

import {
    resolveReconnection,
    parseResumeFrame,
    offersSessionResume,
    SESSION_RESUME_PROTOCOL,
} from '../src/middleware/reconnection-handler';

jest.mock('../src/observability/metrics', () => ({
    recordReconnectionAttempt: jest.fn(),
    recordReconnectionSuccess: jest.fn(),
    recordReconnectionFailure: jest.fn(),
}));

const quiet = { debug() {}, info() {}, warn: jest.fn(), error() {} };
const stored = { clientId: 'client-alice', userContext: { userId: 'alice' }, subscriptions: ['room:a'], createdAt: Date.now() };
const sessions = () => ({ restoreSession: jest.fn(async (t: string) => (t === 'tok-alice' ? stored : null)) });
const req = (qs = '') => ({ url: `/ws${qs}`, headers: {} }) as any;

describe('session restore is bound to the JWT subject', () => {
    it('a restore with a token whose stored userId differs from the JWT subject is refused', async () => {
        const metrics = { recordReconnectionAttempt: jest.fn(), recordReconnectionFailure: jest.fn() };
        const r = await resolveReconnection(req(), sessions(), quiet, metrics, { sessionToken: 'tok-alice', userContext: { userId: 'mallory' } });
        expect(r.restored).toBe(false);
        expect(r.clientId).not.toBe('client-alice');
        expect(r.subscriptions).toEqual([]);
        expect(r.userContext).toBeNull();
        expect(metrics.recordReconnectionFailure).toHaveBeenCalledWith('subject_mismatch');
    });

    it('the same subject restores', async () => {
        const r = await resolveReconnection(req(), sessions(), quiet, null, { sessionToken: 'tok-alice', userContext: { userId: 'alice' } });
        expect(r.restored).toBe(true);
        expect(r.clientId).toBe('client-alice');
        expect(r.subscriptions).toEqual(['room:a']);
    });

    it('a missing fresh identity fails closed (undefined or null context)', async () => {
        for (const userContext of [undefined, null]) {
            const r = await resolveReconnection(req(), sessions(), quiet, null, { sessionToken: 'tok-alice', userContext });
            expect(r.restored).toBe(false);
            expect(r.clientId).not.toBe('client-alice');
        }
    });

    it('a stored session without a userId is not restorable', async () => {
        const s = { restoreSession: jest.fn(async () => ({ ...stored, userContext: null })) };
        const r = await resolveReconnection(req(), s, quiet, null, { sessionToken: 'tok-alice', userContext: { userId: 'alice' } });
        expect(r.restored).toBe(false);
    });
});

describe('resume token source', () => {
    const prev = process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN;
    afterEach(() => { if (prev === undefined) delete process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN; else process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN = prev; });

    it('the first-frame token wins over the URL; a frame-supplied null means "no resume"', async () => {
        const s = sessions();
        const r = await resolveReconnection(req('?sessionToken=tok-alice'), s, quiet, null, { sessionToken: null, userContext: { userId: 'alice' } });
        expect(r.restored).toBe(false);
        expect(s.restoreSession).not.toHaveBeenCalled();
    });

    it('the query form is refused by default and accepted only when WSG_ACCEPT_QUERY_SESSION_TOKEN=true', async () => {
        delete process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN;
        expect((await resolveReconnection(req('?sessionToken=tok-alice'), sessions(), quiet, null, { userContext: { userId: 'alice' } })).restored).toBe(false);
        process.env.WSG_ACCEPT_QUERY_SESSION_TOKEN = 'true';
        expect((await resolveReconnection(req('?sessionToken=tok-alice'), sessions(), quiet, null, { userContext: { userId: 'alice' } })).restored).toBe(true);
    });

    it('the resume frame and the subprotocol that announces it', () => {
        expect(parseResumeFrame(JSON.stringify({ type: 'resume', sessionToken: 'tok-alice' }))).toBe('tok-alice');
        expect(parseResumeFrame(Buffer.from(JSON.stringify({ type: 'resume', sessionToken: 'tok-alice' })))).toBe('tok-alice');
        expect(parseResumeFrame(JSON.stringify({ service: 'chat', action: 'send' }))).toBeNull();
        expect(parseResumeFrame(JSON.stringify({ type: 'resume', sessionToken: 'x'.repeat(500) }))).toBeNull();
        expect(parseResumeFrame('not json')).toBeNull();
        expect(offersSessionResume({ headers: { 'sec-websocket-protocol': `bearer-token-v1, jwt, ${SESSION_RESUME_PROTOCOL}` } } as any)).toBe(true);
        expect(offersSessionResume({ headers: { 'sec-websocket-protocol': 'bearer-token-v1, jwt' } } as any)).toBe(false);
    });
});
