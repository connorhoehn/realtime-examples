import type { WorkGraphQueryScope } from '@connorhoehn/realtime-modules/work-graph';

import { PubSubAccessChanges } from '../../src/work-graph/platformClient';
import { WorkGraphCursorCodec } from '../../src/work-graph/signedCursor';
import { type WorkGraphOutboundFrame, WorkGraphSubscriptionService } from '../../src/work-graph/subscriptionService';

/**
 * NFR #109: a reader whose snapshot was refused waits on its socket; the
 * platform's access signal (or the slow safety pass) re-authorizes the wait,
 * and on allow the reader is told once to fetch a fresh snapshot. The wait
 * holds no data, lives with the socket on the replica that holds it, and is
 * dropped after 30 minutes.
 */
const secret = 'test-only-work-graph-cursor-secret-32-bytes-long';
const startMs = Date.parse('2026-09-23T13:00:00.000Z');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** One in-process bus standing in for Redis: every replica's subscriber sees every publish. */
function makeBus() {
  const handlers = new Map<string, { topic: string; handler: (topic: string, payload: unknown) => void }>();
  let next = 0;
  return {
    subscribe(topic: string, handler: (topic: string, payload: unknown) => void) {
      const id = `sub-${next += 1}`;
      handlers.set(id, { topic, handler });
      return id;
    },
    unsubscribe(id: string) { handlers.delete(id); },
    publish(topic: string, payload: unknown) {
      for (const each of handlers.values()) if (each.topic === topic) each.handler(topic, payload);
    },
  };
}

function makeReplica(bus: ReturnType<typeof makeBus>, viewerId = 'frank', personId = 'connor') {
  const viewer = { viewerId, organizationId: 'org-1', conversationIds: [] as string[] };
  const scope: WorkGraphQueryScope = { organizationId: 'org-1', viewerId, personId, day: '2026-09-23', timezone: 'America/New_York', policyRevision: 'policy-1' };
  const clock = { now: startMs };
  const cursorCodec = new WorkGraphCursorCodec({ secret, now: () => clock.now });
  const frames: WorkGraphOutboundFrame[] = [];
  let authorizeCalls = 0;
  let grantState: 'active' | 'paused' = 'active';
  let platformDown = false;
  const service = new WorkGraphSubscriptionService({
    cursorCodec,
    now: () => clock.now,
    random: () => 0,
    enabled: true,
    resolveViewer: () => viewer,
    authorization: {
      authorize: async () => {
        authorizeCalls += 1;
        if (platformDown) throw new Error('fetch failed');
        return { decision: grantState === 'active' ? 'allow' : 'deny', grantState, policyRevision: 'policy-1' };
      },
    },
    source: {
      openLive: async () => ({ barrierWatermark: 0, close: () => undefined }),
      replay: async () => ({ batches: [], complete: true }),
    },
    transport: { send: async (_clientId, frame) => { frames.push(frame); } },
  });
  const unsubscribe = new PubSubAccessChanges(bus).subscribe((change) => { void service.revalidateMatching(change); });
  const cursor = cursorCodec.issue({ scope, watermark: 0, subscriptionGeneration: 'snapshot' });
  const streamFrame = { personId, day: scope.day, timezone: scope.timezone, cursor, subscriptionGeneration: 'gen-1' };
  const awaitFrame = { personId, day: scope.day, timezone: scope.timezone, subscriptionGeneration: 'gen-2', awaitAccess: 1 as const };
  const kinds = () => frames
    .map((f) => (f.type === 'work-graph' ? `${(f.payload as { kind: string }).kind}:${(f.payload as { reason?: string }).reason ?? ''}` : `error:${f.code}`));
  return {
    service, frames, kinds, streamFrame, awaitFrame, clock, unsubscribe, personId,
    authorizeCalls: () => authorizeCalls,
    pause: () => { grantState = 'paused'; },
    resume: () => { grantState = 'active'; },
    outage: (down: boolean) => { platformDown = down; },
    signal: () => bus.publish('work-graph.access.changed', { organizationId: 'org-1', personId, reason: 'grant', grantId: 'g-1' }),
    restored: () => frames.filter((f) => f.type === 'work-graph' && (f.payload as { kind: string; reason?: string }).kind === 'reset-required'
      && (f.payload as { reason?: string }).reason === 'access-restored').length,
  };
}

