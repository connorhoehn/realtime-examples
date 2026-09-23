// test/doc-work-service.test.ts
//
// The doc-work signal service (Documents four-pane, PLAN §2.4 / WS-C):
// subscribing to `doc-work:<id>` / `doc-work-scope:<scope>` needs read access
// to the document, decided by the same document policy the CRDT channels use;
// the generic `subscribe` service refuses those prefixes; fan-out rides the
// router's subscribeToChannel, so every replica holding a subscriber gets the
// platform's signal.

import { generateKeyPairSync } from 'node:crypto';
import { createDocumentGrant } from '@connorhoehn/realtime-modules/server';
import { DocWorkService, authorizeDocWorkRead } from '../src/realtime-fanout/doc-work-service';
import { SubscribeService } from '../src/realtime-fanout/subscribe-service';
import { MessageValidator } from '../src/validators/message-validator';

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const DOC = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

/** Two gateway replicas sharing one channel → node registry, the way Redis `websocket:channel:<id>:nodes` does. */
function makeCluster() {
    const nodesByChannel = new Map<string, Set<string>>();
    const sent: Array<{ node: string; clientId: string; message: any }> = [];
    const routers = new Map<string, any>();
    const makeRouter = (node: string, clientData: Record<string, any> = {}) => {
        const members = new Map<string, Set<string>>();
        const router = {
            members,
            getClientData: (id: string) => clientData[id] ?? null,
            async subscribeToChannel(clientId: string, channel: string) {
                if (!members.has(channel)) members.set(channel, new Set());
                members.get(channel)!.add(clientId);
                if (!nodesByChannel.has(channel)) nodesByChannel.set(channel, new Set());
                nodesByChannel.get(channel)!.add(node);
                return true;
            },
            async unsubscribeFromChannel(clientId: string, channel: string) {
                members.get(channel)?.delete(clientId);
                if (members.get(channel)?.size === 0) nodesByChannel.get(channel)?.delete(node);
            },
            sendToClient(clientId: string, message: any) { sent.push({ node, clientId, message }); },
        };
        routers.set(node, router);
        return router;
    };
    /** platform-api's publishSignal: target the registered nodes, each fans out to its local members. */
    const publish = (channel: string, type: string, payload: any) => {
        for (const node of nodesByChannel.get(channel) ?? []) {
            for (const clientId of routers.get(node).members.get(channel) ?? []) {
                routers.get(node).sendToClient(clientId, { type, channel, payload });
            }
        }
    };
    return { makeRouter, publish, sent, nodesByChannel };
}

const allowAll = jest.fn(async () => true);

