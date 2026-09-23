// NFR #22: a new node on the day changes the platform's authorization revision
// (it hashes the disclosed set). The stream must advance past it as an
// ordinary delta when the platform proves the difference is only created
// entities — and still close on anything else.
import type { WorkGraphQueryScope } from '@connorhoehn/realtime-modules/work-graph';

import { PlatformWorkGraphClient } from '../../src/work-graph/platformClient';
import { WorkGraphCursorCodec } from '../../src/work-graph/signedCursor';
import {
  type StoredWorkGraphDeltaBatch,
  type WorkGraphAccessDecision,
  type WorkGraphLiveEvent,
  type WorkGraphOutboundFrame,
  WorkGraphSubscriptionService,
} from '../../src/work-graph/subscriptionService';

const flush = async () => { for (let i = 0; i < 100; i += 1) await Promise.resolve(); };

describe('platform feed: revision moves', () => {
  const scope = {
    viewerId: 'dev-connor', organizationId: 'dev-org', conversationIds: [],
    personId: 'dev-connor', day: '2026-09-23', timezone: 'America/New_York', policyRevision: 'rev-1',
  } as unknown as WorkGraphQueryScope;

  function feed(replayAnswer: Record<string, unknown>) {
    let access = { decision: 'allow', grantState: 'active', policyRevision: 'rev-1', watermark: 10 };
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (url: string, init: { body: string }) => {
      const path = String(url).split('/internal/work-graph/')[1]!;
      const body = JSON.parse(init.body);
      // This platform predates the one-call feed: it rejects the extra keys
      // exactly as its validator does, and the client falls back.
      if (body.feed === 1) return { ok: false, status: 400, json: async () => ({ error: 'INVALID_REQUEST' }) };
      if (path === 'replay') bodies.push(body);
      const json = path === 'authorize' ? access : replayAnswer;
      return { ok: true, status: 200, json: async () => json };
    }) as unknown as typeof fetch;
    const client = new PlatformWorkGraphClient({
      platformApiUrl: 'http://platform-api:3001',
      serviceAuthSecret: 'test-only-service-auth-secret-32-bytes-long',
      fetch: fetchImpl,
      pollIntervalMs: 60_000,
    });
    return { client, bodies, move: (next: Partial<typeof access>) => { access = { ...access, ...next }; } };
  }

  it('asks the platform to advance from the held revision and delivers the batch as a delta', async () => {
    const batch = { previousWatermark: 10, watermark: 11, policyRevision: 'rev-2', policyAdvancedFrom: 'rev-1', operations: [], committedAt: new Date().toISOString() };
    const f = feed({ complete: true, policyRevision: 'rev-2', batches: [batch] });
    const events: WorkGraphLiveEvent[] = [];
    const live = await f.client.openLive(scope, 10, (event) => events.push(event));
    f.move({ policyRevision: 'rev-2', watermark: 11 });
    live.refresh!();
    await flush();
    expect(f.bodies.at(-1)).toMatchObject({ afterWatermark: 10, throughWatermark: 11, fromPolicyRevision: 'rev-1' });
    expect(events).toEqual([{ kind: 'delta', batch }]);

    // The next change is asked for from the revision it just accepted.
    f.move({ policyRevision: 'rev-2', watermark: 12 });
    live.refresh!();
    await flush();
    expect(f.bodies.at(-1)).toMatchObject({ afterWatermark: 11, fromPolicyRevision: 'rev-2' });
    live.close();
  });

  it('opens behind a stale label (NFR #67): the feed starts at the revision read with its barrier', async () => {
    const f = feed({ complete: true, policyRevision: 'rev-2', batches: [] });
    f.move({ policyRevision: 'rev-2', watermark: 11 });
    const live = await f.client.openLive(scope, 10, () => undefined);
    expect(live.barrierWatermark).toBe(11);
    f.move({ policyRevision: 'rev-2', watermark: 12 });
    live.refresh!();
    await flush();
    // Its own replays start at the barrier, so they name the barrier's revision.
    expect(f.bodies.at(-1)).toMatchObject({ afterWatermark: 11, fromPolicyRevision: 'rev-2' });
    live.close();
  });

  it('a revision that moved without new data still asks (an ACL change) and invalidates on policyChanged', async () => {
    const f = feed({ complete: false, batches: [], policyChanged: true });
    const events: WorkGraphLiveEvent[] = [];
    const live = await f.client.openLive(scope, 10, (event) => events.push(event));
    f.move({ policyRevision: 'rev-3' });
    live.refresh!();
    await flush();
    expect(f.bodies).toHaveLength(1);
    expect(events).toEqual([{ kind: 'invalidate', reason: 'policy-changed' }]);
    live.close();
  });
});

