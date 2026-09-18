// test/realtime-fanout/chat/conversation-state-patch.test.js
//
// The body of PATCH /api/chat/conversations/:channel, as parsed.
//
// These are the rules about what a person may say about their own
// conversation, so they are worth pinning down away from the server: the
// route is 30 lines of plumbing around this function.

'use strict';

const {
    parseConversationPatch,
    MUTE_FOREVER_MS,
    SECTION_MAX_LENGTH,
} = require('../../../src/realtime-fanout/chat/adapters/conversationStatePatch');

const NOW = Date.parse('2026-09-16T12:00:00.000Z');

describe('parseConversationPatch', () => {
    test('reads pinned', () => {
        expect(parseConversationPatch({ pinned: true }, NOW)).toEqual({ patch: { pinned: true } });
        expect(parseConversationPatch({ pinned: false }, NOW)).toEqual({ patch: { pinned: false } });
    });

    test('muted true is an instant far enough out to mean "until I unmute"', () => {
        const out = parseConversationPatch({ muted: true }, NOW);
        expect(Date.parse(out.patch.mutedUntil)).toBe(NOW + MUTE_FOREVER_MS);
    });

    test('muted false clears the mute', () => {
        expect(parseConversationPatch({ muted: false }, NOW)).toEqual({ patch: { mutedUntil: null } });
    });

    test('an explicit mutedUntil wins over muted, and is normalised to ISO', () => {
        const out = parseConversationPatch({ muted: true, mutedUntil: '2026-09-16T13:30:00Z' }, NOW);
        expect(out).toEqual({ patch: { mutedUntil: '2026-09-16T13:30:00.000Z' } });
    });

    test('mutedUntil null unmutes', () => {
        expect(parseConversationPatch({ mutedUntil: null }, NOW)).toEqual({ patch: { mutedUntil: null } });
    });

    test('unreadFrom takes an ISO date or null', () => {
        expect(parseConversationPatch({ unreadFrom: '2026-09-16T11:00:00Z' }, NOW))
            .toEqual({ patch: { unreadFrom: '2026-09-16T11:00:00.000Z' } });
        expect(parseConversationPatch({ unreadFrom: null }, NOW)).toEqual({ patch: { unreadFrom: null } });
    });

    test('several fields at once', () => {
        const out = parseConversationPatch({ pinned: true, muted: false, unreadFrom: null }, NOW);
        expect(out).toEqual({ patch: { pinned: true, mutedUntil: null, unreadFrom: null } });
    });

    test('unknown fields are ignored, not rejected', () => {
        expect(parseConversationPatch({ pinned: true, hidden: true, userId: 'someone-else' }, NOW))
            .toEqual({ patch: { pinned: true } });
    });

    test('a body that asks for nothing is an error, not a silent no-op', () => {
        expect(parseConversationPatch({}, NOW)).toEqual({ error: expect.stringContaining('nothing to change') });
        expect(parseConversationPatch({ hidden: true }, NOW)).toEqual({ error: expect.stringContaining('nothing to change') });
    });

    test('rejects the wrong types and dates that are not dates', () => {
        expect(parseConversationPatch({ pinned: 'yes' }, NOW).error).toMatch(/pinned/);
        expect(parseConversationPatch({ muted: 1 }, NOW).error).toMatch(/muted/);
        expect(parseConversationPatch({ mutedUntil: 'later' }, NOW).error).toMatch(/mutedUntil/);
        expect(parseConversationPatch({ unreadFrom: 'yesterday' }, NOW).error).toMatch(/unreadFrom/);
        expect(parseConversationPatch({ mutedUntil: 17 }, NOW).error).toMatch(/mutedUntil/);
    });

    test('rejects a body that is not an object', () => {
        expect(parseConversationPatch(null, NOW).error).toMatch(/JSON object/);
        expect(parseConversationPatch('pinned', NOW).error).toMatch(/JSON object/);
        expect(parseConversationPatch([{ pinned: true }], NOW).error).toMatch(/JSON object/);
    });

    describe('section', () => {
        test('reads a trimmed label', () => {
            expect(parseConversationPatch({ section: '  Work  ' }, NOW)).toEqual({ patch: { section: 'Work' } });
        });

        test('null clears it', () => {
            expect(parseConversationPatch({ section: null }, NOW)).toEqual({ patch: { section: null } });
        });

        test('rejects a non-string, non-null value', () => {
            expect(parseConversationPatch({ section: 42 }, NOW).error).toMatch(/section/);
            expect(parseConversationPatch({ section: true }, NOW).error).toMatch(/section/);
            expect(parseConversationPatch({ section: ['Work'] }, NOW).error).toMatch(/section/);
        });

        test('rejects empty-after-trim — send null to clear instead', () => {
            expect(parseConversationPatch({ section: '' }, NOW).error).toMatch(/empty/);
            expect(parseConversationPatch({ section: '   ' }, NOW).error).toMatch(/empty/);
        });

        test('accepts exactly the cap and rejects one over it', () => {
            const atCap = 'x'.repeat(SECTION_MAX_LENGTH);
            const overCap = 'x'.repeat(SECTION_MAX_LENGTH + 1);
            expect(parseConversationPatch({ section: atCap }, NOW)).toEqual({ patch: { section: atCap } });
            expect(parseConversationPatch({ section: overCap }, NOW).error).toMatch(/60 characters or fewer/);
        });
    });
});
