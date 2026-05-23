// test/presence-subscribe-union.test.ts
//
// Regression coverage for the ghost-roster bug (2026-05-23):
// PresenceService.handleSubscribePresence MUST reply with a union of
// the registry entries AND the in-memory channelPresence Map — picking
// one source caused peers seen only by the other to vanish from the
// snapshot, manifesting as "Carol doesn't see Hank" right after a
// fresh subscribe.

'use strict';

jest.mock('../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));

jest.mock('../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const PresenceService = require('../src/realtime-fanout/presence-service');

class MockRouter {
    sent: Array<{ clientId: string; message: any }> = [];
    subscribed: Array<{ clientId: string; channel: string }> = [];
    sendToClient(clientId: string, message: any) { this.sent.push({ clientId, message }); }
    async sendToChannel() { /* noop */ }
    async subscribeToChannel(clientId: string, channel: string) { this.subscribed.push({ clientId, channel }); }
    async unsubscribeFromChannel() { /* noop */ }
}

class NoopLogger {
    debug() {/* noop */}
    info() {/* noop */}
    warn() {/* noop */}
    error() {/* noop */}
}

describe('PresenceService.handleSubscribePresence — union of registry + Map', () => {
    let services: any[] = [];
    afterEach(async () => {
        for (const svc of services) await svc.shutdown();
        services = [];
    });

    test('reply.presence contains both registry-only client X and in-memory-only client Y', async () => {
        // Registry stub — contains ONLY client X.
        const registry = {
            getEntitiesByPrefix(_prefix: string) {
                return [
                    {
                        entityId: 'presence:client-X',
                        metadata: {
                            presence: {
                                clientId: 'client-X',
                                status: 'online',
                                metadata: { userId: 'u-X' },
                                channels: ['room-1'],
                                lastHeartbeat: Date.now(),
                            },
                        },
                        lastUpdated: Date.now(),
                    },
                ];
            },
            getEntity: jest.fn().mockReturnValue(null),
            proposeEntity: jest.fn().mockResolvedValue(undefined),
            updateEntity: jest.fn().mockResolvedValue(undefined),
            releaseEntity: jest.fn().mockResolvedValue(undefined),
        };

        const router = new MockRouter();
        const svc = new PresenceService(router, null, new NoopLogger(), null, {
            presenceRegistry: registry,
            authoritativeReads: true,
        });
        services.push(svc);

        // Seed the in-memory channelPresence map with ONLY client Y.
        // PresenceService extends LibraryPresenceService, which exposes the
        // raw Map; setting it directly is the canonical seed for tests.
        const yEntry = {
            clientId: 'client-Y',
            status: 'online',
            metadata: { userId: 'u-Y' },
            channels: ['room-1'],
            nodeId: 'local',
            lastHeartbeat: Date.now(),
        };
        const channelMap = new Map<string, any>();
        channelMap.set('client-Y', yEntry);
        svc.channelPresence.set('room-1', channelMap);

        // Now subscribe a third client; the reply MUST include both X and Y.
        await svc.handleSubscribePresence('client-Z', { channel: 'room-1' });

        const ack = router.sent.find(
            (s) => s.clientId === 'client-Z' && s.message?.action === 'subscribed',
        );
        expect(ack).toBeTruthy();
        expect(Array.isArray(ack!.message.presence)).toBe(true);

        const clientIds = (ack!.message.presence as any[]).map((p) => p.clientId).sort();
        expect(clientIds).toEqual(['client-X', 'client-Y']);
    });
});
