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
        'recordDisconnect',
        'recordPresenceShadow',
        'classifyCloseCode',
    ];

    test.each(recordFns)('%s is exported as a function', (name) => {
        expect(typeof metrics[name]).toBe('function');
    });
});

// ─── recordDisconnect / classifyCloseCode ───────────────────────────────────

describe('metrics — classifyCloseCode (cardinality guard)', () => {
    test.each([
        [1000, 'normal'],
        [1001, 'normal'],
        [1006, 'abnormal'],
        [1002, 'protocol'],
        [1011, 'protocol'],
        [4000, 'app'],
        [4999, 'app'],
        [undefined, 'unknown'],
        [null, 'unknown'],
        [9999, 'unknown'],
        [0, 'unknown'],
    ])('code %p classifies as %p', (code, expected) => {
        expect(metrics.classifyCloseCode(code)).toBe(expected);
    });
});

describe('metrics — recordDisconnect', () => {
    test('increments wsg_disconnect_total for the matching code_class', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_disconnect_total',
            { code_class: 'normal' },
        );
        metrics.recordDisconnect(1000);
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_disconnect_total',
            { code_class: 'normal' },
        );
        expect(after).toBe(before + 1);
    });

    test('1006 lands in abnormal bucket', () => {
        metrics.recordDisconnect(1006);
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_disconnect_total',
            { code_class: 'abnormal' },
        )).toBe(1);
    });

    test('4xxx codes land in app bucket', () => {
        metrics.recordDisconnect(4001);
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_disconnect_total',
            { code_class: 'app' },
        )).toBe(1);
    });

    test('unknown codes land in unknown bucket (no cardinality leak)', () => {
        metrics.recordDisconnect(undefined);
        metrics.recordDisconnect(7777);
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_disconnect_total',
            { code_class: 'unknown' },
        )).toBe(2);
    });

    test('emits exactly 5 wsg_disconnect_total time-series (frozen at registration)', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'wsg_disconnect_total');
        expect(series).toHaveLength(metrics.ALLOWED_DISCONNECT_CODE_CLASSES.length);
    });
});

describe('metrics — ALLOWED_DISCONNECT_CODE_CLASSES', () => {
    test('is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_DISCONNECT_CODE_CLASSES)).toBe(true);
    });
    test('has exactly 5 buckets', () => {
        expect(metrics.ALLOWED_DISCONNECT_CODE_CLASSES).toHaveLength(5);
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

// ─── recordWritebackOutcome (R3 wave 3 #8) ──────────────────────────────────

describe('metrics — recordWritebackOutcome', () => {
    test('increments wsg_writeback_total{outcome="acked"}', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_writeback_total',
            { outcome: 'acked' },
        );
        metrics.recordWritebackOutcome('acked');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_writeback_total',
            { outcome: 'acked' },
        );
        expect(after).toBe(before + 1);
    });

    test('silently ignores unknown outcomes (cardinality guard)', () => {
        expect(() => metrics.recordWritebackOutcome('explode')).not.toThrow();
    });

    test('emits exactly 4 wsg_writeback_total time-series (frozen at registration)', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'wsg_writeback_total');
        expect(series).toHaveLength(metrics.ALLOWED_WRITEBACK_OUTCOMES.length);
    });

    test('ALLOWED_WRITEBACK_OUTCOMES is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_WRITEBACK_OUTCOMES)).toBe(true);
    });
});

// ─── recordCrdtSnapshot (R3 wave 3 #3) ───────────────────────────────────────

describe('metrics — recordCrdtSnapshot', () => {
    test('increments wsg_crdt_snapshot_total for valid (outcome, source)', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_crdt_snapshot_total',
            { outcome: 'ok', source: 'redis' },
        );
        metrics.recordCrdtSnapshot('ok', 'redis');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_crdt_snapshot_total',
            { outcome: 'ok', source: 'redis' },
        );
        expect(after).toBe(before + 1);
    });

    test('silently ignores unknown outcome (cardinality guard)', () => {
        expect(() => metrics.recordCrdtSnapshot('weird', 'redis')).not.toThrow();
    });

    test('silently ignores unknown source (cardinality guard)', () => {
        expect(() => metrics.recordCrdtSnapshot('ok', 's3')).not.toThrow();
    });

    test('emits exactly 6 wsg_crdt_snapshot_total time-series (2 outcomes x 3 sources)', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'wsg_crdt_snapshot_total');
        expect(series).toHaveLength(
            metrics.ALLOWED_SNAPSHOT_OUTCOMES.length * metrics.ALLOWED_SNAPSHOT_SOURCES.length,
        );
    });

    test('ALLOWED_SNAPSHOT_OUTCOMES and ALLOWED_SNAPSHOT_SOURCES are frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_SNAPSHOT_OUTCOMES)).toBe(true);
        expect(Object.isFrozen(metrics.ALLOWED_SNAPSHOT_SOURCES)).toBe(true);
    });
});

