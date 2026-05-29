// e2e/tests/chat/per-channel-isolation.spec.ts
//
// Scenario: A subscriber listening to channel A must NOT receive frames
// for messages published into channel B. This protects against
// regression in:
//   - SubscriptionTracker per-client channel set (clientChannels in
//     ChatService) — bug class: subscription leaked into the wrong set
//   - message-router fan-out scope (sendToChannel must restrict
//     delivery to subscribers of the SAME channel, not all chat
//     subscribers)
//   - Redis pub/sub channel key derivation (when isDistributed: true)
//
// Test shape:
//   1. Bob joins channel A only.
//   2. Hank sends a message into channel A (Bob must see it — positive
//      control proving the subscription works).
//   3. Hank then joins + sends into channel B.
//   4. We wait a short bounded window and assert NO chat:message
//      envelope for channel B reached Bob.
//
// Negative-assertion timing: Playwright's default expect-timeout is
// 10s; for a "must NOT happen" we instead waitForTimeout(500ms) after
// the channel-B send and scan Bob's buffer. 500ms is enough cushion
// over the typical <30ms loopback latency on the local cluster.
//
// Self-clean: both sockets close in finally.

import { expect, test } from '@playwright/test';
import { WsClient } from '../../clients';

test.describe('chat/per-channel-isolation', () => {
  test.setTimeout(30_000);

  test('subscriber of channel A does not see messages broadcast into channel B', async () => {
    const stamp = Date.now();
    const channelA = `chat:iso-A-${stamp}`;
    const channelB = `chat:iso-B-${stamp}`;
    const bob = await WsClient.connectAs({ userName: 'bob' });
    const hank = await WsClient.connectAs({ userName: 'hank' });

    try {
      // Bob subscribes to channel A only.
      bob.send('chat', 'join', { channel: channelA });
      await bob.waitFor(
        (msg) => msg.type === 'chat' && msg.action === 'joined' && msg.channel === channelA,
        5_000,
      );

      // Hank joins both channels (must join before send per
      // handleSendMessage's "You must join the channel before sending
      // messages" precondition).
      hank.send('chat', 'join', { channel: channelA });
      await hank.waitFor(
        (msg) => msg.type === 'chat' && msg.action === 'joined' && msg.channel === channelA,
        5_000,
      );
      hank.send('chat', 'join', { channel: channelB });
      await hank.waitFor(
        (msg) => msg.type === 'chat' && msg.action === 'joined' && msg.channel === channelB,
        5_000,
      );

      // Positive control: channel-A send is received by Bob.
      const aBody = `iso-A-body-${stamp}`;
      hank.send('chat', 'send', { channel: channelA, message: aBody });
      const aFrame = await bob.waitFor(
        (msg) =>
          msg.type === 'chat' &&
          msg.action === 'message' &&
          msg.channel === channelA &&
          (msg.message as { message?: string } | undefined)?.message === aBody,
        5_000,
      );
      expect((aFrame.message as { message: string }).message).toBe(aBody);

      // Drain Bob's buffer so the channel-B negative scan starts clean.
      bob.drain();

      // Channel-B send. Bob must NOT receive anything.
      const bBody = `iso-B-body-${stamp}`;
      hank.send('chat', 'send', { channel: channelB, message: bBody });

      // Wait for the sender's own `sent` ack — confirms the gateway
      // PROCESSED the channel-B send (i.e. the negative assertion isn't
      // a no-op because the send silently dropped).
      await hank.waitFor(
        (msg) =>
          msg.type === 'chat' &&
          msg.action === 'sent' &&
          msg.channel === channelB,
        5_000,
      );

      // Generous 500ms cushion for any cross-channel leak to surface.
      // Loopback latency on the local cluster is typically <30ms.
      await new Promise((resolve) => setTimeout(resolve, 500));

      const buffered = bob.drain();
      const leaked = buffered.filter(
        (msg) =>
          msg.type === 'chat' &&
          msg.action === 'message' &&
          (msg.channel === channelB ||
            (msg.message as { channel?: string } | undefined)?.channel === channelB),
      );
      expect(
        leaked,
        `isolation breach — Bob (subscribed to ${channelA}) received ` +
          `${leaked.length} channel-B (${channelB}) frame(s): ${JSON.stringify(leaked)}`,
      ).toHaveLength(0);
    } finally {
      await bob.close();
      await hank.close();
    }
  });
});
