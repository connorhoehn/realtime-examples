// test/call-service.test.js
/**
 * Tests for CallService — the gateway's hangout/call signaling router.
 *
 * Covers the three behaviors landed in the R5+R2+R3 cleanup wave:
 *   1. CallService no longer touches messageRouter.localClients directly;
 *      it delegates recipient resolution to messageRouter.getClientsByUserId.
 *   2. Targeted delivery uses Promise.allSettled so one bad recipient
 *      does not short-circuit the rest, and the success log reflects
 *      actual deliveries rather than planned recipients.
 *   3. Call action metrics emit through MetricsCollector.recordMetric AND
 *      the prom shadow counter `wsg_call_actions_total`.
 */

const CallService = require('../src/services/call-service');

class MockLogger {
  constructor() {
    this.logs = { debug: [], info: [], warn: [], error: [] };
  }
  debug(msg, ...args) { this.logs.debug.push({ msg, args }); }
  info(msg, ...args)  { this.logs.info.push({ msg, args }); }
  warn(msg, ...args)  { this.logs.warn.push({ msg, args }); }
  error(msg, ...args) { this.logs.error.push({ msg, args }); }
}

/**
 * Mock MessageRouter that exposes ONLY the public surface CallService is
 * allowed to touch. Note the deliberate absence of `localClients` — if the
 * service regresses to grabbing the private Map, these tests break.
 */
function makeRouter({ userIndex = {}, sendBehavior = () => true, broadcastBehavior = () => undefined } = {}) {
  const sent = [];
  const broadcasts = [];
  return {
    sent,
    broadcasts,
    getClientsByUserId: jest.fn((userIds, excludeClientId) => {
      const out = [];
      const wanted = new Set(userIds);
      for (const [clientId, userId] of Object.entries(userIndex)) {
        if (clientId === excludeClientId) continue;
        if (wanted.has(userId)) out.push({ clientId, userId });
      }
      return out;
    }),
    sendToClient: jest.fn((clientId, message) => {
      sent.push({ clientId, message });
      return sendBehavior(clientId, message);
    }),
    broadcastToAll: jest.fn(async (message, excludeClientId) => {
      broadcasts.push({ message, excludeClientId });
      return broadcastBehavior(message, excludeClientId);
    }),
  };
}

describe('CallService — getClientsByUserId seam', () => {
  test('findClientsForUsers delegates to router.getClientsByUserId (no localClients access)', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1', c2: 'u2', c3: 'u3' } });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('c1', 'invite', {
      callId: 'call-1',
      lobbyName: 'lobby-a',
      targetUserIds: ['u2', 'u3'],
    });

    expect(router.getClientsByUserId).toHaveBeenCalledWith(['u2', 'u3'], 'c1');
    expect(router.sendToClient).toHaveBeenCalledTimes(2);
    const recipients = router.sent.map((s) => s.clientId).sort();
    expect(recipients).toEqual(['c2', 'c3']);
  });

  test('returns empty when router lacks getClientsByUserId (defensive)', () => {
    const broken = { sendToClient: jest.fn(), broadcastToAll: jest.fn() };
    const svc = new CallService(broken, new MockLogger());
    expect(svc.findClientsForUsers(['u1'], 'c0')).toEqual([]);
  });
});

describe('CallService — Promise.allSettled delivery accounting', () => {
  test('one failing recipient does not short-circuit the rest', async () => {
    const router = makeRouter({
      userIndex: { c1: 'u1', c2: 'u2', c3: 'u3' },
      sendBehavior: (clientId) => {
        if (clientId === 'c2') throw new Error('socket gone');
        return true;
      },
    });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'call-x',
      lobbyName: 'lobby-x',
      targetUserIds: ['u1', 'u2', 'u3'],
    });

    // All three sends were attempted (no short-circuit).
    expect(router.sendToClient).toHaveBeenCalledTimes(3);

    // The warn log surfaces the partial-delivery outcome.
    const warnEntry = logger.logs.warn.find((e) => /delivered/.test(e.msg));
    expect(warnEntry).toBeDefined();
    expect(warnEntry.msg).toMatch(/2\/3 delivered/);
  });

  test('sendToClient returning false counts as a failure (closed-socket case)', async () => {
    const router = makeRouter({
      userIndex: { c1: 'u1', c2: 'u2' },
      sendBehavior: (clientId) => clientId === 'c1', // c2 returns false
    });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'call-y',
      lobbyName: 'lobby-y',
      targetUserIds: ['u1', 'u2'],
    });

    const warnEntry = logger.logs.warn.find((e) => /delivered/.test(e.msg));
    expect(warnEntry).toBeDefined();
    expect(warnEntry.msg).toMatch(/1\/2 delivered/);
  });

  test('all recipients succeeding logs the info path with delivered=N/N', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1', c2: 'u2' } });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'call-z',
      lobbyName: 'lobby-z',
      targetUserIds: ['u1', 'u2'],
    });

    const infoEntry = logger.logs.info.find((e) => /delivered=/.test(e.msg));
    expect(infoEntry).toBeDefined();
    expect(infoEntry.msg).toMatch(/delivered=2\/2/);
    expect(logger.logs.warn).toHaveLength(0);
  });
});

