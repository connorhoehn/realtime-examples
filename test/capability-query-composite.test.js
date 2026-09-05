// test/capability-query-composite.test.js
//
// GET /api/capabilities for a COMPOSITE name — one a product asks about
// ("do you provision documents in a conversation here?") expressed in terms of
// the services that have to be running for it to work.
//
// The failure this exists to prevent is a capability gate that is worse than
// no gate: without the table every conversation.* question falls through to
// `no-config-registered`, the surface reports the feature absent, and it is
// absent on a gateway perfectly capable of running it.

'use strict';

const { handleCapabilityQuery } = require('../src/realtime-fanout/api-routes');

function makeRes() {
    const res = {
        statusCode: null,
        headers: null,
        body: null,
        headersSent: false,
        writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
        end(body) { this.body = body ? JSON.parse(body) : null; this.headersSent = true; },
    };
    return res;
}

const ask = async (name, enabledServices) => {
    const res = makeRes();
    await handleCapabilityQuery(
        { url: `/api/capabilities?name=${encodeURIComponent(name)}&channel=general` },
        res,
        { messageRouter: null, enabledServices, logger: { warn() {}, error() {} } },
    );
    return res.body;
};

const ALL = ['chat', 'presence', 'cursor', 'reaction', 'crdt', 'fileupload', 'notification', 'call'];

describe('composite capabilities', () => {
    it('is enabled when every service it rests on is', async () => {
        const body = await ask('conversation.documents', ALL);
        expect(body).toMatchObject({ enabled: true, source: 'composite' });
    });

    it('is disabled when a service it rests on is not running', async () => {
        const body = await ask('conversation.documents', ['chat', 'presence']);
        expect(body.enabled).toBe(false);
    });

    // Files need both the upload path and somewhere for the file to land.
    it('requires ALL of them, not any', async () => {
        expect((await ask('conversation.files', ['chat'])).enabled).toBe(false);
        expect((await ask('conversation.files', ['fileupload'])).enabled).toBe(false);
        expect((await ask('conversation.files', ['chat', 'fileupload'])).enabled).toBe(true);
    });

    // "requires: crdt" is the difference between a fix and a guess.
    it('names what is missing', async () => {
        const body = await ask('conversation.mentions', ['chat']);
        expect(body.reason).toContain('notification');
        expect(body.reason).not.toContain('chat');
    });

    it('reports what it rests on either way', async () => {
        expect((await ask('conversation.calls', ALL)).metadata.requires).toEqual(['call']);
        expect((await ask('conversation.calls', [])).metadata.requires).toEqual(['call']);
    });

    it('leaves a plain service name on the existing baseline', async () => {
        const body = await ask('chat', ALL);
        expect(body).toMatchObject({ enabled: true, source: 'enabled-services' });
    });

    // An unknown name must not become enabled by accident.
    it('still reports an unknown capability as not configured', async () => {
        const body = await ask('something.else', ALL);
        expect(body).toMatchObject({ enabled: false, reason: 'no-config-registered' });
    });

    it('answers a composite as disabled when no services are enabled at all', async () => {
        const body = await ask('conversation.pins', undefined);
        expect(body.enabled).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// ENABLED_SERVICES is not the whole truth.
//
// It lists only the WS services an operator can switch off. Call, notification
// and file upload are registered unconditionally and appear in neither that
// list nor a CRD, so answering from it alone reports three working features as
// absent — a gate that lies in the direction of hiding things that work.
// ---------------------------------------------------------------------------

describe('composite capabilities read the service registry too', () => {
    const askWithRegistry = async (name, enabledServices, registered) => {
        const res = makeRes();
        await handleCapabilityQuery(
            { url: `/api/capabilities?name=${encodeURIComponent(name)}&channel=general` },
            res,
            {
                messageRouter: null,
                enabledServices,
                hasService: (n) => registered.includes(n),
                logger: { warn() {}, error() {} },
            },
        );
        return res.body;
    };

    it('counts a service that is running but not in ENABLED_SERVICES', async () => {
        const body = await askWithRegistry('conversation.calls', ['chat'], ['call']);
        expect(body.enabled).toBe(true);
    });

    it('accepts either source for each half of a composite', async () => {
        const body = await askWithRegistry('conversation.files', ['chat'], ['fileupload']);
        expect(body.enabled).toBe(true);
    });

    it('is still disabled when neither source has it', async () => {
        const body = await askWithRegistry('conversation.calls', ['chat'], ['notification']);
        expect(body).toMatchObject({ enabled: false });
        expect(body.reason).toContain('call');
    });
});
