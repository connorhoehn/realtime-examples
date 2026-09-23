// The gateway's live feed against the platform: one call per change carrying
// the access decision (NFR #75), the view as a patch against the one this feed
// holds (item 71), and outages classified as retryable, never as revocations.
import {
  diffWorkGraphViewV2,
  type WorkGraphQueryScope,
  type WorkGraphQueryV2,
  type WorkGraphStreamViewV2,
} from '@connorhoehn/realtime-modules/work-graph';

import { PlatformWorkGraphClient } from '../../src/work-graph/platformClient';
import type { WorkGraphLiveEvent } from '../../src/work-graph/subscriptionService';

const flush = async () => { for (let i = 0; i < 100; i += 1) await Promise.resolve(); };

const scope = {
  viewerId: 'dev-frank', organizationId: 'dev-org', personId: 'dev-connor',
  day: '2026-09-23', timezone: 'America/New_York', policyRevision: 'rev-1',
} as unknown as WorkGraphQueryScope;
const query: WorkGraphQueryV2 = {
  schemaVersion: 2, personId: 'dev-connor', day: '2026-09-23', timezone: 'America/New_York',
  windowStart: '2026-09-23T04:00:00.000Z', windowEnd: '2026-09-24T04:00:00.000Z', mode: 'live',
};
function view(titles: string[]): WorkGraphStreamViewV2 {
  return {
    query,
    temporal: { mode: 'live', observedAt: '2026-09-23T12:00:00.000Z', coverage: { from: query.windowStart, through: '2026-09-23T12:00:00.000Z', complete: true } },
    efforts: titles.map((title, i) => ({ id: `e${i}`, title })) as unknown as WorkGraphStreamViewV2['efforts'],
    details: [], operations: [], eventBuckets: [],
  };
}
const allow = { decision: 'allow', grantState: 'active', policyRevision: 'rev-1' };
const batch = (from: number, to: number) => ({ previousWatermark: from, watermark: to, policyRevision: 'rev-1', operations: [], committedAt: new Date().toISOString() });

type Answer = { status?: number; json?: unknown; reject?: Error };
function platform(replies: Answer[]) {
  const bodies: Array<{ path: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    const path = String(url).split('/internal/work-graph/')[1]!;
    const body = JSON.parse(init.body);
    bodies.push({ path, body });
    if (path === 'authorize' && bodies.filter((b) => b.path === 'authorize').length === 1) {
      return { ok: true, status: 200, json: async () => ({ ...allow, watermark: 10, schemaVersion: 2 }) };
    }
    const reply = replies.shift() ?? { json: { complete: true, batches: [], access: { ...allow, watermark: 10 } } };
    if (reply.reject) throw reply.reject;
    const status = reply.status ?? 200;
    return { ok: status < 400, status, json: async () => reply.json };
  }) as unknown as typeof fetch;
  const client = new PlatformWorkGraphClient({
    platformApiUrl: 'http://platform-api:3001',
    serviceAuthSecret: 'test-only-service-auth-secret-32-bytes-long',
    fetch: fetchImpl,
    pollIntervalMs: 60_000,
  });
  return { client, bodies };
}

async function open(replies: Answer[]) {
  const p = platform(replies);
  const events: WorkGraphLiveEvent[] = [];
  const live = await p.client.openLive(scope, 10, (event) => events.push(event), query);
  return { ...p, events, live };
}

