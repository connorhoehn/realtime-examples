// A live stream replays when platform says its person's projection moved, not
// on a 500 ms authorize+replay poll per open panel. A slow safety poll covers a
// missed signal; without a signal source the old poll stays.
import type { WorkGraphQueryScope } from '@connorhoehn/realtime-modules/work-graph';

import {
  PlatformWorkGraphClient,
  PubSubProjectionChanges,
  WORK_GRAPH_PROJECTION_CHANGED_TOPIC,
} from '../../src/work-graph/platformClient';

const scope: WorkGraphQueryScope = {
  viewerId: 'dev-frank', organizationId: 'dev-org', conversationIds: [],
  personId: 'dev-connor', day: '2026-09-22', timezone: 'UTC', policyRevision: 'policy-1',
} as WorkGraphQueryScope;

function fakePubSub() {
  const handlers = new Map<string, (topic: string, payload: unknown) => void>();
  let next = 0;
  return {
    handlers,
    subscribe: jest.fn((topic: string, handler: (topic: string, payload: unknown) => void) => {
      const id = `sub-${next += 1}`;
      expect(topic).toBe(WORK_GRAPH_PROJECTION_CHANGED_TOPIC);
      handlers.set(id, handler);
      return id;
    }),
    unsubscribe: jest.fn((id: string) => { handlers.delete(id); }),
    emit(payload: unknown) { for (const handler of handlers.values()) handler(WORK_GRAPH_PROJECTION_CHANGED_TOPIC, payload); },
  };
}

function harness(opts: { changes?: PubSubProjectionChanges; pollIntervalMs?: number; safetyPollMs?: number }) {
  let watermark = 3;
  const calls: string[] = [];
  const access = () => ({ decision: 'allow', grantState: 'active', policyRevision: 'policy-1', watermark });
  const fetchImpl = (async (url: string, init: { body: string }) => {
    const path = String(url).split('/internal/work-graph/')[1]!;
    calls.push(path);
    const body = JSON.parse(init.body);
    // The one-call feed: access + whatever moved since afterWatermark.
    const json = path === 'authorize'
      ? access()
      : { complete: true, access: access(), batches: watermark > body.afterWatermark ? [{ watermark, operations: [] }] : [] };
    return { ok: true, status: 200, json: async () => json };
  }) as unknown as typeof fetch;
  const client = new PlatformWorkGraphClient({
    platformApiUrl: 'http://platform-api:3001',
    serviceAuthSecret: 'test-only-service-auth-secret-32-bytes-long',
    fetch: fetchImpl,
    ...opts,
  });
  return { client, calls, bump: () => { watermark += 1; } };
}

const flush = async () => { for (let i = 0; i < 100; i += 1) await Promise.resolve(); };

afterEach(() => { jest.useRealTimers(); });

