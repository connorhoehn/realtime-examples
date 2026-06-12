// test/subscribe-service.test.ts
//
// Tests for the generic channel-subscribe multiplexer (SubscribeService).
// Closes the contract-ahead-of-server gap: useWebSocket emits
// {service:'subscribe', action:'subscribe'|'unsubscribe', channel} and the
// gateway now routes those through MessageRouter.subscribeToChannel /
// unsubscribeFromChannel behind the enforceChannelPermission interceptor.
//
// Covers:
//   - subscribe → ack {type:'subscribe', action:'subscribed', channel};
//     traffic on that raw channel reaches the client;
//   - unsubscribe → ack {type:'subscribe', action:'unsubscribed', channel};
//     subsequent channel traffic is silenced;
//   - authz denial (interceptor) → NO ack, AUTHZ_CHANNEL_DENIED error;
//   - router-level denial (subscribeToChannel returns false) → NO ack;
//   - disconnect cleanup releases every channel the client subscribed;
//   - the MessageValidator now ADMITS service:'subscribe'.
//
// A fake MessageRouter models the raw-channel fan-out: subscribeToChannel
// records the (clientId, channel) membership; a `deliver(channel, msg)`
// helper fans a frame out to every subscribed client via sendToClient,
// exactly as the real Redis fan-out would.

'use strict';

import { SubscribeService } from '../src/realtime-fanout/subscribe-service';
import { MessageValidator } from '../src/validators/message-validator';

class NoopLogger {
    debug() {/* */}
    info() {/* */}
    warn() {/* */}
    error() {/* */}
}

interface Sent { clientId: string; message: any; }

/**
 * Minimal MessageRouter double with a real raw-channel fan-out so we can
 * assert "subscribed clients receive channel traffic; unsubscribed clients
 * don't". `clientData` lets enforceChannelPermission resolve userContext.
 */
function makeRouter(opts?: {
    clientData?: Record<string, any>;
    // channels the subscribeToChannel call should DENY (router-level
    // operator-config denial — returns false, no throw, no ack).
    denyChannels?: Set<string>;
}) {
    const sent: Sent[] = [];
    const channelMembers = new Map<string, Set<string>>();
    const clientData = opts?.clientData ?? {};
    const denyChannels = opts?.denyChannels ?? new Set<string>();

    const router = {
        sent,
        channelMembers,
        getClientData(clientId: string) {
            return clientData[clientId] ?? null;
        },
        async subscribeToChannel(clientId: string, channel: string): Promise<boolean> {
            if (denyChannels.has(channel)) {
                // Mirror the router's real denial contract: it emits the
                // AUTHZ_CHANNEL_DENIED error frame itself, then returns false.
                sent.push({
                    clientId,
                    message: { type: 'error', code: 'AUTHZ_CHANNEL_DENIED', message: `Not permitted to subscribe to channel '${channel}'` },
                });
                return false;
            }
            let set = channelMembers.get(channel);
            if (!set) { set = new Set(); channelMembers.set(channel, set); }
            set.add(clientId);
            return true;
        },
        async unsubscribeFromChannel(clientId: string, channel: string): Promise<void> {
            const set = channelMembers.get(channel);
            if (set) {
                set.delete(clientId);
                if (set.size === 0) channelMembers.delete(channel);
            }
        },
        sendToClient(clientId: string, message: any) {
            sent.push({ clientId, message });
            return true;
        },
        // Test helper: fan a frame out to every client subscribed to `channel`.
        deliver(channel: string, payload: any) {
            const set = channelMembers.get(channel);
            if (!set) return;
            for (const cid of set) {
                sent.push({ clientId: cid, message: payload });
            }
        },
    };
    return router;
}

// A userContext that authorizes `channels` (and nothing else) under the
// non-prefixed-channel path of checkChannelPermission.
function ctx(userId: string, channels: string[]) {
    return { userContext: { userId, isAdmin: false, channels } };
}

