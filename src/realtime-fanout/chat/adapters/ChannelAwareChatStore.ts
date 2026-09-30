// realtime-fanout/chat/adapters/ChannelAwareChatStore.ts
//
// Router-layer ChatStore implementation that routes read/write calls to the
// correct per-channel messages table based on operator-supplied configuration.
// Each table is realtime-modules' DynamoMessagesTable (the `chat-messages`
// shape DynamoChatStore reads and writes, rm >= 0.99.0).
//
// Motivation:
//   ChatRoom CRDs allow a per-room DDB table name via spec.persistence.tableName.
//   Before this class existed, ChatService always wrote to the global
//   DYNAMODB_CHAT_TABLE — making the "per-channel persistence" CRD claim false.
//
// Design:
//   - A single fallback table is constructed from the global table name.
//   - When the control-plane publishes a ChatRoom config that includes a
//     tableName, registerChannelTable() creates a dedicated table store for
//     that channel and subsequent ops are routed to it.
//   - unregisterChannel() removes routing on CRD deletion; ops fall back to
//     the default store.
//   - All ChatStore methods are transparently delegated to the resolved store.

import type { ChatStore, ChatMessage, ChatMessagePatch } from '@connorhoehn/realtime-modules/chat';
import { DynamoMessagesTable } from '@connorhoehn/realtime-modules/server/stores/dynamo';

export interface ChannelAwareChatStoreOpts {
  /** Table name used when no per-channel config has been registered. */
  defaultTableName: string;
  /** Shared AWS-SDK v3 DynamoDB client. */
  ddbClient: any;
  /** Pino-compatible logger (optional). */
  logger?: { info?: (...args: any[]) => void; error: (...args: any[]) => void };
}

export class ChannelAwareChatStore implements ChatStore {
  private readonly defaultStore: DynamoMessagesTable;
  private readonly storesByChannel = new Map<string, DynamoMessagesTable>();
  private readonly opts: ChannelAwareChatStoreOpts;

  constructor(opts: ChannelAwareChatStoreOpts) {
    if (!opts || !opts.ddbClient) {
      throw new Error('ChannelAwareChatStore: ddbClient is required');
    }
    if (!opts.defaultTableName) {
      throw new Error('ChannelAwareChatStore: defaultTableName is required');
    }
    this.opts = opts;
    this.defaultStore = new DynamoMessagesTable({
      client: opts.ddbClient,
      tableName: opts.defaultTableName,
    });
  }

  /**
   * Called by the control-plane subscriber when a ChatRoom CR is received
   * that specifies a per-channel DDB table.
   *
   * Idempotent: if a store already exists for `channel` it is NOT replaced
   * (avoids unnecessary churn for repeated reconcile events with the same
   * table). To reroute to a different table, call unregisterChannel first.
   */
  registerChannelTable(channel: string, tableName: string): void {
    if (this.storesByChannel.has(channel)) {
      // Already registered — skip silently; same table assumed.
      return;
    }
    this.storesByChannel.set(channel, new DynamoMessagesTable({
      client: this.opts.ddbClient,
      tableName,
    }));
    this.opts.logger?.info?.(
      `[ChannelAwareChatStore] registered channel "${channel}" → table "${tableName}"`,
    );
  }

  /**
   * Remove a channel's dedicated store (e.g. on CRD deletion).
   * Subsequent ops will fall through to the default store.
   */
  unregisterChannel(channel: string): void {
    const removed = this.storesByChannel.delete(channel);
    if (removed) {
      this.opts.logger?.info?.(
        `[ChannelAwareChatStore] unregistered channel "${channel}"`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // ChatStore interface — delegate to the resolved store
  // ---------------------------------------------------------------------------

  async putMessage(message: ChatMessage): Promise<void> {
    return this.resolve(message.channel).putMessage(message);
  }

  async listMessages(channel: string, limit: number): Promise<ChatMessage[]> {
    return this.resolve(channel).listMessages(channel, limit);
  }

  async updateMessage(channel: string, messageId: string, patch: ChatMessagePatch): Promise<ChatMessage | null> {
      return this.resolve(channel).updateMessage(channel, messageId, patch);
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  private resolve(channel: string): DynamoMessagesTable {
    return this.storesByChannel.get(channel) ?? this.defaultStore;
  }
}
