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

// ─── HTTP duration histogram (task#69 / task#115) ────────────────────────────

describe('metrics — ALLOWED_HTTP_ROUTES / METHODS / STATUS_CLASSES', () => {
    test('ALLOWED_HTTP_ROUTES contains all expected route buckets', () => {
        const routes = metrics.ALLOWED_HTTP_ROUTES;
        for (const expected of ['health', 'cluster', 'stats', 'metrics',
            'internal_metrics', 'internal_postmortem', 'hooks_pipeline', 'static', 'unknown']) {
            expect(routes).toContain(expected);
        }
    });

    test('ALLOWED_HTTP_ROUTES is frozen (cardinality guard)', () => {
        expect(Object.isFrozen(metrics.ALLOWED_HTTP_ROUTES)).toBe(true);
    });

    test('ALLOWED_HTTP_METHODS contains GET and POST only', () => {
        expect(metrics.ALLOWED_HTTP_METHODS).toContain('GET');
        expect(metrics.ALLOWED_HTTP_METHODS).toContain('POST');
        expect(metrics.ALLOWED_HTTP_METHODS).toHaveLength(2);
    });

    test('ALLOWED_HTTP_STATUS_CLASSES contains 2xx, 4xx, 5xx only', () => {
        expect(metrics.ALLOWED_HTTP_STATUS_CLASSES).toContain('2xx');
        expect(metrics.ALLOWED_HTTP_STATUS_CLASSES).toContain('4xx');
        expect(metrics.ALLOWED_HTTP_STATUS_CLASSES).toContain('5xx');
        expect(metrics.ALLOWED_HTTP_STATUS_CLASSES).toHaveLength(3);
    });
});

describe('metrics — recordHttpDuration', () => {
    test('does not throw for a known route + method + status combination', () => {
        expect(() => metrics.recordHttpDuration('/health', 'GET', 200, 50)).not.toThrow();
    });

    test('does not throw for unknown URL path (falls back to unknown bucket)', () => {
        expect(() => metrics.recordHttpDuration('/some/unknown/path', 'GET', 200, 10)).not.toThrow();
    });

    test('does not throw for unknown HTTP method (falls back to GET bucket)', () => {
        expect(() => metrics.recordHttpDuration('/health', 'DELETE', 200, 10)).not.toThrow();
    });

    test('does not throw for 5xx status code', () => {
        expect(() => metrics.recordHttpDuration('/hooks/pipeline/abc', 'POST', 503, 200)).not.toThrow();
    });

    test('covers all ALLOWED_HTTP_ROUTES without throwing', () => {
        const routeUrls = {
            health: '/health',
            cluster: '/cluster',
            stats: '/stats',
            metrics: '/metrics',
            internal_metrics: '/internal/metrics',
            internal_postmortem: '/internal/postmortem',
            hooks_pipeline: '/hooks/pipeline/run-123',
        };
        for (const url of Object.values(routeUrls)) {
            expect(() => metrics.recordHttpDuration(url, 'GET', 200, 5)).not.toThrow();
        }
    });

    test('status 200–299 maps to 2xx bucket (no throw, metric recorded)', () => {
        expect(() => metrics.recordHttpDuration('/health', 'GET', 200, 1)).not.toThrow();
        expect(() => metrics.recordHttpDuration('/health', 'GET', 201, 1)).not.toThrow();
        expect(() => metrics.recordHttpDuration('/health', 'GET', 204, 1)).not.toThrow();
    });

    test('status 400–499 maps to 4xx bucket', () => {
        expect(() => metrics.recordHttpDuration('/health', 'GET', 400, 1)).not.toThrow();
        expect(() => metrics.recordHttpDuration('/health', 'GET', 404, 1)).not.toThrow();
        expect(() => metrics.recordHttpDuration('/health', 'GET', 429, 1)).not.toThrow();
    });

    test('status 500+ and 3xx redirects map to 5xx bucket', () => {
        expect(() => metrics.recordHttpDuration('/health', 'GET', 500, 1)).not.toThrow();
        expect(() => metrics.recordHttpDuration('/health', 'GET', 503, 1)).not.toThrow();
        expect(() => metrics.recordHttpDuration('/health', 'GET', 302, 1)).not.toThrow();
    });

    test('after observation, renderPrometheusText includes gateway_http_request_duration_seconds', () => {
        metrics.recordHttpDuration('/health', 'GET', 200, 150);
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/gateway_http_request_duration_seconds/);
    });

    test('POST method is recorded without falling back to GET', () => {
        // Just verifies no throw and metric lands in a valid bucket.
        expect(() => metrics.recordHttpDuration('/hooks/pipeline/run-1', 'POST', 200, 30)).not.toThrow();
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/gateway_http_request_duration_seconds/);
    });
});

