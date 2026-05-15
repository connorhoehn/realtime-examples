// services/cursor-service.ts
/**
 * Unified Cursor Service - Handles real-time cursor position sharing
 * Supports both local and distributed modes based on configuration
 * Enhanced with multi-mode support for different cursor tracking types
 */

import { enforceChannelPermission } from './authz-interceptor';
import { ErrorCodes, createErrorResponse } from '../utils/error-codes';
import {
    CURSOR_THROTTLE_INTERVAL_MS,
    CURSOR_TTL_MS,
    CURSOR_CLEANUP_INTERVAL_MS,
} from '../config/constants';

interface CursorModeConfig {
    name: string;
    description: string;
    requiredFields: string[];
    optionalFields: string[];
}

class CursorService {
    messageRouter: any;
    logger: any;
    metricsCollector: any;
    clientCursors: Map<string, any>;
    channelCursors: Map<string, Map<string, any>>;
    cursorUpdateThrottle: Map<string, number>;
    throttleInterval: number;
    cursorTTL: number;
    cleanupInterval: number;
    cleanupTimer: any;
    isDistributed: boolean;
    supportedModes: Record<string, CursorModeConfig>;
    _ownershipHandlersRegistered: boolean;

    constructor(messageRouter: any, logger: any, metricsCollector: any = null) {
        this.messageRouter = messageRouter;
        this.logger = logger;
        this.metricsCollector = metricsCollector;
        // Local state management
        this.clientCursors = new Map(); // clientId -> cursor data
        this.channelCursors = new Map(); // channel -> Map of clientId -> cursor data
        this.cursorUpdateThrottle = new Map(); // clientId -> last update timestamp
        this.throttleInterval = CURSOR_THROTTLE_INTERVAL_MS;

        // TTL mechanism for cursor cleanup
        this.cursorTTL = CURSOR_TTL_MS;
        this.cleanupInterval = CURSOR_CLEANUP_INTERVAL_MS;
        this.startCleanupTimer();

        // Configuration
        this.isDistributed = !!messageRouter; // If messageRouter exists, we're in distributed mode

        // Supported cursor modes
        this.supportedModes = {
            'freeform': {
                name: 'Freeform Cursor',
                description: 'Traditional mouse cursor tracking (Miro, Figma)',
                requiredFields: ['x', 'y'],
                optionalFields: ['viewport', 'zoom']
            },
            'table': {
                name: 'Table Cell Cursor',
                description: 'Cell-based cursor tracking (Excel, Sheets)',
                requiredFields: ['row', 'col'],
                optionalFields: ['sheet', 'range']
            },
            'text': {
                name: 'Text Position Cursor',
                description: 'Text position tracking (Google Docs, Word)',
                requiredFields: ['position'],
                optionalFields: ['paragraph', 'line', 'selection']
            },
            'canvas': {
                name: 'Canvas Cursor',
                description: 'Canvas-based cursor tracking with tools',
                requiredFields: ['x', 'y'],
                optionalFields: ['tool', 'brush', 'layer']
            }
        };

        // Wave 4c: track whether ownership cleanup handlers have been
        // registered so registration is idempotent across calls.
        this._ownershipHandlersRegistered = false;
        this._registerOwnershipHandlers();
    }

    /**
     * Discard cursor positions and the active cursor map for a room.
     * Drops the channel's cursor map (channelCursors[roomId]) and the
     * matching per-client cursor entries from clientCursors and from the
     * throttle map for any clients whose only known channel was this room.
     * Cursors are ephemeral — there is no persisted store to preserve.
     *
     * @param roomId - channel id (rooms map 1:1 to channels here)
     * @private
     */
    async _cleanupRoom(roomId: string) {
        if (!roomId) return;

        const channelCursorMap = this.channelCursors.get(roomId);
        let cleared = 0;
        if (channelCursorMap) {
            cleared = channelCursorMap.size;
            // Strip per-client entries that point at this room. Each client
            // is tracked in clientCursors with a single `channel` field;
            // only delete that entry if it matches this room.
            for (const clientId of channelCursorMap.keys()) {
                const c = this.clientCursors.get(clientId);
                if (c && c.channel === roomId) {
                    this.clientCursors.delete(clientId);
                    this.cursorUpdateThrottle.delete(clientId);
                }
            }
            this.channelCursors.delete(roomId);
        }

        this.logger.info(
            `cursor-service flushed cursor state for roomId ${roomId} (${cleared} cursor(s) cleared)`
        );
    }

