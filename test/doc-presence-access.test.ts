// NFR #7 — a document's presence roster (`doc:<id>`) is for readers of the
// document: subscribe, get and announcing yourself are decided by platform-api's
// `document:read` (cached), and a raw `presence:doc:<id>` subscribe needs this
// replica's decision first.

'use strict';

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

import {
    DocumentPresenceAccess,
    documentOfPresenceChannel,
    documentPresenceChannelDenial,
    preauthorizeDocumentPresenceChannel,
    setDocumentPresenceAccess,
} from '../src/realtime-fanout/doc-presence-access';

const PresenceService = require('../src/realtime-fanout/presence-service');

const users: Record<string, any> = {
    'c-reader': { userId: 'alice', orgId: 'default' },
    'c-stranger': { userId: 'mallory', orgId: 'default' },
};

class MockRouter {
    sent: Array<{ clientId: string; message: any }> = [];
    subscribed: Array<{ clientId: string; channel: string }> = [];
    getClientData(clientId: string) { return { userContext: users[clientId] }; }
    checkChannel(): boolean { return true; } // these harnesses are not about channel authorization
    sendToClient(clientId: string, message: any) { this.sent.push({ clientId, message }); }
    async sendToChannel() { /* noop */ }
    async subscribeToChannel(clientId: string, channel: string) { this.subscribed.push({ clientId, channel }); }
    async unsubscribeFromChannel() { /* noop */ }
}
const logger = { debug() {}, info() {}, warn() {}, error() {} };

function platformReading(readers: string[]) {
    return { authorize: jest.fn(async (b: any) => ({ allow: readers.includes(b.userId), documentId: b.documentId })) };
}

describe('DocumentPresenceAccess', () => {
    test('names the document of doc:<id> and presence:doc:<id> only', () => {
        expect(documentOfPresenceChannel('doc:abc-1')).toBe('abc-1');
        expect(documentOfPresenceChannel('presence:doc:abc-1')).toBe('abc-1');
        expect(documentOfPresenceChannel('general')).toBeNull();
    });

    test('asks the platform once per (user, document) and caches both answers', async () => {
        const platform = platformReading(['alice']);
        const kv = { get: jest.fn(async () => null), set: jest.fn(async () => 'OK') };
        const access = new DocumentPresenceAccess(platform, kv);
        expect(await access.authorize({ userId: 'alice' }, 'd1')).toBe(true);
        expect(await access.authorize({ userId: 'alice' }, 'd1')).toBe(true);
        expect(await access.authorize({ userId: 'mallory' }, 'd1')).toBe(false);
        expect(await access.authorize({ userId: 'mallory' }, 'd1')).toBe(false);
        expect(platform.authorize).toHaveBeenCalledTimes(2);
        expect(kv.set).toHaveBeenCalledWith('presence:docaccess:alice|d1', '1', { EX: 60 });
        expect(kv.set).toHaveBeenCalledWith('presence:docaccess:mallory|d1', '0', { EX: 60 });
    });

    test('another replica reads the decision from the cache Redis', async () => {
        const platform = platformReading([]);
        const kv = { get: jest.fn(async () => '1'), set: jest.fn(async () => 'OK') };
        const access = new DocumentPresenceAccess(platform, kv);
        expect(await access.authorize({ userId: 'alice' }, 'd1')).toBe(true);
        expect(platform.authorize).not.toHaveBeenCalled();
    });

    test('a platform failure refuses and is not remembered', async () => {
        const platform = { authorize: jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ allow: true }) };
        const access = new DocumentPresenceAccess(platform);
        expect(await access.authorize({ userId: 'alice' }, 'd1')).toBe(false);
        expect(await access.authorize({ userId: 'alice' }, 'd1')).toBe(true);
    });

    test('no user refuses; a document grant reads its own document only', async () => {
        const access = new DocumentPresenceAccess(platformReading(['alice']));
        expect(await access.authorize(null, 'd1')).toBe(false);
        const guest = { userId: 'g', documentGrantToken: 't', channels: ['doc:d1'] };
        expect(await access.authorize(guest, 'd1')).toBe(true);
        expect(await access.authorize(guest, 'd2')).toBe(false);
    });

    test('raw presence:doc subscribe needs a decision made here first (restore pre-authorizes)', async () => {
        const access = new DocumentPresenceAccess(platformReading(['alice']));
        setDocumentPresenceAccess(access);
        try {
            expect(documentPresenceChannelDenial({ userId: 'alice' }, 'presence:doc:d1')).not.toBeNull();
            await preauthorizeDocumentPresenceChannel({ userId: 'alice' }, 'presence:doc:d1');
            expect(documentPresenceChannelDenial({ userId: 'alice' }, 'presence:doc:d1')).toBeNull();
            await preauthorizeDocumentPresenceChannel({ userId: 'mallory' }, 'presence:doc:d1');
            expect(documentPresenceChannelDenial({ userId: 'mallory' }, 'presence:doc:d1')).not.toBeNull();
            expect(documentPresenceChannelDenial({ userId: 'mallory' }, 'presence:general')).toBeNull();
        } finally {
            setDocumentPresenceAccess(null);
        }
    });
});

