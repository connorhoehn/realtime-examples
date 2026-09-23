import type { WorkGraphQueryScope } from '@connorhoehn/realtime-modules/work-graph';

import { WorkGraphCursorCodec } from '../../src/work-graph/signedCursor';
import {
  type StoredWorkGraphDeltaBatch,
  type WorkGraphAccessDecision,
  type WorkGraphLiveEvent,
  type WorkGraphOutboundFrame,
  WorkGraphSubscriptionService,
} from '../../src/work-graph/subscriptionService';

const secret = 'test-only-work-graph-cursor-secret-32-bytes-long';
const nowMs = Date.parse('2026-09-19T16:00:00.000Z');
const viewer = { viewerId: 'viewer-1', organizationId: 'org-1', conversationIds: ['conversation-1'] };
const baseScope: WorkGraphQueryScope = {
  organizationId: viewer.organizationId,
  viewerId: viewer.viewerId,
  personId: 'person-1',
  day: '2026-09-19',
  timezone: 'America/New_York',
  policyRevision: 'policy-1',
};

function delta(previousWatermark: number, watermark: number): StoredWorkGraphDeltaBatch {
  return {
    previousWatermark,
    watermark,
    policyRevision: 'policy-1',
    committedAt: new Date(nowMs).toISOString(),
    operations: [{
      kind: 'upsert-node',
      node: {
        id: `node-${watermark}`,
        kind: 'task',
        title: `Task ${watermark}`,
        status: 'running',
        disclosure: 'summary',
        updatedAt: new Date(nowMs).toISOString(),
        capabilities: [],
      },
    }],
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeHarness(options: {
  cursorWatermark?: number;
  barrierWatermark?: number;
  replay?: StoredWorkGraphDeltaBatch[];
  replayComplete?: boolean;
  duringReplay?: (emit: (event: WorkGraphLiveEvent) => void) => void;
  authorizeError?: Error;
  now?: () => number;
  random?: () => number;
  safetyIntervalMs?: number;
  safetyJitterMs?: number;
} = {}) {
  let authorizeError = options.authorizeError;
  let authorizeCalls = 0;
  const frames: WorkGraphOutboundFrame[] = [];
  let emit: (event: WorkGraphLiveEvent) => void = () => undefined;
  let closeCount = 0;
  let access: WorkGraphAccessDecision = {
    decision: 'allow',
    grantState: 'active',
    policyRevision: 'policy-1',
    expiresAt: new Date(nowMs + 60 * 60 * 1_000).toISOString(),
  };
  const cursorCodec = new WorkGraphCursorCodec({ secret, now: () => nowMs });
  const cursor = cursorCodec.issue({
    scope: baseScope,
    watermark: options.cursorWatermark ?? 0,
    subscriptionGeneration: 'snapshot-generation',
  });
  const service = new WorkGraphSubscriptionService({
    cursorCodec,
    now: options.now ?? (() => nowMs),
    ...(options.random ? { random: options.random } : {}),
    ...(options.safetyIntervalMs !== undefined ? { safetyIntervalMs: options.safetyIntervalMs } : {}),
    ...(options.safetyJitterMs !== undefined ? { safetyJitterMs: options.safetyJitterMs } : {}),
    enabled: true,
    resolveViewer: () => viewer,
    authorization: {
      authorize: async () => {
        authorizeCalls += 1;
        if (authorizeError) throw authorizeError;
        return access;
      },
    },
    source: {
      openLive: async (_scope, _after, onEvent) => {
        emit = onEvent;
        return {
          barrierWatermark: options.barrierWatermark ?? options.cursorWatermark ?? 0,
          close: () => { closeCount += 1; },
        };
      },
      replay: async () => {
        options.duringReplay?.(emit);
        return { batches: options.replay ?? [], complete: options.replayComplete ?? true };
      },
    },
    transport: { send: async (_clientId, frame) => { frames.push(frame); } },
  });
  const frame = {
    personId: baseScope.personId,
    day: baseScope.day,
    timezone: baseScope.timezone,
    cursor,
    subscriptionGeneration: 'client-generation',
  };
  return {
    service,
    frame,
    frames,
    emit: (event: WorkGraphLiveEvent) => emit(event),
    setAccess: (next: WorkGraphAccessDecision) => { access = next; },
    failAuthorize: (error: Error | undefined) => { authorizeError = error; },
    authorizeCalls: () => authorizeCalls,
    getCloseCount: () => closeCount,
  };
}

function streamPayloads(frames: WorkGraphOutboundFrame[]) {
  return frames.filter((frame): frame is Extract<WorkGraphOutboundFrame, { type: 'work-graph' }> => frame.type === 'work-graph')
    .map((frame) => frame.payload);
}

describe('WorkGraphSubscriptionService', () => {
  it('accepts the gateway-native service/action data and emits the canonical stream envelope', async () => {
    const harness = makeHarness({
      cursorWatermark: 0,
      barrierWatermark: 1,
      replay: [delta(0, 1)],
    });
    await harness.service.handleAction('client-1', 'subscribe', harness.frame);
    expect(harness.frames[0]).toMatchObject({
      type: 'work-graph',
      action: 'stream',
      payload: { kind: 'delta', batch: { subscriptionGeneration: 'client-generation', watermark: 1 } },
    });
    await harness.service.handleAction('client-1', 'unsubscribe', {
      subscriptionGeneration: 'client-generation',
    });
    expect(harness.service.getStats().activeSubscriptions).toBe(0);
  });

  it('closes the snapshot-subscribe race with a live barrier and ordered replay', async () => {
    const harness = makeHarness({
      cursorWatermark: 5,
      barrierWatermark: 6,
      replay: [delta(5, 6)],
      duringReplay: (emit) => emit({ kind: 'delta', batch: delta(6, 7) }),
    });

    await harness.service.subscribe('client-1', harness.frame);
    const payloads = streamPayloads(harness.frames);
    expect(payloads.map((payload) => payload.kind === 'delta' ? payload.batch.watermark : payload.kind)).toEqual([6, 7]);
    expect(payloads.every((payload) => payload.kind !== 'delta'
      || payload.batch.subscriptionGeneration === 'client-generation')).toBe(true);
  });

  it('forces a reset on a replay gap instead of delivering later data', async () => {
    const harness = makeHarness({ cursorWatermark: 0, barrierWatermark: 2, replay: [delta(1, 2)] });
    await harness.service.subscribe('client-1', harness.frame);
    expect(streamPayloads(harness.frames)).toEqual([{
      kind: 'reset-required',
      subscriptionGeneration: 'client-generation',
      reason: 'gap',
    }]);
    expect(harness.getCloseCount()).toBe(1);
  });

  it('refuses replay beyond the 1,000-batch bound', async () => {
    const replay = Array.from({ length: 1_001 }, (_, index) => delta(index, index + 1));
    const harness = makeHarness({ cursorWatermark: 0, barrierWatermark: 1_001, replay });
    await harness.service.subscribe('client-1', harness.frame);
    expect(streamPayloads(harness.frames)).toEqual([{
      kind: 'reset-required',
      subscriptionGeneration: 'client-generation',
      reason: 'replay-unavailable',
    }]);
  });

  it('turns a live feed reset into reset-required, not an access invalidation', async () => {
    // A change the platform will not delta-encode (every change on a non-UTC
    // day) must read to the browser as "refetch", never as "your access moved".
    const harness = makeHarness();
    await harness.service.subscribe('client-1', harness.frame);
    harness.emit({ kind: 'reset', reason: 'replay-unavailable' });
    await tick();
    expect(streamPayloads(harness.frames)).toEqual([{
      kind: 'reset-required',
      subscriptionGeneration: 'client-generation',
      reason: 'replay-unavailable',
    }]);
    expect(harness.getCloseCount()).toBe(1);
    expect(harness.service.getStats().activeSubscriptions).toBe(0);
  });

  it('rejects tampered cursors without opening a live source', async () => {
    const harness = makeHarness();
    harness.frame.cursor = `${harness.frame.cursor.slice(0, -1)}x`;
    await harness.service.subscribe('client-1', harness.frame);
    expect(harness.frames).toEqual([expect.objectContaining({
      type: 'error',
      service: 'work-graph',
      code: 'WORK_GRAPH_INVALID_CURSOR',
    })]);
    expect(harness.service.getStats().activeSubscriptions).toBe(0);
  });

  it('invalidates on grant revocation and rejects delayed old-generation packets', async () => {
    const harness = makeHarness();
    await harness.service.subscribe('client-1', harness.frame);
    harness.emit({ kind: 'delta', batch: delta(0, 1) });
    await tick();
    harness.setAccess({ decision: 'deny', grantState: 'stopped', policyRevision: 'policy-2' });
    harness.emit({ kind: 'delta', batch: delta(1, 2) });
    await tick();
    // A queued callback from the old feed after close must not restore data.
    harness.emit({ kind: 'delta', batch: delta(2, 3) });
    await tick();

    const payloads = streamPayloads(harness.frames);
    expect(payloads.filter((payload) => payload.kind === 'delta')).toHaveLength(1);
    expect(payloads.at(-1)).toEqual({
      kind: 'invalidate',
      subscriptionGeneration: 'client-generation',
      reason: 'sharing-stopped',
    });
    expect(harness.getCloseCount()).toBe(1);
  });

  it('actively invalidates subscriptions when the feature kill switch turns off', async () => {
    const harness = makeHarness();
    await harness.service.subscribe('client-1', harness.frame);
    await harness.service.setEnabled(false);
    harness.emit({ kind: 'delta', batch: delta(0, 1) });
    await tick();
    expect(streamPayloads(harness.frames)).toEqual([{
      kind: 'invalidate',
      subscriptionGeneration: 'client-generation',
      reason: 'policy-changed',
    }]);
    expect(harness.service.getStats()).toEqual({ activeSubscriptions: 0, awaitingAccess: 0, enabled: false });
  });

  it('fences a live generation when a source ACL invalidation is committed', async () => {
    const harness = makeHarness();
    await harness.service.subscribe('client-1', harness.frame);
    await harness.service.invalidateMatching(
      { organizationId: 'org-1', viewerId: 'viewer-1', personId: 'person-1' },
      'source-authorization-unavailable',
    );
    harness.emit({ kind: 'delta', batch: delta(0, 1) });
    await tick();
    expect(streamPayloads(harness.frames)).toEqual([{
      kind: 'invalidate',
      subscriptionGeneration: 'client-generation',
      reason: 'source-authorization-unavailable',
    }]);
  });

  it.each([
    [{ decision: 'deny', grantState: 'paused', policyRevision: 'policy-1' }, 'sharing-paused'],
    [{ decision: 'deny', grantState: 'expired', policyRevision: 'policy-1' }, 'sharing-expired'],
  ] as const)('fails closed before replay for %j', async (decision, reason) => {
    const harness = makeHarness();
    harness.setAccess(decision);
    await harness.service.subscribe('client-1', harness.frame);
    expect(streamPayloads(harness.frames)).toEqual([{
      kind: 'invalidate', subscriptionGeneration: 'client-generation', reason,
    }]);
  });

  describe('a platform outage is not a revocation', () => {
    const outage = { kind: 'reset-required', subscriptionGeneration: 'client-generation', reason: 'source-unavailable' };

    it('at subscribe: an undecided or failed authorization asks the reader to retry', async () => {
      const undecided = makeHarness();
      undecided.setAccess({ decision: 'unavailable', grantState: 'active', policyRevision: 'policy-1' });
      await undecided.service.subscribe('client-1', undecided.frame);
      expect(streamPayloads(undecided.frames)).toEqual([outage]);

      const failed = makeHarness({ authorizeError: new Error('connect ECONNREFUSED') });
      await failed.service.subscribe('client-1', failed.frame);
      expect(streamPayloads(failed.frames)).toEqual([outage]);
    });

    it('before a delivery and on revalidation: reset, never invalidate', async () => {
      const harness = makeHarness();
      await harness.service.subscribe('client-1', harness.frame);
      harness.setAccess({ decision: 'unavailable', grantState: 'missing', policyRevision: 'unavailable' });
      harness.emit({ kind: 'delta', batch: delta(0, 1) });
      await tick();
      expect(streamPayloads(harness.frames)).toEqual([outage]);

      const again = makeHarness();
      await again.service.subscribe('client-1', again.frame);
      again.failAuthorize(new Error('platform 503'));
      await again.service.revalidateAll();
      expect(streamPayloads(again.frames)).toEqual([outage]);
    });

    it('revalidation asks once per (viewer, query) and never stacks ticks (NFR #94)', async () => {
      const harness = makeHarness();
      await harness.service.subscribe('client-1', harness.frame);
      await harness.service.subscribe('client-2', harness.frame);
      await harness.service.subscribe('client-3', harness.frame);
      const before = harness.authorizeCalls();
      await harness.service.revalidateAll();
      expect(harness.authorizeCalls() - before).toBe(1);

      const first = harness.service.revalidateAll();
      const overlapping = harness.service.revalidateAll();
      await Promise.all([first, overlapping]);
      expect(harness.authorizeCalls() - before).toBe(2);
    });

    it('the tick asks nothing while a stream is inside its safety window, and once past it (NFR #21)', async () => {
      let clock = nowMs;
      const harness = makeHarness({ now: () => clock, random: () => 0.5, safetyIntervalMs: 60_000, safetyJitterMs: 10_000 });
      await harness.service.subscribe('client-1', harness.frame);
      const before = harness.authorizeCalls();
      for (let i = 0; i < 64; i += 1) {
        clock += 1_000;
        await harness.service.revalidateDue();
      }
      expect(harness.authorizeCalls() - before).toBe(0);
      clock += 1_000; // 65 s = 60 s + 0.5 * 10 s jitter
      await harness.service.revalidateDue();
      expect(harness.authorizeCalls() - before).toBe(1);
      clock += 30_000;
      await harness.service.revalidateDue();
      expect(harness.authorizeCalls() - before).toBe(1);
    });

    it('an access signal re-checks only the streams it names, at once (NFR #21)', async () => {
      const harness = makeHarness();
      await harness.service.subscribe('client-1', harness.frame);
      const before = harness.authorizeCalls();
      expect(await harness.service.revalidateMatching({ organizationId: 'org-1', personId: 'someone-else' })).toBe(0);
      expect(await harness.service.revalidateMatching({ organizationId: 'org-2', personId: baseScope.personId })).toBe(0);
      expect(await harness.service.revalidateMatching({ organizationId: 'org-1', viewerId: 'not-this-viewer' })).toBe(0);
      expect(harness.authorizeCalls() - before).toBe(0);

      harness.setAccess({ decision: 'deny', grantState: 'paused', policyRevision: 'policy-1' });
      expect(await harness.service.revalidateMatching({ organizationId: 'org-1', personId: baseScope.personId })).toBe(1);
      expect(harness.authorizeCalls() - before).toBe(1);
      expect(streamPayloads(harness.frames)).toEqual([
        { kind: 'invalidate', subscriptionGeneration: 'client-generation', reason: 'sharing-paused' },
      ]);
      expect(harness.getCloseCount()).toBe(1);
    });

    it('a signal during a running pass is not lost: the next tick re-checks the stream (NFR #21)', async () => {
      let clock = nowMs;
      const harness = makeHarness({ now: () => clock, random: () => 0, safetyIntervalMs: 60_000 });
      await harness.service.subscribe('client-1', harness.frame);
      clock += 60_000;
      const before = harness.authorizeCalls();
      const running = harness.service.revalidateDue(); // due by the safety pass; holds the lock
      const signalled = harness.service.revalidateMatching({ organizationId: 'org-1', personId: baseScope.personId });
      await Promise.all([running, signalled]);
      expect(await signalled).toBe(1);
      expect(harness.authorizeCalls() - before).toBe(1);
      harness.setAccess({ decision: 'deny', grantState: 'stopped', policyRevision: 'policy-1' });
      await harness.service.revalidateDue();
      expect(harness.authorizeCalls() - before).toBe(2);
      expect(streamPayloads(harness.frames).at(-1)).toEqual(
        { kind: 'invalidate', subscriptionGeneration: 'client-generation', reason: 'sharing-stopped' },
      );
      await harness.service.revalidateDue();
      expect(harness.authorizeCalls() - before).toBe(2);
    });

    it('a grant expiry is re-checked from expiresAt, without a signal (NFR #21)', async () => {
      let clock = nowMs;
      const harness = makeHarness({ now: () => clock, random: () => 0, safetyIntervalMs: 3_600_000 });
      await harness.service.subscribe('client-1', harness.frame); // expiresAt = now + 1 h
      const before = harness.authorizeCalls();
      clock += 3_599_000;
      await harness.service.revalidateDue();
      expect(harness.authorizeCalls() - before).toBe(0);
      clock += 1_000;
      await harness.service.revalidateDue();
      expect(harness.authorizeCalls() - before).toBe(1);
      expect(streamPayloads(harness.frames)).toEqual([
        { kind: 'invalidate', subscriptionGeneration: 'client-generation', reason: 'sharing-expired' },
      ]);
    });

    it('an extended grant moves the expiry re-check (NFR #21)', async () => {
      let clock = nowMs;
      const harness = makeHarness({ now: () => clock, random: () => 0, safetyIntervalMs: 10 * 3_600_000 });
      await harness.service.subscribe('client-1', harness.frame);
      harness.setAccess({ decision: 'allow', grantState: 'active', policyRevision: 'policy-1', expiresAt: new Date(nowMs + 3 * 3_600_000).toISOString() });
      await harness.service.revalidateMatching({ organizationId: 'org-1', personId: baseScope.personId });
      const before = harness.authorizeCalls();
      clock += 3_600_000 + 1_000;
      await harness.service.revalidateDue(); // the old expiry has passed; the new one and the safety window have not
      expect(harness.authorizeCalls() - before).toBe(0);
      expect(streamPayloads(harness.frames)).toEqual([]);
    });

    it('a platform call that timed out during subscribe is a transient reset (NFR #95)', async () => {
      const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
      const harness = makeHarness({ duringReplay: () => { throw timeout; } });
      await harness.service.subscribe('client-1', harness.frame);
      await tick();
      expect(streamPayloads(harness.frames)).toEqual([outage]);
    });

    it('a denial the platform made is still an invalidation', async () => {
      const harness = makeHarness();
      await harness.service.subscribe('client-1', harness.frame);
      harness.setAccess({ decision: 'deny', grantState: 'stopped', policyRevision: 'policy-1' });
      harness.emit({ kind: 'delta', batch: delta(0, 1) });
      await tick();
      expect(streamPayloads(harness.frames)).toEqual([{
        kind: 'invalidate', subscriptionGeneration: 'client-generation', reason: 'sharing-stopped',
      }]);
    });

    it('a batch that carries the decision it was produced under is not re-authorized (NFR #75)', async () => {
      const harness = makeHarness();
      await harness.service.subscribe('client-1', harness.frame);
      const before = harness.authorizeCalls();
      harness.emit({
        kind: 'delta',
        batch: delta(0, 1),
        access: { decision: 'allow', grantState: 'active', policyRevision: 'policy-1' },
      });
      await tick();
      expect(harness.authorizeCalls()).toBe(before);
      expect(streamPayloads(harness.frames)).toEqual([expect.objectContaining({ kind: 'delta' })]);

      harness.emit({
        kind: 'delta',
        batch: delta(1, 2),
        access: { decision: 'deny', grantState: 'paused', policyRevision: 'policy-1' },
      });
      await tick();
      expect(streamPayloads(harness.frames).at(-1)).toEqual({
        kind: 'invalidate', subscriptionGeneration: 'client-generation', reason: 'sharing-paused',
      });
    });
  });
});
