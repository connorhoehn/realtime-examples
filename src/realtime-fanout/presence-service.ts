// realtime-fanout/presence-service.ts
//
// Gateway-side adapter for the in-tree PresenceService
// (src/realtime-fanout/presence/PresenceService.ts).
//
// Composition strategy
// --------------------
// The library owns the core in-process presence surface (in-memory maps,
// handleAction dispatch, broadcast, stale-client sweep, disconnect-delay
// timers, getStats, shutdown, onClientConnect / onClientDisconnect).
// This subclass adds the gateway-specific glue that was deliberately LEFT
// OUT of the lift:
//
//   1. EntityRegistry shadow-write path (always active).  All writes/
//      heartbeats/offline-flips trigger a TTL-bounded write; disconnects
//      schedule a release.  Read paths consult the registry first and
//      fall back to the in-memory maps on miss or error.
//   2. Ownership-cleanup-coordinator integration (_flushRoomPresence +
//      registerOwnershipHandlers).  Lets the room-ownership service flush
//      this node's local presence when room ownership is lost.
//   3. Rich error envelope (`sendError`) that delegates to gateway's
//      ErrorCodes + metricsCollector — replaces the library's plain
//      `{ type: 'error', message }` frame.
//   4. nodeId sourced from gateway's NodeManager (not from messageRouter).
//   5. Public `isDistributed` field on getStats() output preserved.
//   6. Mutable STALE_THRESHOLD / CLEANUP_INTERVAL / presenceTimeout
//      properties preserved so existing tests can tune timing.
//
// The library does NOT depend on the registry, the coordinator, the
// authz-interceptor, the metricsCollector, or the gateway's
// ErrorCodes/constants.  All of those concerns live in this wrapper.
//
// What stayed in-tree (this file)
// -------------------------------
//  - _shadowWritePresence / _shadowReleasePresence / _readClient* /
//    _readChannel* helpers (registry adapter, never-throws envelope)
//  - _flushRoomPresence + registerOwnershipHandlers
//  - sendError using gateway's ErrorCodes + metricsCollector
//  - validateMetadata (re-applied here so the gateway's
//    MAX_METADATA_KEYS/SIZE constants govern; library has its own
//    env-driven defaults)

// Library import from `@connorhoehn/realtime-modules/presence` subpath.
// Uses `require` so TypeScript's CommonJS module resolution in tests
// (which uses `moduleResolution: node` and doesn't read package `exports`)
// still finds the dist file at runtime.  Type assertion to `any` is fine
// here: the library's surface is preserved by this wrapper.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PresenceService: LibraryPresenceService } = require('@connorhoehn/realtime-modules/presence') as any;
import { enforceChannelPermission } from './authz-interceptor';
import { checkChannelPermission } from '../middleware/authz-middleware';
import { documentOfPresenceChannel, getDocumentPresenceAccess } from './doc-presence-access';
import { getWorkNodePresenceAccess, workNodeRuleOf } from './work-node-presence-access';
import { PRESENCE_OWNER_FAILED_EVENT, PRESENCE_OWNER_RESTORED_EVENT } from '../cluster/presence-registry-sync';
import { ErrorCodes, createErrorResponse } from '../utils/error-codes';
import {
    recordPresenceShadow,
    recordPresenceAction,
    recordCleanupSkipped,
} from '../observability/metrics';
import { SubscriptionTracker } from 'distributed-core';
// Wave 8 Phase 6: tracing for the presence RPC boundary.
import { withSpan } from 'distributed-core';
import {
    MAX_METADATA_KEYS,
    MAX_METADATA_SIZE,
    PRESENCE_HEARTBEAT_INTERVAL_MS,
    PRESENCE_TIMEOUT_MS,
    PRESENCE_STALE_THRESHOLD_MS,
    PRESENCE_CLEANUP_INTERVAL_MS,
    PRESENCE_DISCONNECT_DELAY_MS,
} from '../config/constants';

function validateMetadata(metadata: any, logger: any): any {
    if (!metadata || typeof metadata !== 'object') return {};

    const keys = Object.keys(metadata);
    if (keys.length > MAX_METADATA_KEYS) {
        logger.warn(`Metadata exceeds key limit: ${keys.length}/${MAX_METADATA_KEYS}`);
        const truncated: any = {};
        for (let i = 0; i < MAX_METADATA_KEYS; i++) {
            // Loop bound is min(MAX_METADATA_KEYS, keys.length) via the outer
            // `keys.length > MAX_METADATA_KEYS` guard, so keys[i] is defined.
            const k = keys[i]!;
            truncated[k] = metadata[k];
        }
        metadata = truncated;
    }

    const serialized = JSON.stringify(metadata);
    if (serialized.length > MAX_METADATA_SIZE) {
        logger.warn(`Metadata exceeds size limit: ${serialized.length}/${MAX_METADATA_SIZE}`);
        return { _truncated: true, displayName: metadata.displayName || 'unknown' };
    }

    return metadata;
}

/**
 * Wrap the gateway's messageRouter so the library sees a `nodeId`
 * property sourced from the NodeManager.  The library reads
 * `messageRouter.nodeId` once per `handleSetPresence` invocation to
 * stamp PresenceEntry.nodeId — gateway's original presence-service
 * read this from a separate `nodeManager` constructor argument.
 *
 * We pass the original router through verbatim and only intercept
 * the `nodeId` property; everything else flows directly to the
 * underlying router so the rest of the library is unchanged.
 */
function wrapRouterForLibrary(messageRouter: any, nodeManager: any): any {
    if (!messageRouter) return messageRouter;
    // Proxy-style wrapper: forward every property/method to the underlying
    // router but synthesise nodeId from nodeManager.  We use a real Proxy
    // so future router methods don't need to be enumerated here.
    return new Proxy(messageRouter, {
        get(target, prop, receiver) {
            if (prop === 'nodeId') {
                if (nodeManager && nodeManager.nodeId !== undefined) {
                    return nodeManager.nodeId;
                }
                return Reflect.get(target, prop, receiver);
            }
            const value = Reflect.get(target, prop, receiver);
            // Bind methods so `this` inside them still refers to the
            // original router (not the proxy).
            if (typeof value === 'function') {
                return value.bind(target);
            }
            return value;
        },
    });
}

