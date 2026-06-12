// src/control-plane/control-plane-subscriber.ts
// Subscribes to operator-pushed CRD configs via DC v0.37 ControlPlaneChannel
// and forwards them to MessageRouter for dynamic route registration.
//
// Three subscribePattern handlers cover all three CRD kinds:
//   - feature.realtime-channel.*  → RealtimeChannel configs
//   - feature.chat-room.*         → ChatRoom configs
//   - feature.presence-group.*    → PresenceGroup configs
//
// Topic format (operator side): feature.<kind-lowercase-kebab>.<namespace>.<name>
// e.g. feature.realtime-channel.default.my-room
//
// One pattern subscription per CRD kind is maintained; stop() cleanly
// unsubscribes all.

import { ControlPlaneChannel } from 'distributed-core';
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
  /**
   * Capability-change hook. Invoked after a CRD config is applied to the
   * MessageRouter so the gateway can broadcast a `capability:updated` frame to
   * connected clients (powers realtime-modules' useCapability hook). Wired to
   * CapabilityService.emitCapabilityChange in server.ts.
   *
   * Optional + best-effort: invoked via void so a slow/failing broadcast never
   * blocks or rejects the control-plane apply path.
   */
  onCapabilityChange?: (change: {
    name: string;
    enabled: boolean;
    channel?: string;
    version?: string;
    metadata?: Record<string, unknown>;
  }) => void | Promise<void>;
}

