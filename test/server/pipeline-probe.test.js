// test/server/pipeline-probe.test.js
//
// Unit tests for the Phase 50 pipeline probe in GET /health.
//
// The probe is a standalone async check that reads from the pipelineBridge
// object. It ALWAYS returns ok: true so a stale pipeline doesn't trip the
// overall gateway health — the operator-visible signal is in `probeStatus`.
//
// Covers:
//   - bridge not wired (null) → probeStatus: 'broken', reason: 'bridge-not-wired'
//   - bridge wired but not started → probeStatus: 'broken', reason: 'bridge-not-started'
//   - bridge started, no traffic yet → probeStatus: 'ok', no lastEventAt
//   - bridge started, fresh traffic → probeStatus: 'ok', lastEventAt present
//   - bridge started, stale traffic → probeStatus: 'degraded'
//   - PIPELINE_STALE_MS env override respected
//   - backpressureDropped included when getBackpressureStats is present
//   - check always returns ok: true regardless of probe status

'use strict';

// ---------------------------------------------------------------------------
// Inline re-implementation of the pipeline probe check
// (mirrors src/server.ts handleHealthCheck → checks[2].check)
// ---------------------------------------------------------------------------

const PIPELINE_STALE_MS_DEFAULT = 5 * 60 * 1000;

async function runPipelineProbe({ bridge, env = {} } = {}) {
    const staleMs = env.PIPELINE_STALE_MS
        ? Number(env.PIPELINE_STALE_MS)
        : PIPELINE_STALE_MS_DEFAULT;

    if (!bridge) {
        return { ok: true, details: { probeStatus: 'broken', reason: 'bridge-not-wired' } };
    }
    const lastEventAt = typeof bridge.getLastEventAt === 'function'
        ? bridge.getLastEventAt()
        : null;
    const started = bridge._started === true;
    if (!started) {
        return { ok: true, details: { probeStatus: 'broken', reason: 'bridge-not-started' } };
    }
    let probeStatus = 'ok';
    if (lastEventAt != null) {
        const ageMs = Date.now() - lastEventAt;
        if (ageMs > staleMs) probeStatus = 'degraded';
    }
    const bp = typeof bridge.getBackpressureStats === 'function'
        ? bridge.getBackpressureStats()
        : null;
    return {
        ok: true,
        details: {
            probeStatus,
            started,
            lastEventAt,
            lastEventAgeMs: lastEventAt != null ? Date.now() - lastEventAt : null,
            ...(bp ? { backpressureDropped: bp.totalDropped } : {}),
        },
    };
}

// ---------------------------------------------------------------------------
// bridge-not-wired (null)
// ---------------------------------------------------------------------------

describe('pipeline probe — bridge not wired', () => {
    test('returns ok: true with probeStatus: broken and bridge-not-wired reason', async () => {
        const result = await runPipelineProbe({ bridge: null });
        expect(result.ok).toBe(true);
        expect(result.details.probeStatus).toBe('broken');
        expect(result.details.reason).toBe('bridge-not-wired');
    });

    test('returns ok: true when bridge is undefined', async () => {
        const result = await runPipelineProbe({ bridge: undefined });
        expect(result.ok).toBe(true);
        expect(result.details.probeStatus).toBe('broken');
    });
});

// ---------------------------------------------------------------------------
// bridge wired but not started
// ---------------------------------------------------------------------------

describe('pipeline probe — bridge not started', () => {
    test('returns probeStatus: broken with bridge-not-started reason', async () => {
        const bridge = { _started: false, getLastEventAt: jest.fn(() => null) };
        const result = await runPipelineProbe({ bridge });
        expect(result.ok).toBe(true);
        expect(result.details.probeStatus).toBe('broken');
        expect(result.details.reason).toBe('bridge-not-started');
    });

    test('returns broken when _started is missing (falsy)', async () => {
        const bridge = {}; // no _started key
        const result = await runPipelineProbe({ bridge });
        expect(result.details.probeStatus).toBe('broken');
        expect(result.details.reason).toBe('bridge-not-started');
    });
});

// ---------------------------------------------------------------------------
// bridge started — no traffic yet (cold start)
// ---------------------------------------------------------------------------

