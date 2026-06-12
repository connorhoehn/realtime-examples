// test/server-boot-health-ready-route-dispatch.test.js
//
// Boot-path regression net for the ALB-facing routing contract in
// `src/server.ts`. The wiring is what causes the load balancer to see
// the right status code at the right URL: `/ready` must dispatch to
// the O(1) `handleReadinessProbe` (PR-W1.5 + W3.4 contract), and
// `/health` must dispatch to the deeper `handleHealthCheck` which
// itself includes the same readiness gate so existing /health
// consumers (ALB, K8s) keep the pod out of rotation during boot/drain.
//
// Pre-existing coverage gap:
//   - test/server/health-endpoint.test.js admits in its header
//     docstring that it re-implements `handleHealthCheck` as a
//     standalone `makeHandler` function because src/server.js doesn't
//     export the class. It does NOT read src/server.ts; a refactor
//     that drops the `readiness-probe` check from `_healthHandler` or
//     swaps the `/health` ↔ `/ready` route dispatch stays green.
//   - test/server-boot-http-ready-ordering.test.js (hub#1435) asserts
//     `httpServer.listen → initialize → markHttpReady(true)` ordering
//     but does NOT assert which URL path is wired to which handler.
//   - test/node-manager-readiness-probe.test.js exercises
//     `NodeManager.readinessProbeReady()` in isolation.
//
// The class of regression we're guarding against:
//   A refactor that swaps the two routes (so `/health` synchronously
//   returns 200 from the O(1) probe and `/ready` does the deep Redis +
//   DDB checks) would silently invert the LB drain semantics — the
//   ALB would think a draining pod is fine because its O(1) probe
//   stayed 200 while its deep checks 503'd. Every unit test stays
//   green; the bug only surfaces under load at deploy/drain time.
//
//   Alternatively, dropping the `readiness-probe` check from
//   `_healthHandler` would silently re-introduce the pre-PR-W1.5 bug
//   where /health flips 200 before the node is ready for traffic.
//
// This file:
//   1. Asserts src/server.ts has an `if (req.url === '/health' &&
//      req.method === 'GET')` branch dispatching to
//      `this.handleHealthCheck(req, res)`.
//   2. Asserts the next-branch dispatches `req.url === '/ready' &&
//      req.method === 'GET'` to `this.handleReadinessProbe(req, res)`.
//   3. Asserts `handleReadinessProbe` body reads
//      `nodeManager.readinessProbeReady()` and returns `ready ? 200 :
//      503`.
//   4. Asserts `handleReadinessProbe` body contains NO `await` — must
//      be synchronous + O(1) + no I/O per the constitution's contract.
//   5. Asserts `handleHealthCheck` constructs `this._healthHandler` via
//      `makeHealthHandler({...})` imported from
//      `@connorhoehn/service-runtime`.
//   6. Asserts the `_healthHandler` checks list includes a check named
//      `'readiness-probe'` whose body consults `readinessProbeReady` so
//      /health degrades to 503 the same way /ready does during
//      boot/drain.

'use strict';

const fs   = require('fs');
const path = require('path');

const SERVER_TS_PATH = path.resolve(__dirname, '../src/server.ts');
const SERVER_SRC     = fs.readFileSync(SERVER_TS_PATH, 'utf8');

// Walk balanced braces from the position right after the opening `{`
// of a method/function body and return the body slice up to (but not
// including) the matching `}`.
function extractBracedBody(src, headerRegex) {
    const sigMatch = src.match(headerRegex);
    if (!sigMatch) return null;
    const headerEnd = sigMatch.index + sigMatch[0].length;
    // sigMatch[0] is expected to end with `{`.
    let depth = 1;
    let i = headerEnd;
    while (i < src.length && depth > 0) {
        const ch = src[i];
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        i++;
    }
    if (depth !== 0) return null;
    return src.slice(headerEnd, i - 1);
}