// ─── recordPresenceShadow (R3 quick win #4) ──────────────────────────────────

describe('metrics — recordPresenceShadow', () => {
    test('increments wsg_presence_shadow_total for valid (op, outcome)', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_presence_shadow_total',
            { op: 'write', outcome: 'ok' },
        );
        metrics.recordPresenceShadow('write', 'ok');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'wsg_presence_shadow_total',
            { op: 'write', outcome: 'ok' },
        );
        expect(after).toBe(before + 1);
    });

    test('silently ignores unknown op (cardinality guard)', () => {
        expect(() => metrics.recordPresenceShadow('purge', 'ok')).not.toThrow();
    });

    test('silently ignores unknown outcome (cardinality guard)', () => {
        expect(() => metrics.recordPresenceShadow('write', 'maybe')).not.toThrow();
    });

    test('emits exactly 4 wsg_presence_shadow_total time-series (2 ops x 2 outcomes)', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'wsg_presence_shadow_total');
        expect(series).toHaveLength(
            metrics.ALLOWED_PRESENCE_SHADOW_OPS.length * metrics.ALLOWED_PRESENCE_SHADOW_OUTCOMES.length,
        );
    });

    test('ALLOWED_PRESENCE_SHADOW_OPS and ALLOWED_PRESENCE_SHADOW_OUTCOMES are frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_PRESENCE_SHADOW_OPS)).toBe(true);
        expect(Object.isFrozen(metrics.ALLOWED_PRESENCE_SHADOW_OUTCOMES)).toBe(true);
    });
});

// ─── recordClusterMemberCount (W3C deferred; surfaced 2026-05-14) ────────────

describe('metrics — recordClusterMemberCount', () => {
    test('sets wsg_cluster_member_count to the provided value', () => {
        metrics.recordClusterMemberCount(3);
        expect(getGaugeValue(metrics.getRegistry(), 'wsg_cluster_member_count')).toBe(3);
        metrics.recordClusterMemberCount(7);
        expect(getGaugeValue(metrics.getRegistry(), 'wsg_cluster_member_count')).toBe(7);
    });

    test('silently ignores negative / NaN / non-numeric inputs', () => {
        metrics.recordClusterMemberCount(5);
        const before = getGaugeValue(metrics.getRegistry(), 'wsg_cluster_member_count');
        expect(() => metrics.recordClusterMemberCount(-1)).not.toThrow();
        expect(() => metrics.recordClusterMemberCount(NaN)).not.toThrow();
        expect(() => metrics.recordClusterMemberCount('not-a-number')).not.toThrow();
        const after = getGaugeValue(metrics.getRegistry(), 'wsg_cluster_member_count');
        expect(after).toBe(before);
    });
});

// ─── Reconnection counters ────────────────────────────────────────────────────

describe('metrics — recordReconnectionAttempt / Success / Failure', () => {
    test('recordReconnectionAttempt increments wsg_reconnect_attempts_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'wsg_reconnect_attempts_total');
        metrics.recordReconnectionAttempt();
        expect(getCounterValue(metrics.getRegistry(), 'wsg_reconnect_attempts_total')).toBe(before + 1);
    });

    test('recordReconnectionSuccess increments wsg_reconnect_successes_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'wsg_reconnect_successes_total');
        metrics.recordReconnectionSuccess();
        expect(getCounterValue(metrics.getRegistry(), 'wsg_reconnect_successes_total')).toBe(before + 1);
    });

    test('recordReconnectionFailure increments wsg_reconnect_failures_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'wsg_reconnect_failures_total');
        metrics.recordReconnectionFailure();
        expect(getCounterValue(metrics.getRegistry(), 'wsg_reconnect_failures_total')).toBe(before + 1);
    });
});

