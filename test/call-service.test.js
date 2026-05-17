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

// =====================================================================
// R4 scenario expansion — gaps not covered by C's initial 13-test bring-up.
// All tests below mirror C's `getClientsByUserId` mock pattern; none read
// the deprecated `localClients` Map.
// =====================================================================

describe('CallService — ALLOWED_ACTIONS validation (R4 #1)', () => {
  test.each([
    ['unknown verb',  'ringing'],
    ['empty string',  ''],
    ['wrong case',    'Invite'],
    ['random token',  'foobar'],
  ])('rejects %s ("%s") with an error frame and never routes', async (_label, action) => {
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const svc = new CallService(router, new MockLogger());

    await svc.handleAction('c0', action, { callId: 'c1', lobbyName: 'lob', targetUserIds: ['u1'] });

    // The single sendToClient call is the error frame back to the sender;
    // no recipient frames went out.
    expect(router.sendToClient).toHaveBeenCalledTimes(1);
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c0',
      expect.objectContaining({ type: 'error', service: 'call' }),
    );
    expect(router.broadcastToAll).not.toHaveBeenCalled();
    expect(router.getClientsByUserId).not.toHaveBeenCalled();
  });

  test('null action is rejected (defensive — no String coercion)', async () => {
    const router = makeRouter();
    const svc = new CallService(router, new MockLogger());
    await svc.handleAction('c0', null, {});
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c0',
      expect.objectContaining({ type: 'error' }),
    );
    expect(router.broadcastToAll).not.toHaveBeenCalled();
  });

  test.each(['invite', 'accepted', 'declined', 'cancelled', 'ended'])(
    'accepts allowed action "%s" without error',
    async (action) => {
      const router = makeRouter({ userIndex: { c1: 'u1' } });
      const svc = new CallService(router, new MockLogger());
      // Provide both callId+lobbyName so 'invite' doesn't trip its own validator.
      await svc.handleAction('c0', action, {
        callId: 'c1',
        lobbyName: 'lob',
        targetUserIds: ['u1'],
      });
      // None of the sends should be the synchronous error-frame shape.
      const errorFrames = router.sent.filter((s) => s.message && s.message.type === 'error');
      expect(errorFrames).toHaveLength(0);
    },
  );
});

describe('CallService — invite required-field validation (R4 #2)', () => {
  test('invite missing callId only is rejected', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const svc = new CallService(router, new MockLogger());
    await svc.handleCallEvent('c0', 'invite', { lobbyName: 'lob', targetUserIds: ['u1'] });

    expect(router.sendToClient).toHaveBeenCalledTimes(1);
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c0',
      expect.objectContaining({
        type: 'error',
        service: 'call',
        message: expect.stringMatching(/callId.*lobbyName/),
      }),
    );
  });

  test('invite missing lobbyName only is rejected', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const svc = new CallService(router, new MockLogger());
    await svc.handleCallEvent('c0', 'invite', { callId: 'c1', targetUserIds: ['u1'] });

    expect(router.sendToClient).toHaveBeenCalledWith(
      'c0',
      expect.objectContaining({ type: 'error', service: 'call' }),
    );
  });

  test('non-invite actions do NOT require callId/lobbyName (only invite gates them)', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const svc = new CallService(router, new MockLogger());

    // 'declined' with no callId/lobbyName must NOT generate the validation error.
    await svc.handleCallEvent('c0', 'declined', { targetUserIds: ['u1'] });

    const errorFrames = router.sent.filter((s) => s.message && s.message.type === 'error');
    expect(errorFrames).toHaveLength(0);
    // The decline still routed to u1's tab.
    expect(router.sendToClient).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ type: 'call', action: 'declined' }),
    );
  });
});

