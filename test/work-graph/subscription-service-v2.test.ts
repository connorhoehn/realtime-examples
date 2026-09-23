import type { WorkGraphQueryScope, WorkGraphQueryV2 } from '@connorhoehn/realtime-modules/work-graph';

import { WorkGraphCursorCodec } from '../../src/work-graph/signedCursor';
import {
  WorkGraphSchemaUnsupportedError,
  WorkGraphSubscriptionService,
  type StoredWorkGraphDeltaBatch,
  type WorkGraphAccessDecision,
  type WorkGraphOutboundFrame,
  type WorkGraphViewV2,
} from '../../src/work-graph/subscriptionService';

const secret = 'test-only-work-graph-cursor-secret-32-bytes-long';
const nowMs = Date.parse('2026-09-19T16:00:00.000Z');
const viewer = { viewerId: 'viewer-1', organizationId: 'org-1', conversationIds: [] as string[] };
const baseScope: WorkGraphQueryScope = {
  organizationId: viewer.organizationId,
  viewerId: viewer.viewerId,
  personId: 'person-1',
  day: '2026-09-19',
  timezone: 'America/New_York',
  policyRevision: 'policy-1',
};

// 16:00Z is 12:00 in New York, comfortably inside the person's local day.
const windowStart = '2026-09-19T15:30:00.000Z';
const windowEnd = '2026-09-19T16:00:00.000Z';

const expectedQuery: WorkGraphQueryV2 = {
  schemaVersion: 2,
  personId: baseScope.personId,
  day: baseScope.day,
  timezone: baseScope.timezone,
  windowStart,
  windowEnd,
  mode: 'live',
};

function view(overrides: Partial<WorkGraphViewV2> = {}): WorkGraphViewV2 {
  return {
    query: expectedQuery,
    temporal: {
      mode: 'live',
      observedAt: '2026-09-19T16:00:00.000Z',
      coverage: { from: windowStart, through: windowEnd, complete: true },
    },
    efforts: [{
      id: 'effort-1',
      anchorNodeId: 'node-1',
      title: 'Sprint review',
      subtitle: 'v3 generating',
      nodeIds: ['node-1'],
      edgeIds: [],
      contextNodeIds: [],
    }],
    details: [{ nodeId: 'node-1', summary: 'Presentation agent' }],
    operations: [],
    eventBuckets: [{ at: '2026-09-19T15:45:00.000Z', count: 2 }],
    ...overrides,
  };
}