// ─── Connection failure counter ───────────────────────────────────────────────

describe('metrics — recordConnectionFailure', () => {
    test('increments wsg_connection_failures_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'wsg_connection_failures_total');
        metrics.recordConnectionFailure();
        expect(getCounterValue(metrics.getRegistry(), 'wsg_connection_failures_total')).toBe(before + 1);
    });

    test('each call increments by exactly 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'wsg_connection_failures_total');
        metrics.recordConnectionFailure();
        metrics.recordConnectionFailure();
        expect(getCounterValue(metrics.getRegistry(), 'wsg_connection_failures_total')).toBe(before + 2);
    });
});

// ─── Pipeline lifecycle counters ──────────────────────────────────────────────

describe('metrics — pipeline lifecycle counters', () => {
    test('recordPipelineTrigger increments pipeline_triggers_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'pipeline_triggers_total');
        metrics.recordPipelineTrigger();
        expect(getCounterValue(metrics.getRegistry(), 'pipeline_triggers_total')).toBe(before + 1);
    });

    test('recordPipelineApproval increments pipeline_approvals_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'pipeline_approvals_total');
        metrics.recordPipelineApproval();
        expect(getCounterValue(metrics.getRegistry(), 'pipeline_approvals_total')).toBe(before + 1);
    });

    test('recordPipelineCancel increments pipeline_cancels_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'pipeline_cancels_total');
        metrics.recordPipelineCancel();
        expect(getCounterValue(metrics.getRegistry(), 'pipeline_cancels_total')).toBe(before + 1);
    });

    test('recordPipelineError increments pipeline_errors_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'pipeline_errors_total');
        metrics.recordPipelineError();
        expect(getCounterValue(metrics.getRegistry(), 'pipeline_errors_total')).toBe(before + 1);
    });
});

// ─── Peer routing counters ────────────────────────────────────────────────────

describe('metrics — peer routing counters (send-side)', () => {
    test('recordPeerRoutedOk increments gateway_message_peer_routed_count{outcome=ok} by 1', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'ok' },
        );
        metrics.recordPeerRoutedOk();
        const after = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'ok' },
        );
        expect(after).toBe(before + 1);
    });

    test('recordPeerRoutedFallback increments gateway_message_peer_routed_count{outcome=peer_failed_fallback} by 1', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'peer_failed_fallback' },
        );
        metrics.recordPeerRoutedFallback();
        const after = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'peer_failed_fallback' },
        );
        expect(after).toBe(before + 1);
    });

    test('ok and fallback counters are independent', () => {
        const okBefore = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'ok' },
        );
        const fbBefore = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'peer_failed_fallback' },
        );
        metrics.recordPeerRoutedOk();
        metrics.recordPeerRoutedOk();
        metrics.recordPeerRoutedFallback();
        expect(getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'ok' },
        )).toBe(okBefore + 2);
        expect(getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_routed_count', { outcome: 'peer_failed_fallback' },
        )).toBe(fbBefore + 1);
    });
});

describe('metrics — peer routing counters (receive-side)', () => {
    test('recordPeerReceivedOk increments gateway_message_peer_received_count{outcome=ok} by 1', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_received_count', { outcome: 'ok' },
        );
        metrics.recordPeerReceivedOk();
        const after = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_received_count', { outcome: 'ok' },
        );
        expect(after).toBe(before + 1);
    });

    test('recordPeerReceivedHandlerError increments gateway_message_peer_received_count{outcome=handler_error} by 1', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_received_count', { outcome: 'handler_error' },
        );
        metrics.recordPeerReceivedHandlerError();
        const after = getCounterValueByLabels(
            metrics.getRegistry(), 'gateway_message_peer_received_count', { outcome: 'handler_error' },
        );
        expect(after).toBe(before + 1);
    });
});

// ─── recordOwnerHandoff (PR-W2.7) ────────────────────────────────────────────