describe('CallService — metrics: prom counter + MetricsCollector.recordMetric', () => {
  let metrics;

  beforeEach(() => {
    jest.resetModules();
    // Re-require AFTER resetModules so we get a fresh registry.
    metrics = require('../src/observability/metrics');
  });

  function getCounterValueByLabels(registry, metricName, wantedLabels) {
    const snapshot = registry.getSnapshot();
    const sample = snapshot.metrics.find((m) => {
      if (m.name !== metricName || m.type !== 'counter') return false;
      const labels = m.labels || {};
      return Object.entries(wantedLabels).every(([k, v]) => labels[k] === v);
    });
    return sample ? sample.value : 0;
  }

  test('targeted invite increments wsg_call_actions_total{action=invite,target_kind=targeted}', async () => {
    // The CallService module was loaded at the top of this file BEFORE
    // jest.resetModules(); re-require it so it gets the fresh metrics
    // singleton too.
    const FreshCallService = require('../src/services/call-service');
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const svc = new FreshCallService(router, new MockLogger());

    const before = getCounterValueByLabels(
      metrics.getRegistry(),
      'wsg_call_actions_total',
      { action: 'invite', target_kind: 'targeted' },
    );

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'c1',
      lobbyName: 'lob',
      targetUserIds: ['u1'],
    });

    const after = getCounterValueByLabels(
      metrics.getRegistry(),
      'wsg_call_actions_total',
      { action: 'invite', target_kind: 'targeted' },
    );
    expect(after).toBe(before + 1);
  });

  test('broadcast ended increments wsg_call_actions_total{action=ended,target_kind=broadcast}', async () => {
    const FreshCallService = require('../src/services/call-service');
    const router = makeRouter();
    const svc = new FreshCallService(router, new MockLogger());

    await svc.handleCallEvent('c0', 'ended', { callId: 'c1', lobbyName: 'lob' });

    const val = getCounterValueByLabels(
      metrics.getRegistry(),
      'wsg_call_actions_total',
      { action: 'ended', target_kind: 'broadcast' },
    );
    expect(val).toBe(1);
  });

  test('MetricsCollector.recordMetric is invoked (not the old broken `increment`)', async () => {
    const FreshCallService = require('../src/services/call-service');
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const collector = {
      recordMetric: jest.fn(),
      // Deliberately omit `increment` — old code path silently no-op'd.
    };
    const svc = new FreshCallService(router, new MockLogger(), collector);

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'c1',
      lobbyName: 'lob',
      targetUserIds: ['u1'],
    });

    expect(collector.recordMetric).toHaveBeenCalledWith('Call.targeted.invite', 1);
  });

  test('missing recordMetric on the collector does not throw (fail-open)', async () => {
    const FreshCallService = require('../src/services/call-service');
    const router = makeRouter();
    const collector = {}; // no recordMetric, no increment — both old and new APIs absent
    const svc = new FreshCallService(router, new MockLogger(), collector);

    await expect(
      svc.handleCallEvent('c0', 'declined', { callId: 'c1', lobbyName: 'lob' }),
    ).resolves.toBeUndefined();
  });
});

describe('CallService — passthrough behaviors preserved', () => {
  test('invite without callId/lobbyName sends an error frame to the sender', async () => {
    const router = makeRouter();
    const svc = new CallService(router, new MockLogger());
    await svc.handleAction('c0', 'invite', {});
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c0',
      expect.objectContaining({ type: 'error', service: 'call' }),
    );
  });

  test('unknown action triggers an error frame', async () => {
    const router = makeRouter();
    const svc = new CallService(router, new MockLogger());
    await svc.handleAction('c0', 'mystery', {});
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c0',
      expect.objectContaining({ type: 'error', message: expect.stringContaining('mystery') }),
    );
  });

  test('legacy targetUserId is coerced into a single-element targetUserIds', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1', c2: 'u2' } });
    const svc = new CallService(router, new MockLogger());
    await svc.handleCallEvent('c0', 'declined', { targetUserId: 'u1' });
    expect(router.getClientsByUserId).toHaveBeenCalledWith(['u1'], 'c0');
  });

  test('empty targetUserIds path falls through to broadcastToAll (sender excluded)', async () => {
    const router = makeRouter();
    const svc = new CallService(router, new MockLogger());
    await svc.handleCallEvent('c0', 'cancelled', { callId: 'c1', lobbyName: 'lob' });
    expect(router.broadcastToAll).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'call', action: 'cancelled' }),
      'c0',
    );
  });
});
