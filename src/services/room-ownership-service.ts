// services/room-ownership-service.ts
/**
 * RoomOwnershipService — gateway-side wrapper around distributed-core's
 * RebalanceManager + ResourceRouter + CrdtEntityRegistry (Wave 4b W1).
 *
 * Public surface:
 *   - claim(roomId)           → resourceId or null when flag is off
 *   - release(roomId)         → Promise<void>
 *   - getOwner(roomId)        → { ownerId, isLocal } | null
 *   - on('ownership:gained')  → { roomId, ownerId, previousOwnerId, isLocal: true }
 *   - on('ownership:lost')    → { roomId, ownerId, isLocal: false }
 *   - getStats()              → { ownedRoomCount, knownRoomCount }
 *
 * Singleton: `getRoomOwnershipService({ logger? } = {})` lazily bootstraps
 * the gateway cluster on first call. If `bootstrapGatewayCluster()` returns
 * null (feature flag off), the singleton is a no-op shim — `claim()` and
 * `release()` succeed silently, `getOwner()` returns null, `getStats()`
 * returns zeros, and event subscribers are never invoked.
 *
 * `lastKnownOwnerMap` — local cache (post-DC-PIPELINE-6 / M11):
 *   distributed-core v0.4.0 added `RebalanceManager.start({ seedOwnership: true })`
 *   which pre-populates the manager's own ownerCache from the registry, so
 *   `previousOwnerId` is now correct without our intervention. The local map
 *   is retained for two independent reasons:
 *     1. Timing-window fallback in `getOwner()` when the registry's view
 *        hasn't caught up to a recent local claim/release.
 *     2. Backing the `knownRoomCount` stat without round-tripping the registry.
 *   Registry-event subscriptions keep the cache fresh for *remote* resources
 *   as the CRDT converges.
 *
 * Wave 4c will hook this service into message-router and presence-service.
 *
 * @group services
 */

import { EventEmitter } from 'events';
import Logger from '../utils/logger';
import { bootstrapGatewayCluster } from '../cluster/cluster-bootstrap';

const ROOM_RESOURCE_TYPE = 'room';

// PR-W2.7 — extract the room-class prefix from a channel id. Returns the
// bare family token (`chat`/`doc`/`call`) so the metrics-side allow-list
// can match without per-call string slicing. Anything that doesn't match a
// recognized prefix falls through to `unknown` — recordOwnerHandoff() will
// bucket it safely and warn once.
function _roomClassFromChannel(channel: string): string {
    if (typeof channel !== 'string' || channel.length === 0) return 'unknown';
    const idx = channel.indexOf(':');
    if (idx <= 0) return 'unknown';
    return channel.slice(0, idx);
}

class RoomOwnershipService extends EventEmitter {
    scope: any;
    rebalanceManager: any;
    registry: any;
    router: any;
    nodeId: string | null;
    peerMessaging: any;
    presenceRegistry: any;
    // PR-W1.5 follow-up: DC ClusterManager + configured size, plumbed from
    // bootstrap so server.ts can wire NodeManager's readiness probe gate
    // without having to reach back into the cluster substrate.
    clusterManager: any;
    expectedClusterSize: number;
    // PR-W3.4 — surfaced for the cluster-health snapshot; NodeManager
    // reads this via `svc.peerRegister` to cross-check gossip vs. the
    // Redis-backed peer SET.
    peerRegister: any;
    logger: any;
    lastKnownOwnerMap: Map<string, string>;
    ownedRooms: Set<string>;
    private readonly documentClaims = new Map<string, Promise<void>>();
    _listenersAttached: boolean;
    _useScope: boolean;
    _enabled: boolean;
    _onGained: ((payload: any) => void) | null;
    _onLost: ((payload: any) => void) | null;
    _onEntityCreated: ((record: any) => void) | null;
    _onEntityTransferred: ((record: any) => void) | null;
    _onEntityUpdated: ((record: any) => void) | null;
    _onEntityDeleted: ((record: any) => void) | null;
    shutdown?: () => Promise<void>;

