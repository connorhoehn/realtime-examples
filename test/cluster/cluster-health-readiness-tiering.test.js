// test/cluster/cluster-health-readiness-tiering.test.js
//
// EKS findings #13 + #14 — tiered readiness, formation grace, and the
// grace-aware / rate-limited split-brain warn loop.
//
// Context (.agent/EKS-DISCOVERY-2026-06-11.md "Phase-2 live findings"):
//
//   #14 — "partitioned" cluster-health used to 503 the /health readiness
//         gate, zeroing out every Service endpoint and causing a total
//         traffic outage from a gossip-layer problem, even though
//         Redis-coordinated serving works fine.
//   #13 — a fresh shape-2 pod expecting N peers reports partitioned during
//         formation → never Ready → rolling deploys deadlock.
//
// This file pins:
//   1. readinessVerdict(): partitioned is INFORMATIONAL by default
//      (ok stays true); strict mode (WSG_READINESS_REQUIRE_CLUSTER)
//      restores the old 503; grace suppresses even the strict 503.
//   2. Traffic-serving tier: HTTP up + (Redis when required).
//   3. Formation grace window helpers + env parsing.
//   4. splitBrainWarnDecision() / SplitBrainWarnLimiter: info during
//      grace, warn-burst-then-once-per-minute after grace.

'use strict';

const {
    readinessVerdict,
    readinessRequiresCluster,
    formationGraceMs,
    inFormationGrace,
    splitBrainWarnDecision,
    SplitBrainWarnLimiter,
    DEFAULT_FORMATION_GRACE_MS,
    ConnectionSaturationTracker,
    connectionSaturationConfig,
    DEFAULT_READINESS_CONN_HIGH_PCT,
    DEFAULT_READINESS_CONN_LOW_PCT,
    DEFAULT_READINESS_LAG_SHED_MS,
    DEFAULT_READINESS_LAG_RECOVER_MS,
} = require('../../src/cluster/cluster-health');

const base = {
    httpReady: true,
    redisRequired: false,
    redisConnected: true,
    clusterStatus: 'healthy',
    strictCluster: false,
    inGrace: false,
};

describe('readinessVerdict() — traffic-serving tier', () => {
    test('HTTP up + healthy → ok:true (serving)', () => {
        const v = readinessVerdict({ ...base });
        expect(v.ok).toBe(true);
        expect(v.reason).toBe('serving');
    });

    test('HTTP NOT ready → ok:false (http-not-ready) even if everything else fine', () => {
        const v = readinessVerdict({ ...base, httpReady: false });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('http-not-ready');
    });

    test('Redis required + disconnected → ok:false (redis-required-unavailable)', () => {
        const v = readinessVerdict({ ...base, redisRequired: true, redisConnected: false });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('redis-required-unavailable');
    });

    test('Redis NOT required + disconnected → ok:true (serve through Redis outage)', () => {
        const v = readinessVerdict({ ...base, redisRequired: false, redisConnected: false });
        expect(v.ok).toBe(true);
        expect(v.reason).toBe('serving');
    });
});

describe('readinessVerdict() — finding #14: partitioned is informational by default', () => {
    test('DEFAULT mode: partitioned → ok STAYS true (serves via Redis coordination)', () => {
        const v = readinessVerdict({ ...base, clusterStatus: 'partitioned', strictCluster: false });
        expect(v.ok).toBe(true);
        expect(v.reason).toBe('serving');
    });

    test('DEFAULT mode: degraded → ok true', () => {
        const v = readinessVerdict({ ...base, clusterStatus: 'degraded', strictCluster: false });
        expect(v.ok).toBe(true);
    });

    test('DEFAULT mode: partitioned + Redis required & connected → still ok (Redis is the serving substrate)', () => {
        const v = readinessVerdict({
            ...base,
            clusterStatus: 'partitioned',
            strictCluster: false,
            redisRequired: true,
            redisConnected: true,
        });
        expect(v.ok).toBe(true);
    });
});

describe('readinessVerdict() — strict mode restores old behavior', () => {
    test('STRICT mode: partitioned (not in grace) → ok:false (cluster-partitioned-strict)', () => {
        const v = readinessVerdict({
            ...base,
            clusterStatus: 'partitioned',
            strictCluster: true,
            inGrace: false,
        });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('cluster-partitioned-strict');
    });

    test('STRICT mode: healthy → ok:true', () => {
        const v = readinessVerdict({ ...base, clusterStatus: 'healthy', strictCluster: true });
        expect(v.ok).toBe(true);
    });

    test('STRICT mode: degraded → ok:true (only partitioned trips strict)', () => {
        const v = readinessVerdict({ ...base, clusterStatus: 'degraded', strictCluster: true });
        expect(v.ok).toBe(true);
    });
});