describe('DocWorkService', () => {
    beforeEach(() => allowAll.mockClear());

    it('subscribes doc-work:<id> after the read check, acks, and delivers the signal on both replicas', async () => {
        const cluster = makeCluster();
        const a = new DocWorkService({ messageRouter: cluster.makeRouter('gw-a'), logger, authorizeRead: allowAll });
        const b = new DocWorkService({ messageRouter: cluster.makeRouter('gw-b'), logger, authorizeRead: allowAll });
        await a.handleAction('c1', 'subscribe', { documentId: DOC, documentGrant: 'g' });
        await b.handleAction('c2', 'subscribe', { documentId: DOC });
        expect(allowAll).toHaveBeenCalledWith('c1', DOC, expect.anything(), 'g');
        expect(cluster.sent.filter((s) => s.message.action === 'subscribed').map((s) => s.message.channel)).toEqual([`doc-work:${DOC}`, `doc-work:${DOC}`]);

        cluster.publish(`doc-work:${DOC}`, 'doc:work_updated', { documentId: DOC, revision: 3, fields: ['status'] });
        const signals = cluster.sent.filter((s) => s.message.type === 'doc:work_updated');
        expect(signals.map((s) => [s.node, s.clientId])).toEqual([['gw-a', 'c1'], ['gw-b', 'c2']]);

        await a.handleAction('c1', 'unsubscribe', { documentId: DOC });
        await b.onClientDisconnect('c2');
        expect(cluster.nodesByChannel.get(`doc-work:${DOC}`)?.size).toBe(0);
        expect(b.getStats()).toEqual({ trackedClients: 0, trackedSubscriptions: 0 });
    });

    it('refuses without read access: no router subscription, one error', async () => {
        const cluster = makeCluster();
        const router = cluster.makeRouter('gw-a');
        const svc = new DocWorkService({ messageRouter: router, logger, authorizeRead: async () => false });
        await svc.handleAction('c1', 'subscribe', { documentId: DOC });
        expect(router.members.size).toBe(0);
        expect(cluster.sent.map((s) => [s.message.type, s.message.code])).toEqual([['error', 'AUTHZ_CHANNEL_DENIED']]);

        // A policy that reports its own denial is not echoed a second time.
        cluster.sent.length = 0;
        const reporting = new DocWorkService({
            messageRouter: router, logger,
            authorizeRead: async (id, _doc, service) => { service.sendError(id, 'nope', 'AUTHZ_FORBIDDEN'); return false; },
        });
        await reporting.handleAction('c1', 'subscribe', { documentId: DOC });
        expect(cluster.sent.map((s) => s.message.code)).toEqual(['AUTHZ_FORBIDDEN']);
    });

    it('a parent scope checks the parent document; a type scope joins the connection org\'s channel; bad targets are refused', async () => {
        const cluster = makeCluster();
        const router = cluster.makeRouter('gw-a', {
            c1: { userContext: { userId: 'u1', channels: [], isAdmin: false, orgId: 'org-a' } },
            c2: { userContext: { userId: 'u2', channels: [], isAdmin: false, orgId: 'org-b' } },
            c3: { userContext: { userId: 'u3', channels: [], isAdmin: true, orgId: null } },
            c4: { userContext: { userId: 'u4', channels: [], isAdmin: false, orgId: 'bad:org' } },
        });
        const svc = new DocWorkService({ messageRouter: router, logger, authorizeRead: allowAll });
        await svc.handleAction('c1', 'subscribe', { scopeId: DOC });
        expect(allowAll).toHaveBeenCalledWith('c1', DOC, expect.anything(), undefined);
        // The org comes from the connection, never the frame: a smuggled org is ignored.
        await svc.handleAction('c1', 'subscribe', { scopeId: 'type:page', orgId: 'org-b', organizationId: 'org-b' });
        await svc.handleAction('c2', 'subscribe', { scopeId: 'type:page' });
        expect(allowAll).toHaveBeenCalledTimes(1);
        expect([...router.members.keys()]).toEqual([`doc-work-scope:${DOC}`, 'doc-work-scope:org-a:type:page', 'doc-work-scope:org-b:type:page']);
        expect(cluster.sent.filter((s) => s.message.action === 'subscribed').map((s) => [s.clientId, s.message.channel, s.message.scopeId]))
            .toEqual([['c1', `doc-work-scope:${DOC}`, DOC], ['c1', 'doc-work-scope:org-a:type:page', 'type:page'], ['c2', 'doc-work-scope:org-b:type:page', 'type:page']]);

        // platform-api's org-scoped publish reaches only that org's subscriber.
        cluster.sent.length = 0;
        cluster.publish('doc-work-scope:org-a:type:page', 'doc:work_updated', { documentId: DOC, revision: 2 });
        cluster.publish('doc-work-scope:type:page', 'doc:work_updated', { documentId: DOC, revision: 2 });
        expect(cluster.sent.map((s) => [s.clientId, s.message.channel])).toEqual([['c1', 'doc-work-scope:org-a:type:page']]);

        // An org-less connection (even an admin) or an org unusable in a channel name joins nothing.
        cluster.sent.length = 0;
        await svc.handleAction('c3', 'subscribe', { scopeId: 'type:page' });
        await svc.handleAction('c4', 'subscribe', { scopeId: 'type:page' });
        expect(cluster.sent.map((s) => s.message.code)).toEqual(['AUTHZ_CHANNEL_DENIED', 'AUTHZ_CHANNEL_DENIED']);
        expect(router.members.size).toBe(3);

        // Unsubscribe resolves the same org-qualified name.
        await svc.handleAction('c1', 'unsubscribe', { scopeId: 'type:page' });
        expect(router.members.get('doc-work-scope:org-a:type:page')?.size).toBe(0);

        cluster.sent.length = 0;
        for (const bad of [{}, { documentId: 'a b' }, { scopeId: 'type:' }, { documentId: DOC, scopeId: DOC }, { documentId: 'x'.repeat(129) },
            { scopeId: 'org-b:type:page' }, { scopeId: 'a:b' }]) {
            await svc.handleAction('c1', 'subscribe', bad);
        }
        expect(cluster.sent.map((s) => s.message.code)).toEqual(Array(7).fill('INVALID_CHANNEL_NAME'));
        await svc.handleAction('c1', 'publish', { documentId: DOC });
        expect(cluster.sent.at(-1)?.message.message).toMatch(/Unknown doc-work action/);
    });
});

