'use strict';
// test/metrics-collector-edge.test.js
//
// Covers branches not reached by metrics-collector.test.js:
//   1. Constructor — AWS_REGION unset but AWS_DEFAULT_REGION set (L56 branch 1)
//   2. Constructor — neither AWS_REGION nor AWS_DEFAULT_REGION set (L56 branch 2)
//   3. recordMessage with latency 100-499ms — hits the 100-500 bucket (L113 branch 1 / L115 branch 0)
//   4. recordMessage with latency ≥500ms — hits the 500+ bucket (L115 branch 1)
//   5. flush() with METRICS_ENABLED=false — skips CloudWatch send (L315 branch 1)

const MetricsCollector = require('../src/utils/metrics-collector');

function makeLogger() {
    return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

// ─── constructor AWS env var fallbacks ───────────────────────────────────────

describe('MetricsCollector — constructor AWS env var fallbacks', () => {
    let origRegion, origDefaultRegion;

    beforeEach(() => {
        origRegion = process.env.AWS_REGION;
        origDefaultRegion = process.env.AWS_DEFAULT_REGION;
    });

    afterEach(() => {
        if (origRegion === undefined) delete process.env.AWS_REGION;
        else process.env.AWS_REGION = origRegion;
        if (origDefaultRegion === undefined) delete process.env.AWS_DEFAULT_REGION;
        else process.env.AWS_DEFAULT_REGION = origDefaultRegion;
    });

    test('uses AWS_DEFAULT_REGION when AWS_REGION is unset', () => {
        delete process.env.AWS_REGION;
        process.env.AWS_DEFAULT_REGION = 'eu-west-1';
        // Constructor creates CloudWatchClient with eu-west-1 — just verify no throw
        expect(() => new MetricsCollector(makeLogger())).not.toThrow();
    });

    test('falls back to us-east-1 when neither AWS_REGION nor AWS_DEFAULT_REGION is set', () => {
        delete process.env.AWS_REGION;
        delete process.env.AWS_DEFAULT_REGION;
        expect(() => new MetricsCollector(makeLogger())).not.toThrow();
    });
});

// ─── recordMessage latency buckets 100-500ms and 500ms+ ──────────────────────

describe('MetricsCollector — recordMessage high-latency buckets', () => {
    test('100-499ms message increments the 100-500 bucket', () => {
        const mc = new MetricsCollector(makeLogger());
        mc.recordMessage(200);
        expect(mc.latencyBuckets['100-500']).toBe(1);
        expect(mc.latencyBuckets['500+']).toBe(0);
    });

    test('exactly 499ms message increments the 100-500 bucket', () => {
        const mc = new MetricsCollector(makeLogger());
        mc.recordMessage(499);
        expect(mc.latencyBuckets['100-500']).toBe(1);
    });

    test('500ms message increments the 500+ bucket', () => {
        const mc = new MetricsCollector(makeLogger());
        mc.recordMessage(500);
        expect(mc.latencyBuckets['500+']).toBe(1);
        expect(mc.latencyBuckets['100-500']).toBe(0);
    });

    test('1000ms message increments the 500+ bucket', () => {
        const mc = new MetricsCollector(makeLogger());
        mc.recordMessage(1000);
        expect(mc.latencyBuckets['500+']).toBe(1);
    });
});

// ─── flush() with METRICS_ENABLED=false ──────────────────────────────────────

describe('MetricsCollector — flush() with METRICS_ENABLED=false', () => {
    let origEnabled;

    beforeEach(() => { origEnabled = process.env.METRICS_ENABLED; });
    afterEach(() => {
        if (origEnabled === undefined) delete process.env.METRICS_ENABLED;
        else process.env.METRICS_ENABLED = origEnabled;
    });

    test('does not call CloudWatch send when METRICS_ENABLED=false', async () => {
        process.env.METRICS_ENABLED = 'false';
        const mc = new MetricsCollector(makeLogger());
        const mockSend = jest.fn().mockResolvedValue({});
        mc.cloudWatchClient.send = mockSend;

        await mc.flush();

        expect(mockSend).not.toHaveBeenCalled();
        expect(mc.logger.debug).toHaveBeenCalledWith(
            expect.stringContaining('CloudWatch emission disabled'),
            expect.any(String),
        );
    });
});
