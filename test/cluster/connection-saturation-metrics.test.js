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

describe('wsg_event_loop_lag_seconds gauge (finding #18 — PRIMARY signal)', () => {
    test('setEventLoopLagSeconds reflects the supplied value', () => {
        metrics.setEventLoopLagSeconds(0.25);
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_event_loop_lag_seconds')).toBeCloseTo(0.25);
        metrics.setEventLoopLagSeconds(0);
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_event_loop_lag_seconds')).toBe(0);
    });

    test('negative / non-finite values ignored (holds last valid)', () => {
        metrics.setEventLoopLagSeconds(0.1);
        metrics.setEventLoopLagSeconds(-1);
        metrics.setEventLoopLagSeconds(NaN);
        metrics.setEventLoopLagSeconds('nope');
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_event_loop_lag_seconds')).toBeCloseTo(0.1);
    });
});

describe('wsg_connection_capacity gauge (observability gap)', () => {
    test('setConnectionCapacity = the configured cap (self-describing dashboard line)', () => {
        metrics.setConnectionCapacity(1000);
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_connection_capacity')).toBe(1000);
        metrics.setConnectionCapacity(4000);
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_connection_capacity')).toBe(4000);
    });

    test('negative / non-finite capacity ignored', () => {
        metrics.setConnectionCapacity(2000);
        metrics.setConnectionCapacity(-1);
        metrics.setConnectionCapacity(NaN);
        expect(readGauge(metrics.renderPrometheusText(), 'wsg_connection_capacity')).toBe(2000);
    });
});

describe('wsg_fanout_delivery_latency_seconds histogram (observability gap / SLO2)', () => {
    function findHist() {
        return metrics.getRegistry().getSnapshot().metrics.find(
            (m) => m.name === 'wsg_fanout_delivery_latency_seconds',
        );
    }

    test('pre-registered as a histogram even before any observation', () => {
        const h = findHist();
        expect(h).toBeDefined();
        expect(h.type).toBe('histogram');
    });

    function histCount() {
        const h = findHist();
        return h && h.value && typeof h.value.count === 'number' ? h.value.count : 0;
    }

    test('observeFanoutDeliveryLatency increases the observation count when present', () => {
        const beforeCount = histCount();
        metrics.observeFanoutDeliveryLatency(0.05);
        metrics.observeFanoutDeliveryLatency(0.12);
        expect(histCount()).toBe(beforeCount + 2);
    });

    test('skips negative / non-finite values (clock skew, absent timestamp)', () => {
        const beforeCount = histCount();
        metrics.observeFanoutDeliveryLatency(-1);
        metrics.observeFanoutDeliveryLatency(NaN);
        metrics.observeFanoutDeliveryLatency('nope');
        expect(histCount()).toBe(beforeCount);
    });
});
