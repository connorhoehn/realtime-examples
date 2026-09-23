// test/server/livez-endpoint.test.js
//
// EKS finding #3 (.agent/EKS-DISCOVERY-2026-06-11.md) — process-only
// /livez liveness probe.
//
// Contract under test:
//   1. createLivenessHandler() returns 200 + {alive:true} UNCONDITIONALLY —
//      including when Redis and DDB are down — because it never consults
//      dependencies. The on-cluster failure mode this prevents: liveness
//      and readiness both on the dependency-inclusive /health meant a >45s
//      Redis/DDB outage SIGTERM-restarted every gateway pod (full-fleet
//      connection wipe) instead of just marking them unready.
//   2. The handler is synchronous and does no I/O.
//   3. src/server.ts routes GET /livez to the liveness handler, keeps
//      GET /health on handleHealthCheck (readiness role), and the
//      liveness module itself never references redis/dynamo/cluster.

'use strict';

const fs = require('fs');
const path = require('path');

const {
    createLivenessHandler,
    readEventLoopLagSeconds,
    readEventLoopLagMs,
} = require('../../src/observability/liveness');

/** Minimal http.ServerResponse stand-in recording writeHead + end. */
function makeRes() {
    return {
        statusCode: null,
        headers: null,
        body: null,
        writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
        end(body) { this.body = body; },
    };
}

describe('/livez — process-only liveness (EKS finding #3)', () => {
    test('returns 200 + alive:true with all dependency state failing', () => {
        // Simulate the worst dependency outage the gateway can be in. The
        // handler takes no dependency context at all — constructing it next
        // to a "everything is down" world proves the point structurally:
        // there is nothing here it COULD check.
        const downWorld = {
            redisConnected: false,
            dynamoClient: { send: () => { throw new Error('DDB down'); } },
        };
        expect(downWorld.redisConnected).toBe(false); // the outage is real

        const handler = createLivenessHandler();
        const res = makeRes();
        handler({ url: '/livez', method: 'GET' }, res);

        expect(res.statusCode).toBe(200);
        expect(res.headers['Content-Type']).toBe('application/json');
        const body = JSON.parse(res.body);
        expect(body.alive).toBe(true);
        expect(typeof body.pid).toBe('number');
        expect(typeof body.uptimeSeconds).toBe('number');
    });

    test('responds synchronously (no await between request and response)', () => {
        const handler = createLivenessHandler();
        const res = makeRes();
        handler({ url: '/livez', method: 'GET' }, res);
        // If the handler were async/deferred, statusCode would still be null
        // on the same tick.
        expect(res.statusCode).toBe(200);
    });

    test('includes event-loop delay stats when perf_hooks monitor is available', () => {
        const handler = createLivenessHandler();
        const res = makeRes();
        handler({ url: '/livez', method: 'GET' }, res);
        const body = JSON.parse(res.body);
        // monitorEventLoopDelay exists on all supported Node versions; the
        // stats block is informational and must never gate the 200.
        expect(body.eventLoopDelay).toBeDefined();
        expect(typeof body.eventLoopDelay.p99Ms).toBe('number');
    });

    test('repeated probes keep returning 200 (monitor reset path)', () => {
        const handler = createLivenessHandler();
        for (let i = 0; i < 3; i++) {
            const res = makeRes();
            handler({ url: '/livez', method: 'GET' }, res);
            expect(res.statusCode).toBe(200);
            expect(JSON.parse(res.body).alive).toBe(true);
        }
    });
});

describe('shared event-loop-lag readers (EKS #18 — readiness saturation signal)', () => {
    test('readEventLoopLagSeconds returns a non-negative number (or null on old Node)', () => {
        const v = readEventLoopLagSeconds('p99');
        // monitorEventLoopDelay exists on all supported Node versions → number.
        expect(v === null || (typeof v === 'number' && v >= 0)).toBe(true);
    });

    test('readEventLoopLagMs is the ms-scaled view of the seconds reader', () => {
        const sec = readEventLoopLagSeconds('mean');
        const ms = readEventLoopLagMs('mean');
        if (sec === null) {
            expect(ms).toBeNull();
        } else {
            expect(typeof ms).toBe('number');
            expect(ms).toBeGreaterThanOrEqual(0);
        }
    });

    test('reading the shared lag monitor does NOT break /livez (its own monitor is separate)', () => {
        readEventLoopLagSeconds('p99');
        const handler = createLivenessHandler();
        const res = makeRes();
        handler({ url: '/livez', method: 'GET' }, res);
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).alive).toBe(true);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Source-contract: routing + dependency-free guarantee
// ────────────────────────────────────────────────────────────────────────────

describe('/livez — source contracts (route wiring + no dependencies)', () => {
    const SERVER_SRC = fs.readFileSync(
        path.resolve(__dirname, '../../src/server.ts'), 'utf8');
    const LIVENESS_SRC = fs.readFileSync(
        path.resolve(__dirname, '../../src/observability/liveness.ts'), 'utf8');

    test('GET /livez dispatches to the liveness handler in src/server.ts', () => {
        expect(SERVER_SRC).toMatch(
            /if\s*\(\s*req\.url\s*===\s*['"]\/livez['"]\s*&&\s*req\.method\s*===\s*['"]GET['"]\s*\)/
        );
        expect(SERVER_SRC).toMatch(/this\._livenessHandler\s*=\s*createLivenessHandler\(\)/);
        expect(SERVER_SRC).toMatch(/this\._livenessHandler\(req,\s*res\)/);
    });

    test('GET /health still dispatches to handleHealthCheck (readiness role unchanged)', () => {
        expect(SERVER_SRC).toMatch(
            /if\s*\(\s*req\.url\s*===\s*['"]\/health['"]\s*&&\s*req\.method\s*===\s*['"]GET['"]\s*\)\s*\{\s*this\.handleHealthCheck\s*\(\s*req\s*,\s*res\s*\)/
        );
    });

    test('liveness module never references redis, dynamo, or cluster substrate', () => {
        // The entire point of /livez. Any dependency creep here re-introduces
        // the fleet-restart failure mode. Comments are stripped first — the
        // header docstring legitimately *describes* the Redis/DDB outage
        // scenario; the code must never touch them.
        const code = LIVENESS_SRC.replace(/\/\/[^\n]*/g, '');
        expect(code).not.toMatch(/redis/i);
        expect(code).not.toMatch(/dynamo|ddb/i);
        expect(code).not.toMatch(/clusterManager|nodeManager/);
        expect(code).not.toMatch(/\bawait\b/);
    });

    test('helm: gateway liveness probe points at /livez, readiness at /ready (NFR #89: no DynamoDB/Redis RPC in readiness)', () => {
        const DEPLOY_SRC = fs.readFileSync(
            path.resolve(__dirname,
                '../../k8s/helm/realtime-examples/templates/deployment-gateway.yaml'),
            'utf8');
        expect(DEPLOY_SRC).toMatch(/"livenessPath"\s+"\/livez"/);
        expect(DEPLOY_SRC).toMatch(/"readinessPath"\s+"\/ready"/);
    });
});