describe('metrics — recordOwnerHandoff', () => {
    test('increments cluster_owner_handoffs_total for valid (from, to, room_class)', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'cluster_owner_handoffs_total',
            { from_node_id: 'nodeA', to_node_id: 'nodeB', room_class: 'chat' },
        );
        metrics.recordOwnerHandoff('nodeA', 'nodeB', 'chat');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'cluster_owner_handoffs_total',
            { from_node_id: 'nodeA', to_node_id: 'nodeB', room_class: 'chat' },
        );
        expect(after).toBe(before + 1);
    });

    test('different room_class values land in separate time-series', () => {
        metrics.recordOwnerHandoff('n1', 'n2', 'doc');
        metrics.recordOwnerHandoff('n1', 'n2', 'call');
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'cluster_owner_handoffs_total',
            { from_node_id: 'n1', to_node_id: 'n2', room_class: 'doc' },
        )).toBe(1);
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'cluster_owner_handoffs_total',
            { from_node_id: 'n1', to_node_id: 'n2', room_class: 'call' },
        )).toBe(1);
    });

    test('unknown room_class is bucketed into "unknown" (cardinality guard)', () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            metrics.recordOwnerHandoff('nA', 'nB', 'presence');
            expect(getCounterValueByLabels(
                metrics.getRegistry(),
                'cluster_owner_handoffs_total',
                { from_node_id: 'nA', to_node_id: 'nB', room_class: 'unknown' },
            )).toBe(1);
            // No time-series should have been created for room_class='presence'.
            expect(getCounterValueByLabels(
                metrics.getRegistry(),
                'cluster_owner_handoffs_total',
                { from_node_id: 'nA', to_node_id: 'nB', room_class: 'presence' },
            )).toBe(0);
            expect(warnSpy).toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
        }
    });

    test('silently ignores empty / non-string inputs', () => {
        expect(() => metrics.recordOwnerHandoff('', 'nB', 'chat')).not.toThrow();
        expect(() => metrics.recordOwnerHandoff('nA', null, 'chat')).not.toThrow();
        expect(() => metrics.recordOwnerHandoff('nA', 'nB', undefined)).not.toThrow();
        // None of the above should have produced any series for these inputs.
        const snapshot = metrics.getRegistry().getSnapshot();
        const accidental = snapshot.metrics.filter((m) =>
            m.name === 'cluster_owner_handoffs_total'
            && (m.labels.from_node_id === '' || !m.labels.to_node_id || !m.labels.room_class),
        );
        expect(accidental).toHaveLength(0);
    });

    test('renderPrometheusText output contains cluster_owner_handoffs_total once seeded', () => {
        metrics.recordOwnerHandoff('seed-from', 'seed-to', 'chat');
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/cluster_owner_handoffs_total/);
    });

    test('ALLOWED_ROOM_CLASSES is frozen and contains chat/doc/call/unknown', () => {
        expect(Object.isFrozen(metrics.ALLOWED_ROOM_CLASSES)).toBe(true);
        expect(metrics.ALLOWED_ROOM_CLASSES).toEqual(expect.arrayContaining(['chat', 'doc', 'call', 'unknown']));
    });
});

// ─── recordPeerPublishFailure (PR-W2.7) ──────────────────────────────────────

describe('metrics — recordPeerPublishFailure', () => {
    test('increments peer_publish_failures_total for valid (topic, reason)', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'peer_publish_failures_total',
            { topic: 'wsg_channel', reason: 'redis_error' },
        );
        metrics.recordPeerPublishFailure('wsg_channel', 'redis_error');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'peer_publish_failures_total',
            { topic: 'wsg_channel', reason: 'redis_error' },
        );
        expect(after).toBe(before + 1);
    });

    test('unknown topic falls back to "unknown" bucket (allow-list filtering)', () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            metrics.recordPeerPublishFailure('wsg.channel.chat:room-1', 'redis_error');
            expect(getCounterValueByLabels(
                metrics.getRegistry(),
                'peer_publish_failures_total',
                { topic: 'unknown', reason: 'redis_error' },
            )).toBe(1);
            expect(warnSpy).toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
        }
    });

    test('unknown reason falls back to "unknown" bucket (allow-list filtering)', () => {
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            metrics.recordPeerPublishFailure('wsg_channel', 'kafka_broker_down');
            expect(getCounterValueByLabels(
                metrics.getRegistry(),
                'peer_publish_failures_total',
                { topic: 'wsg_channel', reason: 'unknown' },
            )).toBe(1);
            expect(warnSpy).toHaveBeenCalled();
        } finally {
            warnSpy.mockRestore();
        }
    });

    test('pre-registers exactly |topics| * |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'peer_publish_failures_total');
        expect(series).toHaveLength(
            metrics.ALLOWED_PEER_PUBLISH_TOPICS.length
            * metrics.ALLOWED_PEER_PUBLISH_FAILURE_REASONS.length,
        );
    });

    test('classifyPeerPublishError buckets common error shapes', () => {
        expect(metrics.classifyPeerPublishError(null)).toBe('unknown');
        expect(metrics.classifyPeerPublishError(undefined)).toBe('unknown');
        expect(metrics.classifyPeerPublishError({ code: 'ETIMEDOUT' })).toBe('timeout');
        expect(metrics.classifyPeerPublishError({ message: 'operation timeout' })).toBe('timeout');
        expect(metrics.classifyPeerPublishError({ code: 'ECONNREFUSED' })).toBe('redis_error');
        expect(metrics.classifyPeerPublishError({ message: 'redis publisher closed' })).toBe('redis_error');
        expect(metrics.classifyPeerPublishError({ message: 'no subscribers for channel' })).toBe('no_subscribers');
        expect(metrics.classifyPeerPublishError({ name: 'SyntaxError', message: 'bad json' })).toBe('serialization_error');
    });

    test('ALLOWED_PEER_PUBLISH_TOPICS and ALLOWED_PEER_PUBLISH_FAILURE_REASONS are frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_PEER_PUBLISH_TOPICS)).toBe(true);
        expect(Object.isFrozen(metrics.ALLOWED_PEER_PUBLISH_FAILURE_REASONS)).toBe(true);
    });

    test('renderPrometheusText output contains peer_publish_failures_total', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/peer_publish_failures_total/);
    });
});

