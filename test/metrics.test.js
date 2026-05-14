// test/metrics.test.js
//
// Unit tests for src/observability/metrics.js.
//
// The module creates a singleton MetricsRegistry at require time (module-level
// side effects). We use jest.resetModules() in beforeEach so each describe
// block gets a fresh registry instance. The real distributed-core is used
// throughout — no mocking.

let metrics;

beforeEach(() => {
    jest.resetModules();
    metrics = require('../src/observability/metrics');
});

// ─── Exports shape ───────────────────────────────────────────────────────────

describe('metrics — exported record functions exist', () => {
    const recordFns = [
        'recordConnection',
        'recordMessage',
        'recordReconnectionAttempt',
        'recordReconnectionSuccess',
        'recordReconnectionFailure',
        'recordConnectionFailure',
        'recordPipelineTrigger',
        'recordPipelineApproval',
        'recordPipelineCancel',
        'recordPipelineError',
        'recordPeerRoutedOk',
        'recordPeerRoutedFallback',
        'recordPeerReceivedOk',
        'recordPeerReceivedHandlerError',
        'recordCallAction',
    ];

    test.each(recordFns)('%s is exported as a function', (name) => {
        expect(typeof metrics[name]).toBe('function');
    });
});

// ─── recordConnection ─────────────────────────────────────────────────────────

describe('metrics — recordConnection', () => {
    test('positive delta increments the activeConnections gauge', () => {
        const registry = metrics.getRegistry();
        const before = getGaugeValue(registry, 'wsg_active_connections');
        metrics.recordConnection(3);
        const after = getGaugeValue(registry, 'wsg_active_connections');
        expect(after).toBe(before + 3);
    });

    test('negative delta decrements the activeConnections gauge', () => {
        // First bring the gauge up so decrement stays non-negative
        metrics.recordConnection(5);
        const registry = metrics.getRegistry();
        const before = getGaugeValue(registry, 'wsg_active_connections');
        metrics.recordConnection(-2);
        const after = getGaugeValue(registry, 'wsg_active_connections');
        expect(after).toBe(before - 2);
    });

    test('zero delta leaves the activeConnections gauge unchanged', () => {
        const registry = metrics.getRegistry();
        const before = getGaugeValue(registry, 'wsg_active_connections');
        metrics.recordConnection(0);
        const after = getGaugeValue(registry, 'wsg_active_connections');
        expect(after).toBe(before);
    });
});

// ─── recordMessage ────────────────────────────────────────────────────────────

describe('metrics — recordMessage', () => {
    test('increments the messagesTotal counter', () => {
        const registry = metrics.getRegistry();
        const before = getCounterValue(registry, 'wsg_messages_total');
        metrics.recordMessage();
        const after = getCounterValue(registry, 'wsg_messages_total');
        expect(after).toBe(before + 1);
    });

    test('each call increments by exactly 1', () => {
        const registry = metrics.getRegistry();
        const before = getCounterValue(registry, 'wsg_messages_total');
        metrics.recordMessage();
        metrics.recordMessage();
        metrics.recordMessage();
        const after = getCounterValue(registry, 'wsg_messages_total');
        expect(after).toBe(before + 3);
    });
});

// ─── renderPrometheusText ─────────────────────────────────────────────────────

describe('metrics — renderPrometheusText', () => {
    test('returns a string', () => {
        expect(typeof metrics.renderPrometheusText()).toBe('string');
    });

    test('returned string is non-empty (pre-registered metrics emit zero lines)', () => {
        expect(metrics.renderPrometheusText().length).toBeGreaterThan(0);
    });

    test('output contains pre-registered gateway metric names', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/wsg_active_connections|wsg_messages_total/);
    });
});

// ─── getRegistry ─────────────────────────────────────────────────────────────

describe('metrics — getRegistry', () => {
    test('returns an object', () => {
        expect(typeof metrics.getRegistry()).toBe('object');
        expect(metrics.getRegistry()).not.toBeNull();
    });

    test('returns the same singleton on repeated calls', () => {
        expect(metrics.getRegistry()).toBe(metrics.getRegistry());
    });
});

// ─── getQueueMetrics ─────────────────────────────────────────────────────────

describe('metrics — getQueueMetrics', () => {
    test('run-queue returns an object without throwing', () => {
        expect(() => metrics.getQueueMetrics('run-queue')).not.toThrow();
        expect(typeof metrics.getQueueMetrics('run-queue')).toBe('object');
    });

    test('trigger-queue returns an object without throwing', () => {
        expect(() => metrics.getQueueMetrics('trigger-queue')).not.toThrow();
        expect(typeof metrics.getQueueMetrics('trigger-queue')).toBe('object');
    });

    test('dlq returns an object without throwing', () => {
        expect(() => metrics.getQueueMetrics('dlq')).not.toThrow();
        expect(typeof metrics.getQueueMetrics('dlq')).toBe('object');
    });

    test('unknown queue name throws with the name in the error message', () => {
        expect(() => metrics.getQueueMetrics('unknown-queue')).toThrow('unknown-queue');
    });

    test('unknown queue name error also mentions allowed names context', () => {
        expect(() => metrics.getQueueMetrics('bad')).toThrow(/unknown queueName/);
    });

    test('returns the same instance for the same queue name (memoized)', () => {
        const a = metrics.getQueueMetrics('run-queue');
        const b = metrics.getQueueMetrics('run-queue');
        expect(a).toBe(b);
    });

    test('different queue names return different instances', () => {
        const a = metrics.getQueueMetrics('run-queue');
        const b = metrics.getQueueMetrics('trigger-queue');
        expect(a).not.toBe(b);
    });
});

