'use strict';

const { EventEmitter } = require('events');
const { dispatchApiRoute, matchApiRoute } = require('../../src/realtime-fanout/api-routes');

function request(url, token = 'test-user-token') {
    const req = new EventEmitter();
    Object.assign(req, { url, method: 'GET', headers: token ? { authorization: `Bearer ${token}` } : {} });
    process.nextTick(() => req.emit('end'));
    return req;
}
function response() {
    return {
        status: 0, body: null, headersSent: false,
        setHeader() {},
        writeHead(status) { this.status = status; this.headersSent = true; },
        end(body) { this.body = body ? JSON.parse(body) : null; },
    };
}

// This is the dispatcher used by the real HTTP listener, with the JWT verifier
// injected at its boundary. Service auth remains enabled throughout the tests.
describe('browser capability discovery', () => {
    let oldSecret;
    beforeEach(() => {
        oldSecret = process.env.SERVICE_AUTH_SECRET;
        process.env.SERVICE_AUTH_SECRET = 'capability-test-service-secret-padded-to-32-byte-minimum-0123';
    });
    afterEach(() => {
        if (oldSecret === undefined) delete process.env.SERVICE_AUTH_SECRET;
        else process.env.SERVICE_AUTH_SECRET = oldSecret;
    });
    async function ask(url, overrides = {}, token) {
        const req = request(url, token);
        const res = response();
        const auth = jest.fn(async () => 'alice');
        const deps = {
            messageRouter: null, presenceService: null, chatService: null, activityService: null,
            enabledServices: ['chat', 'crdt', 'fileupload'], logger: { warn() {}, error() {}, info() {} },
            authenticateCapabilityReader: auth, ...overrides,
        };
        await dispatchApiRoute(req, res, matchApiRoute('GET', url.split('?')[0]), deps);
        return { res, auth };
    }

    it('allows an authenticated browser to discover conversation features without a service secret', async () => {
        const { res, auth } = await ask('/api/capabilities?name=conversation.files&channel=general');
        expect(auth).toHaveBeenCalledTimes(1);
        expect(res.status).toBe(200);
        expect(res.body.enabled).toBe(true);
    });
    it('stops when the JWT verifier rejects the browser', async () => {
        const { res } = await ask('/api/capabilities?name=chat', {
            authenticateCapabilityReader: async (_req, res) => {
                res.writeHead(401); res.end(JSON.stringify({ error: 'invalid token' })); return null;
            },
        });
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: 'invalid token' });
    });
    it('does not admit a bearer token without a configured JWT verifier', async () => {
        const { res } = await ask('/api/capabilities?name=chat', { authenticateCapabilityReader: undefined });
        expect(res.status).toBe(401);
    });
    it('does not bypass service auth for anonymous callers', async () => {
        const { res, auth } = await ask('/api/capabilities?name=chat', {}, null);
        expect(auth).not.toHaveBeenCalled();
        expect(res.status).toBe(401);
    });
    it('does not grant browser access to other service-only routes', async () => {
        const { res, auth } = await ask('/api/feature-flags');
        expect(auth).not.toHaveBeenCalled();
        expect(res.status).toBe(401);
    });
    it.each([
        ['chat:dm:alice:bob', 200],
        ['chat:dm:bob:carol', 403],
    ])('enforces DM membership for %s', async (channel, status) => {
        const { res } = await ask(`/api/capabilities?name=chat&channel=${encodeURIComponent(channel)}`);
        expect(res.status).toBe(status);
    });
    it('does not expose channel ACL metadata to the browser', async () => {
        const { res } = await ask('/api/capabilities?name=chat&channel=general', {
            messageRouter: { getChannelConfig: () => ({ eventBundle: 'chat@1', enabled: true, permissions: { subscribers: ['private-user'] } }) },
        });
        expect(res.status).toBe(200);
        expect(res.body.enabled).toBe(true);
        expect(res.body.metadata).toBeUndefined();
    });
});