function delta(previousWatermark: number, watermark: number, activity?: WorkGraphViewV2): StoredWorkGraphDeltaBatch {
  return {
    previousWatermark,
    watermark,
    policyRevision: 'policy-1',
    committedAt: new Date(nowMs).toISOString(),
    operations: [{
      kind: 'upsert-node',
      node: {
        id: `node-${watermark}`,
        kind: 'agent',
        title: `Agent ${watermark}`,
        status: 'running',
        disclosure: 'summary',
        updatedAt: new Date(nowMs).toISOString(),
        capabilities: [],
      },
    }],
    ...(activity ? { view: activity } : {}),
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeHarness(options: {
  replay?: StoredWorkGraphDeltaBatch[];
  openLiveError?: Error;
  now?: () => number;
} = {}) {
  const frames: WorkGraphOutboundFrame[] = [];
  const seen: { view?: WorkGraphQueryV2; replayView?: WorkGraphQueryV2 } = {};
  const now = options.now ?? (() => nowMs);
  const access: WorkGraphAccessDecision = {
    decision: 'allow',
    grantState: 'active',
    policyRevision: 'policy-1',
    expiresAt: new Date(nowMs + 60 * 60 * 1_000).toISOString(),
  };
  const cursorCodec = new WorkGraphCursorCodec({ secret, now });
  const cursor = cursorCodec.issue({
    scope: baseScope,
    watermark: 0,
    subscriptionGeneration: 'snapshot-generation',
  });
  const service = new WorkGraphSubscriptionService({
    cursorCodec,
    now,
    enabled: true,
    resolveViewer: () => viewer,
    authorization: { authorize: async () => access },
    source: {
      openLive: async (_scope, _after, _onEvent, requested) => {
        if (options.openLiveError) throw options.openLiveError;
        seen.view = requested;
        return { barrierWatermark: (options.replay ?? []).length, close: () => undefined };
      },
      replay: async (_scope, request) => {
        seen.replayView = request.view;
        return { batches: options.replay ?? [], complete: true };
      },
    },
    transport: { send: async (_clientId, frame) => { frames.push(frame); } },
  });
  return {
    service,
    frames,
    seen,
    v1Frame: {
      personId: baseScope.personId,
      day: baseScope.day,
      timezone: baseScope.timezone,
      cursor,
      subscriptionGeneration: 'client-generation',
    },
    v2Frame: {
      personId: baseScope.personId,
      day: baseScope.day,
      timezone: baseScope.timezone,
      cursor,
      subscriptionGeneration: 'client-generation',
      schemaVersion: 2 as const,
      view: { windowStart, windowEnd, mode: 'live' as const },
    },
  };
}

function streamPayloads(frames: WorkGraphOutboundFrame[]) {
  return frames
    .filter((frame): frame is Extract<WorkGraphOutboundFrame, { type: 'work-graph' }> => frame.type === 'work-graph')
    .map((frame) => frame.payload);
}

describe('WorkGraphSubscriptionService schemaVersion 2', () => {
  it('leaves a v1 subscribe frame byte-for-byte unchanged and asks the source for no view', async () => {
    const harness = makeHarness({ replay: [delta(0, 1)] });
    await harness.service.handleAction('client-1', 'subscribe', harness.v1Frame);
    await tick();

    const payloads = streamPayloads(harness.frames);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ kind: 'delta' });
    const batch = (payloads[0] as { batch: Record<string, unknown> }).batch;
    expect(batch.schemaVersion).toBe(1);
    expect(batch).not.toHaveProperty('view');
    expect(harness.seen.view).toBeUndefined();
    expect(harness.seen.replayView).toBeUndefined();
  });

  it('forwards the validated v2 query to the platform and streams the activity view', async () => {
    const activity = view();
    const harness = makeHarness({ replay: [delta(0, 1, activity)] });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();

    expect(harness.seen.view).toEqual(expectedQuery);
    expect(harness.seen.replayView).toEqual(expectedQuery);
    const payloads = streamPayloads(harness.frames);
    expect(payloads).toHaveLength(1);
    const batch = (payloads[0] as { batch: Record<string, unknown> }).batch;
    expect(batch.schemaVersion).toBe(2);
    expect(batch.view).toEqual(activity);
  });

  it('rejects a v2 frame whose window escapes the person’s local day', async () => {
    const harness = makeHarness();
    await harness.service.handleAction('client-1', 'subscribe', {
      ...harness.v2Frame,
      view: { windowStart: '2026-09-17T00:00:00.000Z', windowEnd, mode: 'live' as const },
    });
    await tick();

    expect(harness.frames).toEqual([expect.objectContaining({
      type: 'error',
      code: 'WORK_GRAPH_INVALID_SUBSCRIPTION',
    })]);
  });

  it('rejects a v2 frame with an unknown schema version or a stray view on v1', async () => {
    const harness = makeHarness();
    await harness.service.handleAction('client-1', 'subscribe', { ...harness.v2Frame, schemaVersion: 3 });
    await harness.service.handleAction('client-2', 'subscribe', { ...harness.v1Frame, view: { windowStart, windowEnd, mode: 'live' } });
    await tick();

    expect(harness.frames.filter((frame) => frame.type === 'error')).toHaveLength(2);
  });

  it('tells the browser the truth when the platform is v1-only instead of downgrading', async () => {
    const harness = makeHarness({ openLiveError: new WorkGraphSchemaUnsupportedError(2) });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();

    expect(harness.frames).toEqual([expect.objectContaining({
      type: 'error',
      service: 'work-graph',
      code: 'WORK_GRAPH_SCHEMA_UNSUPPORTED',
    })]);
    expect(streamPayloads(harness.frames)).toHaveLength(0);
  });

  it('refuses a view that is not the one this subscription asked for', async () => {
    const wrongWindow = view({ query: { ...expectedQuery, mode: 'as-of' } });
    const harness = makeHarness({ replay: [delta(0, 1, wrongWindow)] });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();

    expect(streamPayloads(harness.frames)).toEqual([
      expect.objectContaining({ kind: 'reset-required', reason: 'replay-unavailable' }),
    ]);
  });

  it('never delivers a lease that has already expired', async () => {
    const activity = view({
      operations: [{
        edgeId: 'edge-stale',
        processNodeId: 'node-1',
        attemptId: 'attempt-1',
        observedAt: '2026-09-19T15:59:00.000Z',
        expiresAt: '2026-09-19T15:59:30.000Z',
      }],
    });
    const harness = makeHarness({ replay: [delta(0, 1, activity)] });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();

    const batch = (streamPayloads(harness.frames)[0] as { batch: { view: WorkGraphViewV2 } }).batch;
    expect(batch.view.operations).toEqual([]);
  });

  it('withdraws a lease from operations once the revalidation loop outlives it', async () => {
    let clock = nowMs;
    const activity = view({
      operations: [{
        edgeId: 'edge-live',
        processNodeId: 'node-1',
        attemptId: 'attempt-1',
        observedAt: '2026-09-19T15:59:50.000Z',
        expiresAt: '2026-09-19T16:00:20.000Z',
      }],
    });
    const harness = makeHarness({ replay: [delta(0, 1, activity)], now: () => clock });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();

    const delivered = (streamPayloads(harness.frames)[0] as { batch: { view: WorkGraphViewV2 } }).batch;
    expect(delivered.view.operations).toHaveLength(1);

    // Still inside the lease: nothing is withdrawn.
    clock = Date.parse('2026-09-19T16:00:10.000Z');
    await harness.service.revalidateAll();
    expect(streamPayloads(harness.frames)).toHaveLength(1);

    clock = Date.parse('2026-09-19T16:00:21.000Z');
    await harness.service.revalidateAll();
    const payloads = streamPayloads(harness.frames);
    expect(payloads[1]).toEqual({
      kind: 'operations-expired',
      subscriptionGeneration: 'client-generation',
      edgeIds: ['edge-live'],
      observedAt: '2026-09-19T16:00:21.000Z',
    });

    // Expiry is reported once, not on every subsequent tick.
    clock = Date.parse('2026-09-19T16:00:22.000Z');
    await harness.service.revalidateAll();
    expect(streamPayloads(harness.frames)).toHaveLength(2);
  });

  it('never sends an expiry message to a v1 subscription', async () => {
    let clock = nowMs;
    const harness = makeHarness({ replay: [delta(0, 1)], now: () => clock });
    await harness.service.handleAction('client-1', 'subscribe', harness.v1Frame);
    await tick();
    clock = nowMs + 120_000;
    await harness.service.revalidateAll();

    expect(streamPayloads(harness.frames).filter((payload) => payload.kind === 'operations-expired')).toHaveLength(0);
  });
});

