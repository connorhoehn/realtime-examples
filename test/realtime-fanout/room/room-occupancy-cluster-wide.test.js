// test/realtime-fanout/room/room-occupancy-cluster-wide.test.js
//
// Audit #8 (sev-3) regression test: RoomService occupancy reads MUST
// aggregate off RoomStateStore, not the local Map<slug, Set<clientId>>.
//
// The bug this guards against: under N>1 deployments, the local
// activeRooms Map only contains clients connected to THIS node. If
// getRoomOccupancyCount / getRoomMembers read off that Map directly,
// each node reports per-node-only occupancy and the cluster-wide truth
// is hidden — sidebar counts, lobby fan-out, capacity gates all become
// per-node, not per-room.
//
// Strategy:
//   - Build TWO RoomService instances that share ONE InMemoryRoomStateStore.
//     (The store is the same object reference, simulating a Redis
//     instance both nodes connect to.)
//   - Wire each instance with a tiny in-process cross-node pubsub bridge
//     so the per-room subscriber fan-out paths still work — but the
//     occupancy READS specifically must not depend on the bridge.
//   - Assert that membership written via Node A's handleMemberJoined
//     shows up in Node B's getRoomOccupancyCount / getRoomMembers, and
//     vice versa, and that disconnect cleanup propagates.
//
// The occupancy cache TTL is forced to 0 in these tests so we observe
// the post-write state without waiting on the default debounce window.

'use strict';

const {
    RoomService,
    InMemoryRoomStateStore,
} = require('../../../src/realtime-fanout/room');

class NoopLogger {
    debug() {/* */}
    info() {/* */}
    warn() {/* */}
    error() {/* */}
}

function makeRouter() {
    const sent = [];
    return {
        sent,
        sendToClient(clientId, message) {
            sent.push({ clientId, message });
            return true;
        },
    };
}

// Thin in-process pub/sub bus that both nodes attach to. Mirrors the
// shape RoomService expects (publish/subscribe with string payloads).
// Loop-suppression on the consumer side is handled by RoomService via
// sourceNodeId, so this bus does NOT filter by sender.
function makeBus() {
    const handlers = new Map();
    return {
        publish(topic, payload) {
            const set = handlers.get(topic);
            if (!set) return;
            for (const h of Array.from(set)) {
                try { h(payload); } catch { /* */ }
            }
        },
        subscribe(topic, handler) {
            let set = handlers.get(topic);
            if (!set) { set = new Set(); handlers.set(topic, set); }
            set.add(handler);
            return () => { set.delete(handler); };
        },
    };
}

function makeNode(nodeId, store, bus) {
    const router = makeRouter();
    const svc = new RoomService({ insecureAllowAll: true,
        messageRouter: router,
        logger: new NoopLogger(),
        stateStore: store,
        crossNodePubSub: bus,
        nodeId,
        // Disable the read-cache so post-write reads are immediately
        // observable — the cache is exercised in its own unit test.
        config: { occupancyDebounceMs: 20, occupancyCacheTtlMs: 0 },
    });
    return { router, svc };
}

