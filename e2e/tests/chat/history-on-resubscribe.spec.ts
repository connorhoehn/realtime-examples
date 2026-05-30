// e2e/tests/chat/history-on-resubscribe.spec.ts
//
// Scenario: A user's WebSocket drops mid-session. They reconnect on a
// fresh socket and the FE re-joins the same chat channel + re-requests
// history. The server must re-emit the same history payload it served
// on the first connection — otherwise the rendered ChatPanel will blank
// out, which is exactly the user-visible regression the A1 FE fix
// (commit d7ffb52) was written against.
//
// Surface gap this spec closes:
//   * `paginate-history.spec.ts` covers FRESH subscriber → initial
//     history. It does NOT cover SAME-USER, SAME-CHANNEL, second-socket
//     re-fetch.
//   * `useChat.test.ts` (vitest) mocks setMessages + the WS layer, so
//     A1's React fix has unit coverage but no integration coverage of
//     the wire contract it depends on.
//   * `ws/heartbeat-reconnect.spec.ts` proves the socket auto-recovers,
//     but does not assert anything about chat history after recovery.
//
// We use the WsClient pattern (server-only, no browser) because the
// FE-side assertion is already covered by the vitest tests; what's
// missing is a gate on the SERVER contract. If the gateway ever stops
// re-emitting chat.history on a re-joined channel from a returning
// user, this spec fires.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';

interface HistoryMsg {
  id: string;
  message: string;
  timestamp: string;
  channel: string;
}

test.describe('chat/history-on-resubscribe', () => {
  test.setTimeout(60_000);

  test('same user, same channel, reconnected socket → history re-fetch returns identical messages', async () => {
    const channel = `chat:e2e-resubscribe-${Date.now()}`;
    const N = 5;

    const sender = await WsClient.connectAs({ userName: 'hank' });
    let subscriber1: WsClient | null = null;
    let subscriber2: WsClient | null = null;

    try {
      sender.send('chat', 'join', { channel });
      await sender.waitFor(
        (msg) =>
          msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel,
        5_000,
      );

      const sentBodies: string[] = [];
      for (let i = 0; i < N; i++) {
        const body = `resub-${i.toString().padStart(2, '0')}-${Date.now()}`;
        sentBodies.push(body);
        sender.send('chat', 'send', { channel, message: body });
        await sender.waitFor(
          (msg) =>
            msg.type === 'chat' &&
            msg.action === 'sent' &&
            msg.channel === channel,
          5_000,
        );
      }

      // ── First connection: subscriber joins, requests history ───────────
      subscriber1 = await WsClient.connectAs({ userName: 'carol' });
      subscriber1.send('chat', 'join', { channel });
      await subscriber1.waitFor(
        (msg) =>
          msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel,
        5_000,
      );
      subscriber1.send('chat', 'history', { channel, limit: N });
      const history1Frame: GatewayMessage = await subscriber1.waitFor(
        (msg) =>
          msg.type === 'chat' &&
          msg.action === 'history' &&
          msg.channel === channel,
        10_000,
      );
      const history1 = (history1Frame.messages ?? []) as HistoryMsg[];

      // Pre-flight: first connection sees the full backlog. If this
      // fails, the test surface (paginate-history.spec.ts) regressed —
      // the resubscribe gate below would also fail but with a less
      // diagnostic message, so we assert early here.
      expect(history1.length, 'pre-flight — first subscribe must see N messages').toBe(N);
      expect(history1.map((m) => m.message)).toEqual(sentBodies);

      // ── Simulate the dropped socket ────────────────────────────────────
      // Clean close — the FE's wave-3 useWebSocket wrapper treats both
      // clean and abnormal closes equivalently for the channel-rejoin
      // path (it triggers on connectionState=connected post-reconnect,
      // not on close-reason).
      await subscriber1.close();

      // Small grace so the gateway's subscription cleanup has a tick
      // to settle before the same user re-joins. The history fetch is
      // independent of subscription state, but a re-join landing on
      // an in-flight cleanup of the prior session can produce noisier
      // failure modes; this isolates the test to the contract under gate.
      await new Promise((r) => setTimeout(r, 250));

      // ── Second connection: SAME user, SAME channel ────────────────────
      // `connectAs({ userName: 'carol' })` mints from a deterministic
      // dev identity (same sub), so the gateway sees this as the same
      // user returning on a new socket — exactly the FE post-reconnect
      // path.
      subscriber2 = await WsClient.connectAs({ userName: 'carol' });
      subscriber2.send('chat', 'join', { channel });
      await subscriber2.waitFor(
        (msg) =>
          msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel,
        5_000,
      );
      subscriber2.send('chat', 'history', { channel, limit: N });
      const history2Frame: GatewayMessage = await subscriber2.waitFor(
        (msg) =>
          msg.type === 'chat' &&
          msg.action === 'history' &&
          msg.channel === channel,
        10_000,
      );
      const history2 = (history2Frame.messages ?? []) as HistoryMsg[];

      // ── The actual gate ───────────────────────────────────────────────
      // Three distinct assertions so a regression on any axis names
      // its own failure mode in the test output.

      expect(
        history2.length,
        `count mismatch — first connection saw ${history1.length} messages, ` +
          `reconnected connection saw ${history2.length}. The gateway dropped ` +
          `messages from the resubscribe path; A1's FE fix can no longer ` +
          `restore chat history after a WS reconnect.`,
      ).toBe(history1.length);

      const ids1 = history1.map((m) => m.id);
      const ids2 = history2.map((m) => m.id);
      expect(
        ids2,
        'order mismatch — message ids returned on resubscribe must match ' +
          'the order returned on initial subscribe',
      ).toEqual(ids1);

      const bodies1 = history1.map((m) => m.message);
      const bodies2 = history2.map((m) => m.message);
      expect(
        bodies2,
        'content mismatch — message bodies returned on resubscribe ' +
          'must match the bodies returned on initial subscribe',
      ).toEqual(bodies1);
    } finally {
      await sender.close();
      if (subscriber1) await subscriber1.close();
      if (subscriber2) await subscriber2.close();
    }
  });
});
