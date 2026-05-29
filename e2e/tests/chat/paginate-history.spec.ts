// e2e/tests/chat/paginate-history.spec.ts
//
// Scenario: Hank loads N=50 messages into a fresh channel, then opens a
// new subscriber Carol and asks for chat history via the WS
// `{ service:'chat', action:'history' }` envelope. Assertion focus:
//   1. completeness — the history response carries 50 messages
//      (defaultHistoryLimit is 50; gateway constant
//      CHAT_DEFAULT_HISTORY_LIMIT).
//   2. ordering — messages are returned in monotonic timestamp order
//      (ascending); the gateway's LRU cache preserves insertion order
//      via the lru-cache Map iteration, and the DDB fallback orders by
//      messageId-as-SK which embeds a monotonic time component.
//   3. content fidelity — every message payload matches the originally
//      sent string.
//
// We DO NOT exercise the REST `GET /api/chat/:channel/history` route
// here — that surface is covered by REST integration tests. This spec
// targets the WS path the FE actually uses via
// `@connorhoehn/realtime-modules/chat` after the wave-1 swap
// (commit 436f1fe).
//
// Self-clean: both sockets closed in finally so a failure doesn't leak
// a 50-message buffer on the gateway side past the test boundary.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';

interface HistoryMsg {
  id: string;
  message: string;
  timestamp: string;
  channel: string;
}

test.describe('chat/paginate-history', () => {
  test.setTimeout(60_000);

  test('50-message backlog returns in ascending timestamp order to a fresh subscriber', async () => {
    const channel = `chat:e2e-paginate-${Date.now()}`;
    const sender = await WsClient.connectAs({ userName: 'hank' });
    const reader = await WsClient.connectAs({ userName: 'carol' });

    try {
      // Sender joins + sends 50 messages serially. We wait on each
      // `sent` ack so we don't overshoot the rate limiter, and so the
      // monotonic insertion ordering is unambiguous (no concurrent
      // writes).
      sender.send('chat', 'join', { channel });
      await sender.waitFor(
        (msg) => msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel,
        5_000,
      );

      const N = 50;
      const sentBodies: string[] = [];
      for (let i = 0; i < N; i++) {
        const body = `msg-${i.toString().padStart(3, '0')}-${Date.now()}`;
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

      // Reader requests history WITHOUT joining first — `history` is a
      // pure read action that does not require subscription
      // (handleGetHistory in ChatService only requires `channel`).
      reader.send('chat', 'history', { channel, limit: N });
      const historyFrame: GatewayMessage = await reader.waitFor(
        (msg) =>
          msg.type === 'chat' &&
          msg.action === 'history' &&
          msg.channel === channel,
        10_000,
      );

      const messages = (historyFrame.messages ?? []) as HistoryMsg[];
      expect(messages, 'history response carries a messages array').toBeInstanceOf(Array);
      expect(messages.length, 'completeness — expected N messages back').toBe(N);

      // Ordering: ascending timestamp. Two messages issued in the same
      // millisecond are rare but possible; we therefore assert
      // `>=` instead of strict `>`.
      for (let i = 1; i < messages.length; i++) {
        const prev = Date.parse(messages[i - 1].timestamp);
        const curr = Date.parse(messages[i].timestamp);
        expect(
          curr,
          `ordering — message[${i}].timestamp (${messages[i].timestamp}) ` +
            `must be >= message[${i - 1}].timestamp (${messages[i - 1].timestamp})`,
        ).toBeGreaterThanOrEqual(prev);
      }

      // Content fidelity: every sent body present, in order.
      const receivedBodies = messages.map((m) => m.message);
      expect(receivedBodies).toEqual(sentBodies);
    } finally {
      await sender.close();
      await reader.close();
    }
  });
});
