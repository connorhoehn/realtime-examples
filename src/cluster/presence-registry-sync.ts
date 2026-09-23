// Replicates the presence registry across gateway pods (NFR #45).
//
// The presence service shadow-writes one `presence:<clientId>` entity per
// socket into a distributed-core CRDT EntityRegistry, and answers a subscribe
// snapshot with this pod's map UNION that registry. The registry was created
// with only a nodeId and nothing carried its updates to other pods, so the
// "cluster" half of the union was this pod's own entries: a person who opened
// a deck on pod A did not see someone already present on pod B until that
// person next moved (verified live with 2 replicas, 2026-09-23).
//
// The gateway pods are not one dc cluster (each boots a size-1 facade), but
// they share Redis. distributed-core ships both halves of the fix:
// `RedisPubSubManager` (a PubSubManager over Redis pub/sub) and
// `EntityRegistrySyncAdapter` (publishes local create/update/delete/transfer
// and applies remote ones, last-writer-wins by the registry's own clock).
//
// Only entities this pod OWNS are published: a remote update applied here
// emits the same registry events as a local write, and republishing those
// would echo every update back across the fleet.

import { EventEmitter } from 'events';
import {
    EntityRegistrySyncAdapter,
    FailureDetector,
    MembershipTable,
    PubSubHeartbeatSource,
    RedisPubSubManager,
} from 'distributed-core';

export const PRESENCE_REGISTRY_SYNC_TOPIC = 'wsg-presence-registry';
export const PRESENCE_HEARTBEAT_TOPIC = 'wsg-presence-heartbeat';
export const PRESENCE_RESYNC_TOPIC = 'wsg-presence-resync';
/**
 * Emitted on the registry when a peer's presence entries were dropped because
 * the failure detector declared that peer dead: `{ nodeId, records }`. The
 * presence service turns it into `offline` frames for its own sockets.
 */
export const PRESENCE_OWNER_FAILED_EVENT = 'presence:owner-failed';
/**
 * Emitted on the local registry when an entry dropped for a DEAD peer comes
 * back because that peer turned out to be alive (a healed split or a frozen
 * process that resumed): `{ nodeId, records }`. The presence service turns it
 * into `update` frames for its own sockets, so live rosters get the viewer
 * back without waiting for the viewer's next move.
 */
export const PRESENCE_OWNER_RESTORED_EVENT = 'presence:owner-restored';
/**
 * How long after a recovery a re-created entry still counts as a restore. The
 * peer's resync re-writes everything within ~150 ms; a genuine rejoin inside
 * the window is announced once more, which the client applies idempotently.
 */
const RESTORE_WINDOW_MS = 5_000;
/** A peer that never comes back (a pod that really died) is forgotten after this. */
const DEAD_PEER_MEMORY_MS = 10 * 60_000;

export interface PeerFailureTiming {
    /** How often this pod announces itself. */
    heartbeatMs: number;
    /** Silence before a peer is SUSPECT (nothing is removed yet). */
    suspectAfterMs: number;
    /** Silence before a peer is DEAD and its entries are dropped. */
    deadAfterMs: number;
}
// A dead pod's viewers leave 2.5–3 s after its last heartbeat (5 missed);
// a Redis or event-loop stall shorter than 2.5 s only makes the peer SUSPECT,
// which removes nothing. Env overrides: WSG_PRESENCE_PEER_HEARTBEAT_MS,
// WSG_PRESENCE_PEER_SUSPECT_MS, WSG_PRESENCE_PEER_DEAD_MS.
export const DEFAULT_PEER_FAILURE_TIMING: PeerFailureTiming = {
    heartbeatMs: 500,
    suspectAfterMs: 1_500,
    deadAfterMs: 2_500,
};

