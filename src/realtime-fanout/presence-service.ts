// services/presence-service.ts
/**
 * Unified Presence Service - Handles user presence tracking
 * Supports both local and distributed modes based on configuration
 */

import { enforceChannelPermission } from './authz-interceptor';
import { ErrorCodes, createErrorResponse } from '../utils/error-codes';
import { recordPresenceShadow } from '../observability/metrics';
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

    // Limit number of keys
    const keys = Object.keys(metadata);
    if (keys.length > MAX_METADATA_KEYS) {
        logger.warn(`Metadata exceeds key limit: ${keys.length}/${MAX_METADATA_KEYS}`);
        const truncated: any = {};
        for (let i = 0; i < MAX_METADATA_KEYS; i++) {
            truncated[keys[i]] = metadata[keys[i]];
        }
        metadata = truncated;
    }

    // Limit total serialized size
    const serialized = JSON.stringify(metadata);
    if (serialized.length > MAX_METADATA_SIZE) {
        logger.warn(`Metadata exceeds size limit: ${serialized.length}/${MAX_METADATA_SIZE}`);
        return { _truncated: true, displayName: metadata.displayName || 'unknown' };
    }

    return metadata;
}

class PresenceService {
    messageRouter: any;
    nodeManager: any;
    logger: any;
    metricsCollector: any;
    presenceRegistry: any;
    authoritativeReads: boolean;
    clientPresence: Map<string, any>;
    channelPresence: Map<string, Map<string, any>>;
    clientChannels: Map<string, Set<string>>;
    presenceHeartbeatInterval: ReturnType<typeof setInterval> | null;
    isCleaningUp: boolean;
    disconnectTimers: Map<string, ReturnType<typeof setTimeout>>;
    heartbeatInterval: number;
    presenceTimeout: number;
    STALE_THRESHOLD: number;
    CLEANUP_INTERVAL: number;
    isDistributed: boolean;
    _ownershipHandlersRegistered: boolean;
    cleanupInterval: ReturnType<typeof setInterval> | null;

