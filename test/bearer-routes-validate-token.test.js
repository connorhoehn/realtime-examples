// test/bearer-routes-validate-token.test.js
//
// Judge: no bearer route skips validateToken. validateToken is where an
// interview guest is refused (src/middleware/interview-guest.ts), so a route
// that reads a bearer and authenticates it any other way would seat a guest.
//
// `src/server.ts` starts a server at import time, so (as in
// test/server-boot-*-route-dispatch.test.js) this reads its source. It
// enumerates every handler the HTTP dispatcher calls and fails on one it has
// not been told about; a new route has to be placed in one of the lists below,
// and a bearer route has to authenticate through validateToken.

'use strict';

const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.ts'), 'utf8');
const API_ROUTES = fs.readFileSync(path.join(__dirname, '..', 'src', 'realtime-fanout', 'api-routes.ts'), 'utf8');

/** Routes that take a browser bearer: each must reach validateToken. */
const BEARER = [
    'handlePresenceChannelSnapshot',
    'handleChatConversations',
    'handleCreateDmGroup',
    'handleChatConversationState',
    'handleChatPins',
    'handleChatChannelHistorySnapshot',
    'handleActiveCallsResume',
    'handleUploadRoute',
];
/** Routes that take no credential (probes, metrics, static files). */
const OPEN = ['handleHealthCheck', 'handleReadinessProbe', 'handleClusterInfo', 'handleStats', 'handleMetrics', 'serveStatic'];
/** A property handler set at boot (liveness); takes no credential. */
const OPEN_PROPERTIES = ['_livenessHandler'];
/** Routes with their own per-webhook HMAC secret, never a bearer. */
const WEBHOOK = ['handlePipelineWebhook'];