describe('readinessVerdict() — finding #13: formation grace suppresses strict 503', () => {
    test('STRICT mode + partitioned + IN grace → ok:true (forming pod must not deadlock rollout)', () => {
        const v = readinessVerdict({
            ...base,
            clusterStatus: 'partitioned',
            strictCluster: true,
            inGrace: true,
        });
        expect(v.ok).toBe(true);
        expect(v.reason).toBe('serving');
    });

    test('grace never overrides the HTTP / Redis tiers', () => {
        // Even in grace, no HTTP listener = not serving.
        const v1 = readinessVerdict({ ...base, httpReady: false, inGrace: true });
        expect(v1.ok).toBe(false);
        expect(v1.reason).toBe('http-not-ready');

        // Even in grace, a required-but-down Redis = not serving.
        const v2 = readinessVerdict({
            ...base,
            redisRequired: true,
            redisConnected: false,
            inGrace: true,
        });
        expect(v2.ok).toBe(false);
        expect(v2.reason).toBe('redis-required-unavailable');
    });
});

describe('readinessVerdict() — finding #18: connection-saturation shed tier', () => {
    test('not shedding → ok:true (serving)', () => {
        const v = readinessVerdict({ ...base, connectionShedding: false });
        expect(v.ok).toBe(true);
        expect(v.reason).toBe('serving');
    });

    test('shedding → ok:false (connection-saturation-shedding)', () => {
        const v = readinessVerdict({ ...base, connectionShedding: true });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('connection-saturation-shedding');
    });

    test('shedding composes WITH cluster tiers — sheds regardless of strict/partitioned', () => {
        const v = readinessVerdict({
            ...base,
            connectionShedding: true,
            clusterStatus: 'healthy',
            strictCluster: false,
        });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('connection-saturation-shedding');
    });

    test('HTTP / Redis hard gates win over the shed tier (more fundamental fault)', () => {
        const v1 = readinessVerdict({ ...base, httpReady: false, connectionShedding: true });
        expect(v1.reason).toBe('http-not-ready');
        const v2 = readinessVerdict({
            ...base,
            redisRequired: true,
            redisConnected: false,
            connectionShedding: true,
        });
        expect(v2.reason).toBe('redis-required-unavailable');
    });
});

describe('readinessVerdict() — finding #18: event-loop-saturation shed tier (PRIMARY)', () => {
    test('eventLoopShedding → ok:false (event-loop-saturation-shedding)', () => {
        const v = readinessVerdict({ ...base, eventLoopShedding: true });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('event-loop-saturation-shedding');
    });

    test('lag arm is checked BEFORE conn-count arm — reason reflects the honest cause', () => {
        // Both arms shedding: lag (primary) must win the reason.
        const v = readinessVerdict({
            ...base,
            eventLoopShedding: true,
            connectionShedding: true,
        });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('event-loop-saturation-shedding');
    });

    test('conn-count arm still trips on its own when lag is fine (backstop)', () => {
        const v = readinessVerdict({
            ...base,
            eventLoopShedding: false,
            connectionShedding: true,
        });
        expect(v.ok).toBe(false);
        expect(v.reason).toBe('connection-saturation-shedding');
    });

    test('HTTP / Redis hard gates win over the lag shed tier', () => {
        const v1 = readinessVerdict({ ...base, httpReady: false, eventLoopShedding: true });
        expect(v1.reason).toBe('http-not-ready');
        const v2 = readinessVerdict({
            ...base,
            redisRequired: true,
            redisConnected: false,
            eventLoopShedding: true,
        });
        expect(v2.reason).toBe('redis-required-unavailable');
    });

    test('neither arm shedding → serving', () => {
        const v = readinessVerdict({ ...base, eventLoopShedding: false, connectionShedding: false });
        expect(v.ok).toBe(true);
        expect(v.reason).toBe('serving');
    });
});

