// e2e/tests/activity/chronological-order.spec.ts
//
// Scenario: Activity history entries must be delivered in monotonic
// timestamp order. The history list is the contract every consumer
// (FE activity feed, /api/activity/:channel/history caller) relies on
// to render newest-first / oldest-first views without re-sorting.
//
// Implementation reference:
//   - ActivityService.handleGetHistory → historyStore.list(channelId,limit)
//   - RedisActivityHistoryStore (gateway) → ZRANGE on a Redis ZSET keyed
//     by enqueue timestamp (monotonically increasing)
//   - InMemoryActivityHistoryStore (lib fallback) → ring buffer in
//     insertion order
// Both backends MUST produce ascending-by-timestamp output.
//
// This spec emits a batch of events, then asks for history twice and
// verifies that each ask returns the events in ascending timestamp
// order. (Two asks because the history can be either
// FIFO-by-insertion or true-by-timestamp, and we want to confirm the
// reads are stable across consecutive calls — i.e. not racy with a
// non-deterministic backend.)
//
// Self-clean: socket closed in finally.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';

interface ActivityEventPayload {
  eventType: string;
  timestamp: string;
  detail?: Record<string, unknown>;
}

function isMonotonic(events: ActivityEventPayload[]): { ok: boolean; firstBadIndex: number } {
  for (let i = 1; i < events.length; i++) {
    const prev = Date.parse(events[i - 1].timestamp);
    const curr = Date.parse(events[i].timestamp);
    if (Number.isNaN(prev) || Number.isNaN(curr)) {
      return { ok: false, firstBadIndex: i };
    }
    if (curr < prev) return { ok: false, firstBadIndex: i };
  }
  return { ok: true, firstBadIndex: -1 };
}

test.describe('activity/chronological-order', () => {
  test.setTimeout(30_000);

  test('history list is monotonic by timestamp across consecutive reads', async () => {
    const stamp = Date.now();
    const prefix = `e2e.chrono.${stamp}`;
    const N = 12;

    const client = await WsClient.connectAs({ userName: 'hank' });

    try {
      // Emit N events with deliberate 5ms spacing so timestamps
      // (millisecond-resolution ISO strings) differ even on machines
      // with slow Node setImmediate scheduling.
      for (let i = 0; i < N; i++) {
        const eventType = `${prefix}.evt-${i.toString().padStart(3, '0')}`;
        client.send('activity', 'publish', {
          event: { eventType, detail: { i, stamp } },
        });
        await client.waitFor(
          (msg) =>
            msg.type === 'activity' &&
            msg.action === 'published' &&
            msg.eventType === eventType,
          5_000,
        );
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      // First read.
      client.send('activity', 'getHistory', { limit: 200 });
      const h1: GatewayMessage = await client.waitFor(
        (msg) => msg.type === 'activity' && msg.action === 'history',
        5_000,
      );
      const e1 = ((h1.events ?? []) as ActivityEventPayload[]).filter((e) =>
        e.eventType.startsWith(prefix),
      );
      expect(e1.length, `first read — expected ${N} matching events, got ${e1.length}`).toBe(N);
      const r1 = isMonotonic(e1);
      expect(
        r1.ok,
        `first read NOT monotonic — violation at index ${r1.firstBadIndex}: ` +
          `${JSON.stringify(e1.map((e) => ({ t: e.timestamp, et: e.eventType })))}`,
      ).toBe(true);

      // Second read (stability check — independent call, fresh
      // response frame).
      client.send('activity', 'getHistory', { limit: 200 });
      // Drain the first history frame from the buffer scan window by
      // waiting on a fresh frame whose `timestamp` differs from h1's
      // top-level timestamp (set by handleGetHistory at frame build).
      const h2: GatewayMessage = await client.waitFor(
        (msg) =>
          msg.type === 'activity' &&
          msg.action === 'history' &&
          (msg.timestamp ?? '') !== (h1.timestamp ?? '__none__'),
        5_000,
      );
      const e2 = ((h2.events ?? []) as ActivityEventPayload[]).filter((e) =>
        e.eventType.startsWith(prefix),
      );
      expect(e2.length, `second read — expected ${N} matching events`).toBe(N);
      const r2 = isMonotonic(e2);
      expect(r2.ok, `second read NOT monotonic — violation at index ${r2.firstBadIndex}`).toBe(true);

      // Cross-read stability: the SAME N events in the SAME order
      // across two consecutive reads (no reordering between calls).
      expect(
        e2.map((e) => e.eventType),
        'cross-read stability — second read returns events in the same order as the first',
      ).toEqual(e1.map((e) => e.eventType));
    } finally {
      await client.close();
    }
  });
});
