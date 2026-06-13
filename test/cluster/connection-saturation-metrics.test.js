// test/cluster/connection-saturation-metrics.test.js
/**
 * EKS finding #18 — connection-saturation readiness metrics.
 *
 * Pins the two pod-local metrics that surface the shed tier:
 *   wsg_live_connections                  (gauge)   — current live conns
 *   wsg_readiness_shedding_entered_total  (counter) — serving→shedding events
 *
 * Asserted via the Prometheus text render (same style as
 * split-brain-detection.test.js).
 */

'use strict';

const metrics = require('../../src/observability/metrics');

function readGauge(prom, name) {
    const m = prom.match(new RegExp(`^${name}\\{[^}]*\\}\\s+(\\d+(?:\\.\\d+)?)`, 'm'));
    return m ? Number(m[1]) : null;
}
function readCounter(prom, name) {
    const m = prom.match(new RegExp(`^${name}\\{[^}]*\\}\\s+(\\d+(?:\\.\\d+)?)`, 'm'));
    return m ? Number(m[1]) : 0;
}

describe('wsg_live_connections gauge (finding #18)', () => {
    test('setLiveConnections reflects the supplied count', () => {
        metrics.setLiveConnections(1234);
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_live_connections')).toBe(1234);
        metrics.setLiveConnections(0);
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_live_connections')).toBe(0);
    });

    test('negative / non-finite counts are ignored (gauge holds last valid)', () => {
        metrics.setLiveConnections(500);
        metrics.setLiveConnections(-1);
        metrics.setLiveConnections(NaN);
        metrics.setLiveConnections('nope');
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_live_connections')).toBe(500);
    });
});

describe('wsg_readiness_shedding_entered_total counter (finding #18)', () => {
    test('ticks on each entry into shedding', () => {
        const name = 'wsg_readiness_shedding_entered_total';
        const before = readCounter(metrics.renderPrometheusText(), name);
        metrics.recordReadinessSheddingEntered();
        metrics.recordReadinessSheddingEntered();
        const after = readCounter(metrics.renderPrometheusText(), name);
        expect(after).toBe(before + 2);
    });
});