describe('PresenceService on doc:<id>', () => {
    let svc: any;
    let router: MockRouter;
    beforeEach(() => {
        setDocumentPresenceAccess(new DocumentPresenceAccess(platformReading(['alice'])));
        router = new MockRouter();
        svc = new PresenceService(router, null, logger, null, {});
    });
    afterEach(async () => {
        setDocumentPresenceAccess(null);
        await svc.shutdown();
    });

    const denials = (clientId: string) => router.sent.filter((s) => s.clientId === clientId && s.message.type === 'error' && s.message.error?.code === 'AUTHZ_CHANNEL_DENIED');

    test('a reader subscribes and sees the roster; a stranger is refused with the channel named', async () => {
        await svc.handleSetPresence('c-reader', { status: 'online', metadata: { userId: 'alice' }, channels: ['doc:d1'] });
        await svc.handleSubscribePresence('c-reader', { channel: 'doc:d1' });
        await svc.handleSubscribePresence('c-stranger', { channel: 'doc:d1' });
        expect(router.subscribed).toEqual([{ clientId: 'c-reader', channel: 'presence:doc:d1' }]);
        expect(denials('c-reader')).toHaveLength(0);
        expect(denials('c-stranger')).toHaveLength(1);
        expect(denials('c-stranger')[0].message.channel).toBe('doc:d1');
    });

    test('a stranger cannot get the roster or announce themselves on it; other channels still apply', async () => {
        await svc.handleSetPresence('c-reader', { status: 'online', metadata: { userId: 'alice' }, channels: ['doc:d1'] });
        await svc.handleGetPresence('c-stranger', { channel: 'doc:d1' });
        expect(router.sent.some((s) => s.clientId === 'c-stranger' && s.message.action === 'presence')).toBe(false);
        await svc.handleSetPresence('c-stranger', { status: 'online', metadata: { userId: 'mallory' }, channels: ['general', 'doc:d1'] });
        expect(svc._mergedChannelPresence('doc:d1').map((p: any) => p.clientId)).toEqual(['c-reader']);
        expect(svc._mergedChannelPresence('general').map((p: any) => p.clientId)).toEqual(['c-stranger']);
        expect(denials('c-stranger')).toHaveLength(2);
    });
});