describe('RoomService — cluster-wide occupancy (audit #8)', () => {
    /** @type {RoomService[]} */
    let cleanup = [];
    afterEach(async () => {
        for (const svc of cleanup) {
            try { await svc.dispose(); } catch { /* */ }
        }
        cleanup = [];
    });

    test('Node B sees a member that Node A added — count is cluster-wide', async () => {
        const store = new InMemoryRoomStateStore();
        const bus = makeBus();
        const a = makeNode('node-a', store, bus); cleanup.push(a.svc);
        const b = makeNode('node-b', store, bus); cleanup.push(b.svc);

        // Pre-condition: both nodes start empty.
        expect(await a.svc.getRoomOccupancyCount('lounge')).toBe(0);
        expect(await b.svc.getRoomOccupancyCount('lounge')).toBe(0);

        // Node A records Alice joining the lounge.
        await a.svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');

        // Both nodes report count=1 because the read goes through the
        // shared state-store, not the per-node local Map.
        expect(await a.svc.getRoomOccupancyCount('lounge')).toBe(1);
        expect(await b.svc.getRoomOccupancyCount('lounge')).toBe(1);

        // And Node B can list Alice as a member without ever having
        // received her join over its own local handleMemberJoined path.
        const bMembers = await b.svc.getRoomMembers('lounge');
        const bUserIds = bMembers.map((m) => m.userId);
        expect(bUserIds).toContain('u-alice');
    });

    test('joins from BOTH nodes accumulate — getRoomOccupancyCount = 2 on each', async () => {
        const store = new InMemoryRoomStateStore();
        const bus = makeBus();
        const a = makeNode('node-a', store, bus); cleanup.push(a.svc);
        const b = makeNode('node-b', store, bus); cleanup.push(b.svc);

        await a.svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        await b.svc.handleMemberJoined('lounge', 'u-bob', 'client-bob', 'p-bob', 'Bob');

        // Cluster-wide truth: 2 members regardless of which node you ask.
        expect(await a.svc.getRoomOccupancyCount('lounge')).toBe(2);
        expect(await b.svc.getRoomOccupancyCount('lounge')).toBe(2);

        // And each node's local-map view would (correctly) be 1, but the
        // PUBLIC accessor returns the cluster-wide count — that's the
        // contract audit #8 enforces.
        const aMembers = await a.svc.getRoomMembers('lounge');
        const bMembers = b.svc.getRoomMembers ? await b.svc.getRoomMembers('lounge') : [];
        const aUsers = aMembers.map((m) => m.userId).sort();
        const bUsers = bMembers.map((m) => m.userId).sort();
        expect(aUsers).toEqual(['u-alice', 'u-bob']);
        expect(bUsers).toEqual(['u-alice', 'u-bob']);
    });

    test('disconnect on Node A removes the member from BOTH nodes\' view', async () => {
        const store = new InMemoryRoomStateStore();
        const bus = makeBus();
        const a = makeNode('node-a', store, bus); cleanup.push(a.svc);
        const b = makeNode('node-b', store, bus); cleanup.push(b.svc);

        // Two members, one per node.
        await a.svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        await b.svc.handleMemberJoined('lounge', 'u-bob', 'client-bob', 'p-bob', 'Bob');
        expect(await a.svc.getRoomOccupancyCount('lounge')).toBe(2);
        expect(await b.svc.getRoomOccupancyCount('lounge')).toBe(2);

        // Alice disconnects from Node A.
        await a.svc.handleDisconnect('client-alice');

        // The cleanup wrote a removeMember to the SHARED state-store, so
        // Node B's next getRoomOccupancyCount reflects the departure.
        expect(await a.svc.getRoomOccupancyCount('lounge')).toBe(1);
        expect(await b.svc.getRoomOccupancyCount('lounge')).toBe(1);

        const stillThere = await b.svc.getRoomMembers('lounge');
        const userIds = stillThere.map((m) => m.userId);
        expect(userIds).toEqual(['u-bob']);
    });

    test('single-node behaviour preserved when no state-store is wired', async () => {
        // Audit #8 contract: at N=1 with no state-store, getRoomMembers /
        // getRoomOccupancyCount fall back to the local Map and continue
        // to work exactly as they did before the fix.
        const router = makeRouter();
        const svc = new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            // no stateStore, no crossNodePubSub
            config: { occupancyDebounceMs: 20, occupancyCacheTtlMs: 0 },
        });
        cleanup.push(svc);

        expect(await svc.getRoomOccupancyCount('lounge')).toBe(0);
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        expect(await svc.getRoomOccupancyCount('lounge')).toBe(1);
        const members = await svc.getRoomMembers('lounge');
        expect(members.map((m) => m.userId)).toEqual(['u-alice']);

        await svc.handleMemberLeft('lounge', 'u-alice', 'client-alice');
        expect(await svc.getRoomOccupancyCount('lounge')).toBe(0);
    });

    test('occupancy read cache coalesces hot heartbeat-rate callers into one store hit', async () => {
        // Wraps the store so we can count listMembers calls. Audit #8
        // constraint: don't introduce a Redis call on every WS heartbeat.
        const inner = new InMemoryRoomStateStore();
        let listCalls = 0;
        const countingStore = {
            addMember: inner.addMember.bind(inner),
            removeMember: inner.removeMember.bind(inner),
            countMembers: inner.countMembers.bind(inner),
            listAllRoomCounts: inner.listAllRoomCounts.bind(inner),
            touch: inner.touch.bind(inner),
            async listMembers(slug) {
                listCalls += 1;
                return inner.listMembers(slug);
            },
        };
        const router = makeRouter();
        const svc = new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            stateStore: countingStore,
            // Long-ish cache window so all reads land inside it.
            config: { occupancyDebounceMs: 1000, occupancyCacheTtlMs: 5000 },
        });
        cleanup.push(svc);

        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        const beforeReads = listCalls;

        // Hammer the public accessor 25× — typical heartbeat-rate burst.
        for (let i = 0; i < 25; i++) {
            await svc.getRoomOccupancyCount('lounge');
        }

        // Should have hit listMembers exactly once for the read burst.
        expect(listCalls - beforeReads).toBe(1);

        // A new write invalidates the cache, so the next read goes through.
        await svc.handleMemberJoined('lounge', 'u-bob', 'client-bob', 'p-bob', 'Bob');
        const afterMutate = listCalls;
        await svc.getRoomOccupancyCount('lounge');
        expect(listCalls).toBeGreaterThan(afterMutate);
    });
});