describe('CallService — target shape variants (R4 #3, #4, #7)', () => {
  test('singular legacy targetUserId actually delivers (1:1 call shape)', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1', c2: 'u2' } });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'call-1to1',
      lobbyName: 'lob',
      targetUserId: 'u2', // legacy singular
    });

    expect(router.getClientsByUserId).toHaveBeenCalledWith(['u2'], 'c0');
    expect(router.sendToClient).toHaveBeenCalledTimes(1);
    expect(router.sent[0].clientId).toBe('c2');
    expect(router.sent[0].message).toMatchObject({
      type: 'call',
      action: 'invite',
      data: expect.objectContaining({ callId: 'call-1to1', lobbyName: 'lob' }),
    });
    expect(router.broadcastToAll).not.toHaveBeenCalled();
  });

  test('plural targetUserIds with N entries delivers to N tabs (group call)', async () => {
    const router = makeRouter({
      userIndex: { c1: 'u1', c2: 'u2', c3: 'u3', c4: 'u4' },
    });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'call-group',
      lobbyName: 'lob',
      targetUserIds: ['u2', 'u3', 'u4'],
    });

    expect(router.sendToClient).toHaveBeenCalledTimes(3);
    expect(router.sent.map((s) => s.clientId).sort()).toEqual(['c2', 'c3', 'c4']);
    expect(router.broadcastToAll).not.toHaveBeenCalled();
  });

  test('mixed shape (singular + plural) is merged and deduped', async () => {
    const router = makeRouter({
      userIndex: { c1: 'u1', c2: 'u2', c3: 'u3' },
    });
    const svc = new CallService(router, new MockLogger());

    // u2 appears in BOTH fields — must collapse to one resolve call.
    await svc.handleCallEvent('c0', 'invite', {
      callId: 'call-mix',
      lobbyName: 'lob',
      targetUserIds: ['u2', 'u3'],
      targetUserId: 'u2',
    });

    const [argUserIds] = router.getClientsByUserId.mock.calls[0];
    // Order doesn't matter, but u2 must appear exactly once.
    expect([...argUserIds].sort()).toEqual(['u2', 'u3']);
    expect(router.sendToClient).toHaveBeenCalledTimes(2);
  });

  test('targetUserIds with non-string entries are filtered out', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1', c2: 'u2' } });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('c0', 'invite', {
      callId: 'c1',
      lobbyName: 'lob',
      targetUserIds: ['u2', null, undefined, 42, '', 'u1'],
    });

    const [argUserIds] = router.getClientsByUserId.mock.calls[0];
    expect(argUserIds.sort()).toEqual(['u1', 'u2']);
  });
});

describe('CallService — broadcast routing (R4 #5)', () => {
  test('truly empty payload broadcasts and never resolves users', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1', c2: 'u2' } });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('c0', 'cancelled', {});

    expect(router.broadcastToAll).toHaveBeenCalledTimes(1);
    expect(router.getClientsByUserId).not.toHaveBeenCalled();
    expect(router.sendToClient).not.toHaveBeenCalled();
  });

  test('broadcast envelope includes the sender-exclusion clientId', async () => {
    const router = makeRouter();
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('sender-X', 'ended', { callId: 'c1', lobbyName: 'lob' });

    expect(router.broadcasts).toHaveLength(1);
    expect(router.broadcasts[0].excludeClientId).toBe('sender-X');
    expect(router.broadcasts[0].message).toMatchObject({
      type: 'call',
      action: 'ended',
    });
  });

  test('targetUserIds = [] (explicit empty array) falls through to broadcast', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('c0', 'cancelled', {
      callId: 'c1',
      lobbyName: 'lob',
      targetUserIds: [],
    });

    expect(router.broadcastToAll).toHaveBeenCalledTimes(1);
    expect(router.sendToClient).not.toHaveBeenCalled();
  });
});

