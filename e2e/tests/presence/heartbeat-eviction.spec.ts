// e2e/tests/presence/heartbeat-eviction.spec.ts
//
// Stale-client cleanup via heartbeat eviction.
//
// Scenario:
//   1. Hank connects via the WS client and subscribes to presence on
//      #general. He becomes visible in the channel roster (verified via
//      Carol's REST snapshot).
//   2. Hank's WS is force-terminated WITHOUT a graceful close + heartbeat
//      (simulates a network partition or process kill — the gateway
//      learns of the disconnect only after PRESENCE_TIMEOUT_MS).
//   3. After PRESENCE_TIMEOUT_MS (60s — see src/config/constants.ts), the
//      gateway evicts hank from the registry. Carol's REST snapshot no
//      longer includes him.
//
// This test is intentionally slow (~75s). Tagged with test.slow() so the
// reporter highlights it; bumps the Playwright per-test timeout to 90s.

import { test, expect } from '@playwright/test';
import { createRestClient, WsClient } from '../../clients';
import { TEST_USERS } from '../../fixtures';

const CHANNEL = 'general';
// Match PRESENCE_TIMEOUT_MS (src/config/constants.ts:87 == 60000) + a
// generous slack to account for cleanup-loop tick interval.
const PRESENCE_TIMEOUT_MS = 60_000;
const EVICTION_SLACK_MS = 15_000;
const TEST_TIMEOUT_MS = PRESENCE_TIMEOUT_MS + EVICTION_SLACK_MS + 15_000;

test.describe('presence/heartbeat-eviction', () => {
  test.slow();
  test.setTimeout(TEST_TIMEOUT_MS);

  const rest = createRestClient();
  const carolRest = rest.withUser('carol');

  test('ungraceful WS close evicts the user after PRESENCE_TIMEOUT_MS', async () => {
    // 1) Hank connects + subscribes to presence.
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    try {
      await hankWs.presence.subscribe(CHANNEL).catch(() => {
        /* surface via REST snapshot below — subscribe ack shape varies */
      });

      // Confirm hank is visible to a separate observer via the REST
      // snapshot. Poll briefly so the assertion isn't flaky on slow
      // local clusters.
      let initiallyVisible = false;
      const visibleDeadline = Date.now() + 5_000;
      while (Date.now() < visibleDeadline) {
        const snap = await carolRest.presence.channelSnapshot(CHANNEL);
        const ids = snap.presence.map((p) => p.userId).filter(Boolean);
        if (ids.includes(TEST_USERS.hank.userId)) {
          initiallyVisible = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(
        initiallyVisible,
        'hank was never visible to the snapshot endpoint before the eviction test',
      ).toBe(true);

      // 2) Force-terminate the WS WITHOUT a clean close frame. The
      //    `ws` package's underlying socket is hidden behind WsClient,
      //    but we can reach it through the internal `ws` field via a
      //    cast. Cleaner alternative would be a public `terminate()` on
      //    WsClient — TODO: add to wsClient if more tests need this.
      const internal = hankWs as unknown as {
        ws: { terminate?: () => void; close?: () => void };
      };
      if (internal.ws && typeof internal.ws.terminate === 'function') {
        internal.ws.terminate();
      } else if (internal.ws && typeof internal.ws.close === 'function') {
        internal.ws.close();
      }

      // 3) Wait out PRESENCE_TIMEOUT_MS + slack, then poll the snapshot
      //    until hank is gone. Eviction is driven by the cleanup loop,
      //    not by the disconnect itself.
      const evictionDeadline =
        Date.now() + PRESENCE_TIMEOUT_MS + EVICTION_SLACK_MS;
      let evicted = false;
      while (Date.now() < evictionDeadline) {
        const snap = await carolRest.presence
          .channelSnapshot(CHANNEL)
          .catch(() => null);
        if (snap) {
          const ids = snap.presence.map((p) => p.userId).filter(Boolean);
          if (!ids.includes(TEST_USERS.hank.userId)) {
            evicted = true;
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      expect(
        evicted,
        `hank was not evicted within PRESENCE_TIMEOUT_MS (${PRESENCE_TIMEOUT_MS}ms) + ` +
          `${EVICTION_SLACK_MS}ms slack`,
      ).toBe(true);
    } finally {
      // Best-effort cleanup — WS is already dead.
      await hankWs.close().catch(() => undefined);
    }
  });
});