describe('live feed: one call per change, view as a patch', () => {
  it('holds the view it was sent and applies the next answer as a patch against it', async () => {
    const first = view(['a', 'b']);
    const second = view(['a', 'b2', 'c']);
    const f = await open([
      { json: { complete: true, batches: [batch(10, 11)], access: { ...allow, watermark: 11 }, viewId: 'v1', view: first } },
      { json: { complete: true, batches: [batch(11, 12), batch(12, 13)], access: { ...allow, watermark: 13 }, viewId: 'v2', baseViewId: 'v1', viewPatch: diffWorkGraphViewV2(first, second, 0) } },
    ]);
    f.live.refresh!();
    await flush();
    f.live.refresh!();
    await flush();
    const replays = f.bodies.filter((b) => b.path === 'replay').map((b) => b.body);
    expect(f.bodies.filter((b) => b.path === 'authorize')).toHaveLength(1); // the barrier only
    expect(replays[0]).toMatchObject({ feed: 1, afterWatermark: 10, fromPolicyRevision: 'rev-1' });
    expect(replays[0].baseViewId).toBeUndefined();
    expect(replays[1]).toMatchObject({ feed: 1, afterWatermark: 11, baseViewId: 'v1' });
    const deltas = f.events.filter((e): e is Extract<WorkGraphLiveEvent, { kind: 'delta' }> => e.kind === 'delta');
    expect(deltas.map((d) => d.batch.watermark)).toEqual([11, 12, 13]);
    expect(deltas[0].batch.view).toEqual(first);
    expect(deltas[1].batch.view).toEqual(second);
    expect(deltas[2].batch.view).toEqual(second);
    expect(deltas[2].access).toMatchObject({ decision: 'allow', watermark: 13 });
    f.live.close();
  });

  it('a patch against a view it does not hold is asked again, whole', async () => {
    const f = await open([
      { json: { complete: true, batches: [batch(10, 11)], access: { ...allow, watermark: 11 }, viewId: 'v9', baseViewId: 'v8', viewPatch: diffWorkGraphViewV2(view([]), view(['x']), 0) } },
      { json: { complete: true, batches: [batch(10, 11)], access: { ...allow, watermark: 11 }, viewId: 'v10', view: view(['x']) } },
    ]);
    f.live.refresh!();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const replays = f.bodies.filter((b) => b.path === 'replay').map((b) => b.body);
    expect(replays).toHaveLength(2);
    expect(replays[1].baseViewId).toBeUndefined();
    expect(f.events).toEqual([expect.objectContaining({ kind: 'delta', batch: expect.objectContaining({ watermark: 11, view: view(['x']) }) })]);
    f.live.close();
  });

  it('streams asking the identical question at once share one call, each with its own copy (NFR #94)', async () => {
    const whole = view(['a']);
    const p = platform([
      { json: { ...allow, watermark: 10, schemaVersion: 2 } }, // the second stream's barrier
      { json: { complete: true, batches: [batch(10, 11)], access: { ...allow, watermark: 11 }, viewId: 'v1', view: whole } },
    ]);
    const a: WorkGraphLiveEvent[] = [];
    const b: WorkGraphLiveEvent[] = [];
    const liveA = await p.client.openLive(scope, 10, (event) => a.push(event), query);
    const liveB = await p.client.openLive(scope, 10, (event) => b.push(event), query);
    liveA.refresh!();
    liveB.refresh!();
    await flush();
    expect(p.bodies.filter((x) => x.path === 'replay')).toHaveLength(1);
    const viewOf = (events: WorkGraphLiveEvent[]) => (events[0] as Extract<WorkGraphLiveEvent, { kind: 'delta' }>).batch.view;
    expect(viewOf(a)).toEqual(whole);
    expect(viewOf(b)).toEqual(whole);
    expect(viewOf(a)).not.toBe(viewOf(b));
    liveA.close();
    liveB.close();
  });

  it('nothing moved: no events', async () => {
    const f = await open([{ json: { complete: true, batches: [], access: { ...allow, watermark: 10 } } }]);
    f.live.refresh!();
    await flush();
    expect(f.events).toEqual([]);
    f.live.close();
  });

  it('falls back to authorize + replay against a platform without the feed', async () => {
    const f = await open([
      { status: 400, json: { error: 'INVALID_REQUEST' } },
      { json: { ...allow, watermark: 11, schemaVersion: 2 } },
      { json: { complete: true, batches: [{ ...batch(10, 11), view: view(['a']) }] } },
    ]);
    f.live.refresh!();
    await flush();
    expect(f.bodies.map((b) => b.path)).toEqual(['authorize', 'replay', 'authorize', 'replay']);
    expect(f.events).toEqual([expect.objectContaining({ kind: 'delta' })]);
    f.live.close();
  });
});

describe('live feed: outage vs access change', () => {
  it.each([
    ['a refused connection', { reject: new TypeError('fetch failed') }],
    ['a timeout', { reject: Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }) }],
    ['a 503', { status: 503, json: { error: 'down' } }],
    ['an undecided platform', { json: { complete: true, batches: [], access: { decision: 'unavailable', grantState: 'missing', policyRevision: 'unavailable', watermark: 0 } } }],
  ] as Array<[string, Answer]>)('%s is a retryable reset, not a revocation', async (_name, answer) => {
    const f = await open([answer]);
    f.live.refresh!();
    await flush();
    expect(f.events).toEqual([{ kind: 'reset', reason: 'source-unavailable' }]);
    f.live.close();
  });

  it('a denial the platform made is an invalidation', async () => {
    const f = await open([{ json: { complete: true, batches: [], access: { decision: 'deny', grantState: 'stopped', policyRevision: 'rev-1', watermark: 0 } } }]);
    f.live.refresh!();
    await flush();
    expect(f.events).toEqual([{ kind: 'invalidate', reason: 'sharing-stopped' }]);
    f.live.close();
  });

  it('a revision the platform refused to advance is an invalidation', async () => {
    const f = await open([{ json: { complete: false, batches: [], policyChanged: true, access: { ...allow, policyRevision: 'rev-2', watermark: 10 } } }]);
    f.live.refresh!();
    await flush();
    expect(f.events).toEqual([{ kind: 'invalidate', reason: 'policy-changed' }]);
    f.live.close();
  });
});