// ─── ALLOWED_QUEUE_NAMES ──────────────────────────────────────────────────────

describe('metrics — ALLOWED_QUEUE_NAMES', () => {
    test('contains exactly 3 names', () => {
        expect(metrics.ALLOWED_QUEUE_NAMES).toHaveLength(3);
    });

    test('contains run-queue', () => {
        expect(metrics.ALLOWED_QUEUE_NAMES).toContain('run-queue');
    });

    test('contains trigger-queue', () => {
        expect(metrics.ALLOWED_QUEUE_NAMES).toContain('trigger-queue');
    });

    test('contains dlq', () => {
        expect(metrics.ALLOWED_QUEUE_NAMES).toContain('dlq');
    });

    test('is frozen (cardinality guard — no accidental push)', () => {
        expect(Object.isFrozen(metrics.ALLOWED_QUEUE_NAMES)).toBe(true);
    });
});

// ─── recordCallAction ────────────────────────────────────────────────────────

describe('metrics — recordCallAction', () => {
    test('increments wsg_call_actions_total for valid (action, target_kind)', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_call_actions_total',
            { action: 'invite', target_kind: 'targeted' },
        );
        metrics.recordCallAction('invite', 'targeted');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_call_actions_total',
            { action: 'invite', target_kind: 'targeted' },
        );
        expect(after).toBe(before + 1);
    });

    test('increments separate counters for broadcast vs targeted', () => {
        metrics.recordCallAction('ended', 'broadcast');
        const broadcastVal = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_call_actions_total',
            { action: 'ended', target_kind: 'broadcast' },
        );
        const targetedVal = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_call_actions_total',
            { action: 'ended', target_kind: 'targeted' },
        );
        expect(broadcastVal).toBe(1);
        expect(targetedVal).toBe(0);
    });

    test('silently ignores unknown action (cardinality guard)', () => {
        expect(() => metrics.recordCallAction('explode', 'targeted')).not.toThrow();
    });

    test('silently ignores unknown target_kind (cardinality guard)', () => {
        expect(() => metrics.recordCallAction('invite', 'multicast')).not.toThrow();
    });

    test('renderPrometheusText output contains wsg_call_actions_total', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/wsg_call_actions_total/);
    });
});

describe('metrics — ALLOWED_CALL_ACTIONS / ALLOWED_CALL_TARGET_KINDS', () => {
    test('ALLOWED_CALL_ACTIONS is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_CALL_ACTIONS)).toBe(true);
    });

    test('ALLOWED_CALL_TARGET_KINDS is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_CALL_TARGET_KINDS)).toBe(true);
    });

    test('ALLOWED_CALL_ACTIONS matches CallService whitelist', () => {
        expect(metrics.ALLOWED_CALL_ACTIONS).toEqual(
            expect.arrayContaining(['invite', 'accepted', 'declined', 'cancelled', 'ended']),
        );
    });
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Read the current numeric value of a gauge from the registry snapshot.
 * Finds the first metric sample whose name matches `metricName`.
 */
function getGaugeValue(registry, metricName) {
    const snapshot = registry.getSnapshot();
    const sample = snapshot.metrics.find((m) => m.name === metricName && m.type === 'gauge');
    if (!sample) throw new Error(`Gauge "${metricName}" not found in registry snapshot`);
    return sample.value;
}

/**
 * Read the current numeric value of a counter from the registry snapshot.
 * Finds the first metric sample whose name matches `metricName`.
 */
function getCounterValue(registry, metricName) {
    const snapshot = registry.getSnapshot();
    const sample = snapshot.metrics.find((m) => m.name === metricName && m.type === 'counter');
    if (!sample) throw new Error(`Counter "${metricName}" not found in registry snapshot`);
    return sample.value;
}

/**
 * Read the current numeric value of a counter from the registry snapshot
 * matching ALL of the provided label key/value pairs (label superset OK).
 * Returns 0 when the labelled time-series isn't found.
 */
function getCounterValueByLabels(registry, metricName, wantedLabels) {
    const snapshot = registry.getSnapshot();
    const sample = snapshot.metrics.find((m) => {
        if (m.name !== metricName || m.type !== 'counter') return false;
        const labels = m.labels || {};
        return Object.entries(wantedLabels).every(([k, v]) => labels[k] === v);
    });
    return sample ? sample.value : 0;
}
