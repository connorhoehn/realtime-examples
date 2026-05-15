// services/reaction-service.ts
/**
 * Unified Reaction Service - Handles emoji reactions and visual effects
 * Supports both local and distributed modes based on configuration
 */

import { enforceChannelPermission } from './authz-interceptor';
import { ErrorCodes, createErrorResponse } from '../utils/error-codes';
import { REACTION_MAX_HISTORY, MAX_CHANNEL_NAME_LENGTH } from '../config/constants';

class ReactionService {
    messageRouter: any;
    logger: any;
    metricsCollector: any;
    clientChannels: Map<string, Set<string>>;
    reactionHistory: Map<string, any[]>;
    maxHistorySize: number;
    isDistributed: boolean;
    availableReactions: Record<string, { name: string; effect: string }>;
    _ownershipHandlersRegistered: boolean;

    constructor(messageRouter: any, logger: any, metricsCollector: any = null) {
        this.messageRouter = messageRouter;
        this.logger = logger;
        this.metricsCollector = metricsCollector;

        // Local state management
        this.clientChannels = new Map(); // clientId -> Set of channels
        this.reactionHistory = new Map(); // channel -> Array of recent reactions
        this.maxHistorySize = REACTION_MAX_HISTORY;

        // Configuration
        this.isDistributed = !!messageRouter; // If messageRouter exists, we're in distributed mode

        // Available reactions with their effects
        this.availableReactions = {
            '❤️': { name: 'heart', effect: 'pulse-red' },
            '😂': { name: 'laugh', effect: 'shake' },
            '👍': { name: 'thumbs-up', effect: 'bounce-green' },
            '👎': { name: 'thumbs-down', effect: 'bounce-red' },
            '😮': { name: 'wow', effect: 'zoom' },
            '😢': { name: 'sad', effect: 'fade-blue' },
            '😡': { name: 'angry', effect: 'shake-red' },
            '🎉': { name: 'party', effect: 'confetti' },
            '🔥': { name: 'fire', effect: 'flicker-orange' },
            '⚡': { name: 'lightning', effect: 'flash-yellow' },
            '💯': { name: 'hundred', effect: 'spin-gold' },
            '🚀': { name: 'rocket', effect: 'fly-up' }
        };

        // Wave 4c: track whether ownership cleanup handlers have been
        // registered so registration is idempotent across calls.
        this._ownershipHandlersRegistered = false;
        this._registerOwnershipHandlers();
    }

    /**
     * Discard transient in-memory reaction-aggregator state for a room.
     * Reactions are ephemeral by design — there is no persisted store to
     * preserve. Drops the recent-reaction history list for the channel.
     *
     * @param roomId - channel id (rooms map 1:1 to channels here)
     * @private
     */
    async _cleanupRoom(roomId: string) {
        if (!roomId) return;
        const had = this.reactionHistory.delete(roomId);
        this.logger.info(
            `reaction-service flushed transient reaction state for roomId ${roomId}` +
                (had ? '' : ' (no state present)')
        );
    }

    /**
     * Register cleanup handlers with the ownership-cleanup-coordinator.
     * Idempotent.
     *
     * @private
     */
    _registerOwnershipHandlers() {
        if (this._ownershipHandlersRegistered) return;

        try {
            // eslint-disable-next-line global-require
            const { getOwnershipCleanupCoordinator } = require('../services/ownership-cleanup-coordinator') as any;
            const coordinator = getOwnershipCleanupCoordinator();
            coordinator.registerCleanupHandler('reactions', {
                onLost: async (roomId: string) => this._cleanupRoom(roomId),
                onGained: async (roomId: string) => {
                    // Reactions are ephemeral — no hydrate semantics.
                    this.logger.debug(
                        `reaction-service ownership gained for roomId ${roomId} (no-op; reactions don't hydrate)`
                    );
                },
            });
            this._ownershipHandlersRegistered = true;
            this.logger.debug('reaction-service: registered ownership cleanup handlers');
        } catch (err: any) {
            this.logger.warn('reaction-service: failed to register ownership cleanup handlers', {
                error: err && err.message,
            });
        }
    }

    async handleAction(clientId: string, action: string, data: any) {
        try {
            switch (action) {
                case 'subscribe':
                    return await this.handleSubscribeToReactions(clientId, data);
                case 'unsubscribe':
                    return await this.handleUnsubscribeFromReactions(clientId, data);
                case 'send':
                    return await this.handleSendReaction(clientId, data);
                case 'getAvailable':
                    return await this.handleGetAvailableReactions(clientId);
                default:
                    this.sendError(clientId, `Unknown reaction action: ${action}`);
            }
        } catch (error: any) {
            this.logger.error(`Error handling reaction action ${action} for client ${clientId}:`, error);
            this.sendError(clientId, 'Internal server error');
        }
    }

    async handleSubscribeToReactions(clientId: string, { channel }: { channel: string }) {
        if (!channel) {
            this.sendError(clientId, 'Channel name is required');
            return;
        }

        // Validate channel name
        if (typeof channel !== 'string' || channel.length === 0 || channel.length > MAX_CHANNEL_NAME_LENGTH) {
            this.sendError(clientId, 'Channel name must be a string between 1 and 50 characters');
            return;
        }

        try {
            // Check channel authorization via shared interceptor
            if (!enforceChannelPermission(this, clientId, channel)) {
                return;
            }

            // Track client subscription
            if (!this.clientChannels.has(clientId)) {
                this.clientChannels.set(clientId, new Set());
            }
            this.clientChannels.get(clientId)!.add(channel);

            // Subscribe to channel updates via message router
            if (this.isDistributed) {
                await this.messageRouter.subscribeToChannel(clientId, `reactions:${channel}`);
            }

            this.sendSuccess(clientId, 'reaction_subscribed', {
                channel,
                message: `Subscribed to reactions in channel: ${channel}`,
                availableReactions: Object.keys(this.availableReactions)
            });

            this.logger.info(`Client ${clientId} subscribed to reactions in channel: ${channel}`);
        } catch (error: any) {
            this.logger.error(`Error subscribing to reactions for client ${clientId}:`, error);
            this.sendError(clientId, 'Failed to subscribe to reactions');
        }
    }