    /**
     * @param {object} deps
     * @param {object} [deps.scope] - distributed-core v0.6.7+ ClusterScope
     *   instance (`cluster.scope('rooms')`). When provided, this is the
     *   primary surface for claim/release/getEntity/isLocal and for
     *   `ownership:*` / `entity:*` event subscriptions. The scope auto-
     *   strips the namespace prefix from resourceId / entityId fields, so
     *   handlers see bare `roomId`s. The legacy raw deps below remain
     *   accepted as a fallback path so existing callers (and existing
     *   tests that mock raw primitives) keep working byte-identically.
     * @param {object} [deps.rebalanceManager]
     * @param {object} [deps.registry]
     * @param {object} [deps.router]
     * @param {string} [deps.nodeId]
     * @param {object} [deps.peerMessaging] - distributed-core PeerMessaging
     *   instance (v0.4.3+). Optional. When present, callers (e.g. message-router)
     *   may use `getPeerMessaging()` to perform peer-addressed delivery to a
     *   non-local owner instead of falling back to Redis pub/sub.
     * @param {object} [deps.logger]
     */
    constructor({
        scope,
        rebalanceManager,
        registry,
        router,
        nodeId,
        peerMessaging,
        presenceRegistry,
        clusterManager,
        expectedClusterSize,
        peerRegister,
        logger,
    }: {
        scope?: any;
        rebalanceManager?: any;
        registry?: any;
        router?: any;
        nodeId?: string;
        peerMessaging?: any;
        presenceRegistry?: any;
        clusterManager?: any;
        expectedClusterSize?: number;
        peerRegister?: any;
        logger?: any;
    } = {}) {
        super();
        this.scope = scope || null;
        this.rebalanceManager = rebalanceManager || null;
        this.registry = registry || null;
        this.router = router || null;
        this.nodeId = nodeId || (router && router.nodeId) || null;
        this.peerMessaging = peerMessaging || null;
        // Optional secondary EntityRegistry used by PresenceService as a
        // shadow-write target. Constructed by cluster-bootstrap and surfaced
        // here so server.js can hand it to PresenceService at startup without
        // re-bootstrapping anything.
        this.presenceRegistry = presenceRegistry || null;
        // PR-W1.5 follow-up: pass-through references for the readiness probe
        // gate. server.ts reads them and calls NodeManager.attachClusterManager
        // once this singleton resolves.
        this.clusterManager = clusterManager || null;
        this.expectedClusterSize = Number.isFinite(expectedClusterSize as any)
            && (expectedClusterSize as number) >= 1
            ? Math.floor(expectedClusterSize as number)
            : 1;
        // PR-W3.4 — pass-through from cluster-bootstrap so the gateway's
        // NodeManager can plumb the same RedisPeerRegister into its
        // cluster-health snapshot without re-bootstrapping anything.
        this.peerRegister = peerRegister || null;
        this.logger = logger || new (Logger as any)('room-ownership-service');

        this.lastKnownOwnerMap = new Map();
        this.ownedRooms = new Set();

        this._listenersAttached = false;
        this._onGained = null;
        this._onLost = null;
        this._onEntityCreated = null;
        this._onEntityTransferred = null;
        this._onEntityUpdated = null;
        this._onEntityDeleted = null;

        // Prefer the scope path when available — it fully covers claim,
        // release, getEntity, isLocal, and event subscriptions. Otherwise
        // fall back to the raw deps (legacy path).
        this._useScope = Boolean(this.scope);
        this._enabled = this._useScope
            || Boolean(this.rebalanceManager && this.router && this.registry);

        if (this._enabled) {
            this._attachListeners();
        }
    }

    isEnabled(): boolean {
        return this._enabled;
    }

    /**
     * Returns the wired PeerMessaging instance, or null if peer-addressed
     * delivery is not available (older distributed-core build, or service
     * was constructed without the dep). Callers MUST null-check.
     */
    getPeerMessaging(): any {
        return this.peerMessaging;
    }

