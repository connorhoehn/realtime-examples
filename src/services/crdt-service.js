// services/crdt-service.js
/**
 * CRDT Service — Slim orchestrator that delegates to extracted sub-modules.
 *
 * Responsibilities kept here:
 *   - handleAction dispatch (switch)
 *   - handleSubscribe / handleUpdate / handleUnsubscribe (need channelStates)
 *   - handleAwareness (delegates to AwarenessCoalescer + DocumentPresenceService)
 *   - handleGetSnapshot (auth check + delegation)
 *   - onClientDisconnect
 *   - Cross-node sync interceptor registration
 *   - Constructor wiring + shutdown + getStats
 *
 * Everything else (metadata CRUD, snapshot persistence, presence maps,
 * idle eviction, awareness coalescing) lives in ./crdt/*.
 */

const { enforceChannelPermission } = require('./authz-interceptor');
const { ErrorCodes, createErrorResponse } = require('../utils/error-codes');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { EventBridgeClient } = require('@aws-sdk/client-eventbridge');
const Y = require('yjs');
const { mergeUpdates } = Y;
const { UpdateCoalescer } = require('distributed-core');

// Sub-modules (may not exist on disk yet — that's OK for wait-free decomposition)
const DocumentMetadataService = require('./crdt/DocumentMetadataService');
const SnapshotManager = require('./crdt/SnapshotManager');
const AwarenessCoalescer = require('./crdt/AwarenessCoalescer');
const DocumentPresenceService = require('./crdt/DocumentPresenceService');
const IdleEvictionManager = require('./crdt/IdleEvictionManager');
const config = require('./crdt/config');