    async handleUnsubscribeFromReactions(clientId: string, { channel }: { channel: string }) {
        if (!channel) {
            this.sendError(clientId, 'Channel name is required');
            return;
        }

        const clientChannelSet = this.clientChannels.get(clientId);
        if (clientChannelSet) {
            clientChannelSet.delete(channel);
            if (clientChannelSet.size === 0) {
                this.clientChannels.delete(clientId);
            }
        }

        // Unsubscribe from channel updates via message router
        if (this.isDistributed) {
            await this.messageRouter.unsubscribeFromChannel(clientId, `reactions:${channel}`);
        }

        this.sendSuccess(clientId, 'reaction_unsubscribed', {
            channel,
            message: `Unsubscribed from reactions in channel: ${channel}`
        });

        this.logger.info(`Client ${clientId} unsubscribed from reactions in channel: ${channel}`);
    }

    async handleSendReaction(clientId: string, { channel, emoji, position = null, metadata = {} }: { channel: string; emoji: string; position?: any; metadata?: any }) {
        if (!channel || !emoji) {
            this.sendError(clientId, 'Channel and emoji are required');
            return;
        }

        // Validate emoji is in available reactions
        if (!this.availableReactions[emoji]) {
            this.sendError(clientId, 'Invalid emoji reaction');
            return;
        }

        const reaction = {
            id: this.generateReactionId(),
            clientId,
            channel,
            emoji,
            effect: this.availableReactions[emoji].effect,
            position,
            metadata,
            timestamp: new Date().toISOString()
        };

        // Store in local history
        if (!this.reactionHistory.has(channel)) {
            this.reactionHistory.set(channel, []);
        }
        const history = this.reactionHistory.get(channel)!;
        history.push(reaction);

        // Keep history size manageable
        if (history.length > this.maxHistorySize) {
            history.shift();
        }

        // Broadcast reaction to all subscribers in the channel
        const reactionMessage = {
            type: 'reaction',
            action: 'reaction_received',
            data: reaction
        };

        if (this.isDistributed) {
            // Distribute to all nodes with clients in this channel
            await this.messageRouter.sendToChannel(`reactions:${channel}`, reactionMessage);
        } else {
            // Local mode - broadcast to local clients
            this.broadcastToLocalChannel(channel, reactionMessage);
        }

        // Send confirmation to sender
        this.sendSuccess(clientId, 'reaction_sent', {
            reactionId: reaction.id,
            emoji,
            channel,
            timestamp: reaction.timestamp
        });

        this.logger.info(`Client ${clientId} sent reaction ${emoji} in channel: ${channel}`);
    }

    async handleGetAvailableReactions(clientId: string) {
        this.sendSuccess(clientId, 'available_reactions', {
            reactions: this.availableReactions
        });
    }

    generateReactionId(): string {
        return `reaction_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    broadcastToLocalChannel(channel: string, message: any) {
        // In local mode, find all clients subscribed to this channel and send message
        for (const [clientId, channels] of this.clientChannels.entries()) {
            if (channels.has(channel)) {
                this.sendToClient(clientId, message);
            }
        }
    }

    sendToClient(clientId: string, message: any) {
        if (this.messageRouter && this.messageRouter.sendToLocalClient) {
            this.messageRouter.sendToLocalClient(clientId, message);
        }
    }

    sendSuccess(clientId: string, action: string, data: any) {
        this.sendToClient(clientId, {
            type: 'reaction',
            action,
            success: true,
            data
        });
    }

    sendError(clientId: string, message: string, errorCode: any = ErrorCodes.SERVICE_INTERNAL_ERROR) {
        const errorResponse = createErrorResponse(errorCode, message, {
            service: 'reaction',
            clientId,
        });

        this.sendToClient(clientId, {
            type: 'error',
            service: 'reaction',
            ...errorResponse,
        });

        // Record error metric
        if (this.metricsCollector) {
            this.metricsCollector.recordError(errorCode);
        }
    }

    // Clean up when a client disconnects
    async handleDisconnect(clientId: string) {
        const clientChannelSet = this.clientChannels.get(clientId);
        if (clientChannelSet) {
            // Unsubscribe from all channels
            for (const channel of clientChannelSet) {
                if (this.isDistributed) {
                    await this.messageRouter.unsubscribeFromChannel(clientId, `reactions:${channel}`);
                }
            }
            this.clientChannels.delete(clientId);
        }

        this.logger.debug(`Cleaned up reactions for disconnected client: ${clientId}`);
    }

    // Get service statistics
    getStats() {
        const totalReactions = Array.from(this.reactionHistory.values())
            .reduce((sum, history) => sum + history.length, 0);

        return {
            connectedClients: this.clientChannels.size,
            activeChannels: this.reactionHistory.size,
            totalReactions,
            availableReactionsCount: Object.keys(this.availableReactions).length
        };
    }
}

export = ReactionService;