// Locate the body of the `handleReadinessProbe(_req: any, res: any): void { ... }` method.
const READINESS_BODY = extractBracedBody(
    SERVER_SRC,
    /handleReadinessProbe\s*\(\s*_req\s*:\s*any\s*,\s*res\s*:\s*any\s*\)\s*:\s*void\s*\{/
);

// Locate the body of the `async handleHealthCheck(req: any, res: any): Promise<void> { ... }` method.
const HEALTH_BODY = extractBracedBody(
    SERVER_SRC,
    /async\s+handleHealthCheck\s*\(\s*req\s*:\s*any\s*,\s*res\s*:\s*any\s*\)\s*:\s*Promise<void>\s*\{/
);

// ────────────────────────────────────────────────────────────────────────────
// 1) HTTP request listener routes `/health` and `/ready` to the right handlers
// ────────────────────────────────────────────────────────────────────────────

describe('boot-path wire-up: HTTP request listener routes /health → handleHealthCheck and /ready → handleReadinessProbe (PR-W1.5 + W3.4 contract)', () => {
    test('/health (GET) is dispatched to this.handleHealthCheck(req, res)', () => {
        // The dispatcher pattern in src/server.ts is a sequence of
        // `if (req.url === '<path>' && req.method === 'GET') { ... }`
        // branches. Match the literal `/health` branch and confirm
        // its body calls `this.handleHealthCheck(req, res)` — not
        // the readiness probe, not a stub, not `res.writeHead(200)`
        // inline.
        expect(SERVER_SRC).toMatch(
            /if\s*\(\s*req\.url\s*===\s*['"]\/health['"]\s*&&\s*req\.method\s*===\s*['"]GET['"]\s*\)\s*\{\s*this\.handleHealthCheck\s*\(\s*req\s*,\s*res\s*\)\s*;?\s*\}/
        );
    });

    test('/ready (GET) is dispatched to this.handleReadinessProbe(req, res)', () => {
        // The /ready route exists specifically so the ALB target
        // group has an O(1) probe — distinct from /health's deeper
        // Redis/DDB checks. Pinning the path → handler mapping here
        // catches a refactor that swaps the two or drops one.
        expect(SERVER_SRC).toMatch(
            /else\s+if\s*\(\s*req\.url\s*===\s*['"]\/ready['"]\s*&&\s*req\.method\s*===\s*['"]GET['"]\s*\)\s*\{[\s\S]*?this\.handleReadinessProbe\s*\(\s*req\s*,\s*res\s*\)\s*;?[\s\S]*?\}/
        );
    });

    test('/health branch precedes /ready branch lexically (chained else-if)', () => {
        // Both routes need to fire BEFORE the general WS upgrade /
        // 404 fallback at the bottom of the dispatcher. The two
        // branches are chained `if ... else if` today; if a
        // refactor moved /ready above the fallback but below an
        // earlier `return`, the route would go dark. Lexical order
        // is the simplest invariant to pin.
        const idxHealth = SERVER_SRC.indexOf("req.url === '/health'");
        const idxReady  = SERVER_SRC.indexOf("req.url === '/ready'");
        expect(idxHealth).toBeGreaterThan(-1);
        expect(idxReady).toBeGreaterThan(-1);
        expect(idxHealth).toBeLessThan(idxReady);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 2) handleReadinessProbe body is the O(1) readinessProbeReady() gate
// ────────────────────────────────────────────────────────────────────────────

describe('handleReadinessProbe source-shape: O(1) probe consulting nodeManager.readinessProbeReady() — no I/O', () => {
    test('handleReadinessProbe body is extractable from src/server.ts (refactor safety)', () => {
        // If a refactor renames the method or changes the signature
        // away from `(_req: any, res: any): void`, every assertion
        // below this point becomes vacuously true. Fail loudly here.
        expect(READINESS_BODY).not.toBeNull();
        expect(READINESS_BODY.length).toBeGreaterThan(100);
    });

    test('reads nm.readinessProbeReady() — the O(1) gate, not a deeper check', () => {
        // The gate that decides 200-vs-503 must be the synchronous
        // O(1) predicate from NodeManager. Anything else (a Redis
        // ping, a snapshot of cluster membership, an awaited promise)
        // would re-introduce the I/O that /ready is specifically
        // designed to avoid.
        expect(READINESS_BODY).toMatch(/nm\.readinessProbeReady\s*\(\s*\)/);
    });

    test('returns 200 when ready, 503 otherwise', () => {
        // PR-W1.5 contract: the code branches on the readiness
        // predicate's return value. Pinning the literal `ready ? 200
        // : 503` ternary catches a refactor that flips the codes or
        // drops the 503 path (which would mask boot/drain windows).
        expect(READINESS_BODY).toMatch(/const\s+code\s*=\s*ready\s*\?\s*200\s*:\s*503/);
        expect(READINESS_BODY).toMatch(/res\.writeHead\s*\(\s*code\s*,/);
    });

    test('body contains NO `await` — must be synchronous + no I/O', () => {
        // The constitution (.agent/CONSTITUTION.md lines 130-136)
        // says: "/ready synchronous, O(1), no I/O." An `await` inside
        // the body means a network round-trip or a promise
        // boundary — both forbidden. Pin the absence to catch a
        // refactor that "just adds one Redis ping for safety."
        expect(READINESS_BODY).not.toMatch(/\bawait\b/);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// 3) handleHealthCheck constructs _healthHandler via service-runtime + carries the readiness-probe check
// ────────────────────────────────────────────────────────────────────────────

describe('handleHealthCheck source-shape: makeHealthHandler wireup + readiness-probe check (PR-W1.5 follow-up + service-runtime adoption)', () => {
    test('handleHealthCheck body is extractable from src/server.ts (refactor safety)', () => {
        expect(HEALTH_BODY).not.toBeNull();
        expect(HEALTH_BODY.length).toBeGreaterThan(200);
    });

    test('makeHealthHandler is imported from @connorhoehn/service-runtime', () => {
        // service-runtime owns the platform-wide health body shape
        // (`{ service, version, status, checks, timestamp }`). If the
        // import drifts away from service-runtime to a local
        // implementation, the gateway re-forks the shared shape and
        // breaks the cross-service health-body contract.
        expect(SERVER_SRC).toMatch(
            /import\s*\{[^}]*\bmakeHealthHandler\b[^}]*\}\s*from\s*['"]@connorhoehn\/service-runtime['"]/
        );
    });

    test('handleHealthCheck constructs this._healthHandler via makeHealthHandler({...}) lazily', () => {
        // Lazy construction (`if (!this._healthHandler)`) is
        // load-bearing because the handler closes over `this`, which
        // isn't safe to capture at class-construction time before
        // the nodeManager etc. are wired. Pin the lazy pattern.
        expect(HEALTH_BODY).toMatch(/if\s*\(\s*!\s*this\._healthHandler\s*\)/);
        expect(HEALTH_BODY).toMatch(/this\._healthHandler\s*=\s*makeHealthHandler\s*\(\s*\{/);
    });

    test('makeHealthHandler config includes a check named "readiness-probe"', () => {
        // The whole point of PR-W1.5: /health must surface 503
        // during boot/drain the same way /ready does. The
        // readiness-probe check is what gives ALB consumers (which
        // poll /health, not /ready) the same drain signal. Dropping
        // this check would silently re-introduce the pre-PR-W1.5
        // bug where /health returns 200 while the node is still
        // joining.
        expect(HEALTH_BODY).toMatch(/name\s*:\s*['"]readiness-probe['"]/);
    });

    test('"readiness-probe" check body computes a TIERED verdict (EKS #13/#14), not the partition-gating readinessProbeReady()', () => {
        // EKS findings #13 + #14 retired the old contract where /health
        // mirrored nm.readinessProbeReady() — that predicate hard-503s on
        // a `partitioned` gossip status and on a fresh N>1 pod with no
        // peers yet, which caused (a) a total Service-endpoint outage from
        // a gossip-layer problem even though Redis-coordinated serving was
        // fine (#14), and (b) rolling-deploy deadlock during cluster
        // formation (#13).
        //
        // The check now derives traffic-serving readiness from the tiered
        // `readinessVerdict()` helper: HTTP up + (Redis when required),
        // with cluster gossip state INFORMATIONAL unless strict mode is on.
        expect(HEALTH_BODY).toMatch(/readinessVerdict\s*\(\s*\{/);
        // Still gated on HTTP readiness so /health 503s during boot/drain.
        expect(HEALTH_BODY).toMatch(/_httpReady/);
        // The named check must NOT route its ok through the old
        // partition-gating predicate.
        expect(HEALTH_BODY).not.toMatch(/readinessProbeReady\s*\(\s*\)/);
    });
});
