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
  /** Persistence backend for message history. Default: 'none'. */
  persistence: PersistenceBackend;
  /** Max retained messages when persistence is 'redis' or 'ddb'. */
  maxHistory?: number;
}
