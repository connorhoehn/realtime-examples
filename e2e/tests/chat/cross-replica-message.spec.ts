// e2e/tests/chat/cross-replica-message.spec.ts
//
// Scenario: A message sent by Hank into channel C is delivered to Bob,
// who is subscribed to the same channel via a separate WebSocket
// connection.
//
// "Cross-replica" framing — today the local Tilt cluster runs ONE
// gateway replica (N=1). The multi-node hardening work (gateway
// control-plane + Redis fan-out for chat messages) is in progress;
// once N>=2 lands this same spec exercises the cross-replica fan-out
// path because the two WS connections are independently load-balanced
// in front of the cluster. At N=1 it still verifies the loopback
// path: same-process pub/sub, in-memory router, channel subscription
// tracker, broadcast envelope shape.
//
// Wire format under test (chat service, message-router dispatch):
//   inbound:   { service:'chat', action:'join'|'send', channel, message }
//   outbound:  { type:'chat', action:'message',
//                channel, message:{ id, clientId, channel, message, timestamp, metadata }}
//
// Reference: realtime-modules/dist/chat/ChatService.js handleAction +
// broadcastMessage — frame shape verified against the ChatService source
// shipped in node_modules at the time of writing.
//
// Self-clean: both WsClient handles are closed in a finally block so a
// mid-spec assertion failure doesn't leak open sockets into the next
// test in the run.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';
import { TEST_USERS } from '../../fixtures';

test.describe('chat/cross-replica-message', () => {
  test.setTimeout(30_000);

  test('hank send → bob receives the broadcast frame on the same channel', async () => {
    const channel = `chat:e2e-cross-${Date.now()}`;
    const hank = await WsClient.connectAs({ userName: 'hank' });
    const bob = await WsClient.connectAs({ userName: 'bob' });

    try {
      // Bob joins first so the subscription is in place before Hank
      // sends. We wait on the `chat / joined` ack to avoid a race
      // where the broadcast goes out before Bob is in the channel set.
      bob.send('chat', 'join', { channel });
      await bob.waitFor(
        (msg) => msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel,
        5_000,
      );

      hank.send('chat', 'join', { channel });
      await hank.waitFor(
        (msg) => msg.type === 'chat' && msg.action === 'joined' && msg.channel === channel,
        5_000,
      );

      const payload = `hello-from-hank-${Date.now()}`;
      hank.send('chat', 'send', { channel, message: payload });

      // Hank gets a `chat / sent` confirmation; Bob gets the
      // `chat / message` broadcast. Assert both.
      const sentAck = await hank.waitFor(
        (msg) => msg.type === 'chat' && msg.action === 'sent' && msg.channel === channel,
        5_000,
      );
      expect(sentAck.messageId, 'sent ack should carry the messageId').toBeDefined();

      const bobFrame: GatewayMessage = await bob.waitFor(
        (msg) =>
          msg.type === 'chat' &&
          msg.action === 'message' &&
          msg.channel === channel &&
          typeof (msg.message as { message?: unknown } | undefined)?.message === 'string' &&
          (msg.message as { message?: string }).message === payload,
        5_000,
      );

      const inner = bobFrame.message as {
        id: string;
        clientId: string;
        channel: string;
        message: string;
        timestamp: string;
      };
      expect(inner.channel).toBe(channel);
      expect(inner.message).toBe(payload);
      expect(inner.id).toBeTruthy();
      expect(inner.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      // userId/clientId on the broadcast carries Hank's gateway-side
      // clientId; we don't pin its exact format (gateway-issued UUID)
      // but it must be a non-empty string.
      expect(typeof inner.clientId).toBe('string');
      expect(inner.clientId.length).toBeGreaterThan(0);

      // Sanity: TEST_USERS exists / is correctly imported (this also
      // keeps the import live for future cross-user assertions when
      // gateway echoes userContext on the broadcast). Under the isolated
      // identity policy the sub is `dev-e2e-hank-<nonce>`; legacy shared
      // mode (E2E_KNOWN_IDENTITIES=1) yields `dev-hank` — both start
      // with `dev-` and embed the persona.
      expect(TEST_USERS.hank.userId).toMatch(/^dev-(e2e-)?hank/);
    } finally {
      await hank.close();
      await bob.close();
    }
  });
});