class CRDTService {
    constructor(messageRouter, logger, metricsCollector = null, redisClient = null, dynamoClient = null) {
        this.messageRouter = messageRouter;
        this.logger = logger;
        this.metricsCollector = metricsCollector;
        this.redisClient = redisClient;

        // ---------------------------------------------------------------
        // AWS clients
        // ---------------------------------------------------------------
        if (dynamoClient) {
            this.dynamoClient = dynamoClient;
        } else {
            const dynamoOpts = { region: process.env.AWS_REGION || 'us-east-1' };
            const ddbEndpoint = process.env.DYNAMODB_ENDPOINT || process.env.LOCALSTACK_ENDPOINT;
            if (ddbEndpoint) {
                dynamoOpts.endpoint = ddbEndpoint;
                dynamoOpts.credentials = { accessKeyId: 'test', secretAccessKey: 'test' };
            }
            this.dynamoClient = new DynamoDBClient(dynamoOpts);
        }

        const ebEndpoint = process.env.DYNAMODB_ENDPOINT || process.env.LOCALSTACK_ENDPOINT;
        this.eventBridgeClient = new EventBridgeClient({
            region: process.env.AWS_REGION || 'us-east-1',
            ...(ebEndpoint ? {
                endpoint: ebEndpoint,
                credentials: { accessKeyId: 'test', secretAccessKey: 'test' }
            } : {})
        });

        // ---------------------------------------------------------------
        // Core state — stays in orchestrator (handlers need direct access)
        // ---------------------------------------------------------------
        // channelId -> { ydoc: Y.Doc, operationsSinceSnapshot: number, subscriberCount: number, hydrated: boolean }
        this.channelStates = new Map();

        // R2 bug #7: Buffer for remote crdt:update frames that arrive before
        // local hydration completes. Without this, late-joining nodes silently
        // drop remote ops between subscribeToChannel() and the moment the
        // local Y.Doc finishes hydrating from snapshot, leaving them
        // permanently behind until the next snapshot reconciles.
        // channelId -> Array<Uint8Array>
        this.pendingRemoteUpdates = new Map();
        // Cap to prevent unbounded growth if hydrate hangs (e.g., DDB outage).
        // 100 ops ≈ a few seconds of active typing on one channel; if a hydrate
        // is still pending after that, the snapshot path will reconcile state
        // on the next pull anyway.
        this.PENDING_REMOTE_UPDATES_CAP = 100;

        // Operation batching: DC's UpdateCoalescer drives the per-channel
        // window timer; `merge` hook squashes buffered Y.js updates into one
        // payload. First sender in the window wins as excludeClientId
        // (preserves prior behavior).
        this.operationCoalescer = new UpdateCoalescer({
            windowMs: config.OPERATION_BATCH_WINDOW_MS,
            merge: (items) => {
                if (items.length === 1) return items;
                const buffers = items.map(it => new Uint8Array(Buffer.from(it.update, 'base64')));
                return [{
                    update: Buffer.from(mergeUpdates(buffers)).toString('base64'),
                    senderClientId: items[0].senderClientId,
                    count: items.length,
                }];
            },
            onFlush: (channel, items) => this._broadcastCoalescedOps(channel, items),
        });

        // ---------------------------------------------------------------
        // Sub-services
        // ---------------------------------------------------------------
        this.metadataService = new DocumentMetadataService({
            dynamoClient: this.dynamoClient,
            redisClient: this.redisClient,
            logger: this.logger,
            isRedisAvailable: () => !!(this.redisClient && this.redisClient.isReady),
        });

        this.snapshotManager = new SnapshotManager({
            dynamoClient: this.dynamoClient,
            redisClient: this.redisClient,
            eventBridgeClient: this.eventBridgeClient,
            logger: this.logger,
            getChannelState: (ch) => this.channelStates.get(ch),
            isRedisAvailable: () => !!(this.redisClient && this.redisClient.isReady),
        });

        this.awarenessCoalescer = new AwarenessCoalescer(this.messageRouter, this.logger);

        this.presenceService = new DocumentPresenceService(this.messageRouter, this.logger);

        this.evictionManager = new IdleEvictionManager(this.logger, config);
        // Eviction callback: when the eviction timer fires, flush snapshot + destroy Y.Doc
        this._evictionCallback = async (channel) => {
            const state = this.channelStates.get(channel);
            if (!state) return;
            if (state.subscriberCount > 0) return; // someone re-joined during grace period

            if (state.operationsSinceSnapshot > 0) {
                await this.snapshotManager.writeSnapshot(channel);
                this.logger.info(`Final snapshot written before evicting Y.Doc for channel ${channel}`);
            }
            if (state.ydoc) state.ydoc.destroy();
            this.channelStates.delete(channel);
            this.pendingRemoteUpdates.delete(channel);
            this.snapshotManager.cancelDebouncedSnapshot(channel);
            this.logger.info(`Y.Doc evicted for idle channel ${channel}`);
        };

        // ---------------------------------------------------------------
        // Periodic snapshot sweep
        // ---------------------------------------------------------------
        this.periodicSnapshotTimer = setInterval(() => {
            this._writePeriodicSnapshots();
        }, config.SNAPSHOT_INTERVAL_MS);
        if (this.periodicSnapshotTimer.unref) this.periodicSnapshotTimer.unref();
        this.logger.info(`Periodic snapshots every ${config.SNAPSHOT_INTERVAL_MS / 1000}s`);

        // ---------------------------------------------------------------
        // Ensure DynamoDB tables exist in local dev
        // ---------------------------------------------------------------
        if (process.env.DIRECT_DYNAMO_WRITE === 'true') {
            this.snapshotManager.ensureTable().catch(err =>
                this.logger.error('Failed to ensure snapshots table:', err.message));
            this.metadataService.ensureTable().catch(err =>
                this.logger.error('Failed to ensure documents table:', err.message));
        }

        // ---------------------------------------------------------------
        // Cross-node sync interceptor
        // ---------------------------------------------------------------
        if (this.messageRouter && typeof this.messageRouter.onRemoteChannelMessage === 'function') {
            this.messageRouter.onRemoteChannelMessage('crdt-sync', (channel, message, _fromNode) => {
                if (message && message.type === 'crdt:update' && message.update) {
                    let updateBytes;
                    try {
                        updateBytes = new Uint8Array(Buffer.from(message.update, 'base64'));
                    } catch (err) {
                        this.logger.error(`Malformed remote CRDT update for ${channel}:`, err.message);
                        return;
                    }

                    const state = this.channelStates.get(channel);
                    if (state && state.ydoc && state.hydrated) {
                        this._applyRemoteUpdate(channel, state, updateBytes);
                    } else {
                        // R2 bug #7: state is missing or hydrate is in flight —
                        // buffer the update so it doesn't get silently dropped.
                        this._bufferRemoteUpdate(channel, updateBytes);
                    }
                }
            });
        }
    }