// ─── Activity publish failure counter ────────────────────────────────────────

describe('metrics — recordActivityPublishFailure', () => {
    test('increments activity_publish_failures_total by 1', () => {
        const before = getCounterValue(metrics.getRegistry(), 'activity_publish_failures_total');
        metrics.recordActivityPublishFailure();
        expect(getCounterValue(metrics.getRegistry(), 'activity_publish_failures_total')).toBe(before + 1);
    });

    test('multiple calls accumulate correctly', () => {
        const before = getCounterValue(metrics.getRegistry(), 'activity_publish_failures_total');
        metrics.recordActivityPublishFailure();
        metrics.recordActivityPublishFailure();
        metrics.recordActivityPublishFailure();
        expect(getCounterValue(metrics.getRegistry(), 'activity_publish_failures_total')).toBe(before + 3);
    });
});

// ─── recordCleanupSkipped (PR-W2.4) ──────────────────────────────────────────

describe('metrics — recordCleanupSkipped', () => {
    test('increments cleanup_skipped_total for valid (sweeper, reason)', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'cleanup_skipped_total',
            { sweeper: 'call_invite', reason: 'not_leader' },
        );
        metrics.recordCleanupSkipped('call_invite', 'not_leader');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'cleanup_skipped_total',
            { sweeper: 'call_invite', reason: 'not_leader' },
        );
        expect(after).toBe(before + 1);
    });

    test('each allowed sweeper lands in its own time-series', () => {
        metrics.recordCleanupSkipped('call_invite', 'not_leader');
        metrics.recordCleanupSkipped('presence_stale_clients', 'not_leader');
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'cleanup_skipped_total',
            { sweeper: 'call_invite', reason: 'not_leader' },
        )).toBe(1);
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'cleanup_skipped_total',
            { sweeper: 'presence_stale_clients', reason: 'not_leader' },
        )).toBe(1);
    });

    test('silently ignores unknown sweeper (cardinality guard)', () => {
        expect(() => metrics.recordCleanupSkipped('garbage_collector', 'not_leader')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'cleanup_skipped_total',
            { sweeper: 'garbage_collector', reason: 'not_leader' },
        )).toBe(0);
    });

    test('silently ignores unknown reason (cardinality guard)', () => {
        expect(() => metrics.recordCleanupSkipped('call_invite', 'disabled')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'cleanup_skipped_total',
            { sweeper: 'call_invite', reason: 'disabled' },
        )).toBe(0);
    });

    test('pre-registers exactly |sweepers| * |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'cleanup_skipped_total');
        expect(series).toHaveLength(
            metrics.ALLOWED_SWEEPERS.length * metrics.ALLOWED_CLEANUP_SKIP_REASONS.length,
        );
    });

    test('ALLOWED_SWEEPERS and ALLOWED_CLEANUP_SKIP_REASONS are frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_SWEEPERS)).toBe(true);
        expect(Object.isFrozen(metrics.ALLOWED_CLEANUP_SKIP_REASONS)).toBe(true);
    });
});