describe('CallService — sender exclusion / multi-tab semantics (R4 #6, #10)', () => {
  test("sender's own tab is excluded; other tabs of same userId still receive", async () => {
    // u-self has TWO tabs: cSelf-A (the sender) and cSelf-B (another tab).
    // Targeted call addressed back to u-self should reach cSelf-B but NOT cSelf-A.
    const router = makeRouter({
      userIndex: {
        'cSelf-A': 'u-self',
        'cSelf-B': 'u-self',
        'c-other': 'u-other',
      },
    });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('cSelf-A', 'invite', {
      callId: 'call-multitab',
      lobbyName: 'lob',
      targetUserIds: ['u-self', 'u-other'],
    });

    // Sender's own tab MUST NOT appear in the recipient set.
    const recipientIds = router.sent.map((s) => s.clientId);
    expect(recipientIds).not.toContain('cSelf-A');
    // Other tab of the same user DOES receive (cross-tab fan-out).
    expect(recipientIds).toContain('cSelf-B');
    expect(recipientIds).toContain('c-other');
    expect(router.sendToClient).toHaveBeenCalledTimes(2);

    // The exclusion was passed to the resolver, not done in CallService itself.
    expect(router.getClientsByUserId).toHaveBeenCalledWith(
      ['u-self', 'u-other'],
      'cSelf-A',
    );
  });

  test('single-tab user calling themselves resolves to zero recipients', async () => {
    // sender == only tab for u-self; calling u-self leaves nobody to deliver to.
    const router = makeRouter({
      userIndex: { 'cSelf': 'u-self' },
    });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    await svc.handleCallEvent('cSelf', 'invite', {
      callId: 'call-solo',
      lobbyName: 'lob',
      targetUserIds: ['u-self'],
    });

    expect(router.sendToClient).not.toHaveBeenCalled();
    // 0/0 path is the info log (no failures, planned == 0).
    const infoEntry = logger.logs.info.find((e) => /delivered=0\/0/.test(e.msg));
    expect(infoEntry).toBeDefined();
  });
});

describe('CallService — per-action propagation shapes (R4 #8, #9)', () => {
  test('decline reaches only the original inviter when targeted at them', async () => {
    // Inviter is u-A on tab cA; declining user is u-B on tab cB; an
    // unrelated participant u-C is connected on cC and must NOT receive.
    const router = makeRouter({
      userIndex: { cA: 'u-A', cB: 'u-B', cC: 'u-C' },
    });
    const svc = new CallService(router, new MockLogger());

    // u-B (cB) declines back to u-A (single targetUserId, legacy decline shape).
    await svc.handleCallEvent('cB', 'declined', {
      callId: 'call-decline',
      lobbyName: 'lob',
      targetUserId: 'u-A',
    });

    expect(router.sendToClient).toHaveBeenCalledTimes(1);
    expect(router.sent[0].clientId).toBe('cA');
    expect(router.sent[0].message).toMatchObject({
      type: 'call',
      action: 'declined',
    });
    expect(router.broadcastToAll).not.toHaveBeenCalled();
  });

  test("end propagates to every participant via broadcast (sender excluded)", async () => {
    const router = makeRouter({
      userIndex: { cA: 'u-A', cB: 'u-B', cC: 'u-C' },
    });
    const svc = new CallService(router, new MockLogger());

    // No targetUserIds on 'ended' — broadcast path.
    await svc.handleCallEvent('cA', 'ended', { callId: 'call-end', lobbyName: 'lob' });

    expect(router.broadcastToAll).toHaveBeenCalledTimes(1);
    const [envelope, excludeClientId] = router.broadcastToAll.mock.calls[0];
    expect(envelope).toMatchObject({ type: 'call', action: 'ended' });
    expect(excludeClientId).toBe('cA');
    // Targeted path must NOT have been used.
    expect(router.sendToClient).not.toHaveBeenCalled();
  });

  test('accepted with targetUserIds delivers to inviter only', async () => {
    const router = makeRouter({
      userIndex: { cInviter: 'u-A', cAccepter: 'u-B', cBystander: 'u-C' },
    });
    const svc = new CallService(router, new MockLogger());

    await svc.handleCallEvent('cAccepter', 'accepted', {
      callId: 'c1',
      lobbyName: 'lob',
      targetUserIds: ['u-A'],
    });

    expect(router.sendToClient).toHaveBeenCalledTimes(1);
    expect(router.sent[0].clientId).toBe('cInviter');
    expect(router.sent[0].message).toMatchObject({ type: 'call', action: 'accepted' });
  });
});