describe('a refused reader waits for access (NFR #109)', () => {
  it('pause → deny → resume signal → told once to refetch, on the same socket, with nothing else', async () => {
    const bus = makeBus();
    const r = makeReplica(bus);
    await r.service.handleAction('client-frank', 'subscribe', r.streamFrame);
    expect(r.service.getStats()).toMatchObject({ activeSubscriptions: 1, awaitingAccess: 0 });

    r.pause();
    r.signal();
    await flush();
    expect(r.kinds()).toEqual(['invalidate:sharing-paused']);
    expect(r.service.getStats()).toMatchObject({ activeSubscriptions: 0, awaitingAccess: 0 });

    // The hook's refetch was refused; it asks the gateway to wait.
    await r.service.handleAction('client-frank', 'unsubscribe', { subscriptionGeneration: 'gen-1' });
    await r.service.handleAction('client-frank', 'subscribe', r.awaitFrame);
    expect(r.service.getStats()).toMatchObject({ activeSubscriptions: 0, awaitingAccess: 1 });
    expect(r.kinds()).toEqual(['invalidate:sharing-paused']);
    const before = r.authorizeCalls();

    // A signal while still paused re-asks and sends nothing.
    r.signal();
    await flush();
    expect(r.authorizeCalls() - before).toBe(1);
    expect(r.restored()).toBe(0);

    r.resume();
    r.signal();
    await flush();
    expect(r.kinds()).toEqual(['invalidate:sharing-paused', 'reset-required:access-restored']);
    expect(r.frames[1]).toEqual({ type: 'work-graph', action: 'stream', payload: { kind: 'reset-required', subscriptionGeneration: 'gen-2', reason: 'access-restored' } });
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });

    // The wait is over: another signal finds nothing and asks nothing.
    const after = r.authorizeCalls();
    r.signal();
    await flush();
    expect(r.authorizeCalls()).toBe(after);
    expect(r.restored()).toBe(1);

    // The reader's fresh snapshot then subscribes normally.
    await r.service.handleAction('client-frank', 'subscribe', { ...r.streamFrame, subscriptionGeneration: 'gen-3' });
    expect(r.service.getStats()).toMatchObject({ activeSubscriptions: 1, awaitingAccess: 0 });
    r.unsubscribe();
  });

  it('two replicas on one bus: only the pod holding the waiting socket asks and answers', async () => {
    const bus = makeBus();
    const a = makeReplica(bus);
    const b = makeReplica(bus);
    a.pause(); b.pause();
    await a.service.handleAction('client-frank', 'subscribe', a.awaitFrame);
    const [callsA, callsB] = [a.authorizeCalls(), b.authorizeCalls()];

    a.resume(); b.resume();
    bus.publish('work-graph.access.changed', { organizationId: 'org-1', personId: 'connor', reason: 'grant', grantId: 'g-1' });
    await flush();

    expect(a.authorizeCalls() - callsA).toBe(1);
    expect(b.authorizeCalls() - callsB).toBe(0);
    expect(a.restored()).toBe(1);
    expect(b.frames).toHaveLength(0);
    a.unsubscribe(); b.unsubscribe();
  });

  it('access already back when the wait arrives: answered at once, no wait kept', async () => {
    const r = makeReplica(makeBus());
    await r.service.handleAction('client-frank', 'subscribe', r.awaitFrame);
    expect(r.kinds()).toEqual(['reset-required:access-restored']);
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });
    r.unsubscribe();
  });

  it('the slow safety pass re-checks a wait; a platform outage keeps it; 30 minutes drop it', async () => {
    const r = makeReplica(makeBus());
    r.pause();
    await r.service.handleAction('client-frank', 'subscribe', r.awaitFrame);
    const registered = r.authorizeCalls();

    await r.service.revalidateDue();
    expect(r.authorizeCalls()).toBe(registered);          // not due yet: no poll

    r.clock.now += 61_000;
    r.outage(true);
    await r.service.revalidateDue();
    expect(r.authorizeCalls()).toBe(registered + 1);      // asked once at the safety time
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 1 });
    r.outage(false);

    r.clock.now += 61_000;
    r.resume();
    await r.service.revalidateDue();
    expect(r.restored()).toBe(1);
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });

    r.pause();
    await r.service.handleAction('client-frank', 'subscribe', { ...r.awaitFrame, subscriptionGeneration: 'gen-4' });
    r.clock.now += 31 * 60_000;
    r.resume();
    await r.service.revalidateDue();
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });
    expect(r.restored()).toBe(1);                         // dropped silently: the reader keeps "Try again"
    r.unsubscribe();
  });

  it('a wait goes with the socket, with its own unsubscribe, and with the kill switch', async () => {
    const r = makeReplica(makeBus());
    r.pause();
    await r.service.handleAction('client-frank', 'subscribe', r.awaitFrame);
    await r.service.handleAction('client-frank', 'unsubscribe', { subscriptionGeneration: 'other' });
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 1 });
    await r.service.handleAction('client-frank', 'unsubscribe', { subscriptionGeneration: 'gen-2' });
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });

    await r.service.handleAction('client-frank', 'subscribe', r.awaitFrame);
    await r.service.onClientDisconnect('client-frank');
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });

    await r.service.handleAction('client-frank', 'subscribe', r.awaitFrame);
    await r.service.setEnabled(false);
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });
    r.resume();
    r.signal();
    await flush();
    expect(r.restored()).toBe(0);
    r.unsubscribe();
  });

  it('a wait is a scope and a generation only: a cursor or a view on it is refused', async () => {
    const r = makeReplica(makeBus());
    await r.service.handleAction('client-frank', 'subscribe', { ...r.awaitFrame, cursor: r.streamFrame.cursor });
    await r.service.handleAction('client-frank', 'subscribe', { ...r.awaitFrame, schemaVersion: 2, view: { windowStart: '2026-09-23T13:00:00.000Z', windowEnd: '2026-09-23T14:00:00.000Z', mode: 'live' } });
    await r.service.handleAction('client-frank', 'subscribe', { ...r.awaitFrame, awaitAccess: true });
    expect(r.kinds()).toEqual(['error:WORK_GRAPH_INVALID_SUBSCRIPTION', 'error:WORK_GRAPH_INVALID_SUBSCRIPTION', 'error:WORK_GRAPH_INVALID_SUBSCRIPTION']);
    expect(r.service.getStats()).toMatchObject({ awaitingAccess: 0 });
    r.unsubscribe();
  });
});