export function peerFailureTimingFromEnv(env: NodeJS.ProcessEnv): Partial<PeerFailureTiming> {
    const num = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : undefined; };
    const out: Partial<PeerFailureTiming> = {};
    const hb = num(env.WSG_PRESENCE_PEER_HEARTBEAT_MS); if (hb) out.heartbeatMs = hb;
    const su = num(env.WSG_PRESENCE_PEER_SUSPECT_MS); if (su) out.suspectAfterMs = su;
    const de = num(env.WSG_PRESENCE_PEER_DEAD_MS); if (de) out.deadAfterMs = de;
    return out;
}

/**
 * NFR #51: find dead peers with distributed-core's own failure detection and
 * drop their presence entries here.
 *
 * The pods are separate size-1 dc facades, so there is no gossip membership to
 * ask. They share Redis, so the dc pieces are composed over it:
 * `PubSubHeartbeatSource` publishes this pod's heartbeat and feeds every
 * peer's into a `FailureDetector` over a standalone `MembershipTable`
 * (ALIVE → SUSPECT → DEAD; SUSPECT removes nothing, so a short blip does not
 * flap the roster). On DEAD the peer's `presence:*` entries are deleted
 * locally — at the entry's own version and author, so if the peer was only
 * partitioned its next write wins again — and PRESENCE_OWNER_FAILED_EVENT is
 * emitted. Each survivor does this independently; nothing is republished.
 *
 * A peer seen for the first time, or back from DEAD, may be missing entries
 * (a booting pod hears only changes; a survivor dropped a partitioned peer's
 * entries). Both sides then re-announce their own entries: this pod asks
 * everyone on PRESENCE_RESYNC_TOPIC, and every pod that hears it re-writes
 * the entries it owns (a registry update, so the version moves past any
 * tombstone).
 */