describe('ConnectionSaturationTracker — event-loop-lag arm (finding #18, PRIMARY)', () => {
    const cfg = { highPct: 0.85, lowPct: 0.70, lagShedMs: 250, lagRecoverMs: 100 };

    test('low lag → not lag-shedding', () => {
        const t = new ConnectionSaturationTracker(cfg);
        const r = t.evaluate(0, 1000, 50);
        expect(r.lagShedding).toBe(false);
        expect(r.shedding).toBe(false);
        expect(r.enteredShedding).toBe(false);
        expect(t.isLagShedding()).toBe(false);
    });

    test('lag crossing high threshold → lag-shedding + enteredShedding once', () => {
        const t = new ConnectionSaturationTracker(cfg);
        const r1 = t.evaluate(0, 1000, 250); // exactly at shed threshold
        expect(r1.lagShedding).toBe(true);
        expect(r1.enteredShedding).toBe(true);
        // Still over → still shedding, but does not re-count the entry.
        const r2 = t.evaluate(0, 1000, 400);
        expect(r2.lagShedding).toBe(true);
        expect(r2.enteredShedding).toBe(false);
    });

    test('hysteresis: stays shedding between recover and shed thresholds', () => {
        const t = new ConnectionSaturationTracker(cfg);
        t.evaluate(0, 1000, 300); // enter
        // Drop to 150ms — below shed (250) but above recover (100). Sticky.
        expect(t.evaluate(0, 1000, 150).lagShedding).toBe(true);
        // At recover (100), NOT below → still shedding.
        expect(t.evaluate(0, 1000, 100).lagShedding).toBe(true);
    });

    test('recovers only after dropping BELOW recover threshold', () => {
        const t = new ConnectionSaturationTracker(cfg);
        t.evaluate(0, 1000, 300); // shedding
        expect(t.evaluate(0, 1000, 99).lagShedding).toBe(false); // below 100 → recover
        // Re-entry re-counts.
        const re = t.evaluate(0, 1000, 300);
        expect(re.lagShedding).toBe(true);
        expect(re.enteredShedding).toBe(true);
    });

    test('lagMs null/NaN → lag arm never engages (fail open), state untouched', () => {
        const t = new ConnectionSaturationTracker(cfg);
        expect(t.evaluate(0, 1000, null).lagShedding).toBe(false);
        expect(t.evaluate(0, 1000, NaN).lagShedding).toBe(false);
        // A missing read after entering shedding must NOT silently flip back.
        t.evaluate(0, 1000, 300); // enter via lag
        expect(t.evaluate(0, 1000, null).lagShedding).toBe(true);
    });

    test('lag arm and conn-count arm are independent; either trips enteredShedding', () => {
        const t = new ConnectionSaturationTracker(cfg);
        // Conn count crosses high (1000*0.85=850) while lag is fine → conn arm sheds.
        const r1 = t.evaluate(850, 1000, 10);
        expect(r1.shedding).toBe(true);
        expect(r1.lagShedding).toBe(false);
        expect(r1.enteredShedding).toBe(true);
        // Now lag also spikes while still conn-shedding → no new "entered" tick
        // (already shedding combined).
        const r2 = t.evaluate(850, 1000, 300);
        expect(r2.lagShedding).toBe(true);
        expect(r2.enteredShedding).toBe(false);
        expect(t.isShedding()).toBe(true);
    });

    test('combined isShedding() true when only lag arm is shedding', () => {
        const t = new ConnectionSaturationTracker(cfg);
        t.evaluate(0, 1000, 300);
        expect(t.isShedding()).toBe(true);
    });
});