// ─── recordCoordDispatchSkipped (audit #21 dedup-guard) ──────────────────────

describe('metrics — recordCoordDispatchSkipped', () => {
    test('increments coord_dispatch_skipped_total for valid (kind, reason)', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'coord_dispatch_skipped_total',
            { kind: 'lost', reason: 'duplicate' },
        );
        metrics.recordCoordDispatchSkipped('lost', 'duplicate');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'coord_dispatch_skipped_total',
            { kind: 'lost', reason: 'duplicate' },
        );
        expect(after).toBe(before + 1);
    });

    test('each allowed kind lands in its own time-series', () => {
        metrics.recordCoordDispatchSkipped('lost', 'duplicate');
        metrics.recordCoordDispatchSkipped('gained', 'duplicate');
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'coord_dispatch_skipped_total',
            { kind: 'lost', reason: 'duplicate' },
        )).toBe(1);
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'coord_dispatch_skipped_total',
            { kind: 'gained', reason: 'duplicate' },
        )).toBe(1);
    });

    test('silently ignores unknown kind (cardinality guard)', () => {
        expect(() => metrics.recordCoordDispatchSkipped('onLost', 'duplicate')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'coord_dispatch_skipped_total',
            { kind: 'onLost', reason: 'duplicate' },
        )).toBe(0);
    });

    test('silently ignores unknown reason (cardinality guard)', () => {
        expect(() => metrics.recordCoordDispatchSkipped('lost', 'rate_limited')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'coord_dispatch_skipped_total',
            { kind: 'lost', reason: 'rate_limited' },
        )).toBe(0);
    });

    test('pre-registers exactly |kinds| * |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'coord_dispatch_skipped_total');
        expect(series).toHaveLength(
            metrics.ALLOWED_COORD_DISPATCH_KINDS.length
            * metrics.ALLOWED_COORD_DISPATCH_SKIP_REASONS.length,
        );
    });

    test('ALLOWED_COORD_DISPATCH_KINDS and ALLOWED_COORD_DISPATCH_SKIP_REASONS are frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_COORD_DISPATCH_KINDS)).toBe(true);
        expect(Object.isFrozen(metrics.ALLOWED_COORD_DISPATCH_SKIP_REASONS)).toBe(true);
        expect(metrics.ALLOWED_COORD_DISPATCH_KINDS).toEqual(expect.arrayContaining(['lost', 'gained']));
        expect(metrics.ALLOWED_COORD_DISPATCH_SKIP_REASONS).toEqual(expect.arrayContaining(['duplicate']));
    });

    test('renderPrometheusText output contains coord_dispatch_skipped_total once seeded', () => {
        metrics.recordCoordDispatchSkipped('lost', 'duplicate');
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/coord_dispatch_skipped_total/);
    });
});

// ─── recordMessageDrop (audit #14) ───────────────────────────────────────────

describe('metrics — recordMessageDrop', () => {
    test('increments messages_dropped_total for each allowed reason', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'messages_dropped_total',
            { reason: 'client_gone' },
        );
        metrics.recordMessageDrop('client_gone');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'messages_dropped_total',
            { reason: 'client_gone' },
        );
        expect(after).toBe(before + 1);
    });

    test('client_gone / socket_state / serialize_error are independent counters', () => {
        metrics.recordMessageDrop('client_gone');
        metrics.recordMessageDrop('socket_state');
        metrics.recordMessageDrop('socket_state');
        metrics.recordMessageDrop('serialize_error');
        expect(getCounterValueByLabels(
            metrics.getRegistry(), 'messages_dropped_total', { reason: 'client_gone' },
        )).toBe(1);
        expect(getCounterValueByLabels(
            metrics.getRegistry(), 'messages_dropped_total', { reason: 'socket_state' },
        )).toBe(2);
        expect(getCounterValueByLabels(
            metrics.getRegistry(), 'messages_dropped_total', { reason: 'serialize_error' },
        )).toBe(1);
    });

    test('silently ignores unknown reason (cardinality guard)', () => {
        expect(() => metrics.recordMessageDrop('disk_full')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(), 'messages_dropped_total', { reason: 'disk_full' },
        )).toBe(0);
    });

    test('pre-registers exactly |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'messages_dropped_total');
        expect(series).toHaveLength(metrics.ALLOWED_MESSAGE_DROP_REASONS.length);
    });

    test('ALLOWED_MESSAGE_DROP_REASONS is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_MESSAGE_DROP_REASONS)).toBe(true);
    });

    test('renderPrometheusText output contains messages_dropped_total', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toMatch(/messages_dropped_total/);
    });
});