describe('presence get {targetClientId} (NFR #153)', () => {
    let svc: any;
    let router: MockRouter;
    beforeEach(() => {
        users['c-other'] = { userId: 'bob', orgId: 'default', channels: ['doc:d1'] };
        setDocumentPresenceAccess(new DocumentPresenceAccess(platformReading(['alice', 'bob'])));
        router = new MockRouter();
        svc = new PresenceService(router, null, logger, null, {});
    });
    afterEach(async () => {
        delete users['c-other'];
        setDocumentPresenceAccess(null);
        await svc.shutdown();
    });
    const answers = (clientId: string) => router.sent.filter((s) => s.clientId === clientId && s.message.action === 'presence');
    const denials = (clientId: string) => router.sent.filter((s) => s.clientId === clientId && s.message.error?.code === 'AUTHZ_CHANNEL_DENIED');

    test('a stranger sharing no channel is refused, a missing target too', async () => {
        await svc.handleSetPresence('c-reader', { status: 'online', metadata: { deckSlide: 4 }, channels: ['doc:d1', 'room:x'] });
        await svc.handleGetPresence('c-stranger', { targetClientId: 'c-reader' });
        await svc.handleGetPresence('c-stranger', { targetClientId: 'c-nobody' });
        expect(answers('c-stranger')).toHaveLength(0);
        expect(denials('c-stranger')).toHaveLength(2);
    });

    test('sharing a document channel is not enough without document:read', async () => {
        await svc.handleSetPresence('c-reader', { status: 'online', metadata: { deckSlide: 4 }, channels: ['doc:d1'] });
        svc.clientChannels.set('c-stranger', new Set(['doc:d1'])); // e.g. set before the guard existed
        await svc.handleGetPresence('c-stranger', { targetClientId: 'c-reader' });
        expect(answers('c-stranger')).toHaveLength(0);
    });

    test('a peer on a shared readable channel gets only that channel; you always get your own entry', async () => {
        await svc.handleSetPresence('c-reader', { status: 'online', metadata: { deckSlide: 4 }, channels: ['room:x', 'doc:d1'] });
        await svc.handleSetPresence('c-other', { status: 'online', metadata: {}, channels: ['doc:d1'] });
        await svc.handleGetPresence('c-other', { targetClientId: 'c-reader' });
        const [answer] = answers('c-other');
        expect(answer.message.channel).toBe('doc:d1');
        expect(answer.message.data.channels).toEqual(['doc:d1']);
        await svc.handleGetPresence('c-reader', { targetClientId: 'c-reader' });
        expect(answers('c-reader')[0].message.data.channels).toEqual(['room:x', 'doc:d1']);
    });
});

describe('document-events subscribe (NFR #149)', () => {
    const { guardDocumentEvents } = require('../src/realtime-fanout/document-events-access');
    afterEach(() => setDocumentPresenceAccess(null));

    test('a reader joins; a stranger is refused with AUTHZ_CHANNEL_DENIED naming doc-comments:<id>', async () => {
        setDocumentPresenceAccess(new DocumentPresenceAccess(platformReading(['alice'])));
        const router = new MockRouter();
        const dispatched = jest.fn(async () => {});
        const svc = guardDocumentEvents({ messageRouter: router, handleAction: dispatched }, logger);
        await svc.handleAction('c-reader', 'subscribe', { documentId: 'd1' });
        await svc.handleAction('c-stranger', 'subscribe', { documentId: 'd1' });
        await svc.handleAction('c-stranger', 'unsubscribe', { documentId: 'd1' });
        expect(dispatched.mock.calls.map((c: any[]) => [c[0], c[1]])).toEqual([['c-reader', 'subscribe'], ['c-stranger', 'unsubscribe']]);
        const denied = router.sent.filter((s) => s.clientId === 'c-stranger');
        expect(denied).toHaveLength(1);
        expect(denied[0].message).toMatchObject({ type: 'error', service: 'document-events', code: 'AUTHZ_CHANNEL_DENIED', channel: 'doc-comments:d1' });
    });

    test('raw doc-comments subscribe and restore need a decision made here first', async () => {
        setDocumentPresenceAccess(new DocumentPresenceAccess(platformReading(['alice'])));
        expect(documentPresenceChannelDenial({ userId: 'alice' }, 'doc-comments:d1')).not.toBeNull();
        await preauthorizeDocumentPresenceChannel({ userId: 'alice' }, 'doc-comments:d1');
        expect(documentPresenceChannelDenial({ userId: 'alice' }, 'doc-comments:d1')).toBeNull();
        await preauthorizeDocumentPresenceChannel({ userId: 'mallory' }, 'doc-comments:d1');
        expect(documentPresenceChannelDenial({ userId: 'mallory' }, 'doc-comments:d1')).not.toBeNull();
    });
});
