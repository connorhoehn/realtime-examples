// test/server-boot-conversation-state-route-dispatch.test.js
//
// Boot-path regression net for PATCH /api/chat/conversations/:channel — the
// per-person pin / mute / mark-unread on a conversation.
//
// `src/server.ts` exports nothing and starts a server at import time, so its
// routing cannot be exercised in-process; the repo's existing convention for
// this (test/server-boot-health-ready-route-dispatch.test.js) is to assert on
// the source of the dispatcher. The behaviour underneath is covered properly
// elsewhere: test/realtime-fanout/chat/conversation-state-patch.test.js for
// the body rules and conversations-store-state.test.js for the writes.
//
// The regressions this guards against:
//   - the PATCH branch being dropped or narrowed to an exact-match path, so
//     `/api/chat/conversations/room%3Adesign` falls through to the generic
//     /api/ dispatcher and 404s;
//   - the handler trusting a userId from the body or path rather than the
//     authenticated subject (it would let anyone mute anyone's inbox);
//   - the notification fan-out losing its mute check, which is invisible —
//     every test stays green and muted people simply start being notified.

'use strict';

const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.ts'), 'utf8');

/** The body of a method on the server class, by name (with any modifiers). */
function methodBody(name) {
    const decl = new RegExp(`^    (?:private |public |protected )?(?:async )?${name}\\(`, 'm');
    const m = SRC.match(decl);
    expect(m).not.toBeNull();
    const start = m.index;
    const end = SRC.indexOf('\n    }\n', start);
    expect(end).toBeGreaterThan(start);
    return SRC.slice(start, end);
}

describe('PATCH /api/chat/conversations/:channel — dispatch', () => {
    test('a PATCH under the conversations path reaches handleChatConversationState', () => {
        const branch = SRC.match(
            /\(req\.method === 'PATCH' \|\| req\.method === 'OPTIONS'\)[\s\S]{0,400}?handleChatConversationState\(req, res, urlPathOnly\)/,
        );
        expect(branch).not.toBeNull();
    });

    test('the branch matches by prefix, so an encoded channel segment still routes', () => {
        const branch = SRC.match(/req\.method === 'PATCH'[\s\S]{0,400}?handleChatConversationState/)[0];
        expect(branch).toContain("startsWith('/api/chat/conversations/')");
    });

    test('the GET inbox is still its own exact-match branch', () => {
        expect(SRC).toContain("urlPathOnly === '/api/chat/conversations'");
        expect(SRC).toContain('this.handleChatConversations(req, res)');
    });

    test('the shared browser-route CORS advertises PATCH, or a cross-origin preflight fails', () => {
        const auth = methodBody('_authBrowserRoute');
        // Package 17: the headers come from the origin allowlist helper; the methods are its third argument.
        expect(auth).toMatch(/corsHeadersForRequest\(req, this\.originPolicy, '[^']*PATCH[^']*'/);
    });
});

describe('handleChatConversationState', () => {
    const body = methodBody('handleChatConversationState');

    test('authenticates as a browser route and writes for the authenticated subject only', () => {
        expect(body).toContain('this._authBrowserRoute(req, res)');
        // Every write is keyed on auth.userId; nothing reads a userId from
        // the body or the path.
        expect(body).toMatch(/setPinned\(auth\.userId/);
        expect(body).toMatch(/setMuted\(auth\.userId/);
        expect(body).toMatch(/setUnreadFrom\(auth\.userId/);
        expect(body).toMatch(/setSection\(auth\.userId/);
        expect(body).not.toMatch(/body\.userId|body\?\.userId/);
    });

    test('takes the channel from the path, decoded', () => {
        expect(body).toContain("urlPathOnly.slice('/api/chat/conversations/'.length)");
        expect(body).toContain('decodeURIComponent');
    });

    test('validates through the shared parser rather than inline', () => {
        expect(body).toContain('parseConversationPatch(body)');
        expect(body).toMatch(/'error' in parsed[\s\S]{0,80}400/);
    });

    test('answers with the updated row', () => {
        expect(body).toContain('JSON.stringify({ conversation })');
    });

    test('says so when the index is not configured rather than pretending it worked', () => {
        expect(body).toMatch(/if \(!store\) return fail\(503/);
    });
});

describe('_notifyChatMembers respects a mute', () => {
    const body = methodBody('_notifyChatMembers');

    test('asks the conversations index who has muted the channel', () => {
        expect(body).toMatch(/_conversationsStore\?\.mutedMembers\(info\.channel, recipients\)/);
    });

    test('skips them', () => {
        expect(body).toMatch(/if \(muted\.has\(member\)\) continue;/);
    });

    test('a failed lookup notifies everyone rather than nobody', () => {
        // `muted` starts empty and the catch leaves it empty — a lookup that
        // throws must not swallow the notification.
        expect(body).toMatch(/let muted = new Set<string>\(\);/);
        expect(body).toMatch(/catch[\s\S]{0,160}?logger\.warn\('chat mute lookup failed'/);
    });

    test('still never waits on, or fails for, a notification', () => {
        expect(body).toContain('void (async () => {');
        expect(body).toMatch(/\}\)\(\);/);
    });
});