const BEARER_READ = /headers\[['"]authorization['"]\]|headers\.authorization|bearer-token-v1|Bearer\\s/i;

/** The body of a method on the server class, by name (with any modifiers). */
function methodBody(name) {
    const decl = new RegExp(`^    (?:private |public |protected )?(?:async )?${name}\\(`, 'm');
    const m = SRC.match(decl);
    if (!m) throw new Error(`method ${name} not found in server.ts`);
    const end = SRC.indexOf('\n    }\n', m.index);
    return SRC.slice(m.index, end);
}

/** The name of the class method that encloses a source offset. */
function enclosingMethod(offset) {
    const decl = /^    (?:private |public |protected )?(?:async )?(\w+)\([^\n]*\{\s*$/gm;
    let name = null;
    let m;
    while ((m = decl.exec(SRC)) && m.index < offset) name = m[1];
    return name;
}

/** The HTTP request dispatcher: createServer's callback. */
const DISPATCH = (() => {
    const start = SRC.indexOf('this.httpServer = http.createServer(');
    const end = SRC.indexOf('\n    serveStatic(', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return SRC.slice(start, end);
})();

/** Every `this.<handler>(` the dispatcher calls, apart from services and helpers. */
function dispatchedHandlers() {
    const names = new Set();
    for (const m of DISPATCH.matchAll(/this\.(\w+)\(/g)) names.add(m[1]);
    return [...names].filter((n) => /^(handle|serve|_)/.test(n) && n !== '_authBrowserRoute');
}

describe('every HTTP route the dispatcher calls is classified', () => {
    test('no unclassified handler: a new route must be listed as bearer, open or webhook', () => {
        const known = new Set([...BEARER, ...OPEN, ...OPEN_PROPERTIES, ...WEBHOOK]);
        expect(dispatchedHandlers().filter((n) => !known.has(n))).toEqual([]);
    });

    test('every listed handler is still dispatched (the lists do not rot)', () => {
        const dispatched = new Set(dispatchedHandlers());
        for (const n of [...BEARER, ...OPEN, ...OPEN_PROPERTIES, ...WEBHOOK]) expect([n, dispatched.has(n)]).toEqual([n, true]);
    });

    test('the inline routes are the two service-auth routes and the /api/ dispatcher', () => {
        // /internal/postmortem and /api/notify: HMAC envelope, no bearer.
        expect(DISPATCH.match(/guardServiceAuthRawHttp\(/g)).toHaveLength(2);
        expect(DISPATCH).toContain('dispatchApiRoute(req, res, apiMatch, {');
        // No inline bearer read anywhere in the dispatcher itself.
        expect(DISPATCH).not.toMatch(/headers\[['"]authorization['"]\]|headers\.authorization/i);
    });
});

describe('bearer routes authenticate through validateToken', () => {
    test.each(BEARER)('%s', (name) => {
        const body = methodBody(name);
        if (body.includes('this._authBrowserRoute(req, res)')) {
            // The shared helper answers the refusal itself and returns null.
            expect(body).toMatch(/const auth = await this\._authBrowserRoute\(req, res\);\s*if \(!auth\) return;/);
            return;
        }
        expect(body).toContain('await this.authMiddleware.validateToken(fakeReq)');
        // The refusal is answered with validateToken's own status, never swallowed.
        expect(body).toMatch(/catch \(err: any\) \{\s*const status = \(err && err\.statusCode\) \|\| 401;[\s\S]{0,400}?res\.writeHead\(status,[\s\S]{0,200}?return;/);
    });

    test('_authBrowserRoute authenticates with validateToken and answers its status', () => {
        const body = methodBody('_authBrowserRoute');
        expect(body).toContain('await this.authMiddleware.validateToken(fakeReq)');
        expect(body).toMatch(/const status = \(err && err\.statusCode\) \|\| 401;[\s\S]{0,300}?res\.writeHead\(status,[\s\S]{0,200}?return null;/);
    });

    test('every server method that reads an Authorization header calls validateToken', () => {
        const readers = new Set();
        for (const m of SRC.matchAll(/req\.headers\[['"]authorization['"]\]/gi)) readers.add(enclosingMethod(m.index));
        expect(readers.size).toBeGreaterThan(0);
        for (const name of readers) expect([name, methodBody(name).includes('this.authMiddleware.validateToken(')]).toEqual([name, true]);
    });

    test('nothing in server.ts decodes or verifies a token, or resolves a context without the guest refusal', () => {
        expect(SRC).not.toMatch(/\bjwt\.(decode|verify)\(/);
        expect(SRC).not.toMatch(/resolveUserContext\(/);
    });

    test('the WebSocket upgrade authenticates with validateToken before it seats, and answers 401', () => {
        const start = SRC.indexOf("this.httpServer.on('upgrade'");
        const block = SRC.slice(start, SRC.indexOf("this.wss.on('connection'", start));
        const auth = block.indexOf('await this.authMiddleware.validateToken(request)');
        expect(auth).toBeGreaterThan(-1);
        expect(block.indexOf('this.wss.handleUpgrade(')).toBeGreaterThan(auth);
        expect(block).toContain("'HTTP/1.1 401 Unauthorized'");
    });
});

describe('the /api/ dispatcher: one bearer exception, through validateToken', () => {
    test('only the capability read looks at a bearer, and it goes to authenticateCapabilityReader', () => {
        const reads = API_ROUTES.match(/headers\.authorization|headers\[['"]authorization['"]\]/gi) || [];
        expect(reads).toHaveLength(1);
        expect(API_ROUTES).toMatch(/match\.kind === 'capability-query'[\s\S]{0,200}?headers\.authorization[\s\S]{0,100}?const userId = await deps\.authenticateCapabilityReader\(req, res\);\s*if \(!userId\) return;/);
    });

    test('server.ts wires authenticateCapabilityReader to _authBrowserRoute', () => {
        expect(DISPATCH).toMatch(/authenticateCapabilityReader: async \(request, response\) =>\s*\(await this\._authBrowserRoute\(request, response\)\)\?\.userId \?\? null/);
    });

    test('every other /api/ route is behind the service-auth guard, which takes no bearer', () => {
        expect(API_ROUTES).toContain('const guarded = guardServiceAuthRawHttp(onAuthed, {');
    });
});

describe('open and webhook routes take no bearer', () => {
    test.each([...OPEN, ...WEBHOOK])('%s reads no Authorization header', (name) => {
        expect(methodBody(name)).not.toMatch(BEARER_READ);
    });
});