describe('push-driven work-graph live stream', () => {
  it('makes no platform calls while nothing changes, and replays on its person\'s signal', async () => {
    jest.useFakeTimers();
    const pubSub = fakePubSub();
    const h = harness({ changes: new PubSubProjectionChanges(pubSub), safetyPollMs: 30_000 });
    const events: unknown[] = [];
    const live = await h.client.openLive(scope, 3, (event) => events.push(event));
    h.calls.length = 0;

    jest.advanceTimersByTime(10_000);
    await flush();
    expect(h.calls).toEqual([]); // was 20 authorize calls in 10 s at 500 ms

    // Someone else's change in the same org: not this stream's business.
    pubSub.emit({ organizationId: 'dev-org', actorId: 'dev-grace' });
    await flush();
    expect(h.calls).toEqual([]);

    h.bump();
    pubSub.emit({ organizationId: 'dev-org', actorId: 'dev-connor' });
    await flush();
    // One round trip per change (was authorize, then replay: NFR #75).
    expect(h.calls).toEqual(['replay']);
    expect(events).toEqual([{
      kind: 'delta',
      batch: { watermark: 4, operations: [] },
      access: { decision: 'allow', grantState: 'active', policyRevision: 'policy-1', watermark: 4 },
    }]);
    live.close();
    expect(pubSub.handlers.size).toBe(0);
  });

  it('still catches a missed signal on the safety poll', async () => {
    jest.useFakeTimers();
    const h = harness({ changes: new PubSubProjectionChanges(fakePubSub()), safetyPollMs: 30_000 });
    const events: unknown[] = [];
    const live = await h.client.openLive(scope, 3, (event) => events.push(event));
    h.bump();
    jest.advanceTimersByTime(30_000);
    await flush();
    expect(events).toHaveLength(1);
    live.close();
  });

  it('a signal during an in-flight poll runs one more poll instead of being dropped', async () => {
    const pubSub = fakePubSub();
    let release!: () => void;
    let authorizeCalls = 0;
    let watermark = 3;
    const fetchImpl = (async (url: string) => {
      const path = String(url).split('/internal/work-graph/')[1]!;
      if (path === 'authorize') {
        authorizeCalls += 1;
        if (authorizeCalls === 2) await new Promise<void>((resolve) => { release = resolve; });
        return { ok: true, status: 200, json: async () => ({ decision: 'allow', grantState: 'active', policyRevision: 'policy-1', watermark }) };
      }
      return { ok: true, status: 200, json: async () => ({ complete: true, batches: [{ watermark, operations: [] }] }) };
    }) as unknown as typeof fetch;
    const client = new PlatformWorkGraphClient({
      platformApiUrl: 'http://x', serviceAuthSecret: 'test-only-service-auth-secret-32-bytes-long',
      fetch: fetchImpl, changes: new PubSubProjectionChanges(pubSub), safetyPollMs: 60_000,
    });
    const live = await client.openLive(scope, 3, () => undefined);
    pubSub.emit({ organizationId: 'dev-org', actorId: 'dev-connor' }); // poll #1 starts, blocks
    await flush();
    watermark = 4;
    pubSub.emit({ organizationId: 'dev-org', actorId: 'dev-connor' }); // arrives mid-poll
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(authorizeCalls).toBe(3); // barrier + blocked poll + the re-run
    live.close();
  });

  it('acts once on a revision announced twice (platform signal + durable re-broadcast)', () => {
    const pubSub = fakePubSub();
    let now = 1_000;
    const changes = new PubSubProjectionChanges(pubSub, () => now);
    const heard: unknown[] = [];
    const unsubscribe = changes.subscribe((change) => heard.push(change));
    const signal = { organizationId: 'dev-org', actorId: 'dev-connor', day: '2026-09-22', revision: 7 };
    pubSub.emit(signal);
    pubSub.emit(signal);
    expect(heard).toHaveLength(1);
    pubSub.emit({ ...signal, revision: 8 });
    pubSub.emit({ ...signal, day: '2026-09-23' });
    expect(heard).toHaveLength(3);
    // Without a revision there is nothing to match: every signal counts.
    pubSub.emit({ organizationId: 'dev-org', actorId: 'dev-connor' });
    pubSub.emit({ organizationId: 'dev-org', actorId: 'dev-connor' });
    expect(heard).toHaveLength(5);
    // The memory is a minute, not forever.
    now += 60_001;
    pubSub.emit(signal);
    expect(heard).toHaveLength(6);
    unsubscribe();
  });

  it('shares one pub/sub subscription across every open stream', async () => {
    const pubSub = fakePubSub();
    const changes = new PubSubProjectionChanges(pubSub);
    const a = harness({ changes });
    const b = harness({ changes });
    const la = await a.client.openLive(scope, 3, () => undefined);
    const lb = await b.client.openLive(scope, 3, () => undefined);
    expect(pubSub.subscribe).toHaveBeenCalledTimes(1);
    la.close();
    expect(pubSub.unsubscribe).not.toHaveBeenCalled();
    lb.close();
    expect(pubSub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('without a signal source keeps the fast poll', async () => {
    jest.useFakeTimers();
    const h = harness({ pollIntervalMs: 500 });
    const live = await h.client.openLive(scope, 3, () => undefined);
    h.calls.length = 0;
    for (let step = 0; step < 4; step += 1) { jest.advanceTimersByTime(500); await flush(); }
    expect(h.calls.filter((path) => path === 'replay')).toHaveLength(4);
    live.close();
  });
});
