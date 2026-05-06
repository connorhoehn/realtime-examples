// test/metrics-gateway.test.js
//
// Tests for src/observability/metrics.js: getQueueMetrics allowlist guard,
// memoization, ALLOWED_QUEUE_NAMES, and renderPrometheusText output shape.
//
// Module-level registry state is reset via jest.resetModules() before each
// test so QueueMetrics instances are independent across tests.

let metrics;

beforeEach(() => {
    jest.resetModules();
    metrics = require('../src/observability/metrics');
});

// ─── getQueueMetrics ──────────────────────────────────────────────────────────

describe('metrics — getQueueMetrics', () => {
    test('throws for an unknown queue name', () => {
        expect(() => metrics.getQueueMetrics('unknown-queue')).toThrow(/unknown queueName/);
    });

    test('error message includes the disallowed name', () => {
        expect(() => metrics.getQueueMetrics('bad')).toThrow(/"bad"/);
    });

    test('all ALLOWED_QUEUE_NAMES are accepted without throwing', () => {
        for (const name of metrics.ALLOWED_QUEUE_NAMES) {
            expect(() => metrics.getQueueMetrics(name)).not.toThrow();
        }
    });

    test('returns the same instance on repeated calls for the same queue', () => {
        const a = metrics.getQueueMetrics('run-queue');
        const b = metrics.getQueueMetrics('run-queue');
        expect(a).toBe(b);
    });

    test('different queue names get different instances', () => {
        const a = metrics.getQueueMetrics('run-queue');
        const b = metrics.getQueueMetrics('trigger-queue');
        expect(a).not.toBe(b);
    });
});

// ─── ALLOWED_QUEUE_NAMES ──────────────────────────────────────────────────────

describe('metrics — ALLOWED_QUEUE_NAMES', () => {
    test('contains run-queue, trigger-queue, and dlq', () => {
        expect(metrics.ALLOWED_QUEUE_NAMES).toContain('run-queue');
        expect(metrics.ALLOWED_QUEUE_NAMES).toContain('trigger-queue');
        expect(metrics.ALLOWED_QUEUE_NAMES).toContain('dlq');
    });

    test('is frozen (cardinality guard)', () => {
        expect(Object.isFrozen(metrics.ALLOWED_QUEUE_NAMES)).toBe(true);
    });
});

// ─── renderPrometheusText ─────────────────────────────────────────────────────

describe('metrics — renderPrometheusText', () => {
    test('returns a non-empty string', () => {
        const text = metrics.renderPrometheusText();
        expect(typeof text).toBe('string');
        expect(text.length).toBeGreaterThan(0);
    });

    test('output includes pre-registered gateway metric names', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/wsg_active_connections|wsg_messages_total/);
    });
});
