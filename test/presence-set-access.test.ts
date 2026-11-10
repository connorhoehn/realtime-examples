// Loop 29c / NFR #176: presence.set gated only `doc:` and work-node channels;
// a socket could announce itself into any room, chat or another org's roster.
// Every other channel now takes the rule presence.subscribe runs
// (enforceChannelPermission, real — not mocked here); a refused channel is
// dropped and the rest of the frame still applies.
'use strict';

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));

const PresenceService = require('../src/realtime-fanout/presence-service');

const users: Record<string, any> = {
    'c-alice': { userId: 'alice', orgId: 'org-a', channels: ['org:org-a:lobby', 'org:org-b:lobby'] },
};

class MockRouter {
    sent: Array<{ clientId: string; message: any }> = [];
    getClientData(clientId: string) { return { userContext: users[clientId] }; }
    checkChannel(): boolean { return true; } // these harnesses are not about channel authorization
    sendToClient(clientId: string, message: any) { this.sent.push({ clientId, message }); }
    async sendToChannel() { /* noop */ }
    async subscribeToChannel() { /* noop */ }
    async unsubscribeFromChannel() { /* noop */ }
}
const logger = { debug() {}, info() {}, warn() {}, error() {} };

test('presence.set on another org\'s channel is dropped; the permitted channel still applies; no user → nothing', async () => {
    const router = new MockRouter();
    const svc = new PresenceService(router, null, logger, null, {});
    try {
        await svc.handleSetPresence('c-alice', { status: 'online', metadata: {}, channels: ['org:org-a:lobby', 'org:org-b:lobby'] });
        expect(svc._mergedChannelPresence('org:org-a:lobby').map((p: any) => p.clientId)).toEqual(['c-alice']);
        expect(svc._mergedChannelPresence('org:org-b:lobby')).toEqual([]);
        const denials = router.sent.filter((s) => s.message.type === 'error');
        expect(denials).toHaveLength(1);
        await svc.handleSetPresence('c-nobody', { status: 'online', metadata: {}, channels: ['org:org-a:lobby'] });
        expect(svc._mergedChannelPresence('org:org-a:lobby').map((p: any) => p.clientId)).toEqual(['c-alice']);
    } finally {
        await svc.shutdown();
    }
});
