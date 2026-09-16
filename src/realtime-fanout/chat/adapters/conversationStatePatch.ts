// realtime-fanout/chat/adapters/conversationStatePatch.ts
/**
 * The body of `PATCH /api/chat/conversations/:channel`, read into the shape
 * `DdbConversationsStore` writes.
 *
 * Pure and separate from the route so the validation has tests that do not
 * need a server, a socket or a DDB client: every rule below is a decision
 * about what a person is allowed to say about their own conversation, and
 * those are exactly the rules worth pinning down.
 *
 * `muted` is the switch a person flips; `mutedUntil` is the instant the
 * store keeps. "Muted" with no end is a far-future instant rather than a
 * second flag, so one comparison answers "is this muted right now?".
 */

import type { ConversationStatePatch } from './DdbConversationsStore';

/** How long "mute" lasts when no end is given: long enough to mean "until I unmute". */
export const MUTE_FOREVER_MS = 100 * 365 * 24 * 60 * 60 * 1000;

export type ParsedConversationPatch =
    | { patch: ConversationStatePatch }
    | { error: string };

function isoOrNull(value: unknown, field: string): { value: string | null } | { error: string } {
    if (value === null) return { value: null };
    if (typeof value !== 'string' || !value) return { error: `${field} must be an ISO date or null` };
    const at = Date.parse(value);
    if (!Number.isFinite(at)) return { error: `${field} is not a date` };
    return { value: new Date(at).toISOString() };
}

/**
 * Read `{ pinned?, muted?, mutedUntil?, unreadFrom? }`. Unknown fields are
 * ignored; a body that asks for nothing at all is an error rather than a
 * silent no-op, because it is always a caller bug.
 */
export function parseConversationPatch(body: unknown, now = Date.now()): ParsedConversationPatch {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { error: 'body must be a JSON object' };
    }
    const b = body as Record<string, unknown>;
    const patch: ConversationStatePatch = {};

    if ('pinned' in b) {
        if (typeof b.pinned !== 'boolean') return { error: 'pinned must be a boolean' };
        patch.pinned = b.pinned;
    }

    // `mutedUntil` wins when both are given: it is the more specific answer.
    if ('mutedUntil' in b) {
        const parsed = isoOrNull(b.mutedUntil, 'mutedUntil');
        if ('error' in parsed) return { error: parsed.error };
        patch.mutedUntil = parsed.value;
    } else if ('muted' in b) {
        if (typeof b.muted !== 'boolean') return { error: 'muted must be a boolean' };
        patch.mutedUntil = b.muted ? new Date(now + MUTE_FOREVER_MS).toISOString() : null;
    }

    if ('unreadFrom' in b) {
        const parsed = isoOrNull(b.unreadFrom, 'unreadFrom');
        if ('error' in parsed) return { error: parsed.error };
        patch.unreadFrom = parsed.value;
    }

    if (Object.keys(patch).length === 0) {
        return { error: 'nothing to change: send pinned, muted, mutedUntil or unreadFrom' };
    }
    return { patch };
}

export default parseConversationPatch;
