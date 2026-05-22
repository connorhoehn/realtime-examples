// src/control-plane/types.ts
// RealtimeChannelConfig — matches the operator's RealtimeChannel CRD shape.

export type PersistenceBackend = 'none' | 'redis' | 'ddb';

export interface ChannelPermissions {
  /** Roles allowed to publish messages to this channel. Empty = allow all. */
  publishers?: string[];
  /** Roles allowed to subscribe to this channel. Empty = allow all. */
  subscribers?: string[];
}

/**
 * Persistence config pushed by the operator in the ChatRoom CRD's
 * `spec.persistence` field.
 */
export interface ChannelPersistenceConfig {
  /** Backend type. */
  backend: PersistenceBackend;
  /**
   * Override DynamoDB table name for this channel.
   * When absent the gateway falls back to DYNAMODB_CHAT_TABLE env var.
   */
  tableName?: string;
  /** Max retention days — informational, TTL is handled by the adapter. */
  retentionDays?: number;
}

/**
 * Config payload pushed by the operator via `cp:feature.realtime-channel.<name>`.
 * Derived from the RealtimeChannel CRD spec.
 */
export interface RealtimeChannelConfig {
  /** Channel name (e.g. "chat-room", "presence-room"). */
  name: string;
  /** Whether the WS channel route is enabled. Default: true. */
  enabled: boolean;
  /** Role-based permission gates for publish/subscribe. */
  permissions: ChannelPermissions;
  /**
   * Persistence config. May be a bare backend string (legacy) or the richer
   * object shape that includes a per-channel DDB table name.
   */
  persistence: PersistenceBackend | ChannelPersistenceConfig;
  /** Max retained messages when persistence is 'redis' or 'ddb'. */
  maxHistory?: number;
}
