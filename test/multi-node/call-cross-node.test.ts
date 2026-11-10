// test/multi-node/call-cross-node.test.ts
//
// PR-W2.1 (completion) — multi-node call lifecycle.
//
// Simulates two gateway nodes (A and B) sharing a single in-memory
// CallStateStore + a single in-memory cross-node pub/sub bus. Caller is
// local to node A, callee is local to node B. Asserts the full lifecycle
// (ring → accept → end) routes envelopes across both nodes without any
// real Redis or WebSocket — the same write-through cache + cross-node
// fan-out the production CallService relies on.
//
// What this tests that the existing single-node call tests don't:
//   - `setCall` / `addClientToCall` mirror writes from node A make the
//     call visible to node B's `getCall` / `getCallsForClient` queries.
//   - When the caller (clientA on node A) disconnects, node A publishes
//     a cross-node departed event; node B's CallService picks it up and
//     fires synthetic `ended` to the local callee (clientB).
//   - The handleCrossNodeDeparted fix: even if node B's local
//     `activeCalls` map is missing the call (because clientB never
//     accepted — only received an invite envelope), node B can still
//     resolve the call via stateStore.getCall(evt.callId) + notify.

'use strict';

import {
    CallService,
} from '../../src/realtime-fanout/call/CallService';
import {
    InMemoryCallStateStore,
} from '../../src/realtime-fanout/call/CallStateStore';
import type {
    CallCrossNodePubSub,
    CallMessageRouter,
} from '../../src/realtime-fanout/call/types';

class NoopLogger {
    debug(): void { /* noop */ }
    info(): void { /* noop */ }
    warn(): void { /* noop */ }
    error(): void { /* noop */ }
}

/** Simple in-memory cross-node bus shared between two CallService
 *  instances. Mirrors the production RedisPubSubManager surface. */
function makeSharedPubSub(): CallCrossNodePubSub {
    const handlers = new Map<string, Set<(payload: string) => void>>();
    return {
        publish(topic: string, payload: string) {
            const subs = handlers.get(topic);
            if (!subs) return;
            // Deliver async (production Redis is async too).
            for (const h of Array.from(subs)) {
                queueMicrotask(() => { try { h(payload); } catch { /* */ } });
            }
        },
        subscribe(topic: string, handler: (payload: string) => void) {
            let set = handlers.get(topic);
            if (!set) { set = new Set(); handlers.set(topic, set); }
            set.add(handler);
            return () => { set!.delete(handler); };
        },
    };
}

/** Per-node fake MessageRouter that delivers to local-only clients +
 *  proxies cross-node sends to a peer node's router via a shared bus.
 *  Mirrors the gateway's per-node routing seam. */
interface NodeRouterCtx {
    nodeId: string;
    localClients: Map<string, { userId: string; readyState: 1 | 3; received: any[] }>;
    /** Map of clientId → owning nodeId (cluster-wide directory). */
    directory: Map<string, string>;
    /** Map of userId → Set<clientId> (cluster-wide user→clients). */
    userIndex: Map<string, Set<string>>;
    /** Per-node delivery hook: send envelope to a client owned by THIS node. */
    deliverLocal(clientId: string, envelope: any): boolean;
    /** Cross-node delivery hook: when targetClientId is on a peer node,
     *  the harness routes through this. */
    routeToPeer: (peerNodeId: string, clientId: string, envelope: any) => boolean;
}

