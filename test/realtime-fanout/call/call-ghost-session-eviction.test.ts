// test/realtime-fanout/call/call-ghost-session-eviction.test.ts
//
// Hardens the call-invite delivery path against ghost sessions in the
// userId→clientIds registry. Today's incident: Bob's invite to Hank
// `planned: 68, delivered: 66, failures: 2` — 68 sessions for ONE
// authed user is impossible if every WS close cleanly evicted from the
// index. The 2 failures were sendToClient returning silent-false on
// dead local sockets.
//
// Three assertions:
//   (a) WS close evicts the clientId from the userId→clientIds index
//       (MessageRouter.unregisterLocalClient → nodeManager.removeUserClient).
//   (b) CallService.findClientsForUsers skips clientIds whose local
//       socket is NOT in OPEN readyState (isClientLive === false).
//   (c) Invite to a user with 1 live + 5 ghost sessions delivers to 1,
//       planned counter reads 1 — ghosts filtered BEFORE delivery, not
//       after sendToClient returns false.

'use strict';

import { CallService } from '../../../src/realtime-fanout/call/CallService';
import type { CallMessageRouter } from '../../../src/realtime-fanout/call/types';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MessageRouter = require('../../../src/core/message-router');

class NoopLogger {
    debug(): void { /* noop */ }
    info(): void { /* noop */ }
    warn(): void { /* noop */ }
    error(): void { /* noop */ }
}

// WebSocket.OPEN === 1.
const WS_OPEN = 1;

function makeNodeManager(): any {
    return {
        nodeId: 'node-test-1',
        channelToClients: new Map(),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
        addUserClient: jest.fn().mockResolvedValue(undefined),
        removeUserClient: jest.fn().mockResolvedValue(undefined),
    };
}

function registerAuthed(router: any, clientId: string, userId: string, readyState: number = WS_OPEN): { sent: any[] } {
    const sent: any[] = [];
    const ws = {
        readyState,
        send: (msg: any) => sent.push(msg),
        close: jest.fn(),
    };
    router.registerLocalClient(clientId, ws, { userContext: { userId } });
    return { sent };
}