    _attachListeners(): void {
        if (this._listenersAttached) return;
        this._listenersAttached = true;

        // Ownership events — payload shape is the same on both paths.
        // Under the scope path the `resourceId` is already prefix-stripped
        // (ClusterScope rewrites it back to the bare id before invoking
        // our handler), so downstream consumers continue to see plain
        // `roomId`s without us having to do any unwrapping here.
        this._onGained = (payload: any) => {
            const { resourceId, newOwnerId, previousOwnerId } = payload || {};
            if (!resourceId) return;
            this.lastKnownOwnerMap.set(resourceId, newOwnerId);
            this.ownedRooms.add(resourceId);
            const out = {
                roomId: resourceId,
                ownerId: newOwnerId,
                previousOwnerId: previousOwnerId || null,
                isLocal: true,
            };
            this.logger.info && this.logger.info('ownership:gained', out);
            // PR-W2.7 — only record when this is a real handoff (a prior
            // owner existed and differed from us). First-claims with no
            // previousOwnerId are not handoffs — they're new assignments
            // and are observable via `room_active_count` instead.
            // The corresponding `ownership:lost` on the FROM node also
            // emits this counter; we deliberately accept double-counting
            // when summing across pods (operators divide by 2 for cluster-
            // wide handoff totals — same convention as the receive/send
            // pair for gateway_message_peer_*_count).
            if (previousOwnerId && newOwnerId && previousOwnerId !== newOwnerId) {
                try {
                    // eslint-disable-next-line global-require
                    const m = require('../observability/metrics');
                    if (m && typeof m.recordOwnerHandoff === 'function') {
                        m.recordOwnerHandoff(
                            previousOwnerId,
                            newOwnerId,
                            _roomClassFromChannel(resourceId),
                        );
                    }
                } catch (_metricsErr) { /* metrics optional */ }
            }
            this.emit('ownership:gained', out);
        };

        this._onLost = (payload: any) => {
            const { resourceId, newOwnerId, previousOwnerId } = payload || {};
            if (!resourceId) return;
            // Prefer the new owner from the payload; fall back to last known.
            const ownerId = newOwnerId || this.lastKnownOwnerMap.get(resourceId) || null;
            if (ownerId) this.lastKnownOwnerMap.set(resourceId, ownerId);
            this.ownedRooms.delete(resourceId);
            const out = {
                roomId: resourceId,
                ownerId,
                previousOwnerId: previousOwnerId || this.nodeId || null,
                isLocal: false,
            };
            this.logger.info && this.logger.info('ownership:lost', out);
            // PR-W2.7 — handoff from this node to whoever the new owner is.
            // previousOwnerId defaults to this.nodeId (we just lost it). We
            // only record when the new owner is known; otherwise the from→to
            // arrow is incomplete and would land in the `unknown` to-bucket.
            const fromNodeId = previousOwnerId || this.nodeId;
            if (fromNodeId && ownerId && fromNodeId !== ownerId) {
                try {
                    // eslint-disable-next-line global-require
                    const m = require('../observability/metrics');
                    if (m && typeof m.recordOwnerHandoff === 'function') {
                        m.recordOwnerHandoff(
                            fromNodeId,
                            ownerId,
                            _roomClassFromChannel(resourceId),
                        );
                    }
                } catch (_metricsErr) { /* metrics optional */ }
            }
            this.emit('ownership:lost', out);
        };

        // Registry events keep lastKnownOwnerMap fresh for *remote* resources
        // (workaround for DC-PIPELINE-6: previousOwnerId null in router-only
        // setups). We don't emit public events from these — only the local
        // RebalanceManager (or scope) ownership events do that. Under the
        // scope path the record's `entityId` is also prefix-stripped before
        // it reaches us.
        const updateFromRecord = (record: any) => {
            if (!record || !record.entityId) return;
            this.lastKnownOwnerMap.set(record.entityId, record.ownerNodeId);
        };
        this._onEntityCreated = updateFromRecord;
        this._onEntityTransferred = updateFromRecord;
        this._onEntityUpdated = updateFromRecord;
        this._onEntityDeleted = (record: any) => {
            if (!record || !record.entityId) return;
            this.lastKnownOwnerMap.delete(record.entityId);
            this.ownedRooms.delete(record.entityId);
        };

        if (this._useScope) {
            // Scope path — single attach surface for all 6 subscriptions.
            // ClusterScope.on() throws if rebalanceManager is not wired on
            // the underlying cluster when subscribing to ownership:* — which
            // is what we want (loud failure at wiring time, not silent
            // event-delivery loss). On gateway bootstrap the cluster always
            // has a RebalanceManager attached before this constructor runs.
            try {
                this.scope.on('ownership:gained', this._onGained);
                this.scope.on('ownership:lost', this._onLost);
            } catch (err: any) {
                this.logger.warn && this.logger.warn(
                    'Failed to subscribe to scope ownership events',
                    { err },
                );
            }
            try {
                this.scope.on('entity:created', this._onEntityCreated);
                this.scope.on('entity:transferred', this._onEntityTransferred);
                this.scope.on('entity:updated', this._onEntityUpdated);
                this.scope.on('entity:deleted', this._onEntityDeleted);
            } catch (err: any) {
                this.logger.warn && this.logger.warn(
                    'Failed to subscribe to scope registry events',
                    { err },
                );
            }
            return;
        }

        // Legacy raw-deps path — wires directly against rebalanceManager
        // and registry. Preserved verbatim so existing tests that mock raw
        // primitives keep passing without modification.
        this.rebalanceManager.on('ownership:gained', this._onGained);
        this.rebalanceManager.on('ownership:lost', this._onLost);

        try {
            this.registry.on('entity:created', this._onEntityCreated);
            this.registry.on('entity:transferred', this._onEntityTransferred);
            this.registry.on('entity:updated', this._onEntityUpdated);
            this.registry.on('entity:deleted', this._onEntityDeleted);
        } catch (err: any) {
            this.logger.warn && this.logger.warn('Failed to subscribe to registry events', { err });
        }
    }

