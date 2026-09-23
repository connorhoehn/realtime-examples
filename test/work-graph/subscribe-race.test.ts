import type { WorkGraphQueryScope } from '@connorhoehn/realtime-modules/work-graph';

import { WorkGraphCursorCodec } from '../../src/work-graph/signedCursor';
import {
  WorkGraphSubscriptionService,
  type StoredWorkGraphDeltaBatch,
  type WorkGraphOutboundFrame,
  type WorkGraphReplaySource,
} from '../../src/work-graph/subscriptionService';

/**
 * NFR #67: the snapshot and the subscribe after it are authorized separately.
 * A node created in between moves the revision; the subscribe used to fail the
 * cursor's scope check and the browser got WORK_GRAPH_INVALID_CURSOR.
 */
const secret = 'test-only-work-graph-cursor-secret-32-bytes-long';
const nowMs = Date.parse('2026-09-19T16:00:00.000Z');
const viewer = { viewerId: 'viewer-1', organizationId: 'org-1', conversationIds: [] as string[] };
const snapshotScope: WorkGraphQueryScope = {
  organizationId: 'org-1', viewerId: 'viewer-1', personId: 'person-1',
  day: '2026-09-19', timezone: 'America/New_York', policyRevision: 'rev-1',
};

function batch(previousWatermark: number, watermark: number, extra: Partial<StoredWorkGraphDeltaBatch> = {}): StoredWorkGraphDeltaBatch {
  return {
    previousWatermark, watermark, policyRevision: 'rev-2', committedAt: new Date(nowMs).toISOString(),
    operations: [{ kind: 'upsert-node', node: { id: `node-${watermark}`, kind: 'change', title: 'Edit', status: 'completed', disclosure: 'summary', updatedAt: new Date(nowMs).toISOString(), capabilities: [] } }],
    ...extra,
  };
}

function race(answer: { batches: StoredWorkGraphDeltaBatch[]; complete: boolean; policyChanged?: boolean }, barrier = 11) {
  const frames: WorkGraphOutboundFrame[] = [];
  const requests: Array<Parameters<WorkGraphReplaySource['replay']>[1]> = [];
  const codec = new WorkGraphCursorCodec({ secret, now: () => nowMs });
  // The snapshot was issued at rev-1 / watermark 10; the platform is now at rev-2 / 11.
  const cursor = codec.issue({ scope: snapshotScope, watermark: 10, subscriptionGeneration: 'snap' });
  const service = new WorkGraphSubscriptionService({
    cursorCodec: codec,
    now: () => nowMs,
    enabled: true,
    resolveViewer: () => viewer,
    authorization: {
      authorize: async () => ({ decision: 'allow', grantState: 'active', policyRevision: 'rev-2', expiresAt: new Date(nowMs + 3_600_000).toISOString() }),
    },
    source: {
      openLive: async () => ({ barrierWatermark: barrier, close: () => undefined }),
      replay: async (_scope, request) => { requests.push(request); return answer; },
    },
    transport: { send: async (_client, frame) => { frames.push(frame); } },
  });
  const frame = { personId: 'person-1', day: '2026-09-19', timezone: 'America/New_York', cursor, subscriptionGeneration: 'gen-1' };
  return { service, frame, frames, requests, codec };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const payloads = (frames: WorkGraphOutboundFrame[]) => frames.map((f) => (f as { payload?: unknown }).payload);

describe('subscribe with a cursor behind the current revision (NFR #67)', () => {
  it('replays from the cursor, advancing its revision, instead of refusing the cursor', async () => {
    const h = race({ batches: [batch(10, 11, { policyAdvancedFrom: 'rev-1' })], complete: true });
    await h.service.handleAction('client-1', 'subscribe', h.frame);
    await tick();
    expect(h.frames.some((f) => f.type === 'error')).toBe(false);
    expect(h.requests[0]).toMatchObject({ afterWatermark: 10, fromPolicyRevision: 'rev-1' });
    const [delta] = payloads(h.frames) as Array<{ kind: string; batch: { watermark: number; policyRevision: string; cursor: string } }>;
    expect(delta).toMatchObject({ kind: 'delta', batch: { watermark: 11, policyRevision: 'rev-1' } });
    // The reissued cursor keeps the label the browser holds.
    expect(h.codec.verify(delta!.batch.cursor).policyRevision).toBe('rev-1');
  });

  it('delivers an advancing replay that runs past the live barrier', async () => {
    const h = race({ batches: [batch(10, 11, { policyAdvancedFrom: 'rev-1' }), batch(11, 12, { policyAdvancedFrom: 'rev-1' })], complete: true }, 11);
    await h.service.handleAction('client-1', 'subscribe', h.frame);
    await tick();
    expect(payloads(h.frames).map((p) => (p as { batch: { watermark: number } }).batch.watermark)).toEqual([11, 12]);
  });

  it('a revision the platform cannot explain by additions invalidates (browser refetches), never an error', async () => {
    const h = race({ batches: [], complete: false, policyChanged: true });
    await h.service.handleAction('client-1', 'subscribe', h.frame);
    await tick();
    expect(h.frames.some((f) => f.type === 'error')).toBe(false);
    expect(payloads(h.frames)).toEqual([expect.objectContaining({ kind: 'invalidate', reason: 'policy-changed' })]);
  });

  it('an unprovable replay asks for a keep-visible resync, not an error', async () => {
    const h = race({ batches: [], complete: false });
    await h.service.handleAction('client-1', 'subscribe', h.frame);
    await tick();
    expect(h.frames.some((f) => f.type === 'error')).toBe(false);
    expect(payloads(h.frames)).toEqual([expect.objectContaining({ kind: 'reset-required', reason: 'replay-unavailable' })]);
  });

  it('still refuses a cursor for another person or viewer', async () => {
    const h = race({ batches: [], complete: true });
    const other = h.codec.issue({ scope: { ...snapshotScope, personId: 'person-2' }, watermark: 10, subscriptionGeneration: 'snap' });
    await h.service.handleAction('client-1', 'subscribe', { ...h.frame, cursor: other });
    await tick();
    expect(h.frames).toEqual([expect.objectContaining({ type: 'error' })]);
    expect(h.requests).toHaveLength(0);
  });
});