describe('Call ghost-session eviction', () => {
    // ─── (a) WS close evicts clientId from userId→clientIds index ──────
    describe('MessageRouter.unregisterLocalClient', () => {
        test('evicts the clientId from the userSessionRegistry on disconnect', async () => {
            const nodeManager = makeNodeManager();
            const router = new MessageRouter(nodeManager, null, null, new NoopLogger());

            registerAuthed(router, 'client-hank-tab-1', 'dev-hank');

            // index write should have fired on register
            expect(nodeManager.addUserClient).toHaveBeenCalledWith('dev-hank', 'client-hank-tab-1');

            await router.unregisterLocalClient('client-hank-tab-1');

            // index removal MUST fire on disconnect — this is the leak
            // path. Without this, every dev restart leaves the entry
            // behind and the next invite fans out to 67 prior ghosts.
            expect(nodeManager.removeUserClient).toHaveBeenCalledWith('dev-hank', 'client-hank-tab-1');

            // local map cleared too
            expect(router.localClients.has('client-hank-tab-1')).toBe(false);
        });
    });

    // ─── (b) findClientsForUsers skips non-OPEN local sockets ───────────
    describe('CallService.findClientsForUsers', () => {
        const services: CallService[] = [];
        afterEach(async () => {
            for (const svc of services) await svc.dispose();
            services.length = 0;
        });

        test('skips clientIds whose isClientLive returns false (dead local socket)', async () => {
            const liveness: Record<string, boolean | null> = {
                'client-live': true,
                'client-ghost-1': false,
                'client-ghost-2': false,
            };
            const router: CallMessageRouter = {
                getClientsByUserId: () => ([
                    { clientId: 'client-live', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-ghost-1', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-ghost-2', userId: 'dev-hank', nodeId: 'n1' },
                ]),
                sendToClient: () => true,
                broadcastToAll: () => undefined,
                isClientLive: (cid: string) => liveness[cid] ?? null,
            };

            const svc = new CallService({ insecureAllowAll: true, messageRouter: router, logger: new NoopLogger() });
            services.push(svc);

            const result = await svc.findClientsForUsers(['dev-hank'], 'client-bob');
            expect(result).toEqual(['client-live']);
        });

        test('keeps clientIds when isClientLive returns null (peer-node — sync unknowable)', async () => {
            const router: CallMessageRouter = {
                getClientsByUserId: () => ([
                    { clientId: 'client-on-peer-node', userId: 'dev-hank', nodeId: 'peer' },
                ]),
                sendToClient: () => true,
                broadcastToAll: () => undefined,
                isClientLive: () => null, // not local — can't tell sync
            };

            const svc = new CallService({ insecureAllowAll: true, messageRouter: router, logger: new NoopLogger() });
            services.push(svc);

            const result = await svc.findClientsForUsers(['dev-hank'], 'client-bob');
            expect(result).toEqual(['client-on-peer-node']);
        });
    });

    // ─── (c) end-to-end: 1 live + 5 ghosts → planned=1, delivered=1 ────
    describe('handleCallEvent invite — ghost-session filtering', () => {
        const services: CallService[] = [];
        afterEach(async () => {
            for (const svc of services) await svc.dispose();
            services.length = 0;
        });

        test('invite to user with 1 live + 5 ghost sessions delivers to 1; planned reads 1', async () => {
            const liveness: Record<string, boolean | null> = {
                'client-hank-live': true,
                'client-hank-ghost-1': false,
                'client-hank-ghost-2': false,
                'client-hank-ghost-3': false,
                'client-hank-ghost-4': false,
                'client-hank-ghost-5': false,
            };
            const sent: string[] = [];
            const router: CallMessageRouter = {
                getClientsByUserId: () => ([
                    { clientId: 'client-hank-live', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-hank-ghost-1', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-hank-ghost-2', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-hank-ghost-3', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-hank-ghost-4', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-hank-ghost-5', userId: 'dev-hank', nodeId: 'n1' },
                ]),
                sendToClient: (clientId: string) => {
                    sent.push(clientId);
                    return true;
                },
                broadcastToAll: () => undefined,
                isClientLive: (cid: string) => liveness[cid] ?? null,
            };

            // Capture the delivery log so we can assert planned/delivered.
            const deliveryLogs: Array<{ level: string; msg: string; meta: any }> = [];
            const captureLogger = {
                debug: () => { /* noop */ },
                info: (msg: string, meta?: any) => { deliveryLogs.push({ level: 'info', msg, meta }); },
                warn: (msg: string, meta?: any) => { deliveryLogs.push({ level: 'warn', msg, meta }); },
                error: () => { /* noop */ },
            };

            const svc = new CallService({ insecureAllowAll: true, messageRouter: router, logger: captureLogger });
            services.push(svc);

            await svc.handleCallEvent('client-bob', 'invite', {
                callId: 'c-ghost-1',
                lobbyName: 'lobby-1',
                callerId: 'dev-bob',
                targetUserIds: ['dev-hank'],
            });

            // Only the live socket received the invite envelope.
            expect(sent).toEqual(['client-hank-live']);

            // Find the delivery log line.
            const deliveryLog = deliveryLogs.find((l) => l.msg.startsWith('[CallService] delivery'));
            expect(deliveryLog).toBeDefined();
            // planned MUST reflect the post-filter count, not the
            // pre-filter 6. The whole point of the fix.
            expect(deliveryLog!.meta.planned).toBe(1);
            expect(deliveryLog!.meta.delivered).toBe(1);
            expect(deliveryLog!.meta.failures).toBe(0);
            // No false-delivery WARN either — pre-filter eliminated the
            // would-be failures before sendToClient was called.
            expect(deliveryLog!.level).toBe('info');
        });

        test('planned > delivered emits WARN with failed clientIds', async () => {
            const router: CallMessageRouter = {
                getClientsByUserId: () => ([
                    { clientId: 'client-good', userId: 'dev-hank', nodeId: 'n1' },
                    { clientId: 'client-flaky', userId: 'dev-hank', nodeId: 'peer' },
                ]),
                // sendToClient returns false for 'client-flaky' — simulates
                // a peer-node ghost (isClientLive returned null so we
                // couldn't filter it out sync).
                sendToClient: (clientId: string) => clientId === 'client-good',
                broadcastToAll: () => undefined,
                isClientLive: () => null, // both look remote / unknown
            };

            const deliveryLogs: Array<{ level: string; msg: string; meta: any }> = [];
            const captureLogger = {
                debug: () => { /* noop */ },
                info: (msg: string, meta?: any) => { deliveryLogs.push({ level: 'info', msg, meta }); },
                warn: (msg: string, meta?: any) => { deliveryLogs.push({ level: 'warn', msg, meta }); },
                error: () => { /* noop */ },
            };

            const svc = new CallService({ insecureAllowAll: true, messageRouter: router, logger: captureLogger });
            services.push(svc);

            await svc.handleCallEvent('client-bob', 'invite', {
                callId: 'c-warn-1',
                lobbyName: 'lobby-2',
                callerId: 'dev-bob',
                targetUserIds: ['dev-hank'],
            });

            const deliveryLog = deliveryLogs.find((l) => l.msg.startsWith('[CallService] delivery'));
            expect(deliveryLog).toBeDefined();
            expect(deliveryLog!.level).toBe('warn');
            expect(deliveryLog!.meta.planned).toBe(2);
            expect(deliveryLog!.meta.delivered).toBe(1);
            expect(deliveryLog!.meta.failures).toBe(1);
            // Failed clientIds list MUST contain the stale one — this is
            // what operators correlate back to the leaked user-mapping.
            expect(deliveryLog!.meta.failedClientIds).toEqual(['client-flaky']);
        });
    });
});
