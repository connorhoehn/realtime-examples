// src/call/call-reaction.ts
//
// The gateway side of durable in-call reactions. ReactionService (rm) owns the
// live fan-out; its `onReaction` tap hands each reaction here, and the
// `call:reaction.recorded` event platform-api's call-reaction consumer files
// under `payload.orgId` is built from it.
//
//   reactionSender       the ResolveSender for ReactionService. The gateway's
//                        auth context names the tenant `orgId`; the library
//                        reads `org`, so without this mapping the tap's
//                        reaction carries no org (rm 0.99.0).
//   callReactionRecorded the event payload, or null for a reaction that is not
//                        on a `call:` channel. `orgId` is the SENDER's org
//                        (the reaction's), never the reader's.

import type { ResolveSender } from '@connorhoehn/realtime-modules/server';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

export const reactionSender: ResolveSender = (ctx) => {
    const c = ctx as Record<string, unknown>;
    const userId = str(c.userId);
    if (!userId) return null;
    const displayName = str(c.displayName) ?? str(c.name);
    const org = str(c.orgId) ?? str(c.org);
    return { userId, ...(displayName ? { displayName } : {}), ...(org ? { org } : {}) };
};

export interface CallReactionRecorded {
    reactionId: string;
    channel: string;
    lobbyName: string;
    userId: string | null;
    emoji: string;
    at: string;
    displayName?: string;
    effect?: string;
    orgId?: string;
}

export function callReactionRecorded(reaction: any): CallReactionRecorded | null {
    const channel = reaction?.channel;
    if (typeof channel !== 'string' || !channel.startsWith('call:')) return null;
    // lobbyName: prefer the client-supplied metadata field — the frontend
    // hashes over-long channel names (chat-style fallback), so the
    // prefix-strip is only exact for short lobbies. metadata.lobbyName
    // round-trips the REAL lobby so backend capture always joins against
    // recordings.
    const metaLobby = (reaction.metadata as Record<string, unknown> | undefined)?.lobbyName;
    const payload: CallReactionRecorded = {
        reactionId: reaction.id,
        channel,
        lobbyName: typeof metaLobby === 'string' && metaLobby.length > 0 ? metaLobby : channel.slice('call:'.length),
        userId: reaction.userId ?? null,
        emoji: reaction.emoji,
        at: reaction.timestamp,
    };
    if (reaction.displayName !== undefined) payload.displayName = reaction.displayName;
    if (reaction.effect !== undefined) payload.effect = reaction.effect;
    if (str(reaction.org)) payload.orgId = reaction.org;
    return payload;
}