    /**
     * Register cleanup handlers with the ownership-cleanup-coordinator.
     * Idempotent. When the ownership feature flag is off, the coordinator's
     * start() is a no-op so the handler is never invoked and behavior is
     * byte-identical to today.
     *
     * @private
     */
    _registerOwnershipHandlers() {
        if (this._ownershipHandlersRegistered) return;

        try {
            // eslint-disable-next-line global-require
            const { getOwnershipCleanupCoordinator } = require('../services/ownership-cleanup-coordinator') as any;
            const coordinator = getOwnershipCleanupCoordinator();
            coordinator.registerCleanupHandler('cursors', {
                onLost: async (roomId: string) => this._cleanupRoom(roomId),
                onGained: async (roomId: string) => {
                    // Cursors are ephemeral — no hydrate semantics.
                    this.logger.debug(
                        `cursor-service ownership gained for roomId ${roomId} (no-op; cursors don't hydrate)`
                    );
                },
            });
            this._ownershipHandlersRegistered = true;
            this.logger.debug('cursor-service: registered ownership cleanup handlers');
        } catch (err: any) {
            this.logger.warn('cursor-service: failed to register ownership cleanup handlers', {
                error: err && err.message,
            });
        }
    }

    async handleAction(clientId: string, action: string, data: any) {
        const startTime = Date.now();
        try {
            switch (action) {
                case 'update':
                    return await this.handleUpdateCursor(clientId, data);
                case 'subscribe':
                    return await this.handleSubscribeCursors(clientId, data);
                case 'unsubscribe':
                    return await this.handleUnsubscribeCursors(clientId, data);
                case 'get':
                    return await this.handleGetCursors(clientId, data);
                case 'modes':
                    return await this.handleGetModes(clientId, data);
                default:
                    this.sendError(clientId, `Unknown cursor action: ${action}`);
            }
        } catch (error: any) {
            this.logger.error(`Error handling cursor action ${action} for client ${clientId}:`, error);
            this.sendError(clientId, 'Internal server error');
        } finally {
            const duration = Date.now() - startTime;
            this.logger.info(`[cursor] ${action}`, { clientId, channel: data.channel, duration });
            if (duration > 500) {
                this.logger.warn(`Slow message handler: cursor/${action} took ${duration}ms`, { clientId });
            }
        }
    }

    async handleUpdateCursor(clientId: string, { channel, position, metadata = {}, mode = 'freeform' }: { channel: string; position: any; metadata?: any; mode?: string }) {
        if (!channel || !position) {
            this.sendError(clientId, 'Channel and position are required');
            return;
        }

        // Extract mode from metadata if available, otherwise use the top-level mode parameter
        const effectiveMode = (metadata as any).mode || mode;

        // Validate mode
        if (!this.supportedModes[effectiveMode]) {
            this.sendError(clientId, `Unsupported cursor mode: ${effectiveMode}. Supported modes: ${Object.keys(this.supportedModes).join(', ')}`);
            return;
        }

        // Validate position structure based on mode
        if (!this.validatePositionForMode(position, effectiveMode)) {
            const modeConfig = this.supportedModes[effectiveMode];
            this.sendError(clientId, `Invalid position for mode ${effectiveMode}. Required fields: ${modeConfig.requiredFields.join(', ')}`);
            return;
        }

        // Throttle cursor updates to prevent spam
        if (!this.shouldUpdateCursor(clientId)) {
            return; // Ignore this update due to throttling
        }

        const cursorData = {
            clientId,
            channel,
            position,
            metadata: {
                ...(metadata as any),
                mode: effectiveMode,
                userInitials: (metadata as any).userInitials || this.generateInitials(clientId),
                userColor: (metadata as any).userColor || this.generateUserColor(clientId)
            },
            timestamp: new Date().toISOString()
        };

        // Store cursor data in Redis or local memory
        await this.storeCursorData(clientId, channel, cursorData);

        // Broadcast cursor update to channel subscribers
        await this.broadcastCursorUpdate(channel, cursorData, clientId);

        this.logger.info(`Cursor updated for client ${clientId} in channel ${channel} (mode: ${effectiveMode})`);
    }

    async storeCursorData(clientId: string, channel: string, cursorData: any) {
        this.storeLocalCursorData(clientId, channel, cursorData);
    }

    storeLocalCursorData(clientId: string, channel: string, cursorData: any) {
        // Store cursor data locally (fallback)
        this.clientCursors.set(clientId, cursorData);

        // Store in channel cursors
        if (!this.channelCursors.has(channel)) {
            this.channelCursors.set(channel, new Map());
        }
        this.channelCursors.get(channel)!.set(clientId, cursorData);
    }