    /**
     * Claim ownership of a room.
     * @param {string} roomId
     * @returns {Promise<string|null>} resourceId or null when disabled.
     */
    async claim(roomId: string): Promise<string | null> {
        if (!this._enabled) return null;
        if (!roomId) throw new Error('claim() requires a roomId');
        // ClusterScope.claim() takes the bare id and prefixes internally;
        // raw router.claim() takes the bare id with explicit metadata.
        const handle = this._useScope
            ? await this.scope.claim(roomId, {
                metadata: { resourceType: ROOM_RESOURCE_TYPE },
            })
            : await this.router.claim(roomId, {
                metadata: { resourceType: ROOM_RESOURCE_TYPE },
            });
        // Locally we know we are the owner immediately — prime the cache so
        // getOwner() is correct before any event loop turn.
        this.lastKnownOwnerMap.set(roomId, this.nodeId!);
        this.ownedRooms.add(roomId);
        // ResourceHandle can be the entity record or a wrapped object across
        // distributed-core versions; resourceId is the input.
        return (handle && (handle.resourceId || handle.entityId)) || roomId;
    }

    /**
     * Admission for document edits in the supported single-gateway deployment.
     * Reuse the DC claim, coalescing simultaneous local subscribers. Unknown
     * rooms in a configured fleet need owner selection/forwarding first; never
     * let every replica independently claim them here. This is not fencing.
     */
    async ensureLocalDocumentOwner(roomId: string): Promise<void> {
        if (!this._enabled) throw new Error('Document ownership is unavailable');
        const owner = this.getOwner(roomId);
        if (owner) {
            if (!owner.isLocal) throw new Error('Document belongs to another gateway owner');
            return;
        }
        if (this.expectedClusterSize !== 1) {
            throw new Error('Document owner must be assigned before joining a gateway fleet');
        }
        const pending = this.documentClaims.get(roomId);
        if (pending) return pending;
        const claim = (async () => {
            await this.claim(roomId);
            if (this.getOwner(roomId)?.isLocal !== true) {
                throw new Error('Document ownership changed during admission');
            }
        })();
        this.documentClaims.set(roomId, claim);
        try { await claim; }
        finally { if (this.documentClaims.get(roomId) === claim) this.documentClaims.delete(roomId); }
    }