function makeNodeRouter(ctx: NodeRouterCtx): CallMessageRouter {
    return {
        getClientsByUserId(userIds: string[], excludeClientId: string) {
            const out: Array<{ clientId: string; userId: string; nodeId: string }> = [];
            for (const uid of userIds) {
                const cids = ctx.userIndex.get(uid);
                if (!cids) continue;
                for (const cid of cids) {
                    if (cid === excludeClientId) continue;
                    const nodeId = ctx.directory.get(cid) ?? '';
                    out.push({ clientId: cid, userId: uid, nodeId });
                }
            }
            return out;
        },
        sendToClient(clientId: string, envelope: unknown) {
            // Local-first.
            if (ctx.localClients.has(clientId)) {
                return ctx.deliverLocal(clientId, envelope);
            }
            // Cross-node.
            const owner = ctx.directory.get(clientId);
            if (!owner || owner === ctx.nodeId) return false;
            return ctx.routeToPeer(owner, clientId, envelope);
        },
        broadcastToAll(_envelope: unknown, _excludeClientId: string) { /* not used */ },
        isClientLive(clientId: string) {
            const local = ctx.localClients.get(clientId);
            if (!local) return null; // not local
            return local.readyState === 1;
        },
        getUserIdForClient(clientId: string) {
            return ctx.localClients.get(clientId)?.userId ?? null;
        },
    };
}

interface TwoNodeFixture {
    nodeA: { ctx: NodeRouterCtx; service: CallService };
    nodeB: { ctx: NodeRouterCtx; service: CallService };
    register: (nodeId: 'A' | 'B', clientId: string, userId: string) => void;
    disconnect: (nodeId: 'A' | 'B', clientId: string) => Promise<void>;
    dispose: () => Promise<void>;
}

function buildFixture(): TwoNodeFixture {
    const stateStore = new InMemoryCallStateStore();
    const pubsub = makeSharedPubSub();
    const directory = new Map<string, string>();
    const userIndex = new Map<string, Set<string>>();

    // Forward declarations of the routers so each ctx can call into the
    // peer ctx's deliverLocal.
    let routerA: CallMessageRouter | null = null;
    let routerB: CallMessageRouter | null = null;

    const ctxA: NodeRouterCtx = {
        nodeId: 'A',
        localClients: new Map(),
        directory,
        userIndex,
        deliverLocal: (clientId, envelope) => {
            const c = ctxA.localClients.get(clientId);
            if (!c || c.readyState !== 1) return false;
            c.received.push(envelope);
            return true;
        },
        routeToPeer: (peerNodeId, clientId, envelope) => {
            if (peerNodeId === 'B') return ctxB.deliverLocal(clientId, envelope);
            return false;
        },
    };
    const ctxB: NodeRouterCtx = {
        nodeId: 'B',
        localClients: new Map(),
        directory,
        userIndex,
        deliverLocal: (clientId, envelope) => {
            const c = ctxB.localClients.get(clientId);
            if (!c || c.readyState !== 1) return false;
            c.received.push(envelope);
            return true;
        },
        routeToPeer: (peerNodeId, clientId, envelope) => {
            if (peerNodeId === 'A') return ctxA.deliverLocal(clientId, envelope);
            return false;
        },
    };

    routerA = makeNodeRouter(ctxA);
    routerB = makeNodeRouter(ctxB);

    const serviceA = new CallService({ insecureAllowAll: true,
        rejoinGraceMs: 0, // terminal fan-out under test; grace has its own rm suite

        messageRouter: routerA,
        logger: new NoopLogger(),
        stateStore,
        crossNodePubSub: pubsub,
    });
    const serviceB = new CallService({ insecureAllowAll: true,
        rejoinGraceMs: 0, // terminal fan-out under test; grace has its own rm suite

        messageRouter: routerB,
        logger: new NoopLogger(),
        stateStore,
        crossNodePubSub: pubsub,
    });

    return {
        nodeA: { ctx: ctxA, service: serviceA },
        nodeB: { ctx: ctxB, service: serviceB },
        register: (nodeId, clientId, userId) => {
            const ctx = nodeId === 'A' ? ctxA : ctxB;
            ctx.localClients.set(clientId, { userId, readyState: 1, received: [] });
            directory.set(clientId, nodeId);
            let set = userIndex.get(userId);
            if (!set) { set = new Set(); userIndex.set(userId, set); }
            set.add(clientId);
        },
        disconnect: async (nodeId, clientId) => {
            const ctx = nodeId === 'A' ? ctxA : ctxB;
            const c = ctx.localClients.get(clientId);
            if (!c) return;
            c.readyState = 3; // CLOSED
            directory.delete(clientId);
            const set = userIndex.get(c.userId);
            if (set) { set.delete(clientId); if (set.size === 0) userIndex.delete(c.userId); }
            // Fire CallService handleDisconnect on the owning node, just
            // like the real WS close handler does.
            const svc = nodeId === 'A' ? serviceA : serviceB;
            await svc.handleDisconnect(clientId);
            // Allow the cross-node pubsub microtask + handler awaits to
            // flush. handleCrossNodeDeparted chains ~6 awaits internally
            // (getCallsForClient + getCall + per-peer sendToClient +
            // forgetCall mirror); flush generously.
            for (let i = 0; i < 12; i++) {
                await new Promise((res) => setImmediate(res));
            }
        },
        dispose: async () => {
            await serviceA.dispose();
            await serviceB.dispose();
        },
    };
}