describe('CallService — no matching recipients (R4 #11)', () => {
  test('targeted invite where no userIds resolve does not crash and logs cleanly', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    await expect(
      svc.handleCallEvent('c0', 'invite', {
        callId: 'call-ghost',
        lobbyName: 'lob',
        targetUserIds: ['nobody-home'],
      }),
    ).resolves.toBeUndefined();

    expect(router.sendToClient).not.toHaveBeenCalled();
    expect(router.broadcastToAll).not.toHaveBeenCalled();
    expect(logger.logs.error).toHaveLength(0);
    // 0/0 delivered → info path.
    expect(logger.logs.info.some((e) => /delivered=0\/0/.test(e.msg))).toBe(true);
  });

  test('async sendToClient rejection is captured (not propagated)', async () => {
    const router = makeRouter({
      userIndex: { c1: 'u1' },
      sendBehavior: () => Promise.reject(new Error('async pub failed')),
    });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    await expect(
      svc.handleCallEvent('c0', 'invite', {
        callId: 'c1', lobbyName: 'lob', targetUserIds: ['u1'],
      }),
    ).resolves.toBeUndefined();

    const warnEntry = logger.logs.warn.find((e) => /delivered/.test(e.msg));
    expect(warnEntry).toBeDefined();
    expect(warnEntry.msg).toMatch(/0\/1 delivered/);
    // Make sure the async-reject reason was actually surfaced in the failures meta.
    const failureMeta = warnEntry.args.find((a) => a && Array.isArray(a.failures));
    expect(failureMeta).toBeDefined();
    expect(failureMeta.failures[0].reason).toMatch(/async pub failed/);
  });
});

describe('CallService — handleAction outer catch', () => {
  test('inner-throw (broadcastToAll fails) → logger.error + Internal server error frame', async () => {
    const router = makeRouter({
      userIndex: { c1: 'u1' },
      broadcastBehavior: () => { throw new Error('redis down'); },
    });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    // No targetUserIds → broadcast path, which throws.
    await svc.handleAction('c1', 'invite', { callId: 'c1', lobbyName: 'lob' });

    // Outer catch ran: error logged, generic error frame sent to caller.
    expect(logger.logs.error.length).toBeGreaterThan(0);
    const errored = logger.logs.error.find((e) => /Error handling call action/.test(e.msg));
    expect(errored).toBeDefined();
    const errFrames = router.sent.filter(
      (s) => s.clientId === 'c1' && s.message.type === 'error'
    );
    expect(errFrames.length).toBe(1);
    expect(errFrames[0].message.message).toBe('Internal server error');
    expect(errFrames[0].message.service).toBe('call');
  });
});

describe('CallService — getStats', () => {
  test('returns the stateless marker', () => {
    const svc = new CallService(makeRouter(), new MockLogger());
    expect(svc.getStats()).toEqual({ stateful: false });
  });
});

