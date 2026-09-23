import type { WorkGraphQueryScope } from '@connorhoehn/realtime-modules/work-graph';

import { PubSubAccessChanges, parseAccessChange } from '../../src/work-graph/platformClient';
import { withMembershipAccessSignal } from '../../src/work-graph/membershipSignal';
import type { ChatMember, ChatMembershipStore } from '@connorhoehn/realtime-modules/chat';
import { WorkGraphCursorCodec } from '../../src/work-graph/signedCursor';
import { type WorkGraphOutboundFrame, WorkGraphSubscriptionService } from '../../src/work-graph/subscriptionService';

const secret = 'test-only-work-graph-cursor-secret-32-bytes-long';
const nowMs = Date.parse('2026-09-23T13:00:00.000Z');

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
    size: () => handlers.size,
  };
}

function makeReplica(bus: ReturnType<typeof makeBus>, viewerId: string, personId: string) {
  const viewer = { viewerId, organizationId: 'org-1', conversationIds: [] as string[] };
  const scope: WorkGraphQueryScope = { organizationId: 'org-1', viewerId, personId, day: '2026-09-23', timezone: 'America/New_York', policyRevision: 'policy-1' };
  const cursorCodec = new WorkGraphCursorCodec({ secret, now: () => nowMs });
  const frames: WorkGraphOutboundFrame[] = [];
  let authorizeCalls = 0;
  let grantState: 'active' | 'paused' = 'active';
  const service = new WorkGraphSubscriptionService({
    cursorCodec,
    now: () => nowMs,
    enabled: true,
    resolveViewer: () => viewer,
    authorization: { authorize: async () => { authorizeCalls += 1; return { decision: grantState === 'active' ? 'allow' : 'deny', grantState, policyRevision: 'policy-1' }; } },
    source: {
      openLive: async () => ({ barrierWatermark: 0, close: () => undefined }),
      replay: async () => ({ batches: [], complete: true }),
    },
    transport: { send: async (_clientId, frame) => { frames.push(frame); } },
  });
  const signals: unknown[] = [];
  const unsubscribe = new PubSubAccessChanges(bus).subscribe((change) => { signals.push(change); void service.revalidateMatching(change); });
  const cursor = cursorCodec.issue({ scope, watermark: 0, subscriptionGeneration: 'snapshot' });
  const frame = { personId, day: scope.day, timezone: scope.timezone, cursor, subscriptionGeneration: 'gen-1' };
  return {
    service, frame, frames, signals, unsubscribe,
    authorizeCalls: () => authorizeCalls,
    pause: () => { grantState = 'paused'; },
    invalidations: () => frames.filter((f) => f.type === 'work-graph' && (f.payload as { kind: string }).kind === 'invalidate').length,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('access-changed signal across gateway replicas (NFR #21)', () => {
  it('every replica receives the signal; only the pod holding a matching stream asks the platform', async () => {
    const bus = makeBus();
    const a = makeReplica(bus, 'viewer-a', 'owner-1');   // holds a stream on owner-1
    const b = makeReplica(bus, 'viewer-b', 'owner-2');   // holds a stream on someone else
    await a.service.subscribe('client-a', a.frame);
    await b.service.subscribe('client-b', b.frame);
    const [callsA, callsB] = [a.authorizeCalls(), b.authorizeCalls()];

    a.pause();
    bus.publish('work-graph.access.changed', { organizationId: 'org-1', personId: 'owner-1', reason: 'grant', grantId: 'g-1' });
    await flush();

    expect(a.signals).toHaveLength(1);
    expect(b.signals).toHaveLength(1);
    expect(a.authorizeCalls() - callsA).toBe(1);
    expect(b.authorizeCalls() - callsB).toBe(0);
    expect(a.invalidations()).toBe(1);
    expect(b.invalidations()).toBe(0);
    expect(a.service.getStats().activeSubscriptions).toBe(0);
    expect(b.service.getStats().activeSubscriptions).toBe(1);

    a.unsubscribe();
    b.unsubscribe();
    expect(bus.size()).toBe(0);
  });

  it('a membership signal names the viewer', async () => {
    const bus = makeBus();
    const a = makeReplica(bus, 'viewer-a', 'owner-1');
    await a.service.subscribe('client-a', a.frame);
    const calls = a.authorizeCalls();
    bus.publish('work-graph.access.changed', { organizationId: 'org-1', viewerId: 'viewer-z', reason: 'membership' });
    await flush();
    expect(a.authorizeCalls() - calls).toBe(0);
    bus.publish('work-graph.access.changed', { organizationId: 'org-1', viewerId: 'viewer-a', reason: 'membership' });
    await flush();
    expect(a.authorizeCalls() - calls).toBe(1);
    a.unsubscribe();
  });

  it('a membership write on one gateway cuts the stream on the gateway holding it, and nowhere else (NFR #105)', async () => {
    const bus = makeBus();
    const a = makeReplica(bus, 'viewer-a', 'owner-1');   // holds viewer-a's stream
    const b = makeReplica(bus, 'viewer-b', 'owner-1');   // holds someone else's stream on the same owner
    await a.service.subscribe('client-a', a.frame);
    await b.service.subscribe('client-b', b.frame);
    const [callsA, callsB] = [a.authorizeCalls(), b.authorizeCalls()];
    // The write lands on replica b (the remover's socket is there); the store commits, then signals.
    const rows: ChatMember[] = [];
    const inner: ChatMembershipStore = { listMembers: async () => rows, getMember: async () => null, putMember: async (m) => { rows.push(m); } };
    const published: unknown[] = [];
    const store = withMembershipAccessSignal(inner, async (topic, payload) => { published.push(payload); bus.publish(topic, payload); });
    a.pause();  // the platform will now deny viewer-a: their membership row carries removedAt
    await store.putMember({ channel: 'audience-room', userId: 'viewer-a', role: 'member', addedBy: 'owner-1', addedAt: '2026-09-23T13:00:00.000Z', historyFrom: null, removedAt: '2026-09-23T13:00:01.000Z' });
    await flush();
    expect(rows).toHaveLength(1);
    expect(published).toEqual([{ viewerId: 'viewer-a', reason: 'membership', channel: 'audience-room', removed: true }]);
    expect(a.signals).toEqual([{ viewerId: 'viewer-a' }]);
    expect(b.signals).toEqual([{ viewerId: 'viewer-a' }]);
    expect(a.authorizeCalls() - callsA).toBe(1);
    expect(b.authorizeCalls() - callsB).toBe(0);
    expect(a.invalidations()).toBe(1);
    expect(b.invalidations()).toBe(0);
    expect(a.service.getStats().activeSubscriptions).toBe(0);
    expect(b.service.getStats().activeSubscriptions).toBe(1);
    a.unsubscribe();
    b.unsubscribe();
  });
  it('a failed membership publish never fails the write', async () => {
    const rows: ChatMember[] = [];
    const inner: ChatMembershipStore = { listMembers: async () => rows, getMember: async () => null, putMember: async (m) => { rows.push(m); } };
    const warnings: string[] = [];
    const store = withMembershipAccessSignal(inner, async () => { throw new Error('redis down'); }, { warn: (message) => { warnings.push(message); } });
    await store.putMember({ channel: 'c', userId: 'u', role: 'member', addedBy: 'o', addedAt: '2026-09-23T13:00:00.000Z', historyFrom: null, removedAt: null });
    expect(rows).toHaveLength(1);
    expect(warnings).toHaveLength(1);
  });
  it('drops malformed signals', () => {
    expect(parseAccessChange(null)).toBeNull();
    expect(parseAccessChange({ personId: 'x' })).toBeNull();
    expect(parseAccessChange({ viewerId: 'v', reason: 'membership' })).toEqual({ viewerId: 'v' });
    expect(parseAccessChange({ organizationId: 7, viewerId: 'v' })).toBeNull();
    expect(parseAccessChange({ organizationId: 'org-1', personId: 7 })).toBeNull();
    expect(parseAccessChange({ organizationId: 'org-1', personId: 'p', viewerId: 'v', extra: 1 })).toEqual({ organizationId: 'org-1', personId: 'p', viewerId: 'v' });
  });
});