    /**
     * Release ownership of a room. No-op when disabled or not owned.
     * @param {string} roomId
     */
    async release(roomId: string): Promise<void> {
        if (!this._enabled) return;
        if (!roomId) return;
        try {
            if (this._useScope) {
                await this.scope.release(roomId);
            } else {
                await this.router.release(roomId);
            }
        } finally {
            this.ownedRooms.delete(roomId);
            // Do NOT clear lastKnownOwnerMap here — release just hands off;
            // the registry's deletion event (or the next claim) will update it.
        }
    }

    /**
     * Get the current owner of a room.
     * @param {string} roomId
     * @returns {{ ownerId: string, isLocal: boolean } | null}
     */
    getOwner(roomId: string): { ownerId: string; isLocal: boolean } | null {
        if (!this._enabled || !roomId) return null;

        // 1. Trust the registry first — it's the source of truth.
        //    Under the scope path, scope.getEntity() prefixes the id and
        //    strips the prefix back off the returned record's entityId.
        try {
            let entity: any = null;
            if (this._useScope) {
                entity = this.scope.getEntity(roomId);
            } else if (this.registry && this.registry.getEntity) {
                entity = this.registry.getEntity(roomId);
            }
            if (entity && entity.ownerNodeId) {
                this.lastKnownOwnerMap.set(roomId, entity.ownerNodeId);
                return {
                    ownerId: entity.ownerNodeId,
                    isLocal: entity.ownerNodeId === this.nodeId,
                };
            }
        } catch (_err) { /* fall through to cache */ }

        // 2. Fall back to lastKnownOwnerMap (handles router-only timing windows).
        const cached = this.lastKnownOwnerMap.get(roomId);
        if (cached) {
            return { ownerId: cached, isLocal: cached === this.nodeId };
        }

        // 3. Local ownership flag — the router may know it without a cached entry.
        try {
            if (this._useScope) {
                if (this.scope.isLocal && this.scope.isLocal(roomId)) {
                    return { ownerId: this.nodeId!, isLocal: true };
                }
            } else if (this.router && this.router.isLocal && this.router.isLocal(roomId)) {
                return { ownerId: this.nodeId!, isLocal: true };
            }
        } catch (_err) { /* noop */ }

        return null;
    }

    /**
     * Service stats. Cheap counters; safe to call on a hot path.
     */
    getStats(): { ownedRoomCount: number; knownRoomCount: number } {
        if (!this._enabled) {
            return { ownedRoomCount: 0, knownRoomCount: 0 };
        }
        return {
            ownedRoomCount: this.ownedRooms.size,
            knownRoomCount: this.lastKnownOwnerMap.size,
        };
    }

    /**
     * Detach all listeners. Safe to call repeatedly. The bootstrap's
     * shutdown() handles the underlying cluster teardown — this method is
     * for tests / scenarios that want to drop the wrapper without tearing
     * down the cluster.
     */
    detach(): void {
        if (!this._enabled || !this._listenersAttached) return;
        if (this._useScope) {
            // Symmetric scope.off() — the same handler-function references
            // we passed to scope.on() are required for ClusterScope to
            // locate the wrapper it installed and unsubscribe cleanly.
            try { this.scope.off('ownership:gained', this._onGained); } catch (_e) { /* noop */ }
            try { this.scope.off('ownership:lost', this._onLost); } catch (_e) { /* noop */ }
            try { this.scope.off('entity:created', this._onEntityCreated); } catch (_e) { /* noop */ }
            try { this.scope.off('entity:transferred', this._onEntityTransferred); } catch (_e) { /* noop */ }
            try { this.scope.off('entity:updated', this._onEntityUpdated); } catch (_e) { /* noop */ }
            try { this.scope.off('entity:deleted', this._onEntityDeleted); } catch (_e) { /* noop */ }
            this._listenersAttached = false;
            return;
        }
        try { this.rebalanceManager.off('ownership:gained', this._onGained); } catch (_e) { /* noop */ }
        try { this.rebalanceManager.off('ownership:lost', this._onLost); } catch (_e) { /* noop */ }
        try { this.registry.off && this.registry.off('entity:created', this._onEntityCreated); } catch (_e) { /* noop */ }
        try { this.registry.off && this.registry.off('entity:transferred', this._onEntityTransferred); } catch (_e) { /* noop */ }
        try { this.registry.off && this.registry.off('entity:updated', this._onEntityUpdated); } catch (_e) { /* noop */ }
        try { this.registry.off && this.registry.off('entity:deleted', this._onEntityDeleted); } catch (_e) { /* noop */ }
        this._listenersAttached = false;
    }
}

