// test/call-service-invite-replay.test.ts
//
// Smoke tests for CallService's invite-replay path (P5.x). When a tab
// reconnects, the gateway must replay any active invites still
// outstanding for the user — but only until the call transitions to
// accepted/declined/cancelled/ended, at which point the registry
// entry must be cleared so a future reconnect does NOT re-ring.
//
// Covers the regression behind today's "Carol's second tab keeps
// ringing after Hank cancels" bug. Test wires a fake messageRouter
// to capture envelopes; no Redis, no WS.

'use strict';

import { CallService } from '../src/realtime-fanout/call/CallService';
import type { CallMessageRouter } from '../src/realtime-fanout/call/types';

class NoopLogger {
    debug() {/* noop */}
    info() {/* noop */}
    warn() {/* noop */}
    error() {/* noop */}
}

interface Sent { clientId: string; message: any; }

function makeRouter(opts: { clientsByUser: Record<string, Array<{ clientId: string; userId: string }>> }) {
    const sent: Sent[] = [];
    const router: CallMessageRouter & {
        sent: Sent[];
        broadcasts: any[];
    } = {
        sent,
        broadcasts: [],
        sendToClient(clientId: string, message: any) {
            sent.push({ clientId, message });
            return true;
        },
        broadcastToAll(message: any, _excludeClientId: string) {
            (router as any).broadcasts.push(message);
            return undefined;
        },
        // realtime-modules 0.146: non-invite verbs reach (and may come from)
        // the call's members only, identified by the socket's user.
        getUserIdForClient(clientId: string) {
            for (const [uid, cs] of Object.entries(opts.clientsByUser)) if (cs.some((c) => c.clientId === clientId)) return uid;
            return null;
        },
        getClientsByUserId(userIds: string[], _excludeClientId: string) {
            const out: Array<{ clientId: string; userId: string }> = [];
            for (const uid of userIds) {
                const matches = opts.clientsByUser[uid] ?? [];
                for (const m of matches) out.push(m);
            }
            return out;
        },
    };
    return router;
}

describe('CallService — invite replay smoke', () => {
    let services: CallService[] = [];
    afterEach(async () => {
        for (const svc of services) {
            await svc.dispose();
        }
        services = [];
    });
    function track(svc: CallService): CallService { services.push(svc); return svc; }

    test('replay fires after invite with replayed:true + originalTimestamp', async () => {
        const router = makeRouter({ clientsByUser: { 'u-carol': [{ clientId: 'client-carol-tab1', userId: 'u-carol' }] } });
        const svc = track(new CallService({ insecureAllowAll: true, messageRouter: router, logger: new NoopLogger() }));

        // Caller sends invite (clientId is sender of invite).
        await svc.handleCallEvent('client-hank-tab1', 'invite', {
            callId: 'c1',
            lobbyName: 'l1',
            callerId: 'u-hank',
            targetUserIds: ['u-carol'],
        });

        // Clear sends from the initial invite — we only want to assert on the replay.
        router.sent.length = 0;

        // New tab connects for u-carol — replay outstanding invites to it.
        await svc.replayActiveInvitesForUser('client-carol-tab2', 'u-carol');

        const replays = router.sent.filter(
            (s) => s.clientId === 'client-carol-tab2'
                && s.message?.type === 'call'
                && s.message?.action === 'invite',
        );
        expect(replays).toHaveLength(1);
        const first = replays[0]!;
        expect(first.message.data.replayed).toBe(true);
        expect(typeof first.message.data.originalTimestamp).toBe('string');
        expect(first.message.data.callId).toBe('c1');
        expect(first.message.data.callerId).toBe('u-hank');
    });

    test('after accepted, replay no longer fires and call is cleared from registry', async () => {
        const router = makeRouter({
            clientsByUser: {
                'u-carol': [{ clientId: 'client-carol-tab1', userId: 'u-carol' }],
                'u-hank':  [{ clientId: 'client-hank-tab1',  userId: 'u-hank'  }],
            },
        });
        const svc = track(new CallService({ insecureAllowAll: true, messageRouter: router, logger: new NoopLogger() }));

        // 1) invite from Hank to Carol
        await svc.handleCallEvent('client-hank-tab1', 'invite', {
            callId: 'c1',
            lobbyName: 'l1',
            callerId: 'u-hank',
            targetUserIds: ['u-carol'],
        });

        // 2) Carol accepts (from her primary tab)
        await svc.handleCallEvent('client-carol-tab1', 'accepted', {
            callId: 'c1',
            callerId: 'u-carol',
        });

        // 3) Carol's freshly-connected second tab should NOT get a replay
        router.sent.length = 0;
        await svc.replayActiveInvitesForUser('client-carol-tab2', 'u-carol');

        const replays = router.sent.filter(
            (s) => s.clientId === 'client-carol-tab2'
                && s.message?.type === 'call'
                && s.message?.action === 'invite',
        );
        expect(replays).toHaveLength(0);

        // 4) Calling replay again still no-ops (call cleared from registry)
        router.sent.length = 0;
        await svc.replayActiveInvitesForUser('client-carol-tab2', 'u-carol');
        expect(router.sent.filter((s) => s.message?.action === 'invite')).toHaveLength(0);
    });
});