describe('ConnectionSaturationTracker — hysteresis state machine (finding #18)', () => {
    test('below high-watermark → not shedding (ok:true upstream)', () => {
        // max 4000, high=0.85 → 3400, low=0.70 → 2800
        const t = new ConnectionSaturationTracker({ highPct: 0.85, lowPct: 0.70 });
        const r = t.evaluate(3000, 4000);
        expect(r.shedding).toBe(false);
        expect(r.highWatermark).toBe(3400);
        expect(r.lowWatermark).toBe(2800);
        expect(t.isShedding()).toBe(false);
    });

    test('crossing high-watermark → shedding + enteredShedding=true once', () => {
        const t = new ConnectionSaturationTracker({ highPct: 0.85, lowPct: 0.70 });
        const r1 = t.evaluate(3400, 4000); // exactly at high
        expect(r1.shedding).toBe(true);
        expect(r1.enteredShedding).toBe(true);
        // Subsequent ticks still shedding but DO NOT re-count the entry.
        const r2 = t.evaluate(3500, 4000);
        expect(r2.shedding).toBe(true);
        expect(r2.enteredShedding).toBe(false);
    });

    test('hysteresis: stays shedding between low and high watermarks (NOT at high)', () => {
        const t = new ConnectionSaturationTracker({ highPct: 0.85, lowPct: 0.70 });
        t.evaluate(3400, 4000); // enter shedding
        // Drop to 3000 — below high (3400) but above low (2800). Sticky: still sheds.
        const r = t.evaluate(3000, 4000);
        expect(r.shedding).toBe(true);
        expect(r.enteredShedding).toBe(false);
        // Drop to 2800 — at low, NOT below → still shedding.
        expect(t.evaluate(2800, 4000).shedding).toBe(true);
    });

    test('recovers only after dropping BELOW low-watermark', () => {
        const t = new ConnectionSaturationTracker({ highPct: 0.85, lowPct: 0.70 });
        t.evaluate(3400, 4000); // shedding
        expect(t.evaluate(2799, 4000).shedding).toBe(false); // below 2800 → recover
        // And re-entry re-counts.
        const reentry = t.evaluate(3400, 4000);
        expect(reentry.shedding).toBe(true);
        expect(reentry.enteredShedding).toBe(true);
    });

    test('serving stays serving until reaching high (low alone does not trip it)', () => {
        const t = new ConnectionSaturationTracker({ highPct: 0.85, lowPct: 0.70 });
        // Climb past low (2800) but below high (3400) — must NOT start shedding.
        expect(t.evaluate(2900, 4000).shedding).toBe(false);
        expect(t.evaluate(3399, 4000).shedding).toBe(false);
        expect(t.evaluate(3400, 4000).shedding).toBe(true);
    });

    test('max <= 0 disables the tier (never sheds, guards misconfig)', () => {
        const t = new ConnectionSaturationTracker({ highPct: 0.85, lowPct: 0.70 });
        const r = t.evaluate(99999, 0);
        expect(r.shedding).toBe(false);
        expect(r.enteredShedding).toBe(false);
    });
});

describe('connectionSaturationConfig() — env parsing', () => {
    const ORIG_HIGH = process.env.WSG_READINESS_CONN_HIGH_PCT;
    const ORIG_LOW = process.env.WSG_READINESS_CONN_LOW_PCT;
    const ORIG_LAG_SHED = process.env.WSG_READINESS_LAG_SHED_MS;
    const ORIG_LAG_RECOVER = process.env.WSG_READINESS_LAG_RECOVER_MS;
    afterEach(() => {
        if (ORIG_HIGH === undefined) delete process.env.WSG_READINESS_CONN_HIGH_PCT;
        else process.env.WSG_READINESS_CONN_HIGH_PCT = ORIG_HIGH;
        if (ORIG_LOW === undefined) delete process.env.WSG_READINESS_CONN_LOW_PCT;
        else process.env.WSG_READINESS_CONN_LOW_PCT = ORIG_LOW;
        if (ORIG_LAG_SHED === undefined) delete process.env.WSG_READINESS_LAG_SHED_MS;
        else process.env.WSG_READINESS_LAG_SHED_MS = ORIG_LAG_SHED;
        if (ORIG_LAG_RECOVER === undefined) delete process.env.WSG_READINESS_LAG_RECOVER_MS;
        else process.env.WSG_READINESS_LAG_RECOVER_MS = ORIG_LAG_RECOVER;
    });

    test('lag thresholds default to 250ms shed / 100ms recover', () => {
        delete process.env.WSG_READINESS_LAG_SHED_MS;
        delete process.env.WSG_READINESS_LAG_RECOVER_MS;
        const c = connectionSaturationConfig();
        expect(c.lagShedMs).toBe(DEFAULT_READINESS_LAG_SHED_MS);
        expect(c.lagRecoverMs).toBe(DEFAULT_READINESS_LAG_RECOVER_MS);
        expect(DEFAULT_READINESS_LAG_SHED_MS).toBe(250);
        expect(DEFAULT_READINESS_LAG_RECOVER_MS).toBe(100);
    });

    test('lag threshold env overrides honored', () => {
        process.env.WSG_READINESS_LAG_SHED_MS = '500';
        process.env.WSG_READINESS_LAG_RECOVER_MS = '200';
        const c = connectionSaturationConfig();
        expect(c.lagShedMs).toBe(500);
        expect(c.lagRecoverMs).toBe(200);
    });

    test('lag recover >= shed collapses hysteresis → BOTH revert to defaults', () => {
        process.env.WSG_READINESS_LAG_SHED_MS = '100';
        process.env.WSG_READINESS_LAG_RECOVER_MS = '300';
        const c = connectionSaturationConfig();
        expect(c.lagShedMs).toBe(DEFAULT_READINESS_LAG_SHED_MS);
        expect(c.lagRecoverMs).toBe(DEFAULT_READINESS_LAG_RECOVER_MS);
    });

    test('invalid / non-positive lag values fall back to defaults', () => {
        process.env.WSG_READINESS_LAG_SHED_MS = 'banana';
        process.env.WSG_READINESS_LAG_RECOVER_MS = '-5';
        const c = connectionSaturationConfig();
        expect(c.lagShedMs).toBe(DEFAULT_READINESS_LAG_SHED_MS);
        expect(c.lagRecoverMs).toBe(DEFAULT_READINESS_LAG_RECOVER_MS);
    });

    test('defaults 85%/70%', () => {
        delete process.env.WSG_READINESS_CONN_HIGH_PCT;
        delete process.env.WSG_READINESS_CONN_LOW_PCT;
        const c = connectionSaturationConfig();
        expect(c.highPct).toBeCloseTo(DEFAULT_READINESS_CONN_HIGH_PCT);
        expect(c.lowPct).toBeCloseTo(DEFAULT_READINESS_CONN_LOW_PCT);
    });

    test('env overrides (percent ints) honored', () => {
        process.env.WSG_READINESS_CONN_HIGH_PCT = '90';
        process.env.WSG_READINESS_CONN_LOW_PCT = '60';
        const c = connectionSaturationConfig();
        expect(c.highPct).toBeCloseTo(0.90);
        expect(c.lowPct).toBeCloseTo(0.60);
    });

    test('low >= high collapses hysteresis → BOTH revert to defaults', () => {
        process.env.WSG_READINESS_CONN_HIGH_PCT = '50';
        process.env.WSG_READINESS_CONN_LOW_PCT = '80';
        const c = connectionSaturationConfig();
        expect(c.highPct).toBeCloseTo(DEFAULT_READINESS_CONN_HIGH_PCT);
        expect(c.lowPct).toBeCloseTo(DEFAULT_READINESS_CONN_LOW_PCT);
    });

    test('invalid / out-of-range values fall back to defaults', () => {
        process.env.WSG_READINESS_CONN_HIGH_PCT = 'banana';
        process.env.WSG_READINESS_CONN_LOW_PCT = '150';
        const c = connectionSaturationConfig();
        expect(c.highPct).toBeCloseTo(DEFAULT_READINESS_CONN_HIGH_PCT);
        expect(c.lowPct).toBeCloseTo(DEFAULT_READINESS_CONN_LOW_PCT);
    });
});