// ─── recordCrdtSnapshotSkipped (PR-W2.2) ─────────────────────────────────────

describe('metrics — recordCrdtSnapshotSkipped', () => {
    test('increments crdt_snapshot_writes_skipped_total for not_owner', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'crdt_snapshot_writes_skipped_total',
            { reason: 'not_owner' },
        );
        metrics.recordCrdtSnapshotSkipped('not_owner');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'crdt_snapshot_writes_skipped_total',
            { reason: 'not_owner' },
        );
        expect(after).toBe(before + 1);
    });

    test('silently ignores unknown reason (cardinality guard)', () => {
        expect(() => metrics.recordCrdtSnapshotSkipped('circuit_broken')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'crdt_snapshot_writes_skipped_total',
            { reason: 'circuit_broken' },
        )).toBe(0);
    });

    test('pre-registers exactly |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'crdt_snapshot_writes_skipped_total');
        expect(series).toHaveLength(metrics.ALLOWED_SNAPSHOT_SKIP_REASONS.length);
    });

    test('ALLOWED_SNAPSHOT_SKIP_REASONS is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_SNAPSHOT_SKIP_REASONS)).toBe(true);
    });
});

// ─── recordChatWriteSkipped (PR-W2.9) ────────────────────────────────────────

describe('metrics — recordChatWriteSkipped', () => {
    test('increments chat_writes_skipped_total for not_owner', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'chat_writes_skipped_total',
            { reason: 'not_owner' },
        );
        metrics.recordChatWriteSkipped('not_owner');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'chat_writes_skipped_total',
            { reason: 'not_owner' },
        );
        expect(after).toBe(before + 1);
    });

    test('silently ignores unknown reason (cardinality guard)', () => {
        expect(() => metrics.recordChatWriteSkipped('rate_limited')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'chat_writes_skipped_total',
            { reason: 'rate_limited' },
        )).toBe(0);
    });

    test('pre-registers exactly |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'chat_writes_skipped_total');
        expect(series).toHaveLength(metrics.ALLOWED_CHAT_WRITE_SKIP_REASONS.length);
    });

    test('ALLOWED_CHAT_WRITE_SKIP_REASONS is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_CHAT_WRITE_SKIP_REASONS)).toBe(true);
    });
});

// ─── recordCrdtHotCacheSkipped (PR-W2.10) ────────────────────────────────────

describe('metrics — recordCrdtHotCacheSkipped', () => {
    test('increments crdt_hotcache_writes_skipped_total for not_owner', () => {
        const before = getCounterValueByLabels(
            metrics.getRegistry(),
            'crdt_hotcache_writes_skipped_total',
            { reason: 'not_owner' },
        );
        metrics.recordCrdtHotCacheSkipped('not_owner');
        const after = getCounterValueByLabels(
            metrics.getRegistry(),
            'crdt_hotcache_writes_skipped_total',
            { reason: 'not_owner' },
        );
        expect(after).toBe(before + 1);
    });

    test('silently ignores unknown reason (cardinality guard)', () => {
        expect(() => metrics.recordCrdtHotCacheSkipped('redis_down')).not.toThrow();
        expect(getCounterValueByLabels(
            metrics.getRegistry(),
            'crdt_hotcache_writes_skipped_total',
            { reason: 'redis_down' },
        )).toBe(0);
    });

    test('pre-registers exactly |reasons| time-series', () => {
        const snapshot = metrics.getRegistry().getSnapshot();
        const series = snapshot.metrics.filter((m) => m.name === 'crdt_hotcache_writes_skipped_total');
        expect(series).toHaveLength(metrics.ALLOWED_HOTCACHE_SKIP_REASONS.length);
    });

    test('ALLOWED_HOTCACHE_SKIP_REASONS is frozen', () => {
        expect(Object.isFrozen(metrics.ALLOWED_HOTCACHE_SKIP_REASONS)).toBe(true);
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