    validatePositionForMode(position: any, mode: string): boolean {
        const modeConfig = this.supportedModes[mode];
        if (!modeConfig) return false;

        // Check if all required fields are present
        for (const field of modeConfig.requiredFields) {
            if (position[field] === undefined || position[field] === null) {
                return false;
            }
        }

        // Validate field types based on mode
        switch (mode) {
            case 'freeform':
            case 'canvas':
                return typeof position.x === 'number' && typeof position.y === 'number';
            case 'table':
                return typeof position.row === 'number' && typeof position.col === 'number' &&
                       position.row >= 0 && position.col >= 0;
            case 'text':
                return typeof position.position === 'number' && position.position >= 0;
            default:
                return false;
        }
    }

    generateInitials(clientId: string): string {
        // Generate initials from clientId (first 2 chars, uppercase)
        return clientId.substring(0, 2).toUpperCase();
    }

    generateUserColor(clientId: string): string {
        // Generate consistent color based on clientId
        const colors = [
            '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FECA57',
            '#FF9FF3', '#54A0FF', '#5F27CD', '#00D2D3', '#FF9F43',
            '#1DD1A1', '#F368E0', '#3742FA', '#2F3542', '#FF3838'
        ];
        let hash = 0;
        for (let i = 0; i < clientId.length; i++) {
            hash = clientId.charCodeAt(i) + ((hash << 5) - hash);
        }
        return colors[Math.abs(hash) % colors.length];
    }

    async handleGetModes(clientId: string, _data: any) {
        this.sendToClient(clientId, {
            type: 'cursor',
            action: 'modes',
            modes: this.supportedModes,
            timestamp: new Date().toISOString()
        });

        this.logger.debug(`Sent cursor modes to client ${clientId}`);
    }

    async handleSubscribeCursors(clientId: string, { channel }: { channel: string }) {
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
                // In distributed mode, subscribe to Redis channel
                await this.messageRouter.subscribeToChannel(clientId, `cursor:${channel}`);
            }

            // Send current cursors in the channel
            const channelCursors = await this.getChannelCursors(channel);
            this.sendToClient(clientId, {
                type: 'cursor',
                action: 'subscribed',
                channel,
                cursors: channelCursors,
                timestamp: new Date().toISOString()
            });

