// realtime-fanout/chat/adapters/OwnershipGatedChatStore.ts
/**
 * Gateway-side `ChatStore` decorator that gates `putMessage` on
 * RoomOwnershipService. Reads (`listMessages`) always pass through to
 * the inner store.
 *
 * Why this exists (PR-W2.9 — 2026-05-28)
 *
 * The realtime-modules `ChatService.handleSendMessage` fires on whichever
 * gateway node receives the inbound `chat send` WS frame; it then calls
 * `chatStore.putMessage(...)` directly before broadcasting. The downstream
 * `messageRouter.sendToChannel` IS owner-routed (chat:* is in
 * OWNER_ROUTED_PREFIXES) so fan-out lands on the owner — but the DDB
 * write fires on the receiving node, NOT the owner. Under N>1 every
 * non-owner replica that fields a `chat send` would issue a duplicate
 * persistence call against the chat-messages table.
 *
 * The library can't be taught about ownership without an RM bump + a
 * cluster-aware contract on a package that today knows nothing about
 * room ownership. Mirroring PR-W2.2's `OwnershipGatedSnapshotStore`, we
 * gate at the gateway → adapter boundary instead: when the library's
 * `putMessage` call reaches this wrapper, we consult the local
 * RoomOwnershipService and short-circuit on non-owners.
 *
 * Semantics
 *
 *   - Single-node / ownership disabled: the predicate returns `true` for
 *     every channelId (the wrapper's `isLocal` callback is expected to
 *     fail-OPEN when the service is the NullRoomOwnershipService). All
 *     writes proceed. This preserves the N=1 contract.
 *
 *   - Multi-node, owner replica: `isLocal(channelId) === true` → write
 *     forwards to the inner store. One persisted copy per message.
 *
 *   - Multi-node, non-owner replica: `isLocal(channelId) === false` →
 *     write is a silent no-op. We emit a Prometheus counter
 *     (`chat_writes_skipped_total{reason="not_owner"}`) and a debug
 *     breadcrumb so 2-node testing can confirm the gate fired. Resolves
 *     with `undefined` to match the `ChatStore.putMessage` contract —
 *     ChatService's `_persistMessage(...).catch(...)` sees a successful
 *     write and moves on, exactly the behavior we want for "this node
 *     should not be writing right now."
 *
 * Race safety under owner handoff
 *
 *   The gate is consulted once at call time, BEFORE the underlying
 *   DDB round-trip. If ownership transfers mid-write, the inner
 *   putMessage is already in flight and completes against DDB as
 *   normal — DDB sort-key `messageId` makes a collision from the new
 *   owner extremely improbable (the library generates a fresh id per
 *   call). The new owner takes the next message. We never block the
 *   send path on Redis or any ownership-service I/O.
 *
 *   Explicitly NOT supported: cross-replica lease/lock semantics. If
 *   you need strict at-most-one-writer-ever guarantees, do that in the
 *   library; this wrapper is the gateway-side leak-stopper.
 */

import type { ChatMessage, ChatStore, ChatMessagePatch } from '@connorhoehn/realtime-modules/chat';

export type IsLocalFn = (channelId: string) => boolean;

export interface OwnershipGatedChatStoreOpts {
    /**
     * Inner store the wrapper delegates to on owner replicas. Typically
     * `ChannelAwareChatStore`, but any `ChatStore` implementation works
     * (this is what makes the wrapper unit-testable without DDB).
     */
    inner: ChatStore;
    /**
     * Synchronous predicate returning `true` when the local node is the
     * owner of `channelId` (or when ownership is undetermined / disabled —
     * see "Semantics" above for the fail-open rationale).
     *
     * MUST NOT throw. MUST NOT do I/O. Callers compose this from the
     * already-bootstrapped `RoomOwnershipService` singleton at wire time.
     */
    isLocal: IsLocalFn;
    /**
     * Optional metric hook. Defaulted to the gateway's
     * `recordChatWriteSkipped('not_owner')` Prometheus counter at the
     * server.ts wire-up site. Left injectable so the unit tests can
     * assert the metric was incremented without touching the global
     * registry.
     */
    onSkip?: (reason: 'not_owner', channelId: string) => void;
    /**
     * Optional logger. When provided, the wrapper emits a single debug
     * breadcrumb on skip. Quiet by default so production logs are not
     * spammed by per-message non-owner skips.
     */
    logger?: {
        debug?: (msg: string, ctx?: Record<string, unknown>) => void;
    };
}

export class OwnershipGatedChatStore implements ChatStore {
    private readonly inner: ChatStore;
    private readonly isLocal: IsLocalFn;
    private readonly onSkip?: (reason: 'not_owner', channelId: string) => void;
    private readonly logger?: OwnershipGatedChatStoreOpts['logger'];

    constructor(opts: OwnershipGatedChatStoreOpts) {
        if (!opts || !opts.inner) {
            throw new Error('OwnershipGatedChatStore: opts.inner is required');
        }
        if (typeof opts.isLocal !== 'function') {
            throw new Error('OwnershipGatedChatStore: opts.isLocal must be a function');
        }
        this.inner = opts.inner;
        this.isLocal = opts.isLocal;
        this.onSkip = opts.onSkip;
        this.logger = opts.logger;
    }

    async putMessage(message: ChatMessage): Promise<void> {
        // Predicate must be defensive — a thrown predicate would crash
        // the library's send loop. Treat any throw as fail-OPEN: better
        // to write a duplicate message than to silently lose one.
        let owns: boolean;
        try {
            owns = this.isLocal(message.channel) !== false;
        } catch {
            owns = true;
        }

        if (!owns) {
            if (this.onSkip) {
                try { this.onSkip('not_owner', message.channel); } catch { /* metric must never break the send path */ }
            }
            if (this.logger && typeof this.logger.debug === 'function') {
                try {
                    this.logger.debug('chat-store: skipped non-owner write', {
                        channelId: message.channel,
                        messageId: message.id,
                        reason: 'not_owner',
                    });
                } catch { /* logging must never break the send path */ }
            }
            return;
        }

        await this.inner.putMessage(message);
    }

    // ---- read paths: pure pass-through, no gating -------------------------
    // History reads are safe on any replica — DDB is single-source-of-truth
    // and the LRU caches in ChatService are per-node. Gating reads would
    // break history fetch on non-owner nodes (where most clients land).

    listMessages(channel: string, limit: number): Promise<ChatMessage[]> {
        return this.inner.listMessages(channel, limit);
    }

    async updateMessage(channel: string, messageId: string, patch: ChatMessagePatch): Promise<ChatMessage | null> {
        return this.inner.updateMessage(channel, messageId, patch);
    }
}
