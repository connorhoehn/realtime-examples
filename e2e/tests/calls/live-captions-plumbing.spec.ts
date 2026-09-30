// GATE (2026-08-25 captions wave): the caption delivery chain from Redis
// to the user — relay → WS `captions:<arn>` → overlay render with
// speaker-name resolution → speaker-side chat injection.
//
// The ASR half (LVS per-participant taps → whisper sidecar) is covered
// by its own unit tests and real-camera use; the e2e fake camera emits a
// sine tone, so THIS gate injects caption lines directly into Redis —
// exactly what the sidecar publishes — and asserts everything downstream.

import { expect, test } from '@playwright/test';
import { createClient as createRedisClient } from 'redis';
import { createUserPair } from '../../fixtures';
import { Hangout, dmLobbyName } from '../../page-objects';

const SFU = 'http://localhost:3901';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:16379';

interface DebugParticipant { id: string; userId?: string }

async function channelState(lobby: string): Promise<{ arn: string; participants: DebugParticipant[] } | null> {
  const res = await fetch(`${SFU}/api/sessions/by-lobby/${encodeURIComponent(lobby)}`, {
    headers: { Authorization: 'Bearer admin' },
  });
  if (!res.ok) return null;
  const { sessionId } = (await res.json()) as { sessionId?: string };
  if (!sessionId) return null;
  const dbg = await fetch(`${SFU}/api/debug/state`, { headers: { Authorization: 'Bearer admin' } });
  const state = (await dbg.json()) as { rooms?: Record<string, { participants?: DebugParticipant[] }> };
  const room = state.rooms?.[sessionId];
  return { arn: sessionId, participants: room?.participants ?? [] };
}

test.describe('calls/live-captions-plumbing', () => {
  test.setTimeout(150_000);

  test('caption lines flow Redis → overlay → chat', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const redis = createRedisClient({ url: REDIS_URL });
    await redis.connect();
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout(pair.b);
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 20_000);

      // The call is the DM's (started from its header), so its SFU session
      // is keyed by the DM lobby.
      const lobby = dmLobbyName(pair.a, pair.b);
      const chan = await channelState(lobby);
      expect(chan, `no SFU session for ${lobby}`).toBeTruthy();
      const { arn, participants } = chan!;
      const hankP = participants.find((p) => p.userId === pair.a.userId);
      const carolP = participants.find((p) => p.userId === pair.b.userId);

      // Toggle CC on hank (subscribes captions:<arn>; the tap-arm call to
      // platform-api is best-effort and irrelevant to this gate).
      await pair.a.page.locator('[data-testid="captions-toggle"]').first().click();
      await pair.a.page.waitForTimeout(800);

      // 1. A REMOTE speaker's line renders in the overlay with the
      // speaker's display name resolved from the members list.
      const remotePid = carolP?.id ?? participants.find((p) => p.userId !== pair.a.userId)?.id ?? 'unknown-pid';
      const remoteText = `remote caption ${Date.now().toString(36)}`;
      await redis.publish(`captions:${arn}`, JSON.stringify({
        channelArn: arn, participantId: remotePid, id: `${remotePid}-1`, seq: 1,
        text: remoteText, interim: false, at: new Date().toISOString(),
      }));
      await expect(
        pair.a.page.locator('[data-testid="hangout-overlay"]'),
        'remote caption line never rendered — relay→WS→overlay chain broken',
      ).toContainText(remoteText, { timeout: 10_000 });
      if (carolP) {
        await expect(pair.a.page.locator('[data-testid="hangout-overlay"]'))
          .toContainText('Carol', { timeout: 5_000 });
      }

      // 2. Speaker-side chat injection. Debug state doesn't map pids to
      // userIds, so publish one line PER participant: only the pid
      // belonging to HANK (the sole captions-on client) is treated as
      // "my own line" by his client and injected into the call chat —
      // exactly one probe line must appear there.
      const probeTag = `self-probe-${Date.now().toString(36)}`;
      for (const [i, p] of participants.entries()) {
        await redis.publish(`captions:${arn}`, JSON.stringify({
          channelArn: arn, participantId: p.id, id: `${p.id}-9${i}`, seq: 90 + i,
          text: `${probeTag}-${i}`, interim: false, at: new Date().toISOString(),
        }));
      }
      await pair.b.page.locator('[data-testid="call-chat-open"]').first().click();
      const carolChat = pair.b.page.locator('[data-testid="call-chat-panel"]').first();
      await expect(
        carolChat,
        'speaker-side caption→chat injection broken (no probe line reached chat)',
      ).toContainText(probeTag, { timeout: 10_000 });
      // Exactly ONE probe injected (only the speaker's own client posts).
      await pair.b.page.waitForTimeout(1500);
      const chatText = (await carolChat.innerText()).split(probeTag).length - 1;
      expect(chatText, 'every participant line leaked into chat — injection must be self-only').toBe(1);
      void hankP; void carolP;
    } finally {
      await redis.quit().catch(() => undefined);
      await pair.disposeAll();
    }
  });
});