            this.logger.info(`Client ${clientId} subscribed to cursors for channel: ${channel}`);
        } catch (error: any) {
            this.logger.error(`Error subscribing to cursors for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to subscribe to cursors');
        }
    }

    async handleUnsubscribeCursors(clientId: string, { channel }: { channel: string }) {
        if (!channel) {
            this.sendError(clientId, 'Channel is required');
            return;
        }

        if (this.isDistributed) {
            // In distributed mode, unsubscribe from Redis channel
            await this.messageRouter.unsubscribeFromChannel(clientId, `cursor:${channel}`);
        }

        this.sendToClient(clientId, {
            type: 'cursor',
            action: 'unsubscribed',
            channel,
            timestamp: new Date().toISOString()
        });

        this.logger.info(`Client ${clientId} unsubscribed from cursors for channel: ${channel}`);
    }

    async handleGetCursors(clientId: string, { channel }: { channel: string }) {
        if (!channel) {
            this.sendError(clientId, 'Channel is required');
            return;
        }

        const channelCursors = await this.getChannelCursors(channel);
        this.sendToClient(clientId, {
            type: 'cursor',
            action: 'cursors',
            channel,
            cursors: channelCursors,
            timestamp: new Date().toISOString()
        });

        this.logger.debug(`Sent cursor list for channel ${channel} to client ${clientId}`);
    }

    shouldUpdateCursor(clientId: string): boolean {
        const now = Date.now();
        const lastUpdate = this.cursorUpdateThrottle.get(clientId) || 0;

        if (now - lastUpdate < this.throttleInterval) {
            return false; // Too frequent, ignore this update
        }

        this.cursorUpdateThrottle.set(clientId, now);
        return true;
    }

    async getChannelCursors(channel: string): Promise<any[]> {
        return this.getLocalChannelCursors(channel);
    }

    getLocalChannelCursors(channel: string): any[] {
        const channelCursorMap = this.channelCursors.get(channel);
        if (!channelCursorMap) {
            return [];
        }

        return Array.from(channelCursorMap.values());
    }

    async broadcastCursorUpdate(channel: string, cursorData: any, excludeClientId: string) {
        const message = {
            type: 'cursor',
            action: 'update',
            channel,
            cursor: cursorData,
            timestamp: new Date().toISOString()
        };

        if (this.isDistributed) {
            // In distributed mode, publish to Redis channel
            await this.messageRouter.sendToChannel(
                `cursor:${channel}`,
                message,
                excludeClientId
            );
        } else {
            // In local mode, broadcast directly to local clients
            await this.broadcastToLocalClients(channel, message, excludeClientId);
        }
    }

    async broadcastToLocalClients(_channel: string, _message: any, _excludeClientId?: string) {
        // This method would need to be implemented if we support local-only mode
        // For now, we'll assume we're always in distributed mode with messageRouter
        this.logger.warn('Local-only mode not implemented for cursor service');
    }

    sendToClient(clientId: string, message: any) {
        if (this.messageRouter) {
            this.messageRouter.sendToClient(clientId, message);
        } else {
            this.logger.warn(`Cannot send message to client ${clientId}: no message router`);
        }
    }

    sendError(clientId: string, message: string, errorCode: any = ErrorCodes.SERVICE_INTERNAL_ERROR) {
        const errorResponse = createErrorResponse(errorCode, message, {
            service: 'cursor',
            clientId,
        });

        this.sendToClient(clientId, {
            type: 'error',
            service: 'cursor',
            ...errorResponse,
        });

        // Record error metric
        if (this.metricsCollector) {
            this.metricsCollector.recordError(errorCode);
        }
    }

    // Client lifecycle methods
    async onClientConnect(clientId: string) {
        this.logger.debug(`Client ${clientId} connected to cursor service`);
    }

    async onClientDisconnect(clientId: string) {
        // Clean up client data from Redis or local storage
        await this.removeCursorData(clientId);

        // Clean up throttle data
        this.cursorUpdateThrottle.delete(clientId);

        this.logger.debug(`Client ${clientId} disconnected from cursor service`);
    }

    async removeCursorData(clientId: string) {
        await this.removeLocalCursorData(clientId);
    }

    async removeLocalCursorData(clientId: string) {
        // Clean up client data locally
        const clientCursor = this.clientCursors.get(clientId);
        if (clientCursor) {
            const { channel } = clientCursor;

            // Remove from client cursors
            this.clientCursors.delete(clientId);

            // Remove from channel cursors
            const channelCursorMap = this.channelCursors.get(channel);
            if (channelCursorMap) {
                channelCursorMap.delete(clientId);

                // If channel is empty, remove it
                if (channelCursorMap.size === 0) {
                    this.channelCursors.delete(channel);
                }

                // Broadcast cursor removal to channel
                await this.broadcastCursorRemoval(channel, clientId);
            }
        }
    }

    async broadcastCursorRemoval(channel: string, clientId: string) {
        const message = {
            type: 'cursor',
            action: 'remove',
            channel,
            clientId,
            timestamp: new Date().toISOString()
        };

        if (this.isDistributed) {
            await this.messageRouter.sendToChannel(`cursor:${channel}`, message);
        } else {
            await this.broadcastToLocalClients(channel, message);
        }
    }

    // Service lifecycle methods
    async shutdown() {
        // Clear cleanup timer
        if (this.cleanupTimer) {
            clearInterval(this.cleanupTimer);
            this.cleanupTimer = null;
        }

        // Clear all data
        this.clientCursors.clear();
        this.channelCursors.clear();
        this.cursorUpdateThrottle.clear();

        this.logger.info('Cursor service shut down');
    }

    // TTL cleanup mechanism
    startCleanupTimer() {
        this.cleanupTimer = setInterval(() => {
            this.cleanupStaleData();
        }, this.cleanupInterval);
        if (this.cleanupTimer.unref) this.cleanupTimer.unref();
    }

    cleanupStaleData() {
        const now = Date.now();
        const staleCursors: string[] = [];

        // Find stale cursors
        for (const [clientId, cursorData] of this.clientCursors) {
            const cursorAge = now - new Date(cursorData.timestamp).getTime();
            if (cursorAge > this.cursorTTL) {
                staleCursors.push(clientId);
            }
        }

        // Remove stale cursors
        for (const clientId of staleCursors) {
            this.logger.debug(`Removing stale cursor data for client ${clientId}`);
            this.removeStaleClientCursor(clientId);
        }

        if (staleCursors.length > 0) {
            this.logger.info(`Cleaned up ${staleCursors.length} stale cursor(s)`);
        }
    }

    async removeStaleClientCursor(clientId: string) {
        const clientCursor = this.clientCursors.get(clientId);
        if (clientCursor) {
            const { channel } = clientCursor;

            // Remove from client cursors
            this.clientCursors.delete(clientId);

            // Remove from channel cursors
            const channelCursorMap = this.channelCursors.get(channel);
            if (channelCursorMap) {
                channelCursorMap.delete(clientId);

                // If channel is empty, remove it
                if (channelCursorMap.size === 0) {
                    this.channelCursors.delete(channel);
                }

                // Broadcast cursor removal to channel
                await this.broadcastCursorRemoval(channel, clientId);
            }
        }

        // Clean up throttle data
        this.cursorUpdateThrottle.delete(clientId);
    }

    // Utility methods for debugging/monitoring
    getStats() {
        return {
            connectedClients: this.clientCursors.size,
            activeChannels: this.channelCursors.size,
            isDistributed: this.isDistributed
        };
    }
}

export = CursorService;