    // ===================================================================
    // Remote update buffering (R2 bug #7)
    // ===================================================================

    /**
     * Apply a remote crdt:update to the local Y.Doc and bump snapshot tracking.
     * Caller has already verified that `state.ydoc` exists and the doc is hydrated.
     */
    _applyRemoteUpdate(channel, state, updateBytes) {
        try {
            Y.applyUpdate(state.ydoc, updateBytes);
            state.operationsSinceSnapshot++;
            this.snapshotManager.scheduleDebouncedSnapshot(channel);
            this.logger.debug(`Applied remote CRDT update to local Y.Doc for channel ${channel}`);
        } catch (err) {
            this.logger.error(`Failed to apply remote CRDT update for ${channel}:`, err.message);
        }
    }

    /**
     * Buffer a remote update that arrived before hydrate completed. Capped per
     * channel to prevent unbounded memory growth if hydrate hangs.
     */
    _bufferRemoteUpdate(channel, updateBytes) {
        let buf = this.pendingRemoteUpdates.get(channel);
        if (!buf) {
            buf = [];
            this.pendingRemoteUpdates.set(channel, buf);
        }
        if (buf.length >= this.PENDING_REMOTE_UPDATES_CAP) {
            // Drop oldest to keep buffer bounded; log so the operator can see
            // hydrate is taking pathologically long.
            buf.shift();
            this.logger.warn(
                `Pending remote-update buffer for ${channel} exceeded cap ` +
                `(${this.PENDING_REMOTE_UPDATES_CAP}); dropping oldest. ` +
                `Hydrate may be stuck.`
            );
        }
        buf.push(updateBytes);
    }

    /**
     * Drain any remote updates that were buffered while the channel was being
     * hydrated. Caller must hold a hydrated `state` for the channel.
     * Called from handleSubscribe immediately after hydrateYDoc resolves.
     */
    _drainPendingRemoteUpdates(channel, state) {
        const buf = this.pendingRemoteUpdates.get(channel);
        if (!buf || buf.length === 0) {
            this.pendingRemoteUpdates.delete(channel);
            return 0;
        }
        // Remove first so a re-entrant remote update during drain goes through
        // the normal apply path (state is now hydrated).
        this.pendingRemoteUpdates.delete(channel);
        for (const updateBytes of buf) {
            this._applyRemoteUpdate(channel, state, updateBytes);
        }
        this.logger.info(
            `Drained ${buf.length} buffered remote CRDT update(s) for channel ${channel}`
        );
        return buf.length;
    }

    // ===================================================================
    // Action dispatch
    // ===================================================================