    /**
     * @param {object} messageRouter
     * @param {object} nodeManager
     * @param {object} logger
     * @param {object|null} [metricsCollector]
     * @param {object} [opts]
     * @param {object} [opts.presenceRegistry] — optional DC EntityRegistry used as a
     *   *dual-write* secondary path. When provided, every set/update/heartbeat
     *   ALSO writes/refreshes a TTL-bounded entry under `presence:<clientId>`,
     *   and disconnects ALSO release it. Writes always dual-write to both the
     *   in-memory maps and the registry, so the in-memory path remains a
     *   complete fallback. Reads default to the in-memory maps (parity with
     *   pre-Phase-58 behaviour); set `opts.authoritativeReads = true` (or
     *   export `WSG_PRESENCE_REGISTRY_AUTHORITATIVE=true`) to flip reads
     *   over to the registry with the in-memory maps as a tactical fallback.
     *   Default: undefined (no dual writes — behaviour is byte-identical to
     *   pre-Phase-53).
     * @param {boolean} [opts.authoritativeReads] — when true and a
     *   presenceRegistry is wired, read paths consult the registry first and
     *   fall back to the in-memory maps only when the registry returns no
     *   result. Default: read the env var WSG_PRESENCE_REGISTRY_AUTHORITATIVE.
     *   On a single-node gateway the registry IS the authoritative store for
     *   that node, so flag-ON behaviour is byte-identical to flag-OFF; on the
     *   M3 split this same path works across edge/fanout replicas.
     */
    constructor(messageRouter: any, nodeManager: any, logger: any, metricsCollector: any = null, opts: any = {}) {
        this.messageRouter = messageRouter;
        this.nodeManager = nodeManager;
        this.logger = logger;
        this.metricsCollector = metricsCollector;

        // Dual-write secondary path. Optional; undefined means "off" (the
        // default). Wrapped in try/catch at every call site so registry
        // failures never affect the live in-memory presence path.
        this.presenceRegistry = opts.presenceRegistry || null;

        // Authoritative-reads flag (Phase 58, M3 prep). Defaults from env so
        // server.js does not need to thread the option explicitly. The flag
        // only takes effect when a presenceRegistry is also wired; without
        // one the in-memory maps remain the only source.
        this.authoritativeReads = opts.authoritativeReads !== undefined
            ? !!opts.authoritativeReads
            : String(process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE || '')
                .trim().toLowerCase() === 'true';

        // Local state management
        this.clientPresence = new Map(); // clientId -> presence data
        this.channelPresence = new Map(); // channel -> Map of clientId -> presence
        this.clientChannels = new Map(); // clientId -> Set of channels (reverse index)
        this.presenceHeartbeatInterval = null;
        this.isCleaningUp = false; // Mutex flag for cleanup/heartbeat race
        this.disconnectTimers = new Map(); // clientId -> timer ID for disconnect delays
        this.heartbeatInterval = PRESENCE_HEARTBEAT_INTERVAL_MS;
        this.presenceTimeout = PRESENCE_TIMEOUT_MS;

        // Memory leak fix: TTL cleanup for stale clients
        this.STALE_THRESHOLD = PRESENCE_STALE_THRESHOLD_MS;
        this.CLEANUP_INTERVAL = PRESENCE_CLEANUP_INTERVAL_MS;

        // Configuration
        this.isDistributed = !!messageRouter; // If messageRouter exists, we're in distributed mode

        // Wave 4c: track whether we've registered our ownership cleanup
        // handler with the coordinator so registerOwnershipHandlers() is
        // idempotent. Registration is opt-in via registerOwnershipHandlers()
        // (called from server.js startup); when the ownership feature flag
        // is off the coordinator's start() is a no-op so onLost never fires
        // and behaviour is byte-identical to today.
        this._ownershipHandlersRegistered = false;

        this.startPresenceHeartbeat();

        // Start cleanup interval for stale clients
        this.cleanupInterval = setInterval(() => {
            this.cleanupStaleClients();
        }, this.CLEANUP_INTERVAL);
        if ((this.cleanupInterval as any).unref) (this.cleanupInterval as any).unref();
    }

    /**
     * Attach (or replace) the optional shadow-write EntityRegistry after
     * construction. Used by server.js when the lazy cluster bootstrap
     * finishes after this service was created. Pass `null` to disable.
     *
     * @param {object|null} presenceRegistry
     */
    setPresenceRegistry(presenceRegistry: any): void {
        this.presenceRegistry = presenceRegistry || null;
        this.logger.debug && this.logger.debug(
            `presence-service: shadow-write registry ${presenceRegistry ? 'attached' : 'detached'}`
        );
    }

    /**
     * Toggle authoritative-reads at runtime. Primarily for tests; production
     * sets the env var at process start. Has no effect unless a presence
     * registry is also wired.
     *
     * @param {boolean} enabled
     */
    setAuthoritativeReads(enabled: boolean): void {
        this.authoritativeReads = !!enabled;
    }