export function watchPeerFailures(input: {
    registry: any;
    pubsub: any;
    nodeId: string;
    logger?: any;
    timing?: Partial<PeerFailureTiming>;
}): { stop(): Promise<void>; detector: FailureDetector } {
    const { registry, pubsub, nodeId } = input;
    const logger = input.logger ?? null;
    const timing = { ...DEFAULT_PEER_FAILURE_TIMING, ...(input.timing ?? {}) };
    const membership = new MembershipTable(nodeId);
    membership.addLocalNode({ id: nodeId, status: 'ALIVE', lastSeen: Date.now(), version: 1 } as any);
    // Heartbeats travel over Redis pub/sub, not the dc transport.
    const noTransport = { onMessage() {}, removeMessageListener() {}, send: async () => {} };
    const detector = new FailureDetector(nodeId, { id: nodeId, address: '', port: 0 }, noTransport as any, membership, {
        heartbeatInterval: Math.max(100, Math.floor(timing.heartbeatMs / 2)),
        failureTimeout: timing.suspectAfterMs,
        deadTimeout: timing.deadAfterMs,
        enableActiveProbing: false,
        enableLogging: false,
    });

    let touchTimer: NodeJS.Timeout | null = null;
    const touchOwnEntries = () => {
        if (touchTimer) return;
        touchTimer = setTimeout(() => {
            touchTimer = null;
            const own = (registry.getEntitiesByNode?.(nodeId) ?? []).filter((r: any) => String(r?.entityId ?? '').startsWith('presence:'));
            for (const record of own) {
                Promise.resolve(registry.updateEntity(record.entityId, record.metadata ?? {})).catch(() => { /* released meanwhile */ });
            }
            if (own.length > 0) logger?.info?.('presence: re-announced own entries for a peer', { count: own.length });
        }, 150);
        touchTimer.unref?.();
    };
    const requestResync = () => {
        touchOwnEntries();
        Promise.resolve(pubsub.publish(PRESENCE_RESYNC_TOPIC, { nodeId })).catch(() => { /* next heartbeat retries nothing; entries move on the next write */ });
    };

    // Entries dropped for each DEAD peer. Only these are announced again when
    // they come back, and only once each, so a viewer never gets an `online`
    // for an entry this pod never took away (no flapping on ordinary writes).
    const droppedByPeer = new Map<string, Set<string>>();
    const restoreExpiry = new Map<string, NodeJS.Timeout>();
    const forgetDropped = (peer: string) => {
        droppedByPeer.delete(peer);
        const timer = restoreExpiry.get(peer);
        if (timer) clearTimeout(timer);
        restoreExpiry.delete(peer);
    };
    const expireDropped = (peer: string, ms: number) => {
        const previous = restoreExpiry.get(peer);
        if (previous) clearTimeout(previous);
        const timer = setTimeout(() => forgetDropped(peer), ms);
        timer.unref?.();
        restoreExpiry.set(peer, timer);
    };
    const onRecreated = (record: any) => {
        const entityId = String(record?.entityId ?? '');
        const peer = String(record?.ownerNodeId ?? '');
        const dropped = droppedByPeer.get(peer);
        if (!dropped || !dropped.delete(entityId)) return;
        if (dropped.size === 0) forgetDropped(peer);
        registry.emit?.(PRESENCE_OWNER_RESTORED_EVENT, { nodeId: peer, records: [record] });
    };
    registry.on?.('entity:created', onRecreated);

    const onFailed = (peer: string) => {
        const records = (registry.getEntitiesByNode?.(peer) ?? []).filter((r: any) => String(r?.entityId ?? '').startsWith('presence:'));
        forgetDropped(peer);
        if (records.length > 0) {
            droppedByPeer.set(peer, new Set(records.map((r: any) => String(r.entityId))));
            expireDropped(peer, DEAD_PEER_MEMORY_MS);
        }
        const dropped: any[] = [];
        for (const record of records) {
            // Same version + author as the entry: the delete applies here, and
            // any later write from the peer (higher version) wins over it.
            void registry.applyRemoteUpdate({
                entityId: record.entityId,
                ownerNodeId: peer,
                version: record.version,
                timestamp: Date.now(),
                operation: 'DELETE',
            });
            dropped.push(record);
        }
        logger?.warn?.('presence: peer declared dead; dropped its entries', { peer, dropped: dropped.length });
        if (dropped.length > 0) registry.emit?.(PRESENCE_OWNER_FAILED_EVENT, { nodeId: peer, records: dropped });
    };
    detector.on('node-failed', onFailed);
    detector.on('node-suspected', (peer: string) => logger?.info?.('presence: peer suspected (entries kept)', { peer }));
    detector.on('node-recovered', (peer: string) => {
        logger?.info?.('presence: peer recovered; re-announcing entries', { peer });
        // The peer re-writes what it still owns right after this; anything it
        // no longer has (a socket that closed during the split) never returns,
        // so the remembered set is forgotten after a bounded window.
        if (droppedByPeer.has(peer)) expireDropped(peer, RESTORE_WINDOW_MS);
        requestResync();
    });

    // Admit a peer on its first heartbeat, then let the detector track it.
    const activity = {
        recordNodeActivity(peer: string) {
            if (!peer || peer === nodeId) return;
            if (!membership.getMember(peer)) {
                membership.addMember({ id: peer, status: 'ALIVE', lastSeen: Date.now(), version: 1 } as any);
                requestResync();
            }
            detector.recordNodeActivity(peer);
        },
    };
    const heartbeat = new PubSubHeartbeatSource(pubsub, activity as any, nodeId, {
        topic: PRESENCE_HEARTBEAT_TOPIC,
        heartbeatIntervalMs: timing.heartbeatMs,
    });
    const resyncSub = pubsub.subscribe(PRESENCE_RESYNC_TOPIC, (_topic: string, _payload: unknown, meta: any) => {
        if (meta?.publisherNodeId === nodeId) return;
        touchOwnEntries();
    });
    void detector.start();
    void heartbeat.start();

    return {
        detector,
        async stop() {
            if (touchTimer) clearTimeout(touchTimer);
            for (const peer of [...droppedByPeer.keys()]) forgetDropped(peer);
            registry.off?.('entity:created', onRecreated);
            try { pubsub.unsubscribe(resyncSub); } catch { /* gone */ }
            try { await heartbeat.stop(); } catch { /* best effort */ }
            try { await detector.stop(); } catch { /* best effort */ }
        },
    };
}
const FORWARDED_EVENTS = ['entity:created', 'entity:updated', 'entity:deleted', 'entity:transferred'] as const;