describe('SubscribeService — generic channel multiplexer', () => {
    test('subscribe acks {subscribed} and then receives raw channel traffic', async () => {
        const router = makeRouter({ clientData: { c1: ctx('u1', ['room-42']) } });
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'subscribe', { channel: 'room-42' });

        // Ack shape.
        const acks = router.sent.filter(
            (s) => s.clientId === 'c1' && s.message?.type === 'subscribe' && s.message?.action === 'subscribed',
        );
        expect(acks).toHaveLength(1);
        expect(acks[0]!.message).toEqual({ type: 'subscribe', action: 'subscribed', channel: 'room-42' });

        // Now raw channel traffic flows to the subscriber.
        router.sent.length = 0;
        router.deliver('room-42', { type: 'channel_message', channel: 'room-42', data: { hello: 'world' } });
        const traffic = router.sent.filter((s) => s.clientId === 'c1' && s.message?.channel === 'room-42');
        expect(traffic).toHaveLength(1);
        expect(traffic[0]!.message.data).toEqual({ hello: 'world' });
    });

    test('unsubscribe acks {unsubscribed} and silences subsequent channel traffic', async () => {
        const router = makeRouter({ clientData: { c1: ctx('u1', ['room-42']) } });
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'subscribe', { channel: 'room-42' });
        await svc.handleAction('c1', 'unsubscribe', { channel: 'room-42' });

        const unsub = router.sent.filter(
            (s) => s.clientId === 'c1' && s.message?.type === 'subscribe' && s.message?.action === 'unsubscribed',
        );
        expect(unsub).toHaveLength(1);
        expect(unsub[0]!.message).toEqual({ type: 'subscribe', action: 'unsubscribed', channel: 'room-42' });

        // Channel traffic now reaches nobody.
        router.sent.length = 0;
        router.deliver('room-42', { type: 'channel_message', channel: 'room-42', data: { late: true } });
        expect(router.sent.filter((s) => s.clientId === 'c1')).toHaveLength(0);
    });

    test('authz denial (interceptor) → NO ack, AUTHZ_CHANNEL_DENIED error', async () => {
        // c1's userContext authorizes 'room-42' only — subscribing to
        // 'room-secret' throws AuthzError inside checkChannelPermission.
        const router = makeRouter({ clientData: { c1: ctx('u1', ['room-42']) } });
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'subscribe', { channel: 'room-secret' });

        // No `subscribed` ack on denial.
        const acks = router.sent.filter((s) => s.message?.type === 'subscribe' && s.message?.action === 'subscribed');
        expect(acks).toHaveLength(0);

        // Error frame carries the AUTHZ_CHANNEL_DENIED code.
        const errors = router.sent.filter((s) => s.message?.type === 'error');
        expect(errors).toHaveLength(1);
        expect(errors[0]!.message.code).toBe('AUTHZ_CHANNEL_DENIED');

        // And the client was NOT wired into the channel fan-out.
        router.sent.length = 0;
        router.deliver('room-secret', { type: 'channel_message', channel: 'room-secret' });
        expect(router.sent).toHaveLength(0);
    });

    test('missing userContext → NO ack, error', async () => {
        const router = makeRouter({ clientData: {} }); // c1 has no client data
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'subscribe', { channel: 'room-42' });

        expect(router.sent.filter((s) => s.message?.action === 'subscribed')).toHaveLength(0);
        expect(router.sent.filter((s) => s.message?.type === 'error')).toHaveLength(1);
    });

    test('router-level denial (subscribeToChannel → false) → NO ack', async () => {
        // Interceptor passes (channel authorized), but operator config denies
        // it at the router. The router emits AUTHZ_CHANNEL_DENIED + returns
        // false; the service must NOT emit a `subscribed` ack.
        const router = makeRouter({
            clientData: { c1: ctx('u1', ['room-disabled']) },
            denyChannels: new Set(['room-disabled']),
        });
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'subscribe', { channel: 'room-disabled' });

        expect(router.sent.filter((s) => s.message?.action === 'subscribed')).toHaveLength(0);
        const errors = router.sent.filter((s) => s.message?.type === 'error');
        expect(errors).toHaveLength(1);
        expect(errors[0]!.message.code).toBe('AUTHZ_CHANNEL_DENIED');
    });

    test('missing / malformed channel → INVALID_CHANNEL_NAME error, no router call', async () => {
        const router = makeRouter({ clientData: { c1: ctx('u1', ['room-42']) } });
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'subscribe', {});                  // missing
        await svc.handleAction('c1', 'subscribe', { channel: 'bad name!' }); // malformed

        const errors = router.sent.filter((s) => s.message?.type === 'error');
        expect(errors).toHaveLength(2);
        for (const e of errors) expect(e.message.code).toBe('INVALID_CHANNEL_NAME');
        // Nothing was subscribed.
        expect(router.channelMembers.size).toBe(0);
    });

    test('unknown action → error', async () => {
        const router = makeRouter({ clientData: { c1: ctx('u1', ['room-42']) } });
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'frobnicate', { channel: 'room-42' });
        const errors = router.sent.filter((s) => s.message?.type === 'error');
        expect(errors).toHaveLength(1);
        expect(errors[0]!.message.message).toMatch(/Unknown subscribe action/);
    });

    test('onClientDisconnect releases every channel the client subscribed', async () => {
        const router = makeRouter({ clientData: { c1: ctx('u1', ['a', 'b', 'c']) } });
        const svc = new SubscribeService({ messageRouter: router, logger: new NoopLogger() });

        await svc.handleAction('c1', 'subscribe', { channel: 'a' });
        await svc.handleAction('c1', 'subscribe', { channel: 'b' });
        await svc.handleAction('c1', 'subscribe', { channel: 'c' });
        expect(router.channelMembers.size).toBe(3);
        expect(svc.getStats().trackedSubscriptions).toBe(3);

        await svc.onClientDisconnect('c1');

        // Router membership fully torn down + local bookkeeping cleared.
        expect(router.channelMembers.size).toBe(0);
        expect(svc.getStats().trackedClients).toBe(0);
        expect(svc.getStats().trackedSubscriptions).toBe(0);

        // Post-disconnect channel traffic reaches nobody.
        router.sent.length = 0;
        router.deliver('a', { type: 'channel_message', channel: 'a' });
        expect(router.sent).toHaveLength(0);
    });

    test('constructor rejects missing messageRouter / logger', () => {
        expect(() => new SubscribeService({ messageRouter: undefined as any, logger: new NoopLogger() }))
            .toThrow(/messageRouter is required/);
        expect(() => new SubscribeService({ messageRouter: makeRouter() as any, logger: undefined as any }))
            .toThrow(/logger is required/);
    });
});

describe('MessageValidator — subscribe service is now enabled', () => {
    test('admits service:subscribe (no SERVICE_NOT_ENABLED)', () => {
        const v = new MessageValidator();
        expect(v.allowedServices).toContain('subscribe');
        expect(v.knownUnimplementedServices).not.toContain('subscribe');
        // validateStructure must not throw for a well-formed subscribe frame.
        expect(() => v.validateStructure({ service: 'subscribe', action: 'subscribe', channel: 'room-42' }))
            .not.toThrow();
        expect(() => v.validateStructure({ service: 'subscribe', action: 'unsubscribe', channel: 'room-42' }))
            .not.toThrow();
    });
});