describe('formation grace — env parsing + window', () => {
    const ORIG = process.env.WSG_CLUSTER_FORMATION_GRACE_MS;
    const ORIG_STRICT = process.env.WSG_READINESS_REQUIRE_CLUSTER;
    afterEach(() => {
        if (ORIG === undefined) delete process.env.WSG_CLUSTER_FORMATION_GRACE_MS;
        else process.env.WSG_CLUSTER_FORMATION_GRACE_MS = ORIG;
        if (ORIG_STRICT === undefined) delete process.env.WSG_READINESS_REQUIRE_CLUSTER;
        else process.env.WSG_READINESS_REQUIRE_CLUSTER = ORIG_STRICT;
    });

    test('default grace is 180000ms', () => {
        delete process.env.WSG_CLUSTER_FORMATION_GRACE_MS;
        expect(formationGraceMs()).toBe(180_000);
        expect(DEFAULT_FORMATION_GRACE_MS).toBe(180_000);
    });

    test('env override is honored', () => {
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '30000';
        expect(formationGraceMs()).toBe(30_000);
    });

    test('grace=0 disables the window; invalid falls back to default', () => {
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = '0';
        expect(formationGraceMs()).toBe(0);
        process.env.WSG_CLUSTER_FORMATION_GRACE_MS = 'banana';
        expect(formationGraceMs()).toBe(180_000);
    });

    test('inFormationGrace: before window end true, after false; grace=0 never in grace', () => {
        expect(inFormationGrace(5_000, 180_000)).toBe(true);
        expect(inFormationGrace(180_001, 180_000)).toBe(false);
        expect(inFormationGrace(5_000, 0)).toBe(false);
        // negative / NaN uptime clamps to 0 → in grace if window > 0
        expect(inFormationGrace(-1, 180_000)).toBe(true);
        expect(inFormationGrace(NaN, 180_000)).toBe(true);
    });

    test('readinessRequiresCluster reads the strict flag', () => {
        delete process.env.WSG_READINESS_REQUIRE_CLUSTER;
        expect(readinessRequiresCluster()).toBe(false);
        process.env.WSG_READINESS_REQUIRE_CLUSTER = 'true';
        expect(readinessRequiresCluster()).toBe(true);
        process.env.WSG_READINESS_REQUIRE_CLUSTER = 'TRUE';
        expect(readinessRequiresCluster()).toBe(true);
        process.env.WSG_READINESS_REQUIRE_CLUSTER = 'false';
        expect(readinessRequiresCluster()).toBe(false);
    });
});

