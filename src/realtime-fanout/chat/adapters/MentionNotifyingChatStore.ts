// realtime-fanout/chat/adapters/MentionNotifyingChatStore.ts
/**
 * `ChatStore` decorator that turns an @-mention into a notification.
 *
 * ## Why this is a store decorator and not a ChatService change
 *
 * `ChatService` lives in realtime-modules and knows nothing about
 * notifications; teaching it would couple two services that are deliberately
 * independent. But every persisted message passes through `putMessage`, and the
 * gateway already decorates that seam twice (ChannelAwareChatStore for routing,
 * OwnershipGatedChatStore for cluster ownership). Mention fan-out is the same
 * shape of concern, so it goes in the same place.
 *
 * This closes the FOLLOW-UP recorded in notify-route.ts: "wire concrete
 * producers — chat @-mention detection — to call NotificationService.notifyUser
 * directly in-process".
 *
 * ## Why it reads metadata rather than parsing the text
 *
 * The composer sends mentions as structured `metadata.mentions` entries, each
 * carrying the userId the SENDER picked from the directory. Re-deriving them by
 * scanning the body for "@Name" would be guesswork: two people share a first
 * name, someone edits the middle of a name, or a literal "@" in prose becomes a
 * ghost notification. The sender already resolved the ambiguity — the wire
 * format's job is to carry that answer, not to make the server re-guess it.
 *
 * ## Ordering and failure
 *
 * The inner write happens FIRST and its result is returned untouched. A
 * notification about a message that was never stored is worse than a stored
 * message with no notification: the reader would follow the alert into an empty
 * conversation. For the same reason a notification failure is logged and
 * swallowed — the message is already durable, and throwing here would surface
 * to the sender as a failed send of a message that in fact went through.
 *
 * Ownership gating stays OUTSIDE this decorator (it wraps this one), so under
 * N>1 only the owning node reaches `putMessage` and each mention notifies once.
 */

import type { ChatMessage, ChatStore, ChatMessagePatch } from '@connorhoehn/realtime-modules/chat';

/** The subset of NotificationService this needs. */
export interface MentionNotifier {
    notifyUser(
        userId: string,
        input: {
            type: string;
            title: string;
            body?: string;
            channel?: string;
            payload?: Record<string, unknown>;
        },
    ): Promise<unknown>;
}

export interface MentionNotifyingChatStoreOpts {
    inner: ChatStore;
    notifier: MentionNotifier;
    logger?: { error?: (msg: string, meta?: unknown) => void };
    /** Cap per message, so a paste of the whole directory cannot fan out unbounded. */
    maxMentionsPerMessage?: number;
}

const DEFAULT_MAX_MENTIONS = 20;

/** Mentions the composer attached, as `{ id, label }` pairs. */
function readMentions(message: ChatMessage): Array<{ id: string; label?: string }> {
    const meta = (message as { metadata?: Record<string, unknown> }).metadata;
    const raw = meta?.['mentions'];
    if (!Array.isArray(raw)) return [];

    const seen = new Set<string>();
    const out: Array<{ id: string; label?: string }> = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        const id = (entry as { id?: unknown }).id;
        if (typeof id !== 'string' || id.length === 0) continue;
        // De-duplicated: mentioning someone twice in one message is one
        // notification, not two.
        if (seen.has(id)) continue;
        seen.add(id);
        const label = (entry as { label?: unknown }).label;
        out.push({ id, label: typeof label === 'string' ? label : undefined });
    }
    return out;
}

/** A one-line preview. The body is the message, not an essay about it. */
function preview(text: string | undefined, limit = 140): string | undefined {
    if (!text) return undefined;
    const flat = text.replace(/\s+/g, ' ').trim();
    if (flat.length === 0) return undefined;
    return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

export class MentionNotifyingChatStore implements ChatStore {
    private readonly inner: ChatStore;
    private readonly notifier: MentionNotifier;
    private readonly logger?: MentionNotifyingChatStoreOpts['logger'];
    private readonly maxMentions: number;

    constructor(opts: MentionNotifyingChatStoreOpts) {
        this.inner = opts.inner;
        this.notifier = opts.notifier;
        this.logger = opts.logger;
        this.maxMentions = opts.maxMentionsPerMessage ?? DEFAULT_MAX_MENTIONS;
    }

    async putMessage(message: ChatMessage): Promise<void> {
        // Store first. See the note above on why the order is load-bearing.
        await this.inner.putMessage(message);

        let mentions = readMentions(message);
        if (mentions.length === 0) return;

        const sender = (message as { userId?: string }).userId;
        // Mentioning yourself is a formatting choice, not an alert.
        mentions = mentions.filter((m) => m.id !== sender).slice(0, this.maxMentions);
        if (mentions.length === 0) return;

        const senderName =
            (message as { metadata?: Record<string, unknown> }).metadata?.['displayName'];
        const who = typeof senderName === 'string' && senderName ? senderName : 'Someone';
        const body = preview((message as { message?: string }).message);

        await Promise.all(
            mentions.map(async (m) => {
                try {
                    await this.notifier.notifyUser(m.id, {
                        type: 'mention',
                        title: `${who} mentioned you`,
                        ...(body ? { body } : {}),
                        channel: message.channel,
                        payload: {
                            messageId: message.id,
                            channel: message.channel,
                            senderUserId: sender,
                            // The name and the text, not just the ids.
                            //
                            // They existed only inside `title` and `body`,
                            // which are display strings for a toast — so a
                            // mentions LIST built from the payload had a
                            // sender it could not name and a message it could
                            // not quote, and rendered "Someone · general" with
                            // no excerpt. A surface should not have to parse
                            // "X mentioned you" back apart to find X.
                            senderName: who,
                            ...(body ? { text: body } : {}),
                        },
                    });
                } catch (err) {
                    // Swallowed deliberately: the message is already durable, and
                    // failing the send would tell the sender their message did not
                    // go through when it did.
                    this.logger?.error?.('[mention-notify] notifyUser failed', {
                        userId: m.id,
                        channel: message.channel,
                        error: err instanceof Error ? err.message : String(err),
                    });
                }
            }),
        );
    }

    listMessages(channel: string, limit: number): Promise<ChatMessage[]> {
        return this.inner.listMessages(channel, limit);
    }

    async updateMessage(channel: string, messageId: string, patch: ChatMessagePatch): Promise<ChatMessage | null> {
        return this.inner.updateMessage(channel, messageId, patch);
    }
}

export default MentionNotifyingChatStore;