describe('authorizeDocWorkRead — the document channels’ rule', () => {
    const key = generateKeyPairSync('ed25519');
    const claims = { iss: 'assessment', sub: 'alice', tenantId: 'acme', documentId: DOC, operations: ['read'] as ('read')[], sessionId: 'session', sessionEpoch: 1 };
    const originalEnv = { ...process.env };
    const originalFetch = global.fetch;
    beforeAll(() => {
        Object.assign(process.env, {
            DOCUMENT_GRANT_ISSUER: 'assessment', DOCUMENT_GRANT_PUBLIC_KEY: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
            DOCUMENT_GRANT_KEY_ID: 'one', DOCUMENT_TENANT_ID: 'acme', DOCUMENT_SESSION_EPOCH_URL: 'http://localhost/internal/session', DOCUMENT_POLICY_SECRET: 'test-secret',
        });
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ epoch: 1 }) })) as any;
    });
    afterAll(() => { process.env = originalEnv; global.fetch = originalFetch; });
    const grant = () => createDocumentGrant(claims, { privateKey: key.privateKey, keyId: 'one' });
    const service = (userContext: any) => ({ messageRouter: { getClientData: () => ({ userContext }) }, sendError: jest.fn() });

    it('a read grant for this document allows, from the frame or the connection; another document does not', async () => {
        expect(await authorizeDocWorkRead('c', DOC, service({ userId: 'alice' }), grant())).toBe(true);
        expect(await authorizeDocWorkRead('c', OTHER, service({ userId: 'alice' }), grant())).toBe(false);
        expect(await authorizeDocWorkRead('c', DOC, service({ documentGrantToken: grant() }))).toBe(true);
        expect(await authorizeDocWorkRead('c', OTHER, service({ documentGrantToken: grant() }))).toBe(false);
        expect(await authorizeDocWorkRead('c', DOC, service({}), 'not-a-grant')).toBe(false);
    });

    it('without a grant: refused in production, the development fixture path otherwise', async () => {
        const env = process.env.NODE_ENV;
        try {
            process.env.NODE_ENV = 'production';
            expect(await authorizeDocWorkRead('c', DOC, service({ userId: 'u1', channels: [], isAdmin: true }))).toBe(false);
            process.env.NODE_ENV = 'test';
            expect(await authorizeDocWorkRead('c', DOC, service({ userId: 'u1', channels: [], isAdmin: true }))).toBe(true);
            expect(await authorizeDocWorkRead('c', DOC, service({ userId: 'u2', channels: [], isAdmin: false }))).toBe(false);
        } finally { process.env.NODE_ENV = env; }
    });
});

describe('the other doors', () => {
    it('the generic subscribe service refuses doc-work channels', async () => {
        const sent: any[] = [];
        const router = {
            subscribeToChannel: jest.fn(async () => true), unsubscribeFromChannel: jest.fn(),
            sendToClient: (_c: string, m: any) => sent.push(m),
            getClientData: () => ({ userContext: { userId: 'u1', channels: [], isAdmin: false } }),
        };
        const svc = new SubscribeService({ messageRouter: router, logger });
        await svc.handleAction('c1', 'subscribe', { channel: `doc-work:${DOC.slice(0, 30)}` });
        await svc.handleAction('c1', 'subscribe', { channel: 'doc-work-scope:type:page' });
        await svc.handleAction('c1', 'subscribe', { channel: 'doc-work-scope:other-org:type:page' });
        expect(router.subscribeToChannel).not.toHaveBeenCalled();
        expect(sent.map((m) => m.code)).toEqual(Array(3).fill('AUTHZ_CHANNEL_DENIED'));
    });

    it('the validator admits service doc-work', () => {
        expect(() => new MessageValidator().validateStructure({ service: 'doc-work', action: 'subscribe' })).not.toThrow();
    });
});
