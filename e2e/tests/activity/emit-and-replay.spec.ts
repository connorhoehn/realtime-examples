// e2e/tests/activity/emit-and-replay.spec.ts
//
// Scenario: Hank publishes N=10 activity events via the WS
// `{ service:'activity', action:'publish' }` envelope. A fresh
// subscriber (Carol) then asks for history via
// `{ service:'activity', action:'getHistory', limit }` and gets all
// 10 events back, enriched with userId/displayName/timestamp.
//
// Wire format (verified against realtime-modules/dist/activity/ActivityService.js):
//   inbound publish:   { service:'activity', action:'publish',
//                        event: { eventType, detail } }
//   outbound published-ack (to publisher):
//                      { type:'activity', action:'published',
//                        eventType, timestamp }
//   outbound broadcast (to subscribers of activity:broadcast):
//                      { type:'activity:event',
//                        payload: { eventType, detail, timestamp,
//                                   userId, displayName } }
//   outbound history:  { type:'activity', action:'history', events, channelId }
//
// Note: every client is AUTO-subscribed to activity:broadcast on
// connect (ActivityService.onClientConnect). We rely on this — Carol
// connects AFTER Hank has published, so she gets nothing live but
// fetches the history.
//
// Self-clean: both sockets closed in finally.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';

interface ActivityEventPayload {
  eventType: string;
  detail?: Record<string, unknown>;
  timestamp: string;
  userId?: string | null;
  displayName?: string | null;
}

test.describe('activity/emit-and-replay', () => {
  test.setTimeout(30_000);

  test('10 activity events replay to a fresh subscriber via getHistory', async () => {
    const stamp = Date.now();
    const eventTypePrefix = `e2e.replay.${stamp}`;
    const N = 10;

    const publisher = await WsClient.connectAs({ userName: 'hank' });

    try {
      // Emit N events.
      const emitted: Array<{ eventType: string; n: number }> = [];
      for (let i = 0; i < N; i++) {
        const eventType = `${eventTypePrefix}.evt-${i.toString().padStart(2, '0')}`;
        emitted.push({ eventType, n: i });
        publisher.send('activity', 'publish', {
          event: { eventType, detail: { n: i, stamp } },
        });
        // Wait on the per-event `published` ack so we know the gateway
        // accepted + enriched + persisted the event before moving on.
        await publisher.waitFor(
          (msg) =>
            msg.type === 'activity' &&
            msg.action === 'published' &&
            msg.eventType === eventType,
          5_000,
        );
      }

      // Fresh subscriber asks for history. Limit a bit higher than N to
      // ensure the gateway returns everything we just emitted (the
      // history channel is shared activity:broadcast, so older entries
      // may be present from prior tests — we'll filter to our stamp).
      const reader = await WsClient.connectAs({ userName: 'carol' });
      try {
        reader.send('activity', 'getHistory', { limit: 200 });
        const historyFrame: GatewayMessage = await reader.waitFor(
          (msg) => msg.type === 'activity' && msg.action === 'history',
          10_000,
        );

        const events = (historyFrame.events ?? []) as ActivityEventPayload[];
        expect(events, 'history frame carries events array').toBeInstanceOf(Array);

        // Filter to our stamp so a populated broadcast channel from
        // other tests doesn't confuse the assertion.
        const ours = events.filter((e) => e.eventType.startsWith(eventTypePrefix));
        expect(
          ours.length,
          `delivery — expected ${N} replayed events with prefix ${eventTypePrefix}`,
        ).toBe(N);

        // Every event we emitted is present.
        const seenTypes = new Set(ours.map((e) => e.eventType));
        for (const { eventType } of emitted) {
          expect(seenTypes.has(eventType), `missing ${eventType} in history`).toBe(true);
        }

        // Enrichment landed: userId + displayName set, timestamp parseable.
        for (const evt of ours) {
          expect(typeof evt.timestamp).toBe('string');
          expect(Date.parse(evt.timestamp)).not.toBeNaN();
          // userId may be null when SKIP_AUTH bypass produces no
          // userContext, but displayName always has a fallback chain
          // ending in 'anonymous' so it should always be a non-empty
          // string.
          expect(typeof evt.displayName).toBe('string');
          expect((evt.displayName ?? '').length).toBeGreaterThan(0);
        }
      } finally {
        await reader.close();
      }
    } finally {
      await publisher.close();
    }
  });
});
