// test/server-boot-http-deps-wiring.test.js
//
// F18(b)/(c) regression net for the /api/* HTTP surface's deps object in
// src/server.ts (dispatchApiRoute call inside setupHttpServer()).
//
// `src/server.ts` starts a real server at import time (Redis/DDB/Cognito
// wiring, http.createServer + listen), so it cannot be required in-process
// in a unit test. Following the repo's existing convention for this
// (test/server-boot-conversation-state-route-dispatch.test.js,
// test/server-boot-health-ready-route-dispatch.test.js) this asserts on the
// source of the dispatcher instead.
//
// Bugs this guards against:
//   F18(b) — the deps object passed to dispatchApiRoute omitted `rateLimiter`
//     and `auditLog` entirely, so enforceRateLimit()/writeAuditLog() in
//     api-routes.ts always short-circuited on `!deps.rateLimiter` /
//     `!deps.auditLog`: no 429s and no audit writes ever happened on this
//     HTTP surface, regardless of load or configuration.
//   F18(c) — the idempotency cache passed in was
//     `this._idempotencyCache ?? createIdempotencyCache(null)`, constructed
//     fresh on every single request whenever `_idempotencyCache` was null
//     (i.e. whenever Redis never connected). Every request got its own empty
//     cache, so Idempotency-Key dedup silently never worked when Redis was
//     down — exactly the outage scenario dedup exists for.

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

describe('F18(b) — /api/* deps carries rateLimiter + auditLog', () => {
    test('setupHttpServer\'s dispatchApiRoute deps includes a rateLimiter', () => {
        const body = methodBody('setupHttpServer');
        expect(body).toMatch(/rateLimiter:\s*this\.messageRouter\.rateLimiter/);
    });

    test('setupHttpServer\'s dispatchApiRoute deps includes an auditLog', () => {
        const body = methodBody('setupHttpServer');
        expect(body).toMatch(/auditLog:\s*this\._auditLog/);
    });

    test('the audit log built in initializeServices is stashed on `this` for setupHttpServer to read', () => {
        const body = methodBody('initializeServices');
        expect(body).toMatch(/this\._auditLog\s*=\s*auditLog/);
    });
});

describe('F18(c) — idempotency cache persists across requests', () => {
    test('the constructor seeds _idempotencyCache eagerly (not left null until Redis connects)', () => {
        const body = methodBody('constructor');
        expect(body).toMatch(/this\._idempotencyCache\s*=\s*createIdempotencyCache\(null\)/);
    });

    test('the per-request deps site does not rebuild a fresh cache inline', () => {
        const body = methodBody('setupHttpServer');
        // The old bug: `this._idempotencyCache ?? createIdempotencyCache(null)`
        // evaluated on every request. Guard against that pattern coming back.
        expect(body).not.toMatch(/idempotency:\s*this\._idempotencyCache\s*\?\?/);
        expect(body).toMatch(/idempotency:\s*this\._idempotencyCache,/);
    });
});