describe('subscription service: accepted revision vs the browser label', () => {
  const secret = 'test-only-work-graph-cursor-secret-32-bytes-long';
  const nowMs = Date.parse('2026-09-23T12:00:00.000Z');
  const viewer = { viewerId: 'viewer-1', organizationId: 'org-1', conversationIds: [] };
  const baseScope: WorkGraphQueryScope = {
    organizationId: 'org-1', viewerId: 'viewer-1', personId: 'person-1',
    day: '2026-09-23', timezone: 'America/New_York', policyRevision: 'rev-1',
  };
  const batch = (previousWatermark: number, watermark: number, extra: Partial<StoredWorkGraphDeltaBatch> = {}): StoredWorkGraphDeltaBatch => ({
    previousWatermark, watermark, policyRevision: 'rev-1', committedAt: new Date(nowMs).toISOString(),
    operations: [{ kind: 'upsert-node', node: { id: `n-${watermark}`, kind: 'change', title: 'Document change', status: 'completed', disclosure: 'details', updatedAt: new Date(nowMs).toISOString(), capabilities: [] } as never }],
    ...extra,
  });

  function harness() {
    const frames: WorkGraphOutboundFrame[] = [];
    let emit: (event: WorkGraphLiveEvent) => void = () => undefined;
    let access: WorkGraphAccessDecision = { decision: 'allow', grantState: 'active', policyRevision: 'rev-1' };
    const refresh = jest.fn();
    const cursorCodec = new WorkGraphCursorCodec({ secret, now: () => nowMs });
    const service = new WorkGraphSubscriptionService({
      cursorCodec, now: () => nowMs, enabled: true, resolveViewer: () => viewer,
      authorization: { authorize: async () => access },
      source: {
        openLive: async (_scope, _after, onEvent) => { emit = onEvent; return { barrierWatermark: 5, close() {}, refresh }; },
        replay: async () => ({ batches: [], complete: true }),
      },
      transport: { send: async (_c, frame) => { frames.push(frame); } },
    });
    const frame = {
      personId: baseScope.personId, day: baseScope.day, timezone: baseScope.timezone,
      cursor: cursorCodec.issue({ scope: baseScope, watermark: 5, subscriptionGeneration: 'g' }),
      subscriptionGeneration: 'client-generation',
    };
    const payloads = () => frames.filter((f): f is Extract<WorkGraphOutboundFrame, { type: 'work-graph' }> => f.type === 'work-graph').map((f) => f.payload as any);
    return { service, frame, payloads, refresh, emit: (e: WorkGraphLiveEvent) => emit(e), setAccess: (p: string) => { access = { ...access, policyRevision: p }; } };
  }

  it('delivers a proven advance under the unchanged browser label, then the next batch under the new revision', async () => {
    const h = harness();
    await h.service.handleAction('c', 'subscribe', h.frame);
    h.setAccess('rev-2');
    h.emit({ kind: 'delta', batch: batch(5, 6, { policyRevision: 'rev-2', policyAdvancedFrom: 'rev-1' }) });
    await new Promise((r) => setImmediate(r));
    h.emit({ kind: 'delta', batch: batch(6, 7, { policyRevision: 'rev-2' }) });
    await new Promise((r) => setImmediate(r));
    expect(h.payloads().map((p) => [p.kind, p.batch?.watermark, p.batch?.policyRevision])).toEqual([
      ['delta', 6, 'rev-1'],
      ['delta', 7, 'rev-1'],
    ]);
  });

  it('closes on a new revision the platform did not prove from the held one', async () => {
    const h = harness();
    await h.service.handleAction('c', 'subscribe', h.frame);
    h.setAccess('rev-2');
    h.emit({ kind: 'delta', batch: batch(5, 6, { policyRevision: 'rev-2', policyAdvancedFrom: 'rev-0' }) });
    await new Promise((r) => setImmediate(r));
    expect(h.payloads()).toEqual([expect.objectContaining({ kind: 'invalidate', reason: 'policy-changed' })]);
  });

  it('revalidation hands a moved revision to the feed instead of invalidating', async () => {
    const h = harness();
    await h.service.handleAction('c', 'subscribe', h.frame);
    h.setAccess('rev-2');
    await h.service.revalidateAll();
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.payloads()).toEqual([]);
  });
});