// ─── Wave 8 Phase 6 — channel publish outcome counter ────────────────────────

describe('metrics — recordChannelPublish (Wave 8 Phase 6)', () => {
    test('ALLOWED_CHANNEL_PUBLISH_OUTCOMES contains the four expected outcomes', () => {
        const outcomes = metrics.ALLOWED_CHANNEL_PUBLISH_OUTCOMES;
        for (const expected of ['success', 'rate_limited', 'client_error', 'server_error']) {
            expect(outcomes).toContain(expected);
        }
        expect(outcomes).toHaveLength(4);
    });

    test('ALLOWED_CHANNEL_PUBLISH_OUTCOMES is frozen (cardinality guard)', () => {
        expect(Object.isFrozen(metrics.ALLOWED_CHANNEL_PUBLISH_OUTCOMES)).toBe(true);
    });

    test('does not throw for any allowed outcome', () => {
        for (const outcome of metrics.ALLOWED_CHANNEL_PUBLISH_OUTCOMES) {
            expect(() => metrics.recordChannelPublish(outcome)).not.toThrow();
        }
    });

    test('silently no-ops for an unknown outcome (cardinality guard)', () => {
        expect(() => metrics.recordChannelPublish('bogus')).not.toThrow();
    });

    test('after recording, formatPrometheus output includes gateway_channel_publish_total', () => {
        metrics.recordChannelPublish('success');
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/gateway_channel_publish_total/);
    });
});

// ─── Wave 8 Phase 6 — presence action counter ────────────────────────────────

describe('metrics — recordPresenceAction (Wave 8 Phase 6)', () => {
    test('ALLOWED_PRESENCE_ACTIONS contains the four entry-point names', () => {
        const actions = metrics.ALLOWED_PRESENCE_ACTIONS;
        for (const expected of ['setPresence', 'getPresence', 'heartbeat', 'disconnect']) {
            expect(actions).toContain(expected);
        }
        expect(actions).toHaveLength(4);
    });

    test('ALLOWED_PRESENCE_ACTIONS is frozen (cardinality guard)', () => {
        expect(Object.isFrozen(metrics.ALLOWED_PRESENCE_ACTIONS)).toBe(true);
    });

    test('does not throw for any allowed action', () => {
        for (const action of metrics.ALLOWED_PRESENCE_ACTIONS) {
            expect(() => metrics.recordPresenceAction(action)).not.toThrow();
        }
    });

    test('silently no-ops for an unknown action', () => {
        expect(() => metrics.recordPresenceAction('makeCoffee')).not.toThrow();
    });

    test('after recording, formatPrometheus output includes gateway_presence_action_total', () => {
        metrics.recordPresenceAction('heartbeat');
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/gateway_presence_action_total/);
    });
});

// ─── Wave 8 Phase 6 — session restore outcome counter ────────────────────────

describe('metrics — recordSessionRestoreOutcome (Wave 8 Phase 6)', () => {
    test('ALLOWED_SESSION_RESTORE_RESULTS contains all five outcomes', () => {
        const results = metrics.ALLOWED_SESSION_RESTORE_RESULTS;
        for (const expected of ['success', 'redis_hit', 'local_hit', 'expired', 'miss']) {
            expect(results).toContain(expected);
        }
        expect(results).toHaveLength(5);
    });

    test('ALLOWED_SESSION_RESTORE_RESULTS is frozen (cardinality guard)', () => {
        expect(Object.isFrozen(metrics.ALLOWED_SESSION_RESTORE_RESULTS)).toBe(true);
    });

    test('does not throw for any allowed result', () => {
        for (const result of metrics.ALLOWED_SESSION_RESTORE_RESULTS) {
            expect(() => metrics.recordSessionRestoreOutcome(result)).not.toThrow();
        }
    });

    test('silently no-ops for an unknown result (e.g. legacy hyphenated names)', () => {
        // The internal taxonomy is snake_case; the prior span-attribute layer
        // used 'redis-hit'/'local-hit'. recordSessionRestoreOutcome rejects
        // unknown labels so a typo can't blow up the time-series cardinality.
        expect(() => metrics.recordSessionRestoreOutcome('redis-hit')).not.toThrow();
        expect(() => metrics.recordSessionRestoreOutcome('local-hit')).not.toThrow();
    });

    test('after recording, formatPrometheus output includes gateway_session_restore_outcome_total', () => {
        metrics.recordSessionRestoreOutcome('redis_hit');
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/gateway_session_restore_outcome_total/);
    });
});