describe('Call cross-node lifecycle — multi-node migration (PR-W2.1)', () => {
    let fix: TwoNodeFixture | null = null;

    afterEach(async () => {
        if (fix) { await fix.dispose(); fix = null; }
    });

    test('ring → accept → end: caller on node A, callee on node B; envelopes route across nodes', async () => {
        fix = buildFixture();
        fix.register('A', 'client-alice', 'u-alice');
        fix.register('B', 'client-bob',   'u-bob');

        // 1) Alice invites Bob from node A.
        await fix.nodeA.service.handleCallEvent('client-alice', 'invite', {
            callId: 'c1',
            lobbyName: 'lobby-1',
            callerId: 'u-alice',
            targetUserIds: ['u-bob'],
        });

        // Bob (on node B) should have received the invite envelope via
        // node A's routeToPeer fallback.
        const bobInvites = fix.nodeB.ctx.localClients.get('client-bob')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'invite',
        );
        expect(bobInvites).toHaveLength(1);
        expect(bobInvites[0].data.callId).toBe('c1');

        // 2) Bob accepts from node B. Real FE sends targetUserIds=[<original-caller>]
        //    so the envelope routes back to Alice's tab.
        await fix.nodeB.service.handleCallEvent('client-bob', 'accepted', {
            callId: 'c1',
            callerId: 'u-bob',
            targetUserIds: ['u-alice'],
        });

        // Alice should have received the accepted envelope.
        const aliceAccepted = fix.nodeA.ctx.localClients.get('client-alice')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'accepted',
        );
        expect(aliceAccepted).toHaveLength(1);

        // 3) End the call from Alice.
        await fix.nodeA.service.handleCallEvent('client-alice', 'ended', {
            callId: 'c1',
            callerId: 'u-alice',
            targetUserIds: ['u-bob'],
        });

        const bobEnded = fix.nodeB.ctx.localClients.get('client-bob')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'ended',
        );
        expect(bobEnded.length).toBeGreaterThanOrEqual(1);
    });

    test('caller disconnect on node A → node B fires synthetic ended to local callee via cross-node fan-out', async () => {
        fix = buildFixture();
        fix.register('A', 'client-alice', 'u-alice');
        fix.register('B', 'client-bob',   'u-bob');

        // Set up: Alice invites + Bob accepts. Both nodes register
        // participants in the shared stateStore.
        await fix.nodeA.service.handleCallEvent('client-alice', 'invite', {
            callId: 'c-disc-1', lobbyName: 'lobby-disc-1',
            callerId: 'u-alice', targetUserIds: ['u-bob'],
        });
        await fix.nodeB.service.handleCallEvent('client-bob', 'accepted', {
            callId: 'c-disc-1', callerId: 'u-bob', targetUserIds: ['u-alice'],
        });

        // Clear Bob's mailbox so we only see the disconnect-triggered envelope.
        fix.nodeB.ctx.localClients.get('client-bob')!.received.length = 0;

        // Alice's tab dies on node A. handleDisconnect publishes
        // cross-node departed; node B's handler should fire synthetic
        // `ended` to Bob.
        await fix.disconnect('A', 'client-alice');

        const bobEndedAfterDisc = fix.nodeB.ctx.localClients.get('client-bob')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'ended',
        );
        expect(bobEndedAfterDisc.length).toBeGreaterThanOrEqual(1);
        expect(bobEndedAfterDisc[0].data.callId).toBe('c-disc-1');
        expect(bobEndedAfterDisc[0].data.reason).toBe('peer-disconnected');
    });

    test('callee disconnect on node B before accept → caller on node A still notified via stateStore.getCall', async () => {
        fix = buildFixture();
        fix.register('A', 'client-alice', 'u-alice');
        fix.register('B', 'client-bob',   'u-bob');

        // Alice invites Bob; Bob doesn't accept (no handleCallEvent on
        // node B for Bob). Bob's tab dies. We want node A's Alice to
        // still get an `ended` envelope.
        await fix.nodeA.service.handleCallEvent('client-alice', 'invite', {
            callId: 'c-bob-drop',
            lobbyName: 'lobby-drop',
            callerId: 'u-alice',
            targetUserIds: ['u-bob'],
        });

        // Bob's tab is registered on node B but never sent any call
        // action. Manually add him as a participant in the cluster-wide
        // store so disconnect can find the call (this mirrors what a
        // future "register callee on invite delivery" change would do —
        // for now, exercise the path by populating it).
        // NOTE: the production CallService doesn't do this today; this
        // is the seam the PR-W2.1 multi-node migration formalizes.
        const stateStoreField = (fix.nodeA.service as any).stateStore;
        await stateStoreField.addClientToCall('client-bob', 'c-bob-drop', 60);

        // Clear Alice's mailbox.
        fix.nodeA.ctx.localClients.get('client-alice')!.received.length = 0;

        await fix.disconnect('B', 'client-bob');

        const aliceEnded = fix.nodeA.ctx.localClients.get('client-alice')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'ended',
        );
        expect(aliceEnded.length).toBeGreaterThanOrEqual(1);
        expect(aliceEnded[0].data.callId).toBe('c-bob-drop');
    });

    test('write-through cache: setCall on node A makes getCall visible on node B', async () => {
        fix = buildFixture();
        fix.register('A', 'client-alice', 'u-alice');
        fix.register('B', 'client-bob',   'u-bob');

        await fix.nodeA.service.handleCallEvent('client-alice', 'invite', {
            callId: 'c-wt-1',
            lobbyName: 'lobby-wt',
            callerId: 'u-alice',
            targetUserIds: ['u-bob'],
        });

        // Probe the shared stateStore via the node B service — it should
        // see Alice as a participant in c-wt-1 because node A mirrored
        // the registerParticipant call through.
        const stateStore = (fix.nodeB.service as any).stateStore;
        const view = await stateStore.getCall('c-wt-1');
        expect(view).not.toBeNull();
        expect(view!.callerId).toBe('u-alice');
        expect(view!.lobbyName).toBe('lobby-wt');
        expect(view!.participantClientIds).toContain('client-alice');

        const callsForAlice = await stateStore.getCallsForClient('client-alice');
        expect(callsForAlice).toContain('c-wt-1');
    });

    // Burndown #1 — locks down the audit's stated worry: a client in
    // multiple simultaneous calls disconnects, and ALL peers (across
    // every call) get an `ended` envelope. Without the union-loop in
    // handleCrossNodeDeparted, only the call carried in the payload
    // would notify; the second call would silently strand its peer.
    test('client in two simultaneous calls disconnects → peers in both calls get ended', async () => {
        fix = buildFixture();
        fix.register('A', 'client-alice', 'u-alice');
        fix.register('B', 'client-bob',   'u-bob');
        fix.register('B', 'client-carol', 'u-carol');

        // Alice opens two parallel calls — one to Bob, one to Carol —
        // both with Alice as caller on node A.
        await fix.nodeA.service.handleCallEvent('client-alice', 'invite', {
            callId: 'c-multi-bob',
            lobbyName: 'lobby-multi-bob',
            callerId: 'u-alice',
            targetUserIds: ['u-bob'],
        });
        await fix.nodeB.service.handleCallEvent('client-bob', 'accepted', {
            callId: 'c-multi-bob',
            callerId: 'u-bob',
            targetUserIds: ['u-alice'],
        });

        await fix.nodeA.service.handleCallEvent('client-alice', 'invite', {
            callId: 'c-multi-carol',
            lobbyName: 'lobby-multi-carol',
            callerId: 'u-alice',
            targetUserIds: ['u-carol'],
        });
        await fix.nodeB.service.handleCallEvent('client-carol', 'accepted', {
            callId: 'c-multi-carol',
            callerId: 'u-carol',
            targetUserIds: ['u-alice'],
        });

        // Clear both inboxes so we only see disconnect-triggered envelopes.
        fix.nodeB.ctx.localClients.get('client-bob')!.received.length = 0;
        fix.nodeB.ctx.localClients.get('client-carol')!.received.length = 0;

        await fix.disconnect('A', 'client-alice');

        const bobEnded = fix.nodeB.ctx.localClients.get('client-bob')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'ended',
        );
        const carolEnded = fix.nodeB.ctx.localClients.get('client-carol')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'ended',
        );

        expect(bobEnded.map((e) => e.data.callId)).toContain('c-multi-bob');
        expect(carolEnded.map((e) => e.data.callId)).toContain('c-multi-carol');
    });

    // Locks down the cold-restart story called out in handleCrossNodeDeparted's
    // doc comment: origin node loses its local clientToCalls (process
    // restart, never saw the registerParticipant for this call) but the
    // cluster-wide reverse-index still has the entry. Peer must resolve
    // the call via stateStore.getCallsForClient and notify regardless.
    test('cold-restart on origin — callId NOT in payload, only in stateStore reverse-index', async () => {
        fix = buildFixture();
        fix.register('A', 'client-alice', 'u-alice');
        fix.register('B', 'client-bob',   'u-bob');

        // Seed the cluster-wide reverse-index directly — simulates a call
        // alice was part of pre-restart that node A no longer remembers
        // in its per-node Map. The departed-event payload will NOT carry
        // this callId.
        const stateStore = (fix.nodeA.service as any).stateStore as InMemoryCallStateStore;
        await stateStore.setCall('c-coldstart', {
            callId: 'c-coldstart',
            lobbyName: 'lobby-cold',
            callerId: 'u-alice',
            targetUserIds: ['u-bob'],
            participantClientIds: new Set(['client-alice', 'client-bob']),
            isTargeted: true,
            isRoom: false,
            createdAtMs: Date.now(),
        }, 600);
        await stateStore.addClientToCall('client-alice', 'c-coldstart', 600);
        await stateStore.addClientToCall('client-bob', 'c-coldstart', 600);

        fix.nodeB.ctx.localClients.get('client-bob')!.received.length = 0;

        // Synthesize a per-client departed publish from node A with NO
        // callId hint — mimics the cold-restart cleanup path where the
        // node fires departed but cannot name the call.
        await fix.disconnect('A', 'client-alice');

        const bobEnded = fix.nodeB.ctx.localClients.get('client-bob')!.received.filter(
            (e) => e?.type === 'call' && e?.action === 'ended',
        );
        expect(bobEnded.map((e) => e.data.callId)).toContain('c-coldstart');
    });
});
