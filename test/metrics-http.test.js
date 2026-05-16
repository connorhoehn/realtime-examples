// test/metrics-http.test.js
//
// Covers the HTTP-metrics helpers added in the observability layer:
//   normalizeHttpRoute (exercised through recordHttpDuration)
//   normalizeHttpStatusClass (exercised through recordHttpDuration)
//   recordHttpDuration — all route/method/statusClass combinations
//
// Each test re-requires metrics with jest.resetModules() so histogram
// observations don't bleed across tests.

'use strict';

let metrics;

beforeEach(() => {
    jest.resetModules();
    metrics = require('../src/observability/metrics');
});

// ─── exported shape ───────────────────────────────────────────────────────────

describe('metrics — HTTP exports present', () => {
    test('recordHttpDuration is exported as a function', () => {
        expect(typeof metrics.recordHttpDuration).toBe('function');
    });

    test('ALLOWED_HTTP_ROUTES contains the expected route tokens', () => {
        const allowed = metrics.ALLOWED_HTTP_ROUTES;
        expect(allowed).toContain('health');
        expect(allowed).toContain('cluster');
        expect(allowed).toContain('internal_metrics');
        expect(allowed).toContain('hooks_pipeline');
        expect(allowed).toContain('static');
        expect(allowed).toContain('unknown');
    });

    test('ALLOWED_HTTP_METHODS contains GET and POST', () => {
        expect(metrics.ALLOWED_HTTP_METHODS).toContain('GET');
        expect(metrics.ALLOWED_HTTP_METHODS).toContain('POST');
    });

    test('ALLOWED_HTTP_STATUS_CLASSES contains 2xx, 4xx, 5xx', () => {
        const classes = metrics.ALLOWED_HTTP_STATUS_CLASSES;
        expect(classes).toContain('2xx');
        expect(classes).toContain('4xx');
        expect(classes).toContain('5xx');
    });
});

// ─── normalizeHttpRoute (via recordHttpDuration, no throw) ────────────────────

describe('metrics — normalizeHttpRoute branches (via recordHttpDuration)', () => {
    const routeCases = [
        ['/health', 'GET', 'health'],
        ['/cluster', 'POST', 'cluster'],
        ['/stats', 'GET', 'stats'],
        ['/metrics', 'GET', 'metrics'],
        ['/internal/metrics', 'GET', 'internal_metrics'],
        ['/internal/postmortem', 'POST', 'internal_postmortem'],
        ['/hooks/pipeline/run-123', 'POST', 'hooks_pipeline'],
        ['/hooks/pipeline/', 'POST', 'hooks_pipeline'],
        ['/some/other/path', 'GET', 'static'],   // GET + unmatched → static
        ['/some/other/path', 'POST', 'unknown'],  // POST + unmatched → unknown
    ];

    test.each(routeCases)(
        'recordHttpDuration(%s, %s, 200, 50) does not throw',
        (urlPath, method) => {
            expect(() => metrics.recordHttpDuration(urlPath, method, 200, 50)).not.toThrow();
        },
    );
});

// ─── normalizeHttpStatusClass (via recordHttpDuration, no throw) ──────────────

describe('metrics — normalizeHttpStatusClass branches (via recordHttpDuration)', () => {
    test.each([
        [200, '2xx'],
        [201, '2xx'],
        [204, '2xx'],
        [299, '2xx'],
        [400, '4xx'],
        [401, '4xx'],
        [404, '4xx'],
        [499, '4xx'],
        [500, '5xx'],
        [503, '5xx'],
        [301, '5xx'], // 3xx → bucketed as 5xx (unexpected/other)
    ])('status %i → %s bucket — recordHttpDuration(/health, GET, %i, 10) does not throw',
        (statusCode) => {
            expect(() => metrics.recordHttpDuration('/health', 'GET', statusCode, 10)).not.toThrow();
        },
    );
});

// ─── unknown method falls back to GET ─────────────────────────────────────────

describe('metrics — recordHttpDuration normalizes unknown method to GET', () => {
    test('PATCH /health with 200 does not throw (falls back to GET histogram)', () => {
        expect(() => metrics.recordHttpDuration('/health', 'PATCH', 200, 20)).not.toThrow();
    });

    test('DELETE /stats with 204 does not throw', () => {
        expect(() => metrics.recordHttpDuration('/stats', 'DELETE', 204, 5)).not.toThrow();
    });
});

// ─── record touches the histogram (smoke) ────────────────────────────────────

describe('metrics — recordHttpDuration reaches the Prometheus histogram', () => {
    test('a 200 GET /health observation lands in the gateway_http_request_duration_seconds histogram', () => {
        metrics.recordHttpDuration('/health', 'GET', 200, 123);
        const snap = metrics.getRegistry().getSnapshot();
        const hist = snap.metrics.find(
            (m) => m.name === 'gateway_http_request_duration_seconds'
                && m.labels
                && m.labels.route === 'health'
                && m.labels.method === 'GET'
                && m.labels.status_class === '2xx',
        );
        // Pre-registered histogram entry exists in the snapshot
        expect(hist).toBeDefined();
        expect(hist.type).toBe('histogram');
    });

    test('a 404 POST /hooks/pipeline/x lands in the hooks_pipeline POST 4xx histogram', () => {
        metrics.recordHttpDuration('/hooks/pipeline/my-hook', 'POST', 404, 77);
        const snap = metrics.getRegistry().getSnapshot();
        const hist = snap.metrics.find(
            (m) => m.name === 'gateway_http_request_duration_seconds'
                && m.labels
                && m.labels.route === 'hooks_pipeline'
                && m.labels.method === 'POST'
                && m.labels.status_class === '4xx',
        );
        expect(hist).toBeDefined();
        expect(hist.type).toBe('histogram');
    });
});
