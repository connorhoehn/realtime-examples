// realtime-fanout/chat/adapters/conversationStatePatch.ts
/**
 * The body of `PATCH /api/chat/conversations/:channel`, read into the shape
 * realtime-modules' `DynamoConversationsStore` writes.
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

import type { ConversationStatePatch } from '@connorhoehn/realtime-modules/server/stores/dynamo';

/** How long "mute" lasts when no end is given: long enough to mean "until I unmute". */
export const MUTE_FOREVER_MS = 100 * 365 * 24 * 60 * 60 * 1000;

/**
 * A section label a person can render in a sidebar without wrapping or
 * truncation surprises — long enough for a real name ("Work — Q3 launch
 * team"), short enough that it never needs its own ellipsis handling.
 */
export const SECTION_MAX_LENGTH = 60;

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
 * `section` is a free-text label, not a date, so it gets its own rule: trim
 * surrounding whitespace, reject anything that isn't a string or `null`,
 * reject empty-after-trim (send `null` to clear instead of `""`), and cap
 * the length so one long paste can't blow out a sidebar row.
 */
function sectionOrNull(value: unknown): { value: string | null } | { error: string } {
    if (value === null) return { value: null };
    if (typeof value !== 'string') return { error: 'section must be a string or null' };
    const trimmed = value.trim();
    if (!trimmed) return { error: 'section must not be empty — send null to clear it' };
    if (trimmed.length > SECTION_MAX_LENGTH) {
        return { error: `section must be ${SECTION_MAX_LENGTH} characters or fewer` };
    }
    return { value: trimmed };
}

/**
 * Read `{ pinned?, muted?, mutedUntil?, unreadFrom?, section? }`. Unknown
 * fields are ignored; a body that asks for nothing at all is an error
 * rather than a silent no-op, because it is always a caller bug.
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

    if ('section' in b) {
        const parsed = sectionOrNull(b.section);
        if ('error' in parsed) return { error: parsed.error };
        patch.section = parsed.value;
    }

    if (Object.keys(patch).length === 0) {
        return { error: 'nothing to change: send pinned, muted, mutedUntil, unreadFrom or section' };
    }
    return { patch };
}

export default parseConversationPatch;