describe('splitBrainWarnDecision() — grace downgrade + rate limit', () => {
    test('in grace → info, never warn, does not consume warn budget', () => {
        const d = splitBrainWarnDecision({ inGrace: true, priorWarnCount: 0, msSinceLastWarn: null });
        expect(d.shouldLog).toBe(true);
        expect(d.level).toBe('info');
        expect(d.countsAsWarn).toBe(false);
    });

    test('out of grace, first N (burst=3) → warn', () => {
        for (let prior = 0; prior < 3; prior++) {
            const d = splitBrainWarnDecision({ inGrace: false, priorWarnCount: prior, msSinceLastWarn: 0, burst: 3 });
            expect(d.level).toBe('warn');
            expect(d.shouldLog).toBe(true);
            expect(d.countsAsWarn).toBe(true);
        }
    });

    test('out of grace, past burst, within interval → suppressed', () => {
        const d = splitBrainWarnDecision({
            inGrace: false,
            priorWarnCount: 3,
            msSinceLastWarn: 5_000, // < 60s
            burst: 3,
            minIntervalMs: 60_000,
        });
        expect(d.shouldLog).toBe(false);
        expect(d.level).toBe('suppress');
    });

    test('out of grace, past burst, interval elapsed → warn again', () => {
        const d = splitBrainWarnDecision({
            inGrace: false,
            priorWarnCount: 10,
            msSinceLastWarn: 61_000,
            burst: 3,
            minIntervalMs: 60_000,
        });
        expect(d.shouldLog).toBe(true);
        expect(d.level).toBe('warn');
    });
});

describe('SplitBrainWarnLimiter — stateful drive of the warn loop', () => {
    test('emits the burst at warn, then caps to once/min (replaces the old every-5s spam)', () => {
        const lim = new SplitBrainWarnLimiter(3, 60_000);
        // Simulate the refresh sweep every 5s, partitioned forever.
        const levels = [];
        let now = 0;
        for (let i = 0; i < 30; i++) { // 150s of 5s ticks
            const d = lim.evaluate({ inGrace: false, now });
            if (d.shouldLog) levels.push({ t: now, level: d.level });
            now += 5_000;
        }
        // First 3 are the burst (t=0,5s,10s), then one at >=60s after the
        // last burst warn (t=10s → next allowed at 70s), then once/min.
        const warnTimes = levels.filter((l) => l.level === 'warn').map((l) => l.t);
        expect(warnTimes.slice(0, 3)).toEqual([0, 5_000, 10_000]);
        // No warn between 10s and 70s (the old loop would have fired ~12 times).
        const between = warnTimes.filter((t) => t > 10_000 && t < 70_000);
        expect(between).toEqual([]);
        // Then it resumes ~once/min.
        expect(warnTimes).toContain(70_000);
        // Total warns over 150s is far below the 30 ticks (rate-limited).
        expect(warnTimes.length).toBeLessThan(6);
    });

    test('during grace all ticks log at info, none consume the burst', () => {
        const lim = new SplitBrainWarnLimiter(3, 60_000);
        let now = 0;
        for (let i = 0; i < 5; i++) {
            const d = lim.evaluate({ inGrace: true, now });
            expect(d.level).toBe('info');
            now += 5_000;
        }
        // After grace ends the full burst is still available (budget untouched).
        const d = lim.evaluate({ inGrace: false, now });
        expect(d.level).toBe('warn');
        expect(d.countsAsWarn).toBe(true);
    });

    test('reset() restores a fresh burst after recovery', () => {
        const lim = new SplitBrainWarnLimiter(2, 60_000);
        lim.evaluate({ inGrace: false, now: 0 });
        lim.evaluate({ inGrace: false, now: 5_000 });
        // Budget spent; within interval → suppressed.
        expect(lim.evaluate({ inGrace: false, now: 6_000 }).shouldLog).toBe(false);
        lim.reset();
        expect(lim.evaluate({ inGrace: false, now: 7_000 }).level).toBe('warn');
    });
});