class PresenceService extends LibraryPresenceService {
    // Gateway-specific surface preserved from the in-tree implementation.
    messageRouter: any;
    nodeManager: any;
    logger: any;
    metricsCollector: any;
    presenceRegistry: any;
    isDistributed: boolean;
    authoritativeReads: boolean;
    _ownershipHandlersRegistered: boolean;
    // PR-W2.4 — sync leadership check for stale-client / stale-presence
    // sweepers.  When wired and returns false, the tick is skipped + the
    // `cleanup_skipped_total{sweeper="presence_stale_clients"}` counter
    // is bumped.  When null (no ownership wiring), every node sweeps —
    // matching N=1 / pre-PR-W2.4 behaviour.
    _sweeperIsLeader: (() => boolean) | null;

    // Mutable timing tunables (tests set these directly).  Kept in sync
    // with the library-internal staleThresholdMs/cleanupIntervalMs/
    // presenceTimeoutMs values at construction time; tests may overwrite.
    STALE_THRESHOLD: number;
    CLEANUP_INTERVAL: number;
    presenceTimeout: number;
    heartbeatInterval: number;

    // Type-narrowed view of the library-owned clientChannels reverse index
    // after we swap in a SubscriptionTracker (which IS-A Map<string,
    // Set<string>>).  Library writes via .set/.get/.delete still work
    // verbatim; gateway code can additionally call removeSubscription /
    // removeClient / clientsSubscribedTo helpers.
    clientChannels!: SubscriptionTracker;

    /**
     * @param messageRouter — gateway's MessageRouter.  Required.
     * @param nodeManager — supplies nodeId for the PresenceEntry stamp.
     * @param logger — pino-compatible logger.
     * @param metricsCollector — optional metrics sink used by sendError.
     * @param opts.presenceRegistry — optional EntityRegistry shadow-write.
     */
    constructor(
        messageRouter: any,
        nodeManager: any,
        logger: any,
        metricsCollector: any = null,
        opts: any = {},
    ) {
        super(
            wrapRouterForLibrary(messageRouter, nodeManager),
            logger,
            {
                heartbeatIntervalMs: PRESENCE_HEARTBEAT_INTERVAL_MS,
                presenceTimeoutMs: PRESENCE_TIMEOUT_MS,
                staleThresholdMs: PRESENCE_STALE_THRESHOLD_MS,
                cleanupIntervalMs: PRESENCE_CLEANUP_INTERVAL_MS,
                disconnectDelayMs: PRESENCE_DISCONNECT_DELAY_MS,
                maxMetadataKeys: MAX_METADATA_KEYS,
                maxMetadataSize: MAX_METADATA_SIZE,
                // The library calls `authorizeChannel(clientId, channel)`
                // before honouring a subscribe.  Delegate to gateway's
                // shared interceptor so the existing audit point covers
                // presence subscribe.  Pass `this` (the wrapper) so
                // enforceChannelPermission reads messageRouter / logger /
                // metricsCollector / sendError off the gateway-side
                // surface and emits the rich AUTHZ_CHANNEL_DENIED frame.
                authorizeChannel: (clientId: string, channel: string) =>
                    enforceChannelPermission(this, clientId, channel),
            },
        );

        // Preserve gateway-facing properties (some tests / authz-interceptor
        // read these directly).
        this.messageRouter = messageRouter;
        this.nodeManager = nodeManager;
        this.logger = logger;
        this.metricsCollector = metricsCollector;

        // Registry shadow-write — always active when a registry is provided.
        // Phase 59-lite Wave 9 (`912f6b9`) removed the
        // `WSG_PRESENCE_REGISTRY_ENABLED` env-var gate from both
        // `cluster-bootstrap.ts` paths; PR-W2.3 (2026-05-28) confirmed the
        // wrapper-side default matches — writes ALWAYS dual-write when a
        // registry is wired.  There is no bootstrap-time kill-switch
        // env var; the only path to `presenceRegistry === null` here is a
        // failed `registry.start()` during bootstrap (the catch in
        // `cluster-bootstrap.ts` swallows the error and passes null through).
        this.presenceRegistry = null;
        this.setPresenceRegistry(opts.presenceRegistry || null);

        // Authoritative-read flag: when true, reads consult the registry first
        // and fall back to in-memory maps on miss/error.  When false, reads use
        // the in-memory maps only (writes always dual-write regardless).
        //
        // PR-W2.3 (2026-05-28, audit #9 sev-4): default flipped ON.  In a
        // multi-node deploy each node's local map is a partial view, so
        // serving reads from it produces split-brain rosters.  At N=1 the
        // registry is just a CRDT-shaped mirror of the local map, so the
        // flip is observable-equivalent (covered by the parity test in
        // `test/services/presence-authoritative-read.test.js`).
        //
        // Kill-switch: set `WSG_PRESENCE_REGISTRY_AUTHORITATIVE=false`
        // explicitly to roll back to in-memory-only reads.
        this.authoritativeReads = opts.authoritativeReads !== undefined
            ? !!opts.authoritativeReads
            : process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE !== 'false';

        // isDistributed flag — preserved in getStats() output.  Always
        // true today because gateway always wires a messageRouter; the
        // local-only mode was retired.
        this.isDistributed = !!messageRouter;

        // Ownership-cleanup-coordinator state.
        this._ownershipHandlersRegistered = false;

        // PR-W2.4 — sweeper leader gate.  Wired post-construction by
        // server.ts via `setSweeperLeader()` once the room-ownership
        // service is available.  Defaults to null = run every tick,
        // preserving the pre-PR / N=1 behaviour for code paths and
        // tests that don't wire it.
        this._sweeperIsLeader = opts.sweeperIsLeader || null;

        // Mutable timing tunables.  Tests overwrite these to force
        // immediate eviction or extend windows.  Library's private
        // copies remain — we read these gateway-side values in our own
        // cleanupStaleClients override below.
        this.STALE_THRESHOLD = PRESENCE_STALE_THRESHOLD_MS;
        this.CLEANUP_INTERVAL = PRESENCE_CLEANUP_INTERVAL_MS;
        this.presenceTimeout = PRESENCE_TIMEOUT_MS;
        this.heartbeatInterval = PRESENCE_HEARTBEAT_INTERVAL_MS;

        // Swap the library's plain `Map<string, Set<string>>` clientChannels
        // reverse index for a SubscriptionTracker.  Behaviour is identical
        // (SubscriptionTracker extends Map so all of the library's raw
        // .set/.get/.delete/.clear calls still work) but the gateway can
        // now call addSubscription / removeSubscription / removeClient
        // helpers instead of open-coding the empty-Set cleanup pattern.
        // The library is freshly constructed at this point so the swap
        // happens before any writes.
        this.clientChannels = new SubscriptionTracker();
    }