    // -----------------------------------------------------------------
     // Shadow-write helpers (TTL-aware EntityRegistry secondary path).
     //
     // These wrap the optional `presenceRegistry` in a never-throws envelope:
     // any error from the registry is logged at warn-level and swallowed so
     // the live in-memory presence path is unaffected. Disabled (no-op) when
     // `presenceRegistry` is null/undefined, which is the default.
     //
     // proposeEntity is upsert-shaped from our perspective: we try CREATE
     // first, and on EntityAlreadyExistsError we fall back to updateEntity
     // (which also resets the TTL via { ttlMs }).
     // -----------------------------------------------------------------
    async _shadowWritePresence(clientId: string, presenceData: any): Promise<void> {
        if (!this.presenceRegistry) return;

        const entityId = `presence:${clientId}`;
        // Store the FULL presenceData inside metadata so the registry can
        // serve as a parity-complete read source under
        // WSG_PRESENCE_REGISTRY_AUTHORITATIVE. The top-level convenience
        // fields (roomId, userId, metadata, lastHeartbeat) are preserved for
        // backward-compatibility with anything that consumed the prior shape.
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
            this.logger.warn(`presence-service: shadow-write proposeEntity failed for ${entityId}`, {
                error: err && err.message,
            });
        }
    }

    /**
     * Read a single client's presence from the registry. Returns the
     * stored presence object (the same shape produced by handleSetPresence)
     * or null when the registry has no entry, is unwired, or throws.
     * Never propagates registry errors — the caller falls back to the
     * in-memory map.
     *
     * @param {string} targetClientId
     * @returns {object|null}
     * @private
     */
    _readClientPresenceFromRegistry(targetClientId: string): any {
        if (!this.presenceRegistry || typeof this.presenceRegistry.getEntity !== 'function') {
            return null;
        }
        try {
            const record = this.presenceRegistry.getEntity(`presence:${targetClientId}`);
            if (!record) return null;
            const meta = record.metadata || {};
            // Preferred shape: full presence stored under metadata.presence.
            // Legacy fallback: synthesise from the convenience fields.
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
                { error: err && err.message }
            );
            return null;
        }
    }

    /**
     * Read all clients present in a channel from the registry. Walks the
     * `presence:` prefix and filters by channel membership recorded in each
     * stored presence object. Returns an array (possibly empty). Returns
     * null when the registry is unwired or throws — the caller falls back
     * to the in-memory map.
     *
     * @param {string} channel
     * @returns {Array<object>|null}
     * @private
     */
    _readChannelPresenceFromRegistry(channel: string): any[] | null {
        if (!this.presenceRegistry || typeof this.presenceRegistry.getEntitiesByPrefix !== 'function') {
            return null;
        }
        try {
            const records = this.presenceRegistry.getEntitiesByPrefix('presence:') || [];
            const out: any[] = [];
            for (const record of records) {
                const meta = record.metadata || {};
                const presence = (meta.presence && typeof meta.presence === 'object')
                    ? meta.presence
                    : null;
                if (presence) {
                    if (Array.isArray(presence.channels) && presence.channels.includes(channel)) {
                        out.push(presence);
                    }
                } else if (meta.roomId === channel) {
                    // Legacy synthesised shape.
                    out.push({
                        clientId: (record.entityId || '').replace(/^presence:/, ''),
                        metadata: meta.metadata || {},
                        channels: [channel],
                        lastHeartbeat: meta.lastHeartbeat || record.lastUpdated,
                    });
                }
            }
            return out;
        } catch (err: any) {
            this.logger.warn(
                `presence-service: registry-read-channel failed for ${channel}`,
                { error: err && err.message }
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
            // EntityNotFound is benign — the entry may have already TTL-expired
            // or been released by an earlier disconnect path. Counted as `ok`
            // because the post-condition (entity absent) is satisfied.
            const isNotFound = err && (err.name === 'EntityNotFoundError'
                || (err.code && err.code === 'ENTITY_NOT_FOUND')
                || (err.message && /not found/i.test(err.message)));
            if (isNotFound) {
                recordPresenceShadow('release', 'ok');
                return;
            }
            recordPresenceShadow('release', 'fail');
            this.logger.warn(`presence-service: shadow-release failed for ${entityId}`, {
                error: err && err.message,
            });
        }
    }

    async handleAction(clientId: string, action: string, data: any): Promise<any> {
        const startTime = Date.now();
        try {
            switch (action) {
                case 'set':
                    return await this.handleSetPresence(clientId, data);
                case 'get':
                    return await this.handleGetPresence(clientId, data);
                case 'subscribe':
                    return await this.handleSubscribePresence(clientId, data);
                case 'unsubscribe':
                    return await this.handleUnsubscribePresence(clientId, data);
                case 'heartbeat':
                    return await this.handleHeartbeat(clientId, data);
                default:
                    this.sendError(clientId, `Unknown presence action: ${action}`);
            }
        } catch (error) {
            this.logger.error(`Error handling presence action ${action} for client ${clientId}:`, error);
            this.sendError(clientId, 'Internal server error');
        } finally {
            const duration = Date.now() - startTime;
            this.logger.info(`[presence] ${action}`, { clientId, channel: data.channel, duration });
            if (duration > 500) {
                this.logger.warn(`Slow message handler: presence/${action} took ${duration}ms`, { clientId });
            }
        }
    }

    async handleSetPresence(clientId: string, { status, metadata = {}, channels = [] }: { status: string; metadata?: any; channels?: string[] }): Promise<void> {
        if (!status) {
            this.sendError(clientId, 'Status is required');
            return;
        }

        // Validate status
        const validStatuses = ['online', 'away', 'busy', 'offline'];
        if (!validStatuses.includes(status)) {
            this.sendError(clientId, `Invalid status. Must be one of: ${validStatuses.join(', ')}`);
            return;
        }

        // Validate metadata for size and key count
        metadata = validateMetadata(metadata, this.logger);

        const presenceData = {
            clientId,
            status,
            metadata,
            channels,
            nodeId: this.nodeManager ? this.nodeManager.nodeId : 'local',
            timestamp: new Date().toISOString(),
            lastSeen: new Date().toISOString(),
            lastHeartbeat: Date.now() // Track lastHeartbeat for cleanup
        };

        // Store presence locally
        this.clientPresence.set(clientId, presenceData);

        // Shadow-write secondary path (no-op when registry is null).
        await this._shadowWritePresence(clientId, presenceData);

        // Update channel presence
        await this.updateChannelPresence(clientId, presenceData, channels);

        // Broadcast presence update
        await this.broadcastPresenceUpdate(presenceData);

        // Send confirmation to client
        this.sendToClient(clientId, {
            type: 'presence',
            action: 'set',
            presence: presenceData,
            timestamp: new Date().toISOString()
        });

        this.logger.info(`Presence set for client ${clientId}: ${status}`);
    }

    async handleGetPresence(clientId: string, { targetClientId, channel }: { targetClientId?: string; channel?: string }): Promise<void> {
        try {
            let presenceData: any;

            if (targetClientId) {
                // Get specific client's presence. When authoritative-reads
                // is on AND a registry is wired, consult the registry first
                // and fall back to the in-memory map only when the registry
                // returns nothing (resilience: registry miss MUST NOT take
                // down the live read path).
                if (this.authoritativeReads && this.presenceRegistry) {
                    presenceData = this._readClientPresenceFromRegistry(targetClientId);
                }
                if (!presenceData) {
                    presenceData = this.clientPresence.get(targetClientId);
                }
                if (!presenceData) {
                    this.sendError(clientId, 'Client not found');
                    return;
                }
            } else if (channel) {
                // Get all presence data for a channel. Same registry-first
                // pattern: an empty registry array OR a registry error
                // falls through to the in-memory map.
                if (this.authoritativeReads && this.presenceRegistry) {
                    const fromRegistry = this._readChannelPresenceFromRegistry(channel);
                    if (Array.isArray(fromRegistry) && fromRegistry.length > 0) {
                        presenceData = fromRegistry;
                    }
                }
                if (!presenceData) {
                    presenceData = this.getChannelPresence(channel);
                }
            } else {
                this.sendError(clientId, 'Either targetClientId or channel is required');
                return;
            }

            this.sendToClient(clientId, {
                type: 'presence',
                action: 'presence',
                data: presenceData,
                timestamp: new Date().toISOString()
            });

            this.logger.debug(`Sent presence data to client ${clientId}`);
        } catch (error) {
            this.logger.error(`Error getting presence for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to get presence data');
        }
    }

    async handleSubscribePresence(clientId: string, { channel }: { channel: string }): Promise<void> {
        if (!channel) {
            this.sendError(clientId, 'Channel is required');
            return;
        }

        try {
            // Check channel authorization via shared interceptor
            if (!enforceChannelPermission(this, clientId, channel)) {
                return;
            }

            if (this.isDistributed) {
                // Subscribe to presence updates for this channel
                await this.messageRouter.subscribeToChannel(clientId, `presence:${channel}`);
            }

            // Send current presence data for the channel
            const channelPresence = this.getChannelPresence(channel);
            this.sendToClient(clientId, {
                type: 'presence',
                action: 'subscribed',
                channel,
                presence: channelPresence,
                timestamp: new Date().toISOString()
            });

            this.logger.info(`Client ${clientId} subscribed to presence for channel: ${channel}`);
        } catch (error) {
            this.logger.error(`Error subscribing to presence for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to subscribe to presence');
        }
    }

    async handleUnsubscribePresence(clientId: string, { channel }: { channel: string }): Promise<void> {
        if (!channel) {
            this.sendError(clientId, 'Channel is required');
            return;
        }

        if (this.isDistributed) {
            // Unsubscribe from presence updates for this channel
            await this.messageRouter.unsubscribeFromChannel(clientId, `presence:${channel}`);
        }

        this.sendToClient(clientId, {
            type: 'presence',
            action: 'unsubscribed',
            channel,
            timestamp: new Date().toISOString()
        });

        this.logger.info(`Client ${clientId} unsubscribed from presence for channel: ${channel}`);
    }

    async handleHeartbeat(clientId: string, _data: any): Promise<void> {
        const presenceData = this.clientPresence.get(clientId);
        if (presenceData) {
            presenceData.lastSeen = new Date().toISOString();
            presenceData.lastHeartbeat = Date.now(); // Update lastHeartbeat timestamp
            this.clientPresence.set(clientId, presenceData);

            // Shadow-write secondary path: refreshes the registry entry's TTL.
            await this._shadowWritePresence(clientId, presenceData);
        }
    }

    async updateChannelPresence(clientId: string, presenceData: any, newChannels: string[]): Promise<void> {
        const oldChannels = this.clientChannels.get(clientId) || new Set<string>();
        const newChannelSet = new Set(newChannels);

        // Remove from channels no longer in list (O(old_channels))
        for (const channel of oldChannels) {
            if (!newChannelSet.has(channel)) {
                const channelMap = this.channelPresence.get(channel);
                if (channelMap) {
                    channelMap.delete(clientId);
                    if (channelMap.size === 0) this.channelPresence.delete(channel);
                }
            }
        }

        // Add to new channels
        for (const channel of newChannels) {
            if (!this.channelPresence.has(channel)) {
                this.channelPresence.set(channel, new Map());
            }
            this.channelPresence.get(channel)!.set(clientId, presenceData);
        }

        // Update reverse index
        this.clientChannels.set(clientId, newChannelSet);
    }

    removeClientFromAllChannels(clientId: string): void {
        const channels = this.clientChannels.get(clientId);
        if (channels) {
            for (const channel of channels) {
                const channelMap = this.channelPresence.get(channel);
                if (channelMap) {
                    channelMap.delete(clientId);
                    if (channelMap.size === 0) this.channelPresence.delete(channel);
                }
            }
            this.clientChannels.delete(clientId);
        }
    }

    getChannelPresence(channel: string): any[] {
        const channelPresenceMap = this.channelPresence.get(channel);
        if (!channelPresenceMap) {
            return [];
        }

        return Array.from(channelPresenceMap.values());
    }

    async broadcastPresenceUpdate(presenceData: any): Promise<void> {
        const { channels, clientId } = presenceData;

        const message = {
            type: 'presence',
            action: 'update',
            presence: presenceData,
            timestamp: new Date().toISOString()
        };

        // Check if Redis is available
        const redisAvailable = this.messageRouter && this.messageRouter.redisAvailable !== false;

        // Broadcast to all channels the client is in
        for (const channel of channels) {
            if (this.isDistributed) {
                // MessageRouter will handle fallback to local-only broadcast if Redis is down
                await this.messageRouter.sendToChannel(
                    `presence:${channel}`,
                    message,
                    clientId
                );
            } else {
                await this.broadcastToLocalClients(channel, message, clientId);
            }
        }

        if (!redisAvailable && channels.length > 0) {
            this.logger.debug(`Redis unavailable, presence update local only`);
        }
    }

    async broadcastToLocalClients(_channel: string, _message: any, _excludeClientId: string): Promise<void> {
        // This method would need to be implemented if we support local-only mode
        // For now, we'll assume we're always in distributed mode with messageRouter
        this.logger.warn('Local-only mode not implemented for presence service');
    }

    startPresenceHeartbeat(): void {
        this.presenceHeartbeatInterval = setInterval(() => {
            this.cleanupStalePresence();
        }, this.heartbeatInterval);
        if ((this.presenceHeartbeatInterval as any).unref) (this.presenceHeartbeatInterval as any).unref();

        this.logger.debug('Presence heartbeat started');
    }

    cleanupStalePresence(): void {
        const now = Date.now();
        const staleClients: string[] = [];

        for (const [clientId, presenceData] of this.clientPresence) {
            const lastSeen = new Date(presenceData.lastSeen).getTime();
            if (now - lastSeen > this.presenceTimeout) {
                staleClients.push(clientId);
            }
        }

        // Mark stale clients as offline
        for (const clientId of staleClients) {
            this.setClientOffline(clientId);
        }

        if (staleClients.length > 0) {
            this.logger.debug(`Marked ${staleClients.length} clients as offline due to inactivity`);
        }
    }

    cleanupStaleClients(): void {
        if (this.isCleaningUp) return; // Prevent concurrent cleanup
        this.isCleaningUp = true;

        try {
            const now = Date.now();
            // Snapshot keys to avoid iteration-during-mutation
            const entries = Array.from(this.clientPresence.entries());
            let cleaned = 0;

            for (const [clientId] of entries) {
                // Re-check freshness (heartbeat may have updated during iteration)
                const currentEntry = this.clientPresence.get(clientId);
                if (!currentEntry || now - currentEntry.lastHeartbeat > this.STALE_THRESHOLD) {
                    this.clientPresence.delete(clientId);
                    cleaned++;
                    this.removeClientFromAllChannels(clientId);
                }
            }

            if (cleaned > 0) {
                this.logger.info(`Presence cleanup: removed ${cleaned} stale clients`);
            }
        } finally {
            this.isCleaningUp = false;
        }
    }

    async setClientOffline(clientId: string): Promise<void> {
        const presenceData = this.clientPresence.get(clientId);
        if (presenceData && presenceData.status !== 'offline') {
            presenceData.status = 'offline';
            presenceData.timestamp = new Date().toISOString();

            // Shadow-write secondary path: refresh the registry entry with the
            // new (offline) status. This is the "update" call site.
            await this._shadowWritePresence(clientId, presenceData);

            // Update channel presence
            await this.updateChannelPresence(clientId, presenceData, presenceData.channels);

            // Broadcast offline status
            await this.broadcastPresenceUpdate(presenceData);

            this.logger.debug(`Client ${clientId} marked as offline due to inactivity`);
        }
    }

    sendToClient(clientId: string, message: any): void {
        if (this.messageRouter) {
            this.messageRouter.sendToClient(clientId, message);
        } else {
            this.logger.warn(`Cannot send message to client ${clientId}: no message router`);
        }
    }

    sendError(clientId: string, message: string, errorCode: any = ErrorCodes.SERVICE_INTERNAL_ERROR): void {
        const errorResponse = createErrorResponse(errorCode, message, {
            service: 'presence',
            clientId,
        });

        this.sendToClient(clientId, {
            type: 'error',
            service: 'presence',
            ...errorResponse,
        });

        // Record error metric
        if (this.metricsCollector) {
            this.metricsCollector.recordError(errorCode);
        }
    }

    // Client lifecycle methods
    async onClientConnect(clientId: string): Promise<void> {
        // R2 bug #2: if this same clientId is mid-disconnect (session-token
        // reconnect within PRESENCE_DISCONNECT_DELAY_MS), cancel the pending
        // cleanup timer so it doesn't fire and wipe the live client's
        // presence + channel memberships.
        const pendingTimer = this.disconnectTimers.get(clientId);
        if (pendingTimer) {
            clearTimeout(pendingTimer);
            this.disconnectTimers.delete(clientId);
            this.logger.debug(`Cancelled pending disconnect timer for reconnected client ${clientId}`);
        }

        // Set initial presence as online
        await this.handleSetPresence(clientId, {
            status: 'online',
            metadata: { connected: true },
            channels: []
        });

        this.logger.debug(`Client ${clientId} connected to presence service`);
    }

    // Alias for server.js handleClientDisconnect which calls service.handleDisconnect()
    async handleDisconnect(clientId: string): Promise<void> {
        return this.onClientDisconnect(clientId);
    }

    async onClientDisconnect(clientId: string): Promise<void> {
        // Set client as offline and broadcast to remaining users
        const presenceData = this.clientPresence.get(clientId);
        if (presenceData) {
            await this.setClientOffline(clientId);

            // Broadcast offline status to all channel subscribers
            const channels = this.clientChannels.get(clientId);
            if (channels) {
                const offlineMsg = {
                    type: 'presence',
                    action: 'offline',
                    clientId,
                    timestamp: new Date().toISOString()
                };
                for (const channel of channels) {
                    if (this.messageRouter) {
                        await this.messageRouter.sendToChannel(
                            `presence:${channel}`,
                            offlineMsg,
                            clientId
                        );
                    }
                }
            }

            // R2 bug #2: clear any prior in-flight timer for this clientId
            // before scheduling a new one (prevents timer leak under rapid
            // disconnect cycles).
            const prevTimer = this.disconnectTimers.get(clientId);
            if (prevTimer) {
                clearTimeout(prevTimer);
            }

            // Clean up after a delay to allow for reconnections
            const timerId = setTimeout(() => {
                this.clientPresence.delete(clientId);
                this.removeClientFromAllChannels(clientId);
                this.disconnectTimers.delete(clientId);

                // Shadow-release secondary path (fire-and-forget; the helper
                // never throws). No-op when the registry is null.
                Promise.resolve(this._shadowReleasePresence(clientId)).catch(() => {});
            }, PRESENCE_DISCONNECT_DELAY_MS);
            // R2 bug #5: unref so a pending disconnect-cleanup timer does
            // not hold the event loop open past graceful shutdown.
            if ((timerId as any).unref) (timerId as any).unref();
            this.disconnectTimers.set(clientId, timerId);
        }

        this.logger.debug(`Client ${clientId} disconnected from presence service`);
    }

    // -----------------------------------------------------------------
    // Wave 4c: ownership-cleanup integration
    // -----------------------------------------------------------------
    //
    // When this node loses ownership of a room, the
    // ownership-cleanup-coordinator dispatches `onLost(roomId)`. The
    // presence service's local per-room state lives in the in-memory
    // maps below (channelPresence, clientChannels, clientPresence's
    // per-client `channels` array). The presence service does NOT
    // directly populate Redis keys keyed by channel/room — Redis fan-out
    // is handled via messageRouter pub/sub channels, which are
    // subscription-based and not owned by this service. So the flush is
    // purely an in-memory eviction.
    //
    // FOLLOW-UP: the original Wave 4c spec called out a (nodeId, roomId)
    // keying scheme for presence Redis state. This dispatch deliberately
    // does NOT change the existing keying — that refactor is too
    // invasive for this slice and is deferred to a future agent. Today,
    // because this service holds no node-scoped Redis keys of its own,
    // the in-memory flush is sufficient and safe. If presence later
    // adopts a Redis ZADD/HSET scheme, _flushRoomPresence must also
    // issue DELETEs for keys this node populated.

    /**
     * Flush all local presence state for a room.
     *
     * Removes per-room entries from channelPresence (the room->client
     * map), strips the room from each affected client's clientChannels
     * reverse index, and updates the client's stored `channels` array.
     * Does NOT delete clientPresence entries themselves — a client can
     * be present in other rooms on this node and those subscriptions
     * remain valid.
     *
     * @param {string} roomId
     * @returns {Promise<void>}
     * @private
     */
    async _flushRoomPresence(roomId: string): Promise<void> {
        if (!roomId) return;

        let cleared = 0;

        const channelMap = this.channelPresence.get(roomId);
        if (channelMap) {
            cleared = channelMap.size;
            // Strip this room from each affected client's reverse index.
            for (const clientId of channelMap.keys()) {
                const set = this.clientChannels.get(clientId);
                if (set) {
                    set.delete(roomId);
                    if (set.size === 0) {
                        this.clientChannels.delete(clientId);
                    }
                }
                // Update the client's presenceData.channels list so a
                // subsequent broadcast doesn't re-target the lost room.
                const presenceData = this.clientPresence.get(clientId);
                if (presenceData && Array.isArray(presenceData.channels)) {
                    presenceData.channels = presenceData.channels.filter((c: string) => c !== roomId);
                }
            }
            this.channelPresence.delete(roomId);
        }

        this.logger.info(
            `presence-service flushed roomId ${roomId} (${cleared} entries cleared)`
        );
    }

    /**
     * Register this service's ownership cleanup handler with the
     * coordinator. Idempotent — safe to call more than once. Should be
     * invoked once from server.js startup. When the ownership feature
     * flag is off the coordinator's start() is a no-op so the handler
     * we register here is never invoked, preserving byte-identical
     * flag-off behaviour.
     *
     * The coordinator's registerCleanupHandler() uses Map.set() under
     * the hood, so re-registration cleanly overrides the W2 stub
     * handler installed at coordinator construction.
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
                    // Presence rehydrates from connected clients
                    // naturally as their next heartbeat / set arrives.
                    // Nothing to do here.
                },
            });
            this._ownershipHandlersRegistered = true;
            this.logger.debug('presence-service: registered ownership cleanup handlers');
        } catch (err: any) {
            this.logger.warn('presence-service: failed to register ownership cleanup handlers', {
                error: err && err.message,
            });
        }
    }

    // Service lifecycle methods
    async shutdown(): Promise<void> {
        // Stop heartbeat
        if (this.presenceHeartbeatInterval) {
            clearInterval(this.presenceHeartbeatInterval);
            this.presenceHeartbeatInterval = null;
        }

        // Stop cleanup interval
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
            this.cleanupInterval = null;
        }

        // Clear all disconnect delay timers
        for (const timerId of this.disconnectTimers.values()) {
            clearTimeout(timerId);
        }
        this.disconnectTimers.clear();

        // Clear all data
        this.clientPresence.clear();
        this.channelPresence.clear();
        this.clientChannels.clear();

        this.logger.info('Presence service shutdown complete');
    }

    // Utility methods for debugging/monitoring
    getStats(): object {
        const statusCounts: Record<string, number> = {};
        for (const presenceData of this.clientPresence.values()) {
            statusCounts[presenceData.status] = (statusCounts[presenceData.status] || 0) + 1;
        }

        return {
            connectedClients: this.clientPresence.size,
            activeChannels: this.channelPresence.size,
            statusBreakdown: statusCounts,
            isDistributed: this.isDistributed
        };
    }
}

export = PresenceService;
