// src/control-plane/control-plane-subscriber.ts
// Subscribes to operator-pushed RealtimeChannel CRD configs via DC v0.36
// ControlPlaneChannel and forwards them to MessageRouter for dynamic
// route registration.
//
// One subscription per configured channel is maintained; stop() cleanly
// unsubscribes all.

import { ControlPlaneChannel } from 'distributed-core';
import type { ReconcileAck } from 'distributed-core';
import type { RealtimeChannelConfig, ChannelPersistenceConfig } from './types';

export interface GatewayControlPlaneOptions {
  /** RedisPubSubManager instance (already started or not yet started). */
  pubSub: any;
  /** Raw Redis client for snapshot caching + version counters. Optional. */
  redisClient?: any;
  /** This gateway node's unique ID (from NodeManager.nodeId). */
  nodeId: string;
  /** MessageRouter instance — must expose registerChannelConfig(). */
  messageRouter: any;
  /** Pino-compatible logger. */
  logger: any;
  /**
   * ChannelAwareChatStore instance. When present, the subscriber calls
   * registerChannelTable(channel, tableName) whenever a ChatRoom config
   * includes a per-channel DDB table override.
   *
   * Optional: chat feature may be disabled or not yet initialized.
   */
  chatStore?: {
    registerChannelTable(channel: string, tableName: string): void;
    unregisterChannel(channel: string): void;
  };
}

/**
 * GatewayControlPlane — thin adapter between DC ControlPlaneChannel and the
 * gateway's MessageRouter.
 *
 * Usage:
 *   const cp = new GatewayControlPlane({ pubSub, nodeId, messageRouter, logger });
 *   await cp.start();
 *   // ... on shutdown:
 *   await cp.stop();
 */
export class GatewayControlPlane {
  private channel: ControlPlaneChannel;
  private subscriptions: Map<string, { unsubscribe: () => Promise<void> }> = new Map();

  constructor(private readonly opts: GatewayControlPlaneOptions) {
    // ControlPlaneChannel wraps the RedisPubSubManager and adds versioning,
    // snapshot caching (when redisClient present), and reconcile-ack routing.
    this.channel = new ControlPlaneChannel({
      pubSub: opts.pubSub,
      redisStore: opts.redisClient,
      localNodeId: opts.nodeId,
    });
  }

  /**
   * Start the control-plane channel and subscribe to RealtimeChannel configs.
   * Safe to call multiple times — ControlPlaneChannel.start() is idempotent
   * when the underlying pubSub is already started.
   */
  async start(): Promise<void> {
    await this.channel.start();

    // Subscribe to the operator's RealtimeChannel push topic.
    // The channel name `feature.realtime-channel.*` is a logical wildcard
    // in the naming convention; ControlPlaneChannel uses the literal string
    // as the Redis pub/sub key so we register the pattern-level subscription
    // here. Individual named channels can be subscribed by re-calling start()
    // with a specific channel string if needed.
    const topicKey = 'feature.realtime-channel.*';
    const sub = await this.channel.subscribe<RealtimeChannelConfig>(
      topicKey,
      async (payload): Promise<ReconcileAck> => {
        try {
          await this.handleRealtimeChannelConfig(payload.config);
          this.opts.logger.info('[control-plane] applied RealtimeChannel config', {
            channel: payload.channel,
            version: payload.version,
            name: payload.config?.name,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'applied',
          };
        } catch (e: unknown) {
          const message = e instanceof Error ? e.message : String(e);
          this.opts.logger.error('[control-plane] failed to apply RealtimeChannel config', {
            channel: payload.channel,
            version: payload.version,
            error: message,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'rejected',
            error: message,
          };
        }
      },
    );

    this.subscriptions.set('realtime-channel', sub);
    this.opts.logger.info('[control-plane] subscribed to feature.realtime-channel.*');
  }

  /**
   * Unsubscribe all active subscriptions and stop the channel.
   */
  async stop(): Promise<void> {
    for (const sub of this.subscriptions.values()) {
      try {
        await sub.unsubscribe();
      } catch (e: unknown) {
        this.opts.logger.warn('[control-plane] error during unsubscribe', {
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    this.subscriptions.clear();

    try {
      await this.channel.stop();
    } catch (e: unknown) {
      this.opts.logger.warn('[control-plane] error stopping ControlPlaneChannel', {
        error: e instanceof Error ? e.message : String(e),
      });
    }

    this.opts.logger.info('[control-plane] stopped');
  }

  /**
   * Apply a received RealtimeChannelConfig to the MessageRouter and, when
   * present, to the per-channel ChatStore router.
   */
  private async handleRealtimeChannelConfig(config: RealtimeChannelConfig): Promise<void> {
    this.opts.messageRouter.registerChannelConfig(config);

    // Per-channel ChatStore routing: if the config carries a DDB table name
    // in spec.persistence.tableName, register it so chat messages for this
    // channel are written to the correct table rather than the global default.
    if (this.opts.chatStore && config.name && typeof config.persistence === 'object') {
      const persistenceCfg = config.persistence as ChannelPersistenceConfig;
      if (persistenceCfg.tableName) {
        this.opts.chatStore.registerChannelTable(config.name, persistenceCfg.tableName);
      }
    }
  }
}