    // ─── Shadow-write helpers (never-throws envelope) ───────────────────────

    async _shadowWritePresence(clientId: string, presenceData: any): Promise<void> {
        if (!this.presenceRegistry) return;

        const entityId = `presence:${clientId}`;
        const data = {
            roomId: Array.isArray(presenceData.channels) && presenceData.channels.length > 0
                ? presenceData.channels[0]
                : null,
            userId: (presenceData.metadata && presenceData.metadata.userId) || presenceData.userId || null,
            metadata: presenceData.metadata || {},
            lastHeartbeat: presenceData.lastHeartbeat || Date.now(),
            presence: { ...presenceData },
        };

        try {
            await this.presenceRegistry.proposeEntity(entityId, data, { ttlMs: PRESENCE_TIMEOUT_MS });
            recordPresenceShadow('write', 'ok');
        } catch (err: any) {
            const isAlreadyExists = err && (err.name === 'EntityAlreadyExistsError'
                || (err.code && err.code === 'ENTITY_ALREADY_EXISTS')
                || (err.message && /already exists/i.test(err.message)));
            if (isAlreadyExists && typeof this.presenceRegistry.updateEntity === 'function') {
                try {
                    await this.presenceRegistry.updateEntity(entityId, data, { ttlMs: PRESENCE_TIMEOUT_MS });
                    recordPresenceShadow('write', 'ok');
                    return;
                } catch (updateErr: any) {
                    recordPresenceShadow('write', 'fail');
                    this.logger.warn(`presence-service: shadow-write updateEntity failed for ${entityId}`, {
                        error: updateErr && updateErr.message,
                    });
                    return;
                }
            }
            recordPresenceShadow('write', 'fail');
            this.logger.warn(`presence-service: shadow-write proposeEntity failed for ${entityId}`, { err });
        }
    }

    _readClientPresenceFromRegistry(targetClientId: string): any {
        if (!this.presenceRegistry || typeof this.presenceRegistry.getEntity !== 'function') {
            return null;
        }
        try {
            const record = this.presenceRegistry.getEntity(`presence:${targetClientId}`);
            if (!record) return null;
            const meta = record.metadata || {};
            if (meta.presence && typeof meta.presence === 'object') {
                return meta.presence;
            }
            return {
                clientId: targetClientId,
                metadata: meta.metadata || {},
                channels: meta.roomId ? [meta.roomId] : [],
                lastHeartbeat: meta.lastHeartbeat || record.lastUpdated,
            };
        } catch (err: any) {
            this.logger.warn(
                `presence-service: registry-read failed for presence:${targetClientId}`,
                { err },
            );
            return null;
        }
    }

    /**
     * GHOST-ROSTER FIX (audit 2026-08-25): drop registry rows whose last
     * heartbeat is older than the stale threshold.
     *
     * Shadow-writes carry `ttlMs: PRESENCE_TIMEOUT_MS`, but TTL expiry is
     * best-effort and lazy in every backing store we run on (DynamoDB deletes
     * "within 48 hours"; the local substrate does not sweep at all). So the
     * registry accumulates rows for sessions that ended long ago, and because
     * this read is unioned into BOTH the subscribe snapshot and
     * GET /api/presence/channel/:c, a dead session gets served back to every
     * client that joins — forever. That is how one identity stayed "Online"
     * for a 45-minute audit with no session open.
     *
     * The in-memory sweep already uses this exact threshold
     * (cleanupStaleClients), so filtering here makes the registry read agree
     * with it instead of contradicting it.
     */
    _isRegistryEntryFresh(lastHeartbeat: unknown, now: number): boolean {
        const hb = typeof lastHeartbeat === 'number'
            ? lastHeartbeat
            : Date.parse(String(lastHeartbeat ?? ''));
        // No usable timestamp — keep it; the in-memory sweep is the backstop.
        if (!Number.isFinite(hb)) return true;
        return now - hb <= this.STALE_THRESHOLD;
    }

    _readChannelPresenceFromRegistry(channel: string): any[] | null {
        if (!this.presenceRegistry || typeof this.presenceRegistry.getEntitiesByPrefix !== 'function') {
            return null;
        }
        try {
            const records = this.presenceRegistry.getEntitiesByPrefix('presence:') || [];
            const now = Date.now();
            const out: any[] = [];
            let dropped = 0;
            for (const record of records) {
                const meta = record.metadata || {};
                const presence = (meta.presence && typeof meta.presence === 'object')
                    ? meta.presence
                    : null;
                if (presence) {
                    if (Array.isArray(presence.channels) && presence.channels.includes(channel)) {
                        const hb = presence.lastHeartbeat ?? meta.lastHeartbeat ?? record.lastUpdated;
                        if (!this._isRegistryEntryFresh(hb, now)) { dropped++; continue; }
                        out.push(presence);
                    }
                } else if (meta.roomId === channel) {
                    const hb = meta.lastHeartbeat || record.lastUpdated;
                    if (!this._isRegistryEntryFresh(hb, now)) { dropped++; continue; }
                    out.push({
                        clientId: (record.entityId || '').replace(/^presence:/, ''),
                        metadata: meta.metadata || {},
                        channels: [channel],
                        lastHeartbeat: hb,
                    });
                }
            }
            if (dropped > 0) {
                this.logger.debug(
                    `presence-service: dropped ${dropped} stale registry entries for ${channel}`,
                );
            }
            return out;
        } catch (err: any) {
            this.logger.warn(
                `presence-service: registry-read-channel failed for ${channel}`,
                { err },
            );
            return null;
        }
    }

    async _shadowReleasePresence(clientId: string): Promise<void> {
        if (!this.presenceRegistry) return;
        const entityId = `presence:${clientId}`;
        try {
            await this.presenceRegistry.releaseEntity(entityId);
            recordPresenceShadow('release', 'ok');
        } catch (err: any) {
            const isNotFound = err && (err.name === 'EntityNotFoundError'
                || (err.code && err.code === 'ENTITY_NOT_FOUND')
                || (err.message && /not found/i.test(err.message)));
            if (isNotFound) {
                recordPresenceShadow('release', 'ok');
                return;
            }
            recordPresenceShadow('release', 'fail');
            this.logger.warn(`presence-service: shadow-release failed for ${entityId}`, { err });
        }
    }

    // ─── Action handlers — override to add gateway concerns ─────────────────

