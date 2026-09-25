// src/call/call-card.ts
//
// The call card's lifecycle in a conversation, as the gateway drives it.
//
// A call leaves ONE message in its conversation (`metadata.kind === 'call'`),
// posted the moment the call becomes a call (`onCallStarted`) and patched in
// place when it is over (`onCallEnded`) — live it is an invitation, ended it
// is the record. The patch rides the chat service's `messageUpdated` frame,
// so every open tab sees the card change without a reload, and the stored
// message is what a reload reads back, so nobody is ever shown a live card
// for a call that ended while they were away.
//
// Two gateway replicas may see the two ends of one call — the accept on the
// node holding the accepter's socket, the last hang-up on another. The card's
// message id therefore lives in Redis (`call-card:<callId>`), with an
// in-process map for a single-node run, and the end handler falls back to
// scanning the channel's recent history for the card when neither knows it.
//
// The card that is posted at the START is also claimed with SET NX, so a
// second node racing the same accept posts nothing.

export interface CallCardParticipant {
    userId: string;
    displayName?: string;
}

export interface CallCardRef {
    channel: string;
    messageId: string;
    /**
     * Who the live card named. Kept so the record can still name them
     * when the end is seen after their sockets are gone — a clientId that
     * has disconnected no longer resolves to a person, and a card that read
     * "Nobody joined" about a call two people were in is wrong.
     */
    participants?: CallCardParticipant[];
}

/** The subset of the node-redis client the index needs. */
export interface CallCardRedis {
    set(key: string, value: string, opts: { NX?: true; EX: number }): Promise<unknown>;
    get(key: string): Promise<string | null>;
    del(key: string | string[]): Promise<unknown>;
}

export interface CallCardIndex {
    /** True exactly once per callId across the cluster: the caller may post the card. */
    claim(callId: string): Promise<boolean>;
    remember(callId: string, ref: CallCardRef): Promise<void>;
    lookup(callId: string): Promise<CallCardRef | null>;
    forget(callId: string): Promise<void>;
}

/** Longer than any call the sweeper lets live (4h accepted TTL), with room to spare. */
const CARD_TTL_SEC = 24 * 60 * 60;

export function makeCallCardIndex(redis: CallCardRedis | null | undefined, log?: { warn: (m: string) => void }): CallCardIndex {
    const local = new Map<string, CallCardRef>();
    const claimed = new Set<string>();
    const warn = (m: string) => { try { log?.warn(m); } catch { /* logging is optional */ } };
    return {
        async claim(callId) {
            if (redis) {
                try {
                    const res = await redis.set(`call-card:claim:${callId}`, '1', { NX: true, EX: CARD_TTL_SEC });
                    return res === 'OK';
                } catch (e: any) {
                    warn(`[call-card] redis claim failed for ${callId}: ${e?.message ?? e} — local guard only`);
                }
            }
            if (claimed.has(callId)) return false;
            claimed.add(callId);
            return true;
        },
        async remember(callId, ref) {
            local.set(callId, ref);
            if (!redis) return;
            try {
                await redis.set(`call-card:${callId}`, JSON.stringify(ref), { EX: CARD_TTL_SEC });
            } catch (e: any) {
                warn(`[call-card] redis remember failed for ${callId}: ${e?.message ?? e}`);
            }
        },
        async lookup(callId) {
            // Redis is the cluster's memory; the local map is for a run
            // without it (and for the moment Redis is unreachable).
            if (redis) {
                try {
                    const raw = await redis.get(`call-card:${callId}`);
                    if (!raw) return null;
                    const parsed = JSON.parse(raw) as Partial<CallCardRef>;
                    if (typeof parsed.channel === 'string' && typeof parsed.messageId === 'string') {
                        return {
                            channel: parsed.channel,
                            messageId: parsed.messageId,
                            ...(Array.isArray(parsed.participants) ? { participants: parsed.participants } : {}),
                        };
                    }
                    return null;
                } catch (e: any) {
                    warn(`[call-card] redis lookup failed for ${callId}: ${e?.message ?? e}`);
                }
            }
            return local.get(callId) ?? null;
        },
        async forget(callId) {
            local.delete(callId);
            claimed.delete(callId);
            if (!redis) return;
            try { await redis.del([`call-card:${callId}`, `call-card:claim:${callId}`]); } catch { /* it expires anyway */ }
        },
    };
}

/**
 * The card for a call somebody has just answered. `live: true` is what turns
 * the row into an invitation, and `startedAt` is what its clock counts from.
 */
export function liveCallMetadata(input: {
    callId: string;
    lobbyName: string;
    startedAt: number;
    participants: CallCardParticipant[];
    starter?: string;
}): Record<string, unknown> {
    return {
        kind: 'call',
        callId: input.callId,
        lobbyName: input.lobbyName,
        live: true,
        startedAt: new Date(input.startedAt).toISOString(),
        participants: input.participants,
        ...(input.starter ? { displayName: input.starter } : {}),
    };
}

/**
 * What changes when the call ends. Merged over the live metadata, so the
 * fields the card already had (`callId`, `startedAt`, who started it) stay.
 */
export function endedCallPatch(input: {
    endedAt: number;
    durationMs?: number;
    participants: CallCardParticipant[];
    recordingFields?: Record<string, unknown>;
}): Record<string, unknown> {
    return {
        live: false,
        endedAt: new Date(input.endedAt).toISOString(),
        ...(typeof input.durationMs === 'number' ? { durationMs: input.durationMs } : {}),
        participants: input.participants,
        ...(input.recordingFields ?? {}),
    };
}

/** The record of an invite nobody answered: never live, no roster, an outcome. */
export function missedCallMetadata(input: {
    callId: string;
    lobbyName: string;
    invitedAt?: number;
    endedAt: number;
    reason: 'cancelled' | 'declined' | 'no-answer';
    starter?: string;
}): Record<string, unknown> {
    return {
        kind: 'call',
        callId: input.callId,
        lobbyName: input.lobbyName,
        live: false,
        outcome: input.reason,
        ...(typeof input.invitedAt === 'number' ? { startedAt: new Date(input.invitedAt).toISOString() } : {}),
        endedAt: new Date(input.endedAt).toISOString(),
        participants: [],
        ...(input.starter ? { displayName: input.starter } : {}),
    };
}

/** The card for `callId` among a channel's messages, newest first — the fallback when no index knows it. */
export function findCallCard(
    messages: ReadonlyArray<{ id: string; metadata?: Record<string, unknown> | null }>,
    callId: string,
): string | null {
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (m.metadata?.kind === 'call' && m.metadata?.callId === callId) return m.id;
    }
    return null;
}

/** "Alice started a call" / "Missed call from Alice" — the text a client without card support shows. */
export function callCardText(kind: 'live' | 'missed', starter?: string): string {
    const who = starter ?? 'Someone';
    return kind === 'missed' ? `Missed call from ${who}` : `${who} started a call`;
}

/** Everyone either list names, once each; the later list's name wins when both have one. */
export function unionParticipants(
    ...lists: Array<ReadonlyArray<CallCardParticipant> | undefined>
): CallCardParticipant[] {
    const byUser = new Map<string, CallCardParticipant>();
    for (const list of lists) {
        for (const p of list ?? []) {
            if (!p?.userId) continue;
            const prev = byUser.get(p.userId);
            byUser.set(p.userId, { userId: p.userId, displayName: p.displayName ?? prev?.displayName });
        }
    }
    return Array.from(byUser.values());
}
