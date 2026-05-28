// test/cluster-bootstrap-default-on.test.js
//
// PR-W1.2 acceptance test (2026-05-25): WSG_ENABLE_OWNERSHIP_ROUTING
// default flipped to ON. At N=1 every channel's `isLocal` resolves to
// true, so the cross-node branch in MessageRouter.sendToChannel never
// fires — quiet dogfooding in production.
//
// Two assertions:
//   1. `isOwnershipRoutingEnabled` returns true with the env var unset
//      and unaltered opts.
//   2. With a RoomOwnershipService backed by a router whose
//      `nodeId === self` and `isLocal(...) === true` (the N=1 shape),
//      `getOwner(channel).isLocal` is true for any sample of channels.

const EventEmitter = require('events');
const {
    _internal: { isOwnershipRoutingEnabled, resolveSize },
} = require('../src/cluster/cluster-bootstrap');
const {
    RoomOwnershipService,
    _resetForTests,
} = require('../src/services/room-ownership-service');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

const PRIOR_FLAG = process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
const PRIOR_SIZE = process.env.WSG_CLUSTER_SIZE;

afterEach(() => {
    if (PRIOR_FLAG === undefined) delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
    else process.env.WSG_ENABLE_OWNERSHIP_ROUTING = PRIOR_FLAG;
    if (PRIOR_SIZE === undefined) delete process.env.WSG_CLUSTER_SIZE;
    else process.env.WSG_CLUSTER_SIZE = PRIOR_SIZE;
    _resetForTests();
});

// ─── default-ON predicate ─────────────────────────────────────────────────────

describe('PR-W1.2 — WSG_ENABLE_OWNERSHIP_ROUTING default ON', () => {
    test('isOwnershipRoutingEnabled() returns true when env var is unset', () => {
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        expect(isOwnershipRoutingEnabled()).toBe(true);
    });

    test('resolveSize() defaults to 1 (production posture)', () => {
        delete process.env.WSG_CLUSTER_SIZE;
        expect(resolveSize()).toBe(1);
    });

    test('the two defaults together describe the N=1 quiet-dogfood mode', () => {
        // The whole point of PR-W1.2: at production defaults the substrate
        // is wired but every channel resolves locally.
        delete process.env.WSG_ENABLE_OWNERSHIP_ROUTING;
        delete process.env.WSG_CLUSTER_SIZE;
        expect(isOwnershipRoutingEnabled()).toBe(true);
        expect(resolveSize()).toBe(1);
    });
});

// ─── isLocal === true for every channel in N=1 mode ──────────────────────────

describe('PR-W1.2 — getOwner(...).isLocal === true at N=1', () => {
    function makeN1Service() {
        // A router that mirrors the N=1 production shape: nodeId is self,
        // every channel `isLocal` returns true (HashPlacement at size=1
        // hashes everything to the only node), every `claim` returns
        // ownership to self.
        const SELF = 'node-self';
        const rebalanceManager = new EventEmitter();
        const registry = Object.assign(new EventEmitter(), {
            getEntity: jest.fn().mockImplementation((roomId) => ({
                entityId: roomId,
                ownerNodeId: SELF,
            })),
        });
        const router = {
            nodeId: SELF,
            claim: jest.fn().mockImplementation(async (roomId) => ({
                resourceId: roomId,
                ownerNodeId: SELF,
            })),
            release: jest.fn().mockResolvedValue(undefined),
            isLocal: jest.fn().mockReturnValue(true),
        };
        const svc = new RoomOwnershipService({
            rebalanceManager,
            registry,
            router,
            nodeId: SELF,
            logger: new NoopLogger(),
        });
        return { svc, SELF };
    }

    test('isEnabled() is true once the substrate is wired', () => {
        const { svc } = makeN1Service();
        expect(svc.isEnabled()).toBe(true);
    });

    test('getOwner() returns isLocal=true for chat:* / doc:* / call:* / presence:* / cursor:* / room:*', () => {
        const { svc, SELF } = makeN1Service();
        const channels = [
            'chat:abc',
            'doc:my-doc',
            'call:session-1',
            'presence:lobby',
            'cursor:room-7',
            'reactions:room-7',
            'room:42',
            'arbitrary:channel:name',
        ];
        for (const ch of channels) {
            const ownership = svc.getOwner(ch);
            expect(ownership).not.toBeNull();
            expect(ownership.ownerId).toBe(SELF);
            expect(ownership.isLocal).toBe(true);
        }
    });

    test('the cross-node branch in MessageRouter.sendToChannel never fires at N=1', () => {
        // Asserts the *invariant* the flip relies on: when every
        // ownership.isLocal === true, no caller can branch into the
        // peer-send path. We verify this by walking the predicate that
        // gates the L889 branch.
        const { svc } = makeN1Service();
        const channels = ['chat:a', 'doc:b', 'call:c', 'presence:d', 'cursor:e'];
        for (const ch of channels) {
            const ownership = svc.getOwner(ch);
            // The cross-node guard in message-router.ts:889 is
            // `ownership.isLocal === false`; we assert the inverse.
            expect(ownership && ownership.isLocal === false).toBe(false);
        }
    });
});
