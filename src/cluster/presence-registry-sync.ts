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
import { EntityRegistrySyncAdapter, RedisPubSubManager } from 'distributed-core';

export const PRESENCE_REGISTRY_SYNC_TOPIC = 'wsg-presence-registry';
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
    logger?.info?.('Presence registry replicated over Redis', { nodeId: input.nodeId, topic: PRESENCE_REGISTRY_SYNC_TOPIC });
    return {
        async stop() {
            view.detach();
            try { await adapter.stop(); } catch { /* best effort */ }
            try { await pubsub.stop(); } catch { /* best effort */ }
        },
    };
}