    async handleAction(clientId, action, data) {
        const startTime = Date.now();
        try {
            switch (action) {
                case 'subscribe':
                    return await this.handleSubscribe(clientId, data);
                case 'update':
                    return await this.handleUpdate(clientId, data);
                case 'unsubscribe':
                    return await this.handleUnsubscribe(clientId, data);
                case 'getSnapshot':
                    return await this.handleGetSnapshot(clientId, data);
                case 'awareness':
                    return await this.handleAwareness(clientId, data);

                // Delegated to SnapshotManager
                case 'listSnapshots': {
                    const snapshots = await this.snapshotManager.handleListSnapshots(data.channel, data.limit || 20);
                    this.sendToClient(clientId, { type: 'crdt', action: 'snapshotList', channel: data.channel, snapshots });
                    return;
                }
                case 'getSnapshotAtVersion': {
                    const result = await this.snapshotManager.handleGetSnapshotAtVersion(data.channel, data.timestamp);
                    if (result) {
                        this.sendToClient(clientId, { type: 'crdt', action: 'snapshot', channel: data.channel, version: true, update: result.base64, timestamp: result.timestamp });
                    } else {
                        this.sendError(clientId, 'Snapshot not found');
                    }
                    return;
                }
                case 'restoreSnapshot': {
                    if (!this._requireAuth(clientId, 'restoreSnapshot')) return;
                    try {
                        this.logger.info(`Restore requested for channel=${data.channel}, timestamp=${data.timestamp}`);
                        const restored = await this.snapshotManager.handleRestoreSnapshot(data.channel, data.timestamp);
                        if (restored) {
                            // Broadcast restored state to all subscribers on this channel
                            // Use crdt:doc-replaced so clients destroy & rebuild their Y.Doc
                            // instead of merging (which is additive and keeps old content)
                            await this.messageRouter.sendToChannel(data.channel, {
                                type: 'crdt:doc-replaced', channel: data.channel, snapshot: restored.base64State
                            });
                            this.sendToClient(clientId, { type: 'crdt', action: 'snapshotRestored', channel: data.channel, timestamp: restored.restoredTimestamp });
                            this.logger.info(`Restore complete for channel=${data.channel}`);
                        } else {
                            this.logger.warn(`Restore failed: snapshot not found for channel=${data.channel}, timestamp=${data.timestamp}`);
                            this.sendError(clientId, 'Snapshot not found or restore failed');
                        }
                    } catch (restoreErr) {
                        this.logger.error(`Restore error for channel=${data.channel}:`, restoreErr.message);
                        this.sendError(clientId, 'Restore failed: ' + restoreErr.message);
                    }
                    return;
                }
                case 'clearDocument':
                    if (!this._requireAuth(clientId, 'clearDocument')) return;
                    return await this.snapshotManager.handleClearDocument(clientId, data,
                        this.channelStates,
                        (cid, msg) => this.sendToClient(cid, msg),
                        (cid, msg) => this.sendError(cid, msg));
                case 'saveVersion': {
                    const saved = await this.snapshotManager.handleSaveVersion(data.channel, data.name, clientId);
                    if (saved) {
                        this.sendToClient(clientId, { type: 'crdt', action: 'versionSaved', channel: data.channel, name: saved.name, timestamp: saved.timestamp });
                    } else {
                        this.sendError(clientId, 'Failed to save version');
                    }
                    return;
                }

                // Delegated to DocumentMetadataService
                case 'listDocuments': {
                    const docs = await this.metadataService.handleListDocuments();
                    this.sendToClient(clientId, { type: 'crdt', action: 'documentList', documents: docs });
                    return;
                }
                case 'createDocument': {
                    const clientData = this.messageRouter.getClientData(clientId);
                    const userContext = clientData?.userContext || {};
                    const doc = await this.metadataService.handleCreateDocument({
                        meta: data.meta,
                        createdBy: userContext.userId || clientId,
                        createdByName: userContext.displayName || userContext.email || null,
                    });
                    // Broadcast to all clients so document lists update
                    this.messageRouter.broadcastToAll({ type: 'crdt', action: 'documentCreated', document: doc });
                    return;
                }
                case 'deleteDocument': {
                    if (!this._requireAuth(clientId, 'deleteDocument')) return;
                    const docId = data.documentId;
                    await this.metadataService.handleDeleteDocument(docId);
                    // Clean up CRDT state if exists
                    const channel = `doc:${docId}`;
                    const state = this.channelStates.get(channel);
                    if (state) {
                        if (state.ydoc) state.ydoc.destroy();
                        this.channelStates.delete(channel);
                        this.pendingRemoteUpdates.delete(channel);
                        this.snapshotManager.cancelDebouncedSnapshot(channel);
                    }
                    this.messageRouter.broadcastToAll({ type: 'crdt', action: 'documentDeleted', documentId: docId });
                    return;
                }
                case 'updateDocumentMeta': {
                    const updated = await this.metadataService.handleUpdateDocumentMeta(data.documentId, data.meta);
                    this.messageRouter.broadcastToAll({ type: 'crdt', action: 'documentMetaUpdated', documentId: data.documentId, meta: updated });
                    return;
                }

                // Section deduplication
                case 'deduplicateSections': {
                    const channel = `doc:${data.documentId}`;
                    const state = this.channelStates.get(channel);
                    if (!state || !state.ydoc) {
                        this.sendToClient(clientId, { type: 'crdt', action: 'error', error: 'Document not loaded' });
                        return;
                    }
                    const ySections = state.ydoc.getArray('sections');
                    const seen = new Set();
                    const toRemove = [];
                    // Collect indices of duplicate sections (by title, keep first)
                    for (let i = 0; i < ySections.length; i++) {
                        const section = ySections.get(i);
                        const title = section instanceof Y.Map ? section.get('title') : null;
                        if (!title) continue;
                        if (seen.has(title)) {
                            toRemove.push(i);
                        } else {
                            seen.add(title);
                        }
                    }
                    // Remove from end to start to preserve indices
                    state.ydoc.transact(() => {
                        for (let i = toRemove.length - 1; i >= 0; i--) {
                            ySections.delete(toRemove[i], 1);
                        }
                    });
                    this.logger.info(`Deduplicated ${toRemove.length} sections from ${data.documentId}`);
                    this.sendToClient(clientId, {
                        type: 'crdt',
                        action: 'deduplicateResult',
                        documentId: data.documentId,
                        removed: toRemove.length
                    });
                    return;
                }

                // Delegated to DocumentPresenceService
                case 'getDocumentPresence': {
                    const presence = {};
                    const presenceMap = this.presenceService.getPresence();
                    for (const [ch, usersMap] of presenceMap) {
                        const users = Array.from(usersMap.values());
                        if (users.length > 0) presence[ch] = users;
                    }
                    this.sendToClient(clientId, { type: 'crdt', action: 'documentPresence', presence });
                    return;
                }

                default:
                    this.sendError(clientId, `Unknown CRDT action: ${action}`);
            }
        } catch (error) {
            this.logger.error(`Error handling CRDT action ${action} for client ${clientId}:`, error);
            this.sendError(clientId, 'Internal server error');
        } finally {
            const duration = Date.now() - startTime;
            this.logger.info(`[crdt] ${action}`, { clientId, channel: data.channel, duration });
            if (duration > 500) {
                this.logger.warn(`Slow message handler: crdt/${action} took ${duration}ms`, { clientId });
            }
        }
    }