// ---------------------------------------------------------------------------
// Null/no-op singleton when the cluster is disabled (flag off). Same shape so
// callers can wire to it without conditional logic.
// ---------------------------------------------------------------------------
class NullRoomOwnershipService extends EventEmitter {
    presenceRegistry: any;
    clusterManager: any;
    expectedClusterSize: number;
    peerRegister: any;
    logger: any;

    constructor({ logger }: { logger?: any } = {}) {
        super();
        this.logger = logger || new (Logger as any)('room-ownership-service:null');
        // Mirrors RoomOwnershipService.presenceRegistry so server.js can read
        // this property uniformly without an `instanceof` check.
        this.presenceRegistry = null;
        // PR-W1.5 follow-up: mirror RoomOwnershipService's readiness-probe
        // pass-through fields. Null in the no-op singleton so server.ts's
        // attachClusterManager() collapses to single-node legacy posture
        // (HTTP-readiness gates the probe only).
        this.clusterManager = null;
        this.expectedClusterSize = 1;
        // PR-W3.4 — mirror RoomOwnershipService.peerRegister; null means
        // the cluster-health snapshot treats redisPeers as 0 (collapses
        // to trivially healthy at N=1).
        this.peerRegister = null;
    }
    isEnabled(): boolean { return false; }
    getPeerMessaging(): null { return null; }
    async claim(_roomId: string): Promise<null> { return null; }
    async release(_roomId: string): Promise<void> { /* noop */ }
    getOwner(_roomId: string): null { return null; }
    getStats(): { ownedRoomCount: number; knownRoomCount: number } { return { ownedRoomCount: 0, knownRoomCount: 0 }; }
    detach(): void { /* noop */ }
}

// ---------------------------------------------------------------------------
// Lazy singleton.
// ---------------------------------------------------------------------------
let _singleton: RoomOwnershipService | NullRoomOwnershipService | null = null;
let _bootstrapPromise: Promise<RoomOwnershipService | NullRoomOwnershipService> | null = null;

// Shape-2 race fix, round 2 (2026-06-12): lazy callers (router owner-route
// sentinel, cleanup-coordinator fallback) must never INITIATE the one-shot
// bootstrap — a sentinel firing on an internal publish before redis connects
// carries a null redisClient and would permanently disable the
// RedisPeerRegister (observed live: 1 of 3 pods isolated, seedCount 0).
// Callers without a redisClient wait here for the primed bootstrap that
// server.ts fires at redis-connect. The waiters poll rather than queue so a
// process that never primes (tests, standalone tools) still resolves to the
// null service after the deadline instead of hanging forever.
const PRIMED_BOOTSTRAP_WAIT_MS = 30000;
const PRIMED_BOOTSTRAP_POLL_MS = 250;
async function waitForPrimedBootstrap(): Promise<RoomOwnershipService | NullRoomOwnershipService> {
    // Test runs never prime (and may use fake timers) — resolve immediately to
    // the same NullRoomOwnershipService a flag-off bootstrap would yield.
    if (process.env.JEST_WORKER_ID || process.env.NODE_ENV === 'test') {
        return _singleton || _bootstrapPromise || new NullRoomOwnershipService();
    }
    const deadline = Date.now() + PRIMED_BOOTSTRAP_WAIT_MS;
    while (Date.now() < deadline) {
        if (_singleton) return _singleton;
        if (_bootstrapPromise) return _bootstrapPromise;
        await new Promise((r) => setTimeout(r, PRIMED_BOOTSTRAP_POLL_MS));
    }
    if (_singleton) return _singleton;
    if (_bootstrapPromise) return _bootstrapPromise;
    return new NullRoomOwnershipService();
}