    /**
     * NFR #7: a document's presence roster (`doc:<id>`) is for readers of the
     * document (platform-api `document:read`, cached). True when refused — the
     * client has been sent `AUTHZ_CHANNEL_DENIED` naming the channel.
     */
    async _refuseUnreadableDocument(clientId: string, channel: string): Promise<boolean> {
        if (workNodeRuleOf(channel) !== undefined) return this._refuseUnseenWorkNode(clientId, channel);
        const access = getDocumentPresenceAccess();
        const documentId = access ? documentOfPresenceChannel(channel) : null;
        if (!access || !documentId || !channel.startsWith('doc:')) return false;
        let ctx: any = null;
        try { ctx = this.messageRouter?.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
        if (await access.authorize(ctx, documentId)) return false;
        if (this.metricsCollector) this.metricsCollector.recordMetric?.('AuthorizationDenials', 1);
        this.logger.warn('Authorization denied - document presence channel', { userId: ctx?.userId, channel, reason: 'document_read' });
        const errorResponse = createErrorResponse(ErrorCodes.AUTHZ_CHANNEL_DENIED, 'No permission for this document', { service: 'presence', clientId });
        this.messageRouter?.sendToClient?.(clientId, { type: 'error', service: 'presence', ...errorResponse, channel });
        return true;
    }

    /**
     * NFR #153 (presence half): a work-graph node's roster (`wgnode:<node>:…`,
     * and the agent-loop lab's `loop:<runId>`) is for people who may see the
     * node — decided by the rule the channel names (work-node-presence-access).
     * True when refused; the client got `AUTHZ_CHANNEL_DENIED` naming the
     * channel. Without the access wired the channel is refused, never open.
     */
    async _refuseUnseenWorkNode(clientId: string, channel: string): Promise<boolean> {
        let ctx: any = null;
        try { ctx = this.messageRouter?.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
        const access = getWorkNodePresenceAccess();
        if (access && await access.authorize(ctx, channel, clientId)) return false;
        if (this.metricsCollector) this.metricsCollector.recordMetric?.('AuthorizationDenials', 1);
        this.logger.warn('Authorization denied - work node presence channel', { userId: ctx?.userId, channel, reason: 'work_node' });
        const errorResponse = createErrorResponse(ErrorCodes.AUTHZ_CHANNEL_DENIED, 'No permission for this node', { service: 'presence', clientId });
        this.messageRouter?.sendToClient?.(clientId, { type: 'error', service: 'presence', ...errorResponse, channel });
        return true;
    }

    async handleSetPresence(
        clientId: string,
        payload: { status: string; metadata?: any; channels?: string[] },
    ): Promise<void> {
        // Wave 8 Phase 6: RPC-boundary tracing.  The roomId attribute uses
        // the first channel in the payload (presence entries are pinned to
        // a single roomId in the registry shadow-write) and falls back to
        // empty string when no channel was provided.
        const channelsForSpan = (payload && payload.channels) || [];
        const roomIdForSpan = channelsForSpan.length > 0 ? channelsForSpan[0] : '';
        const preExisting: any = this.clientPresence.get(clientId);
        return withSpan(
            'presence.setPresence',
            {
                'rpc.method': 'setPresence',
                'channel.id': roomIdForSpan || '',
                'client.id': clientId || '',
            },
            async (span) => {
                recordPresenceAction('setPresence');
                // Re-do payload validation against the gateway's metadata constants so
                // the constants/test-mock-friendly path stays identical to the
                // pre-lift implementation.  validateMetadata in the library uses
                // its own (env-driven) defaults; gateway uses src/config/constants.
                const status = payload && payload.status;
                if (!status) {
                    this.sendError(clientId, 'Status is required');
                    span.setAttribute('presence.outcome', 'noop');
                    return;
                }
                const validStatuses = ['online', 'away', 'busy', 'offline'];
                if (!validStatuses.includes(status)) {
                    this.sendError(clientId, `Invalid status. Must be one of: ${validStatuses.join(', ')}`);
                    span.setAttribute('presence.outcome', 'noop');
                    return;
                }
                const metadata = validateMetadata(
                    (payload && payload.metadata) || {},
                    this.logger,
                );
                const requested = (payload && payload.channels) || [];
                // NFR #7: announcing yourself on a document you cannot read is
                // dropped (the other channels in the frame still apply).
                const channels: string[] = [];
                for (const channel of requested) {
                    if (typeof channel === 'string' && (channel.startsWith('doc:') || workNodeRuleOf(channel) !== undefined) && await this._refuseUnreadableDocument(clientId, channel)) continue;
                    // NFR #176: every other channel takes the rule presence.subscribe
                    // runs — before, a socket could announce itself into any room,
                    // chat or other org's roster.
                    if (typeof channel === 'string' && !enforceChannelPermission(this, clientId, channel)) continue;
                    channels.push(channel);
                }

                // Delegate the core state mutation + broadcast to the library by
                // calling super, then shadow-write the resulting in-memory entry.
                // PresenceEntry will be stamped with the wrapped router's nodeId
                // (which we proxied through nodeManager).
                await super.handleSetPresence(clientId, {
                    status: status as any,
                    metadata,
                    channels,
                });

                // After super.handleSetPresence completes, the in-memory entry exists.
                const presenceData = this.clientPresence.get(clientId);
                if (presenceData) {
                    await this._shadowWritePresence(clientId, presenceData);
                }

                // Derive outcome: inserted when there was no prior entry; updated
                // when there was; noop only if super.* refused to materialise an
                // entry at all (shouldn't happen post-validation but defended for).
                let outcome: 'inserted' | 'updated' | 'noop';
                if (!presenceData) {
                    outcome = 'noop';
                } else if (!preExisting) {
                    outcome = 'inserted';
                } else {
                    outcome = 'updated';
                }
                span.setAttribute('presence.outcome', outcome);

                // Lightweight divergence probe: when a registry is wired AND the
                // shadow-write just ran, read the entry back and compare status.
                // A mismatch signals the registry diverged from in-memory state
                // — useful operationally to spot dual-write skew.  Never throws;
                // missing registry / read-failure leaves the attribute as false.
                if (presenceData && this.presenceRegistry) {
                    try {
                        const fromRegistry: any = this._readClientPresenceFromRegistry(clientId);
                        if (fromRegistry
                            && typeof fromRegistry.status === 'string'
                            && fromRegistry.status !== presenceData.status) {
                            span.setAttribute('presence.entity.divergence', true);
                        }
                    } catch (_e) { /* divergence probe is best-effort */ }
                }
            },
            { tracerName: 'gateway' },
        );
    }

    async handleHeartbeat(clientId: string, data: any): Promise<void> {
        recordPresenceAction('heartbeat');
        await super.handleHeartbeat(clientId, data);
        const presenceData = this.clientPresence.get(clientId);
        if (presenceData) {
            await this._shadowWritePresence(clientId, presenceData);
        }
    }

    /**
     * Union channel presence from the registry (cross-pod source-of-truth)
     * with the in-memory channelPresence Map (this pod's authoritative view).
     * Dedupe by clientId, preferring the in-memory entry when both have it
     * (in-memory is more recently mutated for entries owned by this pod).
     *
     * Returns the merged array.  When the registry is unwired or returns
     * nothing, falls back cleanly to the in-memory array.  When in-memory
     * is empty, returns the registry data.
     *
     * This is the canonical read path for BOTH handleGetPresence(channel)
     * AND handleSubscribePresence's snapshot reply — both must see the
     * same union so a peer joining late doesn't miss a peer that's only
     * in one of the two stores (e.g. due to dual-write timing skew or
     * registry-disabled pod). On single-pod local-dev this collapses to
     * the in-memory result.
     */
    _mergedChannelPresence(channel: string): any[] {
        const inMemory: any[] = this.getChannelPresence(channel) || [];
        if (!this.presenceRegistry || !this.authoritativeReads) {
            return inMemory;
        }
        const fromRegistry = this._readChannelPresenceFromRegistry(channel);
        if (!Array.isArray(fromRegistry) || fromRegistry.length === 0) {
            return inMemory;
        }
        const byClient = new Map<string, any>();
        // Seed with registry entries first, then overlay in-memory entries
        // so in-memory wins on conflict (it's the canonical mutation path
        // for this pod's owned entries).
        for (const entry of fromRegistry) {
            if (entry && entry.clientId) byClient.set(entry.clientId, entry);
        }
        for (const entry of inMemory) {
            if (entry && entry.clientId) byClient.set(entry.clientId, entry);
        }
        return Array.from(byClient.values());
    }

    /**
     * Public alias for `_mergedChannelPresence`.  Exposed for HTTP callers
     * (e.g. GET /api/presence/channel/:channel) that need the same
     * registry+in-memory union the WS `presence:subscribed` reply ships,
     * without reaching into an underscore-prefixed helper.  Returns the
     * canonical PresenceEntry[] for the channel.
     */
    getMergedChannelPresence(channel: string): any[] {
        return this._mergedChannelPresence(channel);
    }

    /**
     * NFR #153: `get {targetClientId}` used to return the target's whole entry
     * (every channel it is on, and metadata such as `deckSlide`) to anyone.
     * Now the caller gets the entry only through a channel both of them are on
     * (the caller announced itself there or subscribed to its roster), that
     * passes the channel rule and — for `doc:<id>` — `document:read`; the reply
     * names that one channel. Your own entry is always yours. Anything else,
     * a missing target included, is `AUTHZ_CHANNEL_DENIED`.
     */
    async _answerTargetPresence(clientId: string, targetClientId: string, hint?: string): Promise<void> {
        let entry: any = null;
        if (this.presenceRegistry && this.authoritativeReads) entry = this._readClientPresenceFromRegistry(targetClientId);
        if (!entry) entry = this.clientPresence.get(targetClientId);
        const reply = (data: any, channel?: string) => this.messageRouter.sendToClient(clientId, {
            type: 'presence', action: 'presence', ...(channel ? { channel } : {}), data, timestamp: new Date().toISOString(),
        });
        if (entry && targetClientId === clientId) { reply(entry); return; }
        let clientData: any = null;
        try { clientData = this.messageRouter?.getClientData?.(clientId) ?? null; } catch { clientData = null; }
        const ctx = clientData?.userContext ?? null;
        const mine = new Set<string>(this.clientChannels?.get?.(clientId) ?? []);
        for (const c of (clientData?.channels ?? []) as string[]) {
            if (typeof c === 'string' && c.startsWith('presence:')) mine.add(c.slice('presence:'.length));
        }
        const theirs: string[] = Array.isArray(entry?.channels) ? entry.channels : [];
        for (const channel of theirs) {
            if (typeof channel !== 'string' || (hint && channel !== hint) || !mine.has(channel) || !ctx) continue;
            try { checkChannelPermission(ctx, channel, null, null); } catch { continue; }
            if (channel.startsWith('doc:')) {
                const access = getDocumentPresenceAccess();
                const documentId = documentOfPresenceChannel(channel);
                if (access && !(documentId && await access.authorize(ctx, documentId))) continue;
            }
            if (workNodeRuleOf(channel) !== undefined) {
                const access = getWorkNodePresenceAccess();
                if (!access || !(await access.authorize(ctx, channel, clientId))) continue;
            }
            reply({ ...entry, channels: [channel] }, channel);
            return;
        }
        if (this.metricsCollector) this.metricsCollector.recordMetric?.('AuthorizationDenials', 1);
        this.logger.warn('Authorization denied - presence of another client', { userId: ctx?.userId, targetClientId, reason: 'no_shared_channel' });
        const errorResponse = createErrorResponse(ErrorCodes.AUTHZ_CHANNEL_DENIED, 'No shared channel with this client', { service: 'presence', clientId });
        this.messageRouter?.sendToClient?.(clientId, { type: 'error', service: 'presence', ...errorResponse, targetClientId });
    }

    async handleGetPresence(
        clientId: string,
        { targetClientId, channel }: { targetClientId?: string; channel?: string },
    ): Promise<void> {
        recordPresenceAction('getPresence');
        // NFR #153: a client's entry is answered only through a channel the
        // caller shares with it and may read.
        if (targetClientId) return this._answerTargetPresence(clientId, targetClientId, channel);
        if (channel && !enforceChannelPermission(this, clientId, channel)) return;
        if (channel && await this._refuseUnreadableDocument(clientId, channel)) return;
        // Registry is the primary read source only when authoritativeReads is
        // enabled AND a registry is wired.  Flag-OFF (or no registry) delegates
        // entirely to the library's in-memory path.
        if (!this.presenceRegistry || !this.authoritativeReads) {
            return super.handleGetPresence(clientId, { targetClientId, channel });
        }
        try {
            let presenceData: any;
            if (targetClientId) {
                presenceData = this._readClientPresenceFromRegistry(targetClientId);
                if (!presenceData) {
                    presenceData = this.clientPresence.get(targetClientId);
                }
                if (!presenceData) {
                    this.sendError(clientId, 'Client not found');
                    return;
                }
            } else if (channel) {
                // BUG FIX (presence ghost-roster): union registry + in-memory
                // instead of picking one.  Picking-one caused a client present
                // in only one store to be hidden from peers reading the other.
                presenceData = this._mergedChannelPresence(channel);
            } else {
                this.sendError(clientId, 'Either targetClientId or channel is required');
                return;
            }
            this.messageRouter.sendToClient(clientId, {
                type: 'presence',
                action: 'presence',
                data: presenceData,
                timestamp: new Date().toISOString(),
            });
            this.logger.debug(`Sent presence data to client ${clientId}`);
        } catch (error) {
            this.logger.error(`Error getting presence for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to get presence data');
        }
    }

    /**
     * BUG FIX (presence ghost-roster — Carol-doesn't-see-Hank, 2026-05-23):
     *
     * The library's handleSubscribePresence reads channel presence from the
     * in-memory Map only — completely bypassing the registry shadow store
     * even when authoritativeReads is enabled.  In a multi-pod deployment
     * this hides any peer whose entry is registry-only; in single-pod local
     * dev it manifested whenever the in-memory Map drifted from what a
     * fresh subscriber expected (transient eviction, dual-write skew, etc.)
     * because the subscribe snapshot is the SOURCE of the roster on the
     * subscriber side — broadcasts only catch CHANGES after subscribe.
     *
     * Fix: override here and use _mergedChannelPresence (union of registry
     * + in-memory dedup-by-clientId).  Subscribe path was the only handler
     * that wasn't already overridden in this wrapper; bring it in line with
     * handleGetPresence's authoritative-read behaviour so both reply with
     * the same data.
     */
    async handleSubscribePresence(
        clientId: string,
        { channel }: { channel: string },
    ): Promise<void> {
        recordPresenceAction('subscribePresence');
        if (!channel) {
            this.sendError(clientId, 'Channel is required');
            return;
        }

        try {
            // Match the library's authz hook semantics: enforce permission
            // before subscribing.  enforceChannelPermission already sends
            // its own AUTHZ_CHANNEL_DENIED frame on rejection.
            if (!enforceChannelPermission(this, clientId, channel)) {
                return;
            }
            if (await this._refuseUnreadableDocument(clientId, channel)) {
                return;
            }

            await this.messageRouter.subscribeToChannel(clientId, `presence:${channel}`);

            // UNION read so subscribers see everyone — both registry and
            // in-memory entries, deduped by clientId.  Falls back to the
            // pure in-memory result when authoritativeReads is OFF or no
            // registry is wired (e.g. local-dev w/o redis), preserving the
            // existing behaviour for those paths.
            const channelPresence = this._mergedChannelPresence(channel);
            this.messageRouter.sendToClient(clientId, {
                type: 'presence',
                action: 'subscribed',
                channel,
                presence: channelPresence,
                timestamp: new Date().toISOString(),
            });

            this.logger.info(
                `Client ${clientId} subscribed to presence for channel: ${channel} (${channelPresence.length} users)`,
            );
        } catch (error) {
            this.logger.error(`Error subscribing to presence for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to subscribe to presence');
        }
    }

    async setClientOffline(clientId: string): Promise<void> {
        // Snapshot the pre-call status — the library mutates the same
        // PresenceEntry object in place, so a `before/after` reference
        // comparison would always show the post-mutation state.
        const before = this.clientPresence.get(clientId);
        const wasNonOffline = !!(before && before.status !== 'offline');

        await super.setClientOffline(clientId);

        const after = this.clientPresence.get(clientId);
        // Only shadow-write when the offline flip actually fired (i.e. the
        // client was present and not already offline pre-call).  Otherwise
        // the library is a no-op and so are we.
        if (wasNonOffline && after && after.status === 'offline') {
            await this._shadowWritePresence(clientId, after);
        }
    }

    /** The client resumed on another node: forget it here, tell nobody. */
    onClientMovedAway(clientId: string): void {
        (this as any).disconnectEviction.cancel(clientId);
        this.clientPresence.delete(clientId);
        this.removeClientFromAllChannels(clientId);
    }

    async onClientDisconnect(clientId: string): Promise<void> {
        recordPresenceAction('disconnect');
        // The library schedules its own disconnect-delay timer that clears
        // local state.  We want the SAME timing semantics, plus a
        // shadow-release at cleanup time.  Override here: replicate the
        // library's disconnect logic but inline the shadow-release in the
        // setTimeout callback.
        const presenceData = this.clientPresence.get(clientId);
        if (!presenceData) {
            this.logger.debug(`Client ${clientId} disconnected from presence service`);
            return;
        }

        // Trigger the offline broadcast + per-channel offline frame via
        // the library by invoking setClientOffline and the per-channel
        // fan-out manually.  (We replicate the library's loop because we
        // also need to schedule shadow-release on cleanup.)
        await this.setClientOffline(clientId);

        const channels = this.clientChannels.get(clientId);
        if (channels) {
            const offlineMsg = {
                type: 'presence',
                action: 'offline',
                clientId,
                timestamp: new Date().toISOString(),
            };
            for (const channel of channels) {
                await this.messageRouter.sendToChannel(
                    `presence:${channel}`,
                    offlineMsg,
                    clientId,
                );
            }
        }

        // NFR #52: the socket is gone, so its registry entry goes now — other
        // pods answer snapshots from the registry, and waiting for the
        // disconnect delay left a ghost there for ~5.8 s. The local map keeps
        // the library's delay; the release in the timer below is then a no-op.
        await this._shadowReleasePresence(clientId);

        // Cancel any prior in-flight eviction timer then reschedule with
        // gateway-specific shadow-release callback (R2 bug #2 + DC EvictionTimer).
        const self = this as any;
        self.disconnectEviction.cancel(clientId);
        self.disconnectEviction.schedule(clientId, () => {
            this.clientPresence.delete(clientId);
            this.removeClientFromAllChannels(clientId);
            // Fire-and-forget shadow-release.  Helper never throws. Skipped
            // when the client resumed on another node during the delay: the
            // entry is that node's now.
            void (async () => {
                if (await (this.messageRouter as any).isClientHeldElsewhere?.(clientId) === true) return;
                await this._shadowReleasePresence(clientId);
            })().catch(() => {});
        });

        this.logger.debug(`Client ${clientId} disconnected from presence service`);
    }

    // ─── Mutable timing — override stale-client sweep ───────────────────────
    //
    // The library uses its private `staleThresholdMs` field.  Gateway tests
    // mutate `svc.STALE_THRESHOLD` to force eviction; preserve that contract
    // by overriding cleanupStaleClients to use the gateway-side property.
    //
    // PR-W2.3 (2026-05-28, audit #9 sev-4): with authoritative-reads ON and
    // shadow-write ON, a clientId that's stale on THIS node may still have
    // a fresh heartbeat on PEER node B — reaping would either (a) lose the
    // entry from the local view (harmless; rehydrates from registry) or
    // (b) clobber the registry's `offline` flip from `setClientOffline`
    // below.  Mitigation here is a registry consult: if the registry shows
    // a fresher `lastHeartbeat` than the local stale threshold, skip the
    // reap on this node — Node B owns that client now.  This is the local
    // safety net; the general "only one node should sweep" semantics land
    // in PR-W2.4 (leader-elected sweepers via RoomOwnershipService).

    /**
     * Returns true when the registry shows a heartbeat for `clientId` that
     * is fresher than `cutoffMs` (a Date.now() value).  Conservative: any
     * error / missing registry / missing record / unparseable timestamp
     * returns false so the local sweep proceeds as before.
     */
    _registrySaysAlive(clientId: string, cutoffMs: number): boolean {
        if (!this.presenceRegistry) return false;
        try {
            const fromRegistry: any = this._readClientPresenceFromRegistry(clientId);
            if (!fromRegistry) return false;
            const hb = typeof fromRegistry.lastHeartbeat === 'number'
                ? fromRegistry.lastHeartbeat
                : Date.parse(fromRegistry.lastHeartbeat || '');
            if (!Number.isFinite(hb)) return false;
            return hb > cutoffMs;
        } catch (_e) {
            return false;
        }
    }

    cleanupStaleClients(): void {
        // Library's `isCleaningUp` is private (and TypeScript-erased so it
        // is actually visible at runtime).  Read it via cast to keep the
        // race-safety semantics identical.
        const self = this as any;
        if (self.isCleaningUp) return;

        // PR-W2.4 — leader gate.  When ownership is enabled and a peer
        // owns the `__leader:presence-sweep` sentinel, that peer is
        // responsible for this tick; we skip + bump the skip counter.
        // When the hook is unwired (default for tests + single-node
        // local-dev), every node sweeps as before.
        if (this._sweeperIsLeader && !this._sweeperIsLeader()) {
            try { recordCleanupSkipped('presence_stale_clients', 'not_leader'); }
            catch (_e) { /* metric hook must not crash the tick */ }
            return;
        }
        self.isCleaningUp = true;

        try {
            const now = Date.now();
            const cutoff = now - this.STALE_THRESHOLD;
            const entries: Array<[string, any]> = Array.from(this.clientPresence.entries() as Iterable<[string, any]>);
            let cleaned = 0;
            let preserved = 0;

            for (const [clientId] of entries) {
                const currentEntry = this.clientPresence.get(clientId);
                if (!currentEntry || now - currentEntry.lastHeartbeat > this.STALE_THRESHOLD) {
                    // Cross-node safety: registry may show this client is
                    // alive on another node.  Skip the reap if so.
                    if (this._registrySaysAlive(clientId, cutoff)) {
                        preserved++;
                        continue;
                    }
                    this.clientPresence.delete(clientId);
                    cleaned++;
                    this.removeClientFromAllChannels(clientId);
                }
            }

            if (cleaned > 0) {
                this.logger.info(`Presence cleanup: removed ${cleaned} stale clients`);
            }
            if (preserved > 0) {
                this.logger.debug(
                    `Presence cleanup: preserved ${preserved} stale-local entries (alive in registry)`,
                );
            }
        } finally {
            self.isCleaningUp = false;
        }
    }

    cleanupStalePresence(): void {
        // PR-W2.4 — leader gate.  Shares the same `presence_stale_clients`
        // sweeper identity as cleanupStaleClients() (both prune the same
        // shared state from different angles).
        if (this._sweeperIsLeader && !this._sweeperIsLeader()) {
            try { recordCleanupSkipped('presence_stale_clients', 'not_leader'); }
            catch (_e) { /* metric hook must not crash the tick */ }
            return;
        }
        const now = Date.now();
        const cutoff = now - this.presenceTimeout;
        const staleClients: string[] = [];
        let preserved = 0;

        for (const [clientId, presenceData] of this.clientPresence) {
            const lastSeen = new Date(presenceData.lastSeen).getTime();
            if (now - lastSeen > this.presenceTimeout) {
                // Cross-node safety: if the registry shows a fresher
                // heartbeat (i.e. another node has this client live),
                // don't flip it offline locally — that would shadow-
                // write `offline` over Node B's `online`.
                if (this._registrySaysAlive(clientId, cutoff)) {
                    preserved++;
                    continue;
                }
                staleClients.push(clientId);
            }
        }

        for (const clientId of staleClients) {
            this.setClientOffline(clientId);
        }

        if (staleClients.length > 0) {
            this.logger.debug(`Marked ${staleClients.length} clients as offline due to inactivity`);
        }
        if (preserved > 0) {
            this.logger.debug(
                `cleanupStalePresence: preserved ${preserved} stale-local entries (alive in registry)`,
            );
        }
    }

    // ─── sendError — gateway envelope ───────────────────────────────────────
    //
    // The library has its own minimal `{ type: 'error', message }` frame.
    // Override here to keep the gateway's richer ErrorCodes payload + the
    // metricsCollector.recordError() side-effect that downstream operator
    // dashboards consume.

    sendError(clientId: string, message: string, errorCode: any = ErrorCodes.SERVICE_INTERNAL_ERROR): void {
        const errorResponse = createErrorResponse(errorCode, message, {
            service: 'presence',
            clientId,
        });

        if (this.messageRouter && typeof this.messageRouter.sendToClient === 'function') {
            this.messageRouter.sendToClient(clientId, {
                type: 'error',
                service: 'presence',
                ...errorResponse,
            });
        }

        if (this.metricsCollector) {
            this.metricsCollector.recordError(errorCode);
        }
    }

    // ─── Ownership-cleanup-coordinator integration ──────────────────────────

    /**
     * Flush all local presence state for a room.  Removes per-room entries
     * from channelPresence, strips the room from each affected client's
     * clientChannels reverse index, and updates the client's stored
     * `channels` array.  Does NOT delete clientPresence entries themselves
     * — a client can be present in other rooms on this node and those
     * subscriptions remain valid.
     */
    async _flushRoomPresence(roomId: string): Promise<void> {
        if (!roomId) return;

        let cleared = 0;
        const channelMap = this.channelPresence.get(roomId);
        if (channelMap) {
            cleared = channelMap.size;
            for (const clientId of channelMap.keys()) {
                // SubscriptionTracker.removeSubscription handles the
                // empty-Set cleanup (deletes the clientId entry when no
                // channels remain).  Replaces the open-coded pattern.
                this.clientChannels.removeSubscription(clientId, roomId);
                const presenceData = this.clientPresence.get(clientId);
                if (presenceData && Array.isArray(presenceData.channels)) {
                    presenceData.channels = presenceData.channels.filter((c: string) => c !== roomId);
                }
            }
            this.channelPresence.delete(roomId);
        }

        this.logger.info(
            `presence-service flushed roomId ${roomId} (${cleared} entries cleared)`,
        );
    }

    /**
     * Register this service's ownership cleanup handler with the
     * coordinator.  Idempotent.  When the ownership flag is off the
     * coordinator's start() is a no-op so the handler is never invoked.
     */
    registerOwnershipHandlers(): void {
        if (this._ownershipHandlersRegistered) return;

        try {
            // eslint-disable-next-line global-require
            const { getOwnershipCleanupCoordinator } = require('../services/ownership-cleanup-coordinator');
            const coordinator = getOwnershipCleanupCoordinator();
            coordinator.registerCleanupHandler('presence', {
                onLost: async (roomId: string) => this._flushRoomPresence(roomId),
                onGained: async (_roomId: string) => {
                    // Presence rehydrates naturally from the next heartbeat / set.
                },
            });
            this._ownershipHandlersRegistered = true;
            this.logger.debug('presence-service: registered ownership cleanup handlers');
        } catch (err: any) {
            this.logger.warn('presence-service: failed to register ownership cleanup handlers', { err });
        }
    }

    // ─── Stats — preserve isDistributed field ───────────────────────────────

    getStats(): {
        connectedClients: number;
        activeChannels: number;
        statusBreakdown: Record<string, number>;
        isDistributed: boolean;
    } {
        const base = super.getStats();
        return {
            ...base,
            isDistributed: this.isDistributed,
        };
    }

    setPresenceRegistry(registry: any): void {
        if (this.presenceRegistry && this._onOwnerFailed && typeof this.presenceRegistry.off === 'function') {
            this.presenceRegistry.off(PRESENCE_OWNER_FAILED_EVENT, this._onOwnerFailed);
            if (this._onOwnerRestored) this.presenceRegistry.off(PRESENCE_OWNER_RESTORED_EVENT, this._onOwnerRestored);
        }
        this.presenceRegistry = registry;
        if (registry && typeof registry.on === 'function') {
            this._onOwnerFailed = (event: any) => this._announceOwnerFailed(event);
            this._onOwnerRestored = (event: any) => this._announceOwnerRestored(event);
            registry.on(PRESENCE_OWNER_FAILED_EVENT, this._onOwnerFailed);
            registry.on(PRESENCE_OWNER_RESTORED_EVENT, this._onOwnerRestored);
        }
    }

    _onOwnerRestored: ((event: any) => void) | null = null;

    /**
     * The counterpart of `_announceOwnerFailed`: a peer this pod declared dead
     * came back and re-wrote an entry this pod had dropped, so this pod's own
     * subscribers get the viewer back as an `update` (the frame the client
     * hooks already apply). Only entries this pod dropped are announced, each
     * once, and — like the offline — to local sockets only: every pod heard
     * the same restore through the registry.
     */
    _announceOwnerRestored(event: { nodeId?: string; records?: any[] }): void {
        const records = Array.isArray(event?.records) ? event.records : [];
        const router: any = this.messageRouter;
        if (!router || typeof router.broadcastToLocalChannel !== 'function') return;
        let frames = 0;
        for (const record of records) {
            const clientId = String(record?.entityId ?? '').replace(/^presence:/, '');
            const meta = record?.metadata ?? {};
            const entry = meta?.presence && typeof meta.presence === 'object' ? meta.presence : null;
            const channels: string[] = Array.isArray(entry?.channels)
                ? entry.channels
                : (typeof meta.roomId === 'string' ? [meta.roomId] : []);
            if (!clientId || !entry || entry.status === 'offline') continue;
            const presence = { ...entry, clientId, channels, status: entry.status ?? 'online' };
            const updateMsg = { type: 'presence', action: 'update', presence, timestamp: new Date().toISOString() };
            for (const channel of channels) {
                router.broadcastToLocalChannel(`presence:${channel}`, updateMsg);
                frames++;
            }
        }
        this.logger.info(`presence: owner ${event?.nodeId} is back; announced ${records.length} viewers again (${frames} channel frames)`);
    }

    _onOwnerFailed: ((event: any) => void) | null = null;

    /**
     * NFR #51: a peer pod died, so nobody will announce its sockets leaving.
     * Every surviving pod heard the same verdict from its own failure
     * detector, so each tells only ITS subscribers (a cluster send from each
     * would repeat the frame once per pod).
     */
    _announceOwnerFailed(event: { nodeId?: string; records?: any[] }): void {
        const records = Array.isArray(event?.records) ? event.records : [];
        const router: any = this.messageRouter;
        let frames = 0;
        for (const record of records) {
            const clientId = String(record?.entityId ?? '').replace(/^presence:/, '');
            const meta = record?.metadata ?? {};
            const channels: string[] = Array.isArray(meta?.presence?.channels)
                ? meta.presence.channels
                : (typeof meta.roomId === 'string' ? [meta.roomId] : []);
            if (!clientId) continue;
            const offlineMsg = { type: 'presence', action: 'offline', clientId, timestamp: new Date().toISOString() };
            for (const channel of channels) {
                if (router && typeof router.broadcastToLocalChannel === 'function') {
                    router.broadcastToLocalChannel(`presence:${channel}`, offlineMsg);
                    frames++;
                }
            }
        }
        this.logger.info(`presence: owner ${event?.nodeId} failed; announced ${records.length} viewers offline (${frames} channel frames)`);
    }

    setAuthoritativeReads(value: any): void {
        this.authoritativeReads = !!value;
    }
}

export = PresenceService;