describe('WorkGraphSubscriptionService view patches (NFR #66)', () => {
  const details = Array.from({ length: 40 }, (_, i) => ({ nodeId: `node-${i}`, summary: `Detail ${i} `.repeat(30) }));

  it('sends the first view whole, then keyed patches against the last sent view', async () => {
    const first = view({ details });
    const second = view({ details: details.map((d, i) => (i === 3 ? { ...d, summary: 'edited' } : d)) });
    const third = view({ details: second.details.filter((d) => d.nodeId !== 'node-5') });
    const harness = makeHarness({ replay: [delta(0, 1, first), delta(1, 2, second), delta(2, 3, third)] });
    await harness.service.handleAction('client-1', 'subscribe', { ...harness.v2Frame, viewPatch: 1 });
    await tick();

    const batches = streamPayloads(harness.frames).map((p) => (p as { batch: Record<string, unknown> }).batch);
    expect(batches).toHaveLength(3);
    expect(batches[0]!.view).toEqual(first);
    expect(batches[0]).not.toHaveProperty('viewPatch');
    expect(batches[1]).not.toHaveProperty('view');
    expect(batches[1]!.viewPatch).toMatchObject({
      baseWatermark: 1,
      details: { upsert: [{ nodeId: 'node-3', summary: 'edited' }], remove: [] },
    });
    expect(batches[1]!.viewPatch).not.toHaveProperty('efforts');
    expect(batches[2]!.viewPatch).toMatchObject({ baseWatermark: 2, details: { upsert: [], remove: ['node-5'] } });
    expect(JSON.stringify(batches[1]).length).toBeLessThan(JSON.stringify(batches[0]).length / 10);
  });

  it('keeps sending whole views to a reader that did not ask for patches', async () => {
    const harness = makeHarness({ replay: [delta(0, 1, view({ details })), delta(1, 2, view({ details }))] });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();
    const batches = streamPayloads(harness.frames).map((p) => (p as { batch: Record<string, unknown> }).batch);
    expect(batches.map((b) => Object.prototype.hasOwnProperty.call(b, 'view'))).toEqual([true, true]);
  });

  it('falls back to the whole view when the patch would be larger', async () => {
    const small = view();
    const replaced = view({
      efforts: [{ ...small.efforts[0]!, id: 'effort-2', title: 'Other' }],
      details: [{ nodeId: 'node-2', summary: 'Other' }],
    });
    const harness = makeHarness({ replay: [delta(0, 1, small), delta(1, 2, replaced)] });
    await harness.service.handleAction('client-1', 'subscribe', { ...harness.v2Frame, viewPatch: 1 });
    await tick();
    const batches = streamPayloads(harness.frames).map((p) => (p as { batch: Record<string, unknown> }).batch);
    expect(batches[1]).toHaveProperty('view');
    expect(batches[1]).not.toHaveProperty('viewPatch');
  });
});

describe('WorkGraphSubscriptionService view window (NFR #69)', () => {
  it('accepts the platform normalizing the window end inside the requested one', async () => {
    const normalized = view({ query: { ...expectedQuery, windowEnd: '2026-09-19T15:59:59.999Z' } });
    const harness = makeHarness({ replay: [delta(0, 1, normalized)] });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();
    expect(streamPayloads(harness.frames)[0]).toMatchObject({ kind: 'delta' });
  });

  it('still refuses a view for a wider window than the subscription asked for', async () => {
    const wider = view({ query: { ...expectedQuery, windowStart: '2026-09-19T15:00:00.000Z' } });
    const harness = makeHarness({ replay: [delta(0, 1, wider)] });
    await harness.service.handleAction('client-1', 'subscribe', harness.v2Frame);
    await tick();
    expect(streamPayloads(harness.frames)[0]).toMatchObject({ kind: 'reset-required' });
  });
});