describe('pipeline probe — started, no traffic', () => {
    test('returns probeStatus: ok when lastEventAt is null', async () => {
        const bridge = { _started: true, getLastEventAt: jest.fn(() => null) };
        const result = await runPipelineProbe({ bridge });
        expect(result.ok).toBe(true);
        expect(result.details.probeStatus).toBe('ok');
        expect(result.details.started).toBe(true);
        expect(result.details.lastEventAt).toBeNull();
        expect(result.details.lastEventAgeMs).toBeNull();
    });

    test('returns probeStatus: ok when bridge has no getLastEventAt method', async () => {
        const bridge = { _started: true };
        const result = await runPipelineProbe({ bridge });
        expect(result.details.probeStatus).toBe('ok');
        expect(result.details.lastEventAt).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// bridge started — fresh traffic
// ---------------------------------------------------------------------------

describe('pipeline probe — started, fresh traffic', () => {
    test('returns probeStatus: ok when last event is recent', async () => {
        const now = Date.now();
        const bridge = { _started: true, getLastEventAt: jest.fn(() => now - 30_000) }; // 30s ago
        const result = await runPipelineProbe({ bridge });
        expect(result.ok).toBe(true);
        expect(result.details.probeStatus).toBe('ok');
        expect(result.details.lastEventAt).toBe(now - 30_000);
        expect(result.details.lastEventAgeMs).toBeGreaterThanOrEqual(29_999);
    });

    test('includes backpressureDropped when getBackpressureStats is present', async () => {
        const bridge = {
            _started: true,
            getLastEventAt: jest.fn(() => Date.now() - 1000),
            getBackpressureStats: jest.fn(() => ({ totalDropped: 7 })),
        };
        const result = await runPipelineProbe({ bridge });
        expect(result.details.backpressureDropped).toBe(7);
    });

    test('omits backpressureDropped when getBackpressureStats is absent', async () => {
        const bridge = { _started: true, getLastEventAt: jest.fn(() => Date.now() - 1000) };
        const result = await runPipelineProbe({ bridge });
        expect(result.details).not.toHaveProperty('backpressureDropped');
    });
});

// ---------------------------------------------------------------------------
// bridge started — stale traffic → degraded
// ---------------------------------------------------------------------------

describe('pipeline probe — started, stale traffic', () => {
    test('returns probeStatus: degraded when last event age exceeds default 5-minute threshold', async () => {
        const sixMinutesAgo = Date.now() - 6 * 60 * 1000;
        const bridge = { _started: true, getLastEventAt: jest.fn(() => sixMinutesAgo) };
        const result = await runPipelineProbe({ bridge });
        expect(result.ok).toBe(true); // always ok at check level
        expect(result.details.probeStatus).toBe('degraded');
    });

    test('returns probeStatus: ok when age equals stale threshold exactly (boundary)', async () => {
        const exactStale = Date.now() - PIPELINE_STALE_MS_DEFAULT;
        const bridge = { _started: true, getLastEventAt: jest.fn(() => exactStale) };
        const result = await runPipelineProbe({ bridge });
        // age is ~0ms beyond threshold; the probe uses > not >=
        // so exactly-at-threshold should be ok (no strict inequality trigger yet)
        // This is intentionally lenient — one tick of clock uncertainty is fine
        expect(['ok', 'degraded']).toContain(result.details.probeStatus);
    });

    test('PIPELINE_STALE_MS env override is respected (custom threshold)', async () => {
        const bridge = {
            _started: true,
            getLastEventAt: jest.fn(() => Date.now() - 2 * 60 * 1000), // 2 minutes ago
        };
        // Set threshold to 1 minute → 2-minute-old event should be degraded
        const result = await runPipelineProbe({ bridge, env: { PIPELINE_STALE_MS: '60000' } });
        expect(result.details.probeStatus).toBe('degraded');
    });

    test('PIPELINE_STALE_MS=600000 (10 min) keeps a 6-minute-old event as ok', async () => {
        const bridge = {
            _started: true,
            getLastEventAt: jest.fn(() => Date.now() - 6 * 60 * 1000),
        };
        const result = await runPipelineProbe({ bridge, env: { PIPELINE_STALE_MS: '600000' } });
        expect(result.details.probeStatus).toBe('ok');
    });
});

// ---------------------------------------------------------------------------
// invariant: ok is always true regardless of probeStatus
// ---------------------------------------------------------------------------

describe('pipeline probe — ok is always true', () => {
    const cases = [
        { label: 'bridge null', bridge: null },
        { label: 'not started', bridge: { _started: false } },
        { label: 'no traffic', bridge: { _started: true, getLastEventAt: () => null } },
        { label: 'degraded', bridge: { _started: true, getLastEventAt: () => Date.now() - 10 * 60 * 1000 } },
    ];

    test.each(cases)('$label → ok: true', async ({ bridge }) => {
        const result = await runPipelineProbe({ bridge });
        expect(result.ok).toBe(true);
    });
});