/**
 * Get (or lazily create) the process-wide RoomOwnershipService singleton.
 *
 * First call bootstraps the cluster (if the flag is on) and wires the
 * service. Subsequent calls return the same instance. Concurrent first
 * calls share the same bootstrap promise.
 *
 * @param {object} [opts]
 * @param {object} [opts.logger]
 * @param {object} [opts.bootstrapOptions] — passed through to bootstrapGatewayCluster
 * @returns {Promise<RoomOwnershipService|NullRoomOwnershipService>}
 */
async function getRoomOwnershipService(opts: { logger?: any; bootstrapOptions?: any } = {}): Promise<RoomOwnershipService | NullRoomOwnershipService> {
    if (_singleton) return _singleton;
    if (_bootstrapPromise) return _bootstrapPromise;

    // Only redisClient-bearing callers may initiate (see waitForPrimedBootstrap).
    if (!opts.bootstrapOptions || !opts.bootstrapOptions.redisClient) {
        return waitForPrimedBootstrap();
    }

    _bootstrapPromise = (async () => {
        const logger = opts.logger || new (Logger as any)('room-ownership-service');
        let bootstrap: any = null;
        try {
            bootstrap = await bootstrapGatewayCluster({
                ...(opts.bootstrapOptions || {}),
                logger,
            });
        } catch (err: any) {
            logger.error && logger.error('bootstrapGatewayCluster failed; falling back to null service', { err });
            bootstrap = null;
        }

        if (!bootstrap) {
            _singleton = new NullRoomOwnershipService({ logger });
            return _singleton;
        }

        // DC-FR-3: prefer `cluster.scope('rooms')` as the primary surface
        // when the bootstrap exposes a Cluster facade (size === 1 path,
        // Phase 3+). The size > 1 createCluster path still returns a null
        // `cluster` field, in which case we fall through to the raw deps.
        // We always pass the raw deps too so the fallback path stays warm
        // until the scope path proves itself in production.
        let scope: any = null;
        if (bootstrap.cluster && typeof bootstrap.cluster.scope === 'function') {
            try {
                scope = bootstrap.cluster.scope('rooms');
            } catch (err: any) {
                logger.warn && logger.warn(
                    'cluster.scope("rooms") failed; falling back to raw deps',
                    { err },
                );
                scope = null;
            }
        }

        const svc = new RoomOwnershipService({
            scope,
            rebalanceManager: bootstrap.rebalanceManager,
            registry: bootstrap.registry,
            router: bootstrap.router,
            nodeId: bootstrap.nodeId,
            peerMessaging: bootstrap.peerMessaging || null,
            presenceRegistry: bootstrap.presenceRegistry || null,
            clusterManager: bootstrap.clusterManager || null,
            expectedClusterSize: bootstrap.expectedClusterSize || 1,
            peerRegister: bootstrap.peerRegister || null,
            logger,
        });
        // Attach the shutdown helper so callers can tear down via the service.
        svc.shutdown = bootstrap.shutdown;
        _singleton = svc;
        return _singleton;
    })();

    try {
        return await _bootstrapPromise;
    } finally {
        _bootstrapPromise = null;
    }
}

/**
 * Test-only reset. Drops the singleton without touching the underlying
 * cluster (callers in tests typically own that lifecycle separately).
 */
function _resetForTests(): void {
    if (_singleton && typeof (_singleton as any).detach === 'function') {
        try { (_singleton as any).detach(); } catch (_e) { /* noop */ }
    }
    _singleton = null;
    _bootstrapPromise = null;
}

export {
    RoomOwnershipService,
    NullRoomOwnershipService,
    getRoomOwnershipService,
    _resetForTests,
};