describe('CallService — defensive fallbacks', () => {
  test('handleCallEvent tolerates null data payload (payload || {} fallback)', async () => {
    const router = makeRouter();
    const svc = new CallService(router, new MockLogger());
    // null data → payload defaults to {}, no targetUserIds → broadcast path.
    await svc.handleCallEvent('c1', 'end', null);
    expect(router.broadcasts.length).toBe(1);
  });

  test('broadcast info log substitutes "-" for missing callId/lobbyName (?? fallback)', async () => {
    const router = makeRouter();
    const logger = new MockLogger();
    const svc = new CallService(router, logger);
    // 'end' is allowed without callId/lobbyName guard (only 'invite' enforces it).
    await svc.handleCallEvent('c1', 'end', {});
    const info = logger.logs.info.find((e) => /broadcast call event 'end'/.test(e.msg));
    expect(info).toBeDefined();
    expect(info.msg).toContain('callId=-');
    expect(info.msg).toContain('lobby=-');
  });

  test('sendError is a no-op when messageRouter is null (defensive branch)', () => {
    const svc = new CallService(null, new MockLogger());
    expect(() => svc.sendError('client-x', 'whatever')).not.toThrow();
  });

  test('targeted-delivery warn log: missing callId/lobbyName fall back to "-" and non-Error reject is stringified', async () => {
    const router = makeRouter({
      userIndex: { c1: 'u1' },
      // Throw a non-Error value so result.reason has no .message and falls to String(result.reason).
      sendBehavior: () => { throw 'plain string failure'; },
    });
    const logger = new MockLogger();
    const svc = new CallService(router, logger);

    // No callId / no lobbyName → both ?? '-' fallbacks fire in the warn log.
    await svc.handleCallEvent('c0', 'end', { targetUserIds: ['u1'] });

    const warnEntry = logger.logs.warn.find((e) => /delivered/.test(e.msg));
    expect(warnEntry).toBeDefined();
    expect(warnEntry.msg).toContain('callId=-');
    expect(warnEntry.msg).toContain('lobby=-');
    const failureMeta = warnEntry.args.find((a) => a && Array.isArray(a.failures));
    expect(failureMeta).toBeDefined();
    expect(failureMeta.failures[0].reason).toBe('plain string failure');
  });
});

describe('CallService — getMetricsModule require-fail fallback (line 45 catch)', () => {
  // The lazy require in call-service.ts wraps `require('../observability/metrics')`
  // in a try/catch so the service stays importable in unit-test contexts that
  // never wire the prom registry. Production safety: if the metrics module
  // itself fails to load, call routing must still work. These tests pin
  // both the catch (first call) and the cached-null shortcut (second call).
  beforeEach(() => {
    jest.resetModules();
    jest.doMock('../src/observability/metrics', () => {
      throw new Error('simulated metrics module load failure');
    });
  });

  afterEach(() => {
    jest.dontMock('../src/observability/metrics');
  });

  test('handleCallEvent still routes when getMetricsModule require throws', async () => {
    const FreshCallService = require('../src/services/call-service');
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const logger = new MockLogger();
    const svc = new FreshCallService(router, logger);

    await expect(svc.handleCallEvent('c0', 'invite', {
      callId: 'c1',
      lobbyName: 'lob',
      targetUserIds: ['u1'],
    })).resolves.toBeUndefined();

    await expect(svc.handleCallEvent('c0', 'ended', {
      callId: 'c1',
      lobbyName: 'lob',
    })).resolves.toBeUndefined();

    expect(router.sendToClient).toHaveBeenCalled();
    expect(logger.logs.error).toHaveLength(0);
  });
});

describe('CallService — envelope shape integrity', () => {
  test('every routed envelope carries type/action/data/timestamp', async () => {
    const router = makeRouter({ userIndex: { c1: 'u1' } });
    const svc = new CallService(router, new MockLogger());
    await svc.handleCallEvent('c0', 'invite', {
      callId: 'c1', lobbyName: 'lob', targetUserIds: ['u1'], extraField: 'preserved',
    });
    expect(router.sent[0].message).toMatchObject({
      type: 'call',
      action: 'invite',
      data: expect.objectContaining({
        callId: 'c1',
        lobbyName: 'lob',
        extraField: 'preserved', // payload pass-through
      }),
      timestamp: expect.any(String),
    });
    // Timestamp parses as a real ISO date.
    expect(Number.isFinite(Date.parse(router.sent[0].message.timestamp))).toBe(true);
  });
});