/** Parse `feature.<kind>.<namespace>.<name>` → { kind, namespace, name } */
function parseTopic(topic: string): { kind: string; namespace: string; name: string } | null {
  // topic has channelPrefix already stripped by ControlPlaneChannel
  // shape: feature.<kind-kebab>.<namespace>.<name> — always 4 dot-segments
  const parts = topic.split('.');
  if (parts.length !== 4 || parts[0] !== 'feature') return null;
  // TypeScript narrowing: after length check all indices are safe
  return { kind: parts[1]!, namespace: parts[2]!, name: parts[3]! };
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
   * Start the control-plane channel and subscribe to all three CRD kinds via
   * Redis PSUBSCRIBE pattern subscriptions.
   *
   * Each kind publishes to topics of the form:
   *   feature.<kind-kebab>.<namespace>.<name>
   *
   * Safe to call multiple times — ControlPlaneChannel.start() is idempotent.
   */
  async start(): Promise<void> {
    await this.channel.start();

    // RealtimeChannel: feature.realtime-channel.<ns>.<name>
    const rcSub = await this.channel.subscribePattern<RealtimeChannelConfig>(
      'feature.realtime-channel.*',
      async (payload) => {
        try {
          await this.handleRealtimeChannelConfig(payload.config, payload.channel);
          this.opts.logger.info('[control-plane] applied RealtimeChannel config', {
            topic: payload.channel,
            version: payload.version,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'applied' as const,
          };
        } catch (e: unknown) {
          const message = e instanceof Error ? e.message : String(e);
          this.opts.logger.error('[control-plane] failed to apply RealtimeChannel config', {
            topic: payload.channel,
            version: payload.version,
            error: message,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'rejected' as const,
            error: message,
          };
        }
      },
    );
    this.subscriptions.set('realtime-channel', rcSub);
    this.opts.logger.info('[control-plane] subscribePattern: feature.realtime-channel.*');

    // ChatRoom: feature.chat-room.<ns>.<name>
    const crSub = await this.channel.subscribePattern(
      'feature.chat-room.*',
      async (payload: any) => {
        try {
          await this.handleChatRoomConfig(payload.config, payload.channel);
          this.opts.logger.info('[control-plane] applied ChatRoom config', {
            topic: payload.channel,
            version: payload.version,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'applied' as const,
          };
        } catch (e: unknown) {
          const message = e instanceof Error ? e.message : String(e);
          this.opts.logger.error('[control-plane] failed to apply ChatRoom config', {
            topic: payload.channel,
            version: payload.version,
            error: message,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'rejected' as const,
            error: message,
          };
        }
      },
    );
    this.subscriptions.set('chat-room', crSub);
    this.opts.logger.info('[control-plane] subscribePattern: feature.chat-room.*');

    // PresenceGroup: feature.presence-group.<ns>.<name>
    const pgSub = await this.channel.subscribePattern(
      'feature.presence-group.*',
      async (payload: any) => {
        try {
          await this.handlePresenceGroupConfig(payload.config, payload.channel);
          this.opts.logger.info('[control-plane] applied PresenceGroup config', {
            topic: payload.channel,
            version: payload.version,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'applied' as const,
          };
        } catch (e: unknown) {
          const message = e instanceof Error ? e.message : String(e);
          this.opts.logger.error('[control-plane] failed to apply PresenceGroup config', {
            topic: payload.channel,
            version: payload.version,
            error: message,
          });
          return {
            channel: payload.channel,
            appliedVersion: payload.version,
            appliedAt: new Date().toISOString(),
            subscriberNodeId: this.opts.nodeId,
            status: 'rejected' as const,
            error: message,
          };
        }
      },
    );
    this.subscriptions.set('presence-group', pgSub);
    this.opts.logger.info('[control-plane] subscribePattern: feature.presence-group.*');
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
   * Notify the capability-change hook (best-effort, never throws). Called after
   * a CRD config is applied so the gateway broadcasts `capability:updated`.
   *
   * `name` is the capability/bundle name the useCapability hook keys on; for
   * CRD-registered channels we use the resolved channel name so a query for
   * `name=<channel>&channel=<channel>` resolves enabled.
   */
  private emitCapability(name: string, channel: string, version?: string, metadata?: Record<string, unknown>): void {
    if (!this.opts.onCapabilityChange) return;
    try {
      void Promise.resolve(
        this.opts.onCapabilityChange({
          name,
          enabled: true,
          channel,
          ...(version !== undefined ? { version } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
        }),
      ).catch((e: unknown) => {
        this.opts.logger.warn('[control-plane] onCapabilityChange rejected', {
          error: e instanceof Error ? e.message : String(e),
        });
      });
    } catch (e: unknown) {
      this.opts.logger.warn('[control-plane] onCapabilityChange threw', {
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  /**
   * Apply a received RealtimeChannel config to the MessageRouter.
   *
   * `config` is a FeatureManifest: { kind, namespace, name, spec, schemaFingerprint }.
   * The operator's spec shape: { channelName, permissions, persistence, rateLimit }.
   * Adapts to the gateway's RealtimeChannelConfig shape.
   */
  private async handleRealtimeChannelConfig(config: any, topic: string): Promise<void> {
    // Operator publishes FeatureManifest; actual channel config is in config.spec
    const spec = config?.spec ?? config;
    const parsed = parseTopic(topic);
    const channelConfig: RealtimeChannelConfig = {
      name: spec?.channelName ?? parsed?.name ?? topic,
      enabled: true,
      permissions: spec?.permissions ?? {},
      persistence: spec?.persistence?.backend ?? 'none',
      ...(spec?.persistence?.maxHistory !== undefined
        ? { maxHistory: spec.persistence.maxHistory }
        : {}),
    };
    this.opts.messageRouter.registerChannelConfig(channelConfig);
    this.emitCapability(channelConfig.name, channelConfig.name, config?.version, {
        kind: 'realtime-channel',
        permissions: channelConfig.permissions ?? {},
    });

    // Per-channel ChatStore routing: if the spec carries a DDB table name, register it
    // so chat messages for this channel are written to the correct table.
    if (this.opts.chatStore && channelConfig.name && typeof channelConfig.persistence === 'object') {
      const persistenceCfg = channelConfig.persistence as ChannelPersistenceConfig;
      if (persistenceCfg.tableName) {
        this.opts.chatStore.registerChannelTable(channelConfig.name, persistenceCfg.tableName);
      }
    }
  }

  /**
   * Apply a received ChatRoom config to the MessageRouter.
   *
   * `config` is a FeatureManifest. Operator's spec shape:
   * { channel, permissions, persistence, moderation, childRealtimeChannel }.
   */
  private async handleChatRoomConfig(config: any, topic: string): Promise<void> {
    const spec = config?.spec ?? config;
    const parsed = parseTopic(topic);
    const channelConfig: RealtimeChannelConfig = {
      name: spec?.channel ?? parsed?.name ?? topic,
      enabled: true,
      permissions: spec?.permissions ?? {},
      persistence: spec?.persistence?.backend ?? 'none',
      ...(spec?.persistence?.maxHistory !== undefined
        ? { maxHistory: spec.persistence.maxHistory }
        : {}),
    };
    this.opts.messageRouter.registerChannelConfig(channelConfig);
    this.emitCapability(channelConfig.name, channelConfig.name, config?.version, {
        kind: 'chat-room',
        permissions: channelConfig.permissions ?? {},
    });

    // Wire per-channel ChatStore DDB routing if tableName is provided.
    if (this.opts.chatStore && channelConfig.name && spec?.persistence?.tableName) {
      this.opts.chatStore.registerChannelTable(channelConfig.name, spec.persistence.tableName);
    }
  }

  /**
   * Apply a received PresenceGroup config to the MessageRouter.
   *
   * `config` is a FeatureManifest. Operator's spec shape:
   * { channel, childRealtimeChannel, heartbeatInterval, staleTimeout, maxMembers }.
   */
  private async handlePresenceGroupConfig(config: any, topic: string): Promise<void> {
    const spec = config?.spec ?? config;
    const parsed = parseTopic(topic);
    const channelConfig: RealtimeChannelConfig = {
      name: spec?.channel ?? parsed?.name ?? topic,
      enabled: true,
      // Presence channels default to service-publish / member-subscribe
      permissions: spec?.permissions ?? {
        publishers: ['role:service'],
        subscribers: ['role:member'],
      },
      persistence: 'none',
    };
    this.opts.messageRouter.registerChannelConfig(channelConfig);
    this.emitCapability(channelConfig.name, channelConfig.name, config?.version, {
        kind: 'presence-group',
        permissions: channelConfig.permissions ?? {},
    });
  }
}