/** The registry as the adapter sees it: only this node's own writes are announced. */
export function localWritesOnly(registry: any, nodeId: string): any {
    const view = new EventEmitter();
    const listeners: Array<[string, (record: any) => void]> = [];
    for (const event of FORWARDED_EVENTS) {
        const forward = (record: any) => {
            if (record && record.ownerNodeId === nodeId) view.emit(event, record);
        };
        registry.on(event, forward);
        listeners.push([event, forward]);
    }
    return Object.assign(view, {
        applyRemoteUpdate: (update: any) => registry.applyRemoteUpdate(update),
        detach: () => { for (const [event, fn] of listeners) registry.off(event, fn); },
    });
}

export interface PresenceRegistrySync {
    stop(): Promise<void>;
}

/**
 * Start replicating `registry` over Redis. Returns null (and the pod keeps
 * its local-only registry) when there is no Redis URL, the feature is off
 * (`WSG_PRESENCE_REGISTRY_SYNC=false`), or Redis cannot be reached at boot.
 */
export async function startPresenceRegistrySync(input: {
    registry: any;
    nodeId: string;
    logger?: any;
    redisUrl?: string | null;
    createClient?: () => any;
    env?: NodeJS.ProcessEnv;
    peerTiming?: Partial<PeerFailureTiming>;
}): Promise<PresenceRegistrySync | null> {
    const env = input.env ?? process.env;
    const logger = input.logger ?? null;
    const flag = String(env.WSG_PRESENCE_REGISTRY_SYNC ?? '').toLowerCase();
    if (!input.registry || flag === 'false') return null;
    // Unit tests boot the cluster without a Redis; they opt in with a fake client.
    if (!input.createClient && flag !== 'true' && (env.NODE_ENV === 'test' || env.JEST_WORKER_ID)) return null;
    const url = input.redisUrl ?? env.REDIS_URL ?? (env.REDIS_ENDPOINT ? `redis://${env.REDIS_ENDPOINT}:${env.REDIS_PORT || 6379}` : null);
    if (!url && !input.createClient) return null;

    const pubsub = new RedisPubSubManager({
        localNodeId: input.nodeId,
        ...(url ? { url } : {}),
        ...(input.createClient ? { createClient: input.createClient } : {}),
        channelPrefix: 'wsg:dcore:',
    } as any);
    const view = localWritesOnly(input.registry, input.nodeId);
    const adapter = new EntityRegistrySyncAdapter(view, pubsub as any, input.nodeId, { topic: PRESENCE_REGISTRY_SYNC_TOPIC });
    try {
        // Boot never waits on Redis for long: without it the pod still serves,
        // just with pod-local snapshots.
        await Promise.race([
            pubsub.start(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('redis pub/sub start timed out')), 5_000).unref?.()),
        ]);
        await adapter.start();
    } catch (err: any) {
        view.detach();
        try { await pubsub.stop(); } catch { /* best effort */ }
        logger?.warn?.('presence registry sync unavailable; snapshots stay pod-local', { error: err?.message });
        return null;
    }
    adapter.on('sync:error', (event: any) => logger?.warn?.('presence registry sync error', { phase: event?.phase, error: event?.error?.message }));
    const peers = watchPeerFailures({ registry: input.registry, pubsub, nodeId: input.nodeId, logger, timing: { ...peerFailureTimingFromEnv(env), ...(input.peerTiming ?? {}) } });
    logger?.info?.('Presence registry replicated over Redis', { nodeId: input.nodeId, topic: PRESENCE_REGISTRY_SYNC_TOPIC });
    return {
        async stop() {
            await peers.stop();
            view.detach();
            try { await adapter.stop(); } catch { /* best effort */ }
            try { await pubsub.stop(); } catch { /* best effort */ }
        },
    };
}