    // ===================================================================
    // handleSubscribe — channel state init, Y.Doc hydration, subscriber mgmt
    // ===================================================================

    async handleSubscribe(clientId, { channel }) {
        if (!this._validateChannel(channel)) {
            this.sendError(clientId, 'Channel name must be a string between 1 and 50 characters');
            return;
        }

        try {
            // Auth check via shared interceptor
            if (!enforceChannelPermission(this, clientId, channel)) {
                return;
            }

            await this.messageRouter.subscribeToChannel(clientId, channel);

            // Cancel idle eviction if someone is subscribing
            this.evictionManager.cancelEviction(channel);

            // Initialize or reuse channel state
            let state = this.channelStates.get(channel);
            if (!state) {
                // R2 bug #7: hydrated=false until hydrateYDoc resolves so
                // remote updates that race the await get buffered, not dropped.
                state = { ydoc: new Y.Doc(), operationsSinceSnapshot: 0, subscriberCount: 0, hydrated: false };
                this.channelStates.set(channel, state);

                try {
                    // Hydrate Y.Doc: Redis hot-cache first, then DynamoDB
                    await this.snapshotManager.hydrateYDoc(channel, state);
                } finally {
                    // Mark hydrated even if hydration errored — the Y.Doc is
                    // still a valid empty doc and we don't want to permanently
                    // route remote updates through the buffer.
                    state.hydrated = true;
                    this._drainPendingRemoteUpdates(channel, state);
                }
            }
            state.subscriberCount++;

            // Send confirmation
            this.sendToClient(clientId, {
                type: 'crdt',
                action: 'subscribed',
                channel,
                timestamp: new Date().toISOString()
            });

            // Push current state to reconnecting client (CRDT-02: reconnect recovery)
            try {
                const stateUpdate = Y.encodeStateAsUpdate(state.ydoc);
                if (stateUpdate.byteLength > 0) {
                    this.sendToClient(clientId, {
                        type: 'crdt:snapshot',
                        channel,
                        snapshot: Buffer.from(stateUpdate).toString('base64'),
                        timestamp: new Date().toISOString(),
                    });
                    this.logger.info(`Y.Doc state pushed to client ${clientId} for channel ${channel}`);
                }
            } catch (syncError) {
                this.logger.error(`Failed to push Y.Doc state for ${channel} to ${clientId}:`, syncError.message);
            }

            // Track document presence
            this.presenceService.addClient(clientId, channel);

            this.logger.info(`Client ${clientId} subscribed to CRDT channel: ${channel}`);
        } catch (error) {
            this.logger.error(`Error subscribing to channel ${channel} for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to subscribe to channel');
        }
    }

    // ===================================================================
    // handleUpdate — apply Y.js update, batch operations, broadcast
    // ===================================================================

    async handleUpdate(clientId, { channel, update }) {
        if (!this._validateChannel(channel)) {
            this.sendError(clientId, 'Channel name must be a string between 1 and 50 characters');
            return;
        }
        if (!update || typeof update !== 'string') {
            this.sendError(clientId, 'Update payload must be a base64 string');
            return;
        }

        try {
            let state = this.channelStates.get(channel);
            if (!state) {
                // No async hydrate happens on this path, so mark hydrated=true
                // immediately so any remote update that races us still applies
                // directly rather than getting buffered indefinitely.
                state = { ydoc: new Y.Doc(), operationsSinceSnapshot: 0, subscriberCount: 0, hydrated: true };
                this.channelStates.set(channel, state);
                // Drain any remote updates that arrived for this channel
                // before the state existed (no subscribers had hydrated yet).
                this._drainPendingRemoteUpdates(channel, state);
            }

            // Apply update to the channel's Y.Doc (proper CRDT merge)
            const updateBytes = new Uint8Array(Buffer.from(update, 'base64'));
            Y.applyUpdate(state.ydoc, updateBytes);
            state.operationsSinceSnapshot++;

            // Snapshot trigger: immediate after N ops, debounced otherwise
            if (state.operationsSinceSnapshot >= config.OPERATIONS_BEFORE_SNAPSHOT) {
                await this.snapshotManager.writeSnapshot(channel);
            } else {
                this.snapshotManager.scheduleDebouncedSnapshot(channel);
            }

            // Update Redis hot-cache (non-blocking)
            const latestState = Y.encodeStateAsUpdate(state.ydoc);
            if (latestState.byteLength > 0) {
                this.snapshotManager.saveSnapshotToRedis(channel, Buffer.from(latestState).toString('base64'))
                    .catch(err => this.logger.error(`Non-blocking Redis cache update failed for ${channel}:`, err.message));
            }

            // Batch the operation for broadcast (DC drives the window timer +
            // flush; merge hook squashes buffered Y.js updates).
            this.operationCoalescer.buffer(channel, { update, senderClientId: clientId });

            this.logger.debug(`CRDT update batched for channel ${channel} from client ${clientId}`);
        } catch (error) {
            this.logger.error(`Error handling CRDT update for channel ${channel}:`, error);
            this.sendError(clientId, 'Failed to process CRDT update');
        }
    }

    // ===================================================================
    // handleUnsubscribe — decrement subscribers, cleanup
    // ===================================================================

    async handleUnsubscribe(clientId, { channel }) {
        if (!channel) {
            this.sendError(clientId, 'Channel name is required');
            return;
        }

        try {
            const state = this.channelStates.get(channel);
            if (state) {
                state.subscriberCount--;
                if (state.subscriberCount <= 0) {
                    state.subscriberCount = 0;
                    if (state.operationsSinceSnapshot > 0) {
                        await this.snapshotManager.writeSnapshot(channel);
                    }
                    this.evictionManager.startEviction(channel, this._evictionCallback);
                }
            }

            await this.messageRouter.unsubscribeFromChannel(clientId, channel);
            this.presenceService.removeClient(clientId, channel);

            this.sendToClient(clientId, {
                type: 'crdt',
                action: 'unsubscribed',
                channel,
                timestamp: new Date().toISOString()
            });

            this.logger.info(`Client ${clientId} unsubscribed from CRDT channel: ${channel}`);
        } catch (error) {
            this.logger.error(`Error unsubscribing from channel ${channel} for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to unsubscribe from channel');
        }
    }

    // ===================================================================
    // handleGetSnapshot — auth check + delegate to SnapshotManager
    // ===================================================================

    async handleGetSnapshot(clientId, { channel }) {
        if (!channel || typeof channel !== 'string') {
            this.sendError(clientId, 'Channel name is required');
            return;
        }

        try {
            // Auth check via shared interceptor
            if (!enforceChannelPermission(this, clientId, channel)) {
                return;
            }

            const snapshot = await this.snapshotManager.retrieveLatestSnapshot(channel);

            this.sendToClient(clientId, {
                type: 'crdt:snapshot',
                channel,
                snapshot: snapshot.data,
                timestamp: snapshot.timestamp,
                age: snapshot.timestamp ? Date.now() - snapshot.timestamp : null
            });

            this.logger.debug(`Snapshot retrieved for channel ${channel}, timestamp: ${snapshot.timestamp}`);
        } catch (error) {
            this.logger.error(`Error handling getSnapshot for channel ${channel}:`, error);
            this.sendError(clientId, 'Failed to retrieve snapshot');
        }
    }

    // ===================================================================
    // handleAwareness — delegate to AwarenessCoalescer + presence backfill
    // ===================================================================

    async handleAwareness(clientId, { channel, update, idle }) {
        this.logger.info(`[awareness-entry] client=${clientId} channel=${channel} hasUpdate=${!!update} idle=${idle} isDoc=${channel?.startsWith?.('doc:')}`);

        if (!this._validateChannel(channel)) {
            this.sendError(clientId, 'Channel name must be a string between 1 and 50 characters');
            return;
        }
        if (!update || typeof update !== 'string') {
            this.sendError(clientId, 'Awareness update must be a base64 string');
            return;
        }

        try {
            // Backfill presence map for doc: channels (e.g. after pod restart)
            if (channel.startsWith('doc:')) {
                if (!this.presenceService.hasClient(clientId, channel)) {
                    this.logger.info(`[presence-backfill] Adding ${clientId} to presence for ${channel}`);
                    this.presenceService.addClient(clientId, channel);
                }

                // Update idle state if provided
                if (typeof idle === 'boolean') {
                    this.presenceService.setIdle(clientId, channel, idle);
                }
            }

            // Buffer awareness update for coalescing
            this.awarenessCoalescer.bufferUpdate(clientId, channel, update);

            this.logger.debug(`Awareness buffered for channel ${channel} from client ${clientId}`);
        } catch (error) {
            this.logger.error(`Error buffering awareness for channel ${channel}:`, error);
        }
    }

    // ===================================================================
    // onClientDisconnect — presence + decrement subscribers
    // ===================================================================

    async handleDisconnect(clientId) {
        return this.onClientDisconnect(clientId);
    }

    async onClientDisconnect(clientId) {
        const clientData = this.messageRouter?.getClientData(clientId);
        if (clientData && clientData.channels) {
            for (const channel of clientData.channels) {
                const state = this.channelStates.get(channel);
                if (state) {
                    state.subscriberCount--;
                    if (state.subscriberCount <= 0) {
                        state.subscriberCount = 0;
                        if (state.operationsSinceSnapshot > 0) {
                            try {
                                await this.snapshotManager.writeSnapshot(channel);
                            } catch (err) {
                                this.logger.error(`Error writing snapshot on disconnect for channel ${channel}:`, err.message);
                            }
                        }
                        this.evictionManager.startEviction(channel, this._evictionCallback);
                    }
                }
            }
        }

        this.presenceService.removeAllForClient(clientId);

        // Prune buffered awareness state so the next coalescer flush doesn't
        // re-broadcast the disconnected client's last cursor (ghost-cursor fix).
        this.awarenessCoalescer.removeClient(clientId);

        this.logger.debug(`Client ${clientId} disconnected from CRDT service`);
    }

    // Flush handler invoked by DC's UpdateCoalescer. After `merge`, items has
    // length 1 (the merged frame).
    async _broadcastCoalescedOps(channel, items) {
        if (!items || items.length === 0) return;
        const { update, senderClientId, count } = items[0];
        try {
            await this.messageRouter.sendToChannel(channel, {
                type: 'crdt:update', channel, update,
            }, senderClientId);
            this.logger.debug(`Broadcasted ${count || 1} CRDT operation(s) for channel ${channel}`);
        } catch (error) {
            this.logger.error(`Error broadcasting CRDT operations for channel ${channel}:`, error);
        }
    }

    // ===================================================================
    // Periodic snapshot sweep
    // ===================================================================

    async _writePeriodicSnapshots() {
        for (const [channelId, state] of this.channelStates.entries()) {
            if (state.operationsSinceSnapshot > 0) {
                await this.snapshotManager.writeSnapshot(channelId);
            }
        }
    }

    // ===================================================================
    // Utility / messaging helpers
    // ===================================================================

    _validateChannel(channel) {
        return typeof channel === 'string' && channel.length > 0 && channel.length <= 50;
    }

    /**
     * Require that the requesting client is authenticated (has userContext).
     * Returns true if authorized, false if not (and sends an error to the client).
     *
     * @param {string} clientId
     * @param {string} actionName - for logging
     * @returns {boolean}
     */
    _requireAuth(clientId, actionName) {
        const clientData = this.messageRouter.getClientData(clientId);
        if (!clientData || !clientData.userContext) {
            this.logger.warn(`Unauthorized ${actionName} attempt from client ${clientId} — no userContext`);
            this.sendError(clientId, `Authentication required for ${actionName}`, ErrorCodes.AUTH_FAILED);
            return false;
        }
        return true;
    }

    sendToClient(clientId, message) {
        if (this.messageRouter) {
            this.messageRouter.sendToClient(clientId, message);
        } else {
            this.logger.warn(`Cannot send message to client ${clientId}: no message router`);
        }
    }

    sendError(clientId, message, errorCode = ErrorCodes.SERVICE_INTERNAL_ERROR) {
        const errorResponse = createErrorResponse(errorCode, message, {
            service: 'crdt',
            clientId,
        });
        this.sendToClient(clientId, {
            type: 'error',
            service: 'crdt',
            ...errorResponse,
        });
        if (this.metricsCollector) {
            this.metricsCollector.recordError(errorCode);
        }
    }

    // ===================================================================
    // Lifecycle
    // ===================================================================

    async shutdown() {
        if (this.periodicSnapshotTimer) {
            clearInterval(this.periodicSnapshotTimer);
        }

        // Drop pending operation batches + cancel DC timers
        this.operationCoalescer.cancelAll();

        // Delegate sub-service shutdown
        this.awarenessCoalescer.shutdown();
        this.evictionManager.shutdown();

        // Flush pending debounced snapshots (clears any active debounce timers)
        await this.snapshotManager.shutdown(this.channelStates);

        // Flush ALL remaining dirty channels (those without an active debounce timer
        // still need to persist their pending Y.Doc updates before the process exits).
        // Server.js owns the process.exit decision; this method must complete first.
        const pendingFlushes = [];
        for (const [channelId, state] of this.channelStates.entries()) {
            if (state && state.operationsSinceSnapshot > 0) {
                pendingFlushes.push(
                    this.snapshotManager.writeSnapshot(channelId).catch(err =>
                        this.logger.error(`Failed to flush snapshot for ${channelId} during shutdown:`, err.message)
                    )
                );
            }
        }
        if (pendingFlushes.length > 0) {
            await Promise.allSettled(pendingFlushes);
            this.logger.info(`Flushed ${pendingFlushes.length} dirty CRDT snapshots during shutdown`);
        }

        this.logger.info('CRDT service shut down');
    }

    getStats() {
        let pendingRemoteUpdatesTotal = 0;
        for (const buf of this.pendingRemoteUpdates.values()) {
            pendingRemoteUpdatesTotal += buf.length;
        }
        return {
            pendingBatches: this.operationCoalescer.pendingCount,
            pendingAwarenessBatches: this.awarenessCoalescer.pendingCount,
            idleEvictionTimers: this.evictionManager.pendingCount,
            activeChannels: this.channelStates.size,
            trackedPresenceChannels: this.presenceService.channelCount,
            pendingRemoteUpdateChannels: this.pendingRemoteUpdates.size,
            pendingRemoteUpdatesTotal,
        };
    }
}

module.exports = CRDTService;
