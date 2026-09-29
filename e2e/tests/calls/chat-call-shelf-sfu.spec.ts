// e2e/tests/calls/chat-call-shelf-sfu.spec.ts
//
// The chat call shelf drives the LVS mediasoup SFU the way LVS expects
// (CHAT-CALL-SHELF-AUDIT-GOAL.md, lane B). The SFU's own state is the proof:
// `SfuVerifier.channelMedia` reads `/api/debug/state` for the call's channel —
// its producers, its WHEP transports, and every consumer with the producer it
// forwards (LVS 095b4d9). Counts are per channel, so a call running elsewhere
// on the same SFU does not move them.
//
//   B1  one session, N producers, N(N−1) consumers per kind; the chrome swap
//       (dock → pop out → dock) never re-subscribes (same consumer ids).
//   B2  camera off pauses the producer and every consumer of it; the peer
//       stops decoding; camera on resumes with a keyframe.
//   B3  leaving closes the leaver's transports — from the shelf, and a hard
//       tab close within the SFU's ICE-disconnect grace — and the channel ends
//       with none left.
//   B4  a screen share is drawn in the sharer's shelf tile for every peer; the
//       SFU holds one screen producer with N−1 consumers, then none.

import { expect, test, type Page } from '@playwright/test';
import { createUser, createUserPair, type UserHandle } from '../../fixtures';
import { resetSharedLobby } from '../../fixtures/userContext';
import { Hangout } from '../../page-objects';
import { SfuVerifier, type ChannelMedia } from '../../verifiers';

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';

function lobbyOf(users: UserHandle[]): string {
  return `dm:${users.map((u) => u.userId).sort().join(':')}`;
}

/** Opens each user's view of the (group) DM with the others. */
async function openConversation(users: UserHandle[]): Promise<void> {
  for (const me of users) {
    const others = users.filter((u) => u !== me).map((u) => u.userId).join(',');
    await me.page.goto(`/social/chat/dm/${others}?as=${me.asParam}`);
  }
  for (const u of users) await u.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
}

async function remoteTileCount(page: Page): Promise<number> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="call-dock-tiles"] [data-testid^="call-tile-"]'))
      .filter((e) => {
        const id = e.getAttribute('data-testid') ?? '';
        return id !== 'call-tile-row' && !/-ring$|-audio-sink$|-reconnecting$/.test(id) && e.getAttribute('data-is-local') !== 'true';
      }).length,
  );
}

/** The caller rings from the conversation header; everyone else accepts; all shelves show every peer. */
async function startShelfCall(caller: UserHandle, callees: UserHandle[]): Promise<void> {
  await caller.page.getByTestId('dm-thread-video-call').click();
  for (const c of callees) await new Hangout(c.page).acceptIncomingCall();
  const all = [caller, ...callees];
  for (const u of all) await u.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
  for (const u of all) await expect.poll(() => remoteTileCount(u.page), { timeout: 20_000 }).toBe(all.length - 1);
}

async function leaveFromShelf(page: Page): Promise<void> {
  await page.getByTestId('call-dock-leave').click({ timeout: 5_000 });
  const confirm = page.getByTestId('call-dock-leave-confirm-leave');
  if (await confirm.isVisible({ timeout: 1_000 }).catch(() => false)) await confirm.click();
}

async function mediaOf(sfu: SfuVerifier, lobby: string): Promise<ChannelMedia | null> {
  const ch = await sfu.channelForLobby(lobby);
  return ch ? sfu.channelMedia(ch.arn) : null;
}

function consumersPerProducer(m: ChannelMedia): number[] {
  return m.producers.map((p) => m.consumers.filter((c) => c.producerId === p.id).length);
}

/** Inbound video `framesDecoded` summed over the page's peer connections. */
async function framesDecoded(page: Page): Promise<number> {
  return page.evaluate(async () => {
    let n = 0;
    for (const pc of (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? []) {
      if (pc.connectionState === 'closed') continue;
      (await pc.getStats()).forEach((s: { type: string; kind?: string; framesDecoded?: number }) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') n += s.framesDecoded ?? 0;
      });
    }
    return n;
  });
}

/** Collects every RTCPeerConnection the page creates (for getStats). */
function collectPeerConnections(): void {
  const w = window as unknown as { __pcs: RTCPeerConnection[] };
  w.__pcs = [];
  const Orig = window.RTCPeerConnection;
  const Patched = function (this: RTCPeerConnection, ...args: ConstructorParameters<typeof RTCPeerConnection>) {
    const pc = new Orig(...args);
    w.__pcs.push(pc);
    return pc;
  } as unknown as typeof RTCPeerConnection;
  Patched.prototype = Orig.prototype;
  Object.setPrototypeOf(Patched, Orig);
  window.RTCPeerConnection = Patched;
}

async function leaveAll(users: UserHandle[]): Promise<void> {
  for (const u of users) await leaveFromShelf(u.page).catch(() => {});
  for (const u of users) await new Hangout(u.page).hangUp().catch(() => {});
}

test.describe('calls/chat-call-shelf-sfu', () => {
  test.setTimeout(180_000);

  test('B1: one session, a producer per track, N−1 consumers per producer; dock → pop out → dock never re-subscribes', async ({ browser }) => {
    await resetSharedLobby();
    const hank = await createUser(browser, { as: 'hank' });
    const carol = await createUser(browser, { as: 'carol' });
    const bob = await createUser(browser, { as: 'bob' });
    const all = [hank, carol, bob];
    const sfu = new SfuVerifier();
    try {
      await openConversation(all);
      // A line in the thread keeps the conversation in the rail for the way back.
      const input = hank.page.getByTestId('chat-panel').locator('[contenteditable="true"]').first();
      await input.click();
      await input.pressSequentially(`shelf b1 ${Date.now().toString(36)}`);
      await input.press('Enter');
      await startShelfCall(hank, [carol, bob]);

      const lobby = lobbyOf(all);
      let docked: ChannelMedia | null = null;
      await expect.poll(async () => {
        docked = await mediaOf(sfu, lobby);
        return docked ? `${docked.producers.length}/${docked.consumers.length}` : 'none';
      }, { timeout: 30_000, message: '3 members × (audio + video) producers, 3 × 2 × 2 consumers' }).toBe('6/12');
      const m = docked!;
      expect(new Set(m.producers.map((p) => p.participantId)).size, 'one publisher per member').toBe(3);
      for (const who of new Set(m.producers.map((p) => p.participantId))) {
        expect(m.producers.filter((p) => p.participantId === who).map((p) => p.kind).sort()).toEqual(['audio', 'video']);
      }
      expect(consumersPerProducer(m), 'each track consumed once by each other member').toEqual([2, 2, 2, 2, 2, 2]);
      expect(m.transports.filter((t) => t.direction === 'consumer')).toHaveLength(6);
      const consumerIds = m.consumers.map((c) => c.id).sort();

      // The chrome swap remounts the tiles; the SFU must not see a re-subscribe.
      await hank.page.getByTestId('call-dock-popout').click();
      await expect(hank.page.locator(SHELF)).toHaveCount(0);
      await hank.page.waitForTimeout(2_000);
      await hank.page.getByTestId('dm-rail-shelf-activity').click();
      await hank.page
        .locator('li', { has: hank.page.getByTestId(`dm-rail-list-row-menu-chat:${lobby}`) })
        .getByTestId('conversation-row')
        .click();
      await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 });
      await expect.poll(() => remoteTileCount(hank.page), { timeout: 10_000 }).toBe(2);
      await hank.page.waitForTimeout(3_000);

      const after = (await mediaOf(sfu, lobby))!;
      expect(after.consumers.map((c) => c.id).sort(), 'same consumers after dock → pop out → dock').toEqual(consumerIds);
      expect(consumersPerProducer(after)).toEqual([2, 2, 2, 2, 2, 2]);
    } finally {
      await leaveAll(all);
      for (const u of all) await u.dispose();
    }
  });

  test('B2: camera off pauses the producer and its consumers, the peer stops decoding; camera on resumes', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const { a: hank, b: carol } = pair;
    const sfu = new SfuVerifier();
    try {
      await carol.context.addInitScript(collectPeerConnections);
      await openConversation([carol, hank]);
      await startShelfCall(hank, [carol]);
      const lobby = lobbyOf([hank, carol]);
      await expect.poll(async () => (await mediaOf(sfu, lobby))?.consumers.length ?? 0, { timeout: 30_000 }).toBe(4);
      await expect.poll(() => framesDecoded(carol.page), { timeout: 15_000 }).toBeGreaterThan(10);

      await hank.page.getByTestId('call-dock-camera').click();
      let hankVideo = '';
      await expect.poll(async () => {
        const m = (await mediaOf(sfu, lobby))!;
        const hankPid = m.producers.find((p) => p.kind === 'video' && p.paused)?.participantId;
        const v = m.producers.find((p) => p.kind === 'video' && p.participantId === hankPid);
        hankVideo = v?.id ?? '';
        return v ? m.consumers.filter((c) => c.producerId === v.id).every((c) => c.producerPaused) : false;
      }, { timeout: 5_000, message: 'the video producer and its consumers are paused' }).toBe(true);
      await carol.page.waitForTimeout(1_000);
      const f0 = await framesDecoded(carol.page);
      await carol.page.waitForTimeout(3_000);
      expect(await framesDecoded(carol.page), 'no frames decoded while the camera is off').toBe(f0);

      const tOn = Date.now();
      await hank.page.getByTestId('call-dock-camera').click();
      await expect.poll(() => framesDecoded(carol.page), { timeout: 3_000 }).toBeGreaterThan(f0);
      expect(Date.now() - tOn, 'first frame after camera on').toBeLessThanOrEqual(3_000);
      const m = (await mediaOf(sfu, lobby))!;
      expect(m.producers.find((p) => p.id === hankVideo)?.paused).toBe(false);
    } finally {
      await leaveAll([hank, carol]);
      await pair.disposeAll();
    }
  });

  test('B3: leaving from the shelf and a hard tab close both release the leaver\'s transports; the channel ends with none', async ({ browser }) => {
    const sfu = new SfuVerifier();
    // Leave from the shelf: the DM call ends for both, every transport closes at once.
    {
      const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
      const { a: hank, b: carol } = pair;
      try {
        await openConversation([carol, hank]);
        await startShelfCall(hank, [carol]);
        const lobby = lobbyOf([hank, carol]);
        const ch = await sfu.channelForLobby(lobby);
        expect(ch).not.toBeNull();
        // 2 publisher transports + 2 WHEP transports.
        await expect.poll(async () => (await sfu.channelMedia(ch!.arn)).transports.filter((t) => t.direction === 'producer' || t.direction === 'consumer').length, { timeout: 30_000 }).toBe(4);
        await leaveFromShelf(carol.page);
        await expect.poll(async () => (await sfu.channelMedia(ch!.arn)).transports.filter((t) => t.direction === 'producer' || t.direction === 'consumer').length, { timeout: 5_000 }).toBe(0);
      } finally {
        await leaveAll([hank, carol]);
        await pair.disposeAll();
      }
    }
    // Hard tab close: nothing says goodbye; the SFU's ICE-disconnect grace (20 s) closes carol's transports.
    {
      const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
      const { a: hank, b: carol } = pair;
      try {
        await openConversation([carol, hank]);
        await startShelfCall(hank, [carol]);
        const ch = (await sfu.channelForLobby(lobbyOf([hank, carol])))!;
        const webrtc = async () => (await sfu.channelMedia(ch.arn)).transports.filter((t) => t.direction === 'producer' || t.direction === 'consumer');
        await expect.poll(async () => (await webrtc()).length, { timeout: 30_000 }).toBe(4);
        const t = Date.now();
        await carol.context.close();
        // Hank's WHEP of carol closes with her producers; carol's publisher and her WHEP of hank on the grace.
        await expect.poll(async () => (await webrtc()).length, { timeout: 35_000, intervals: [500] }).toBeLessThanOrEqual(1);
        expect(Date.now() - t, 'released within the 30 s rejoin grace').toBeLessThanOrEqual(30_000);
        await leaveFromShelf(hank.page);
        await expect.poll(async () => (await webrtc()).length, { timeout: 10_000 }).toBe(0);
      } finally {
        await leaveAll([hank]);
        await pair.disposeAll();
      }
    }
  });

  test('B4: a screen share shows in the sharer\'s shelf tile for every peer; one screen producer, N−1 consumers, then none', async ({ browser }) => {
    await resetSharedLobby();
    const hank = await createUser(browser, { as: 'hank' });
    const carol = await createUser(browser, { as: 'carol' });
    const bob = await createUser(browser, { as: 'bob' });
    const all = [hank, carol, bob];
    const sfu = new SfuVerifier();
    // Hank's tile as a peer sees it: the shown video's aspect (the fake screen is 16:9, cameras 4:3).
    const hankTileAspect = (page: Page) => page.evaluate(() => {
      const tile = Array.from(document.querySelectorAll('[data-testid="call-dock-tiles"] [data-testid^="call-tile-"]'))
        .find((e) => (e as HTMLElement).innerText.includes('Hank') && e.getAttribute('data-is-local') !== 'true');
      const v = tile ? Array.from(tile.querySelectorAll('video')).find((x) => !x.closest('[aria-hidden="true"]')) : null;
      return v && v.videoWidth ? Math.round((v.videoWidth / v.videoHeight) * 100) / 100 : 0;
    });
    try {
      await openConversation(all);
      await startShelfCall(hank, [carol, bob]);
      const lobby = lobbyOf(all);
      await expect.poll(async () => (await mediaOf(sfu, lobby))?.producers.length ?? 0, { timeout: 30_000 }).toBe(6);

      await hank.page.getByTestId('call-dock-share').click();
      for (const peer of [carol, bob]) {
        await expect.poll(() => hankTileAspect(peer.page), { timeout: 10_000, message: `${peer.as} sees Hank's screen in his tile` }).toBeGreaterThan(1.5);
      }
      const sharing = (await mediaOf(sfu, lobby))!;
      expect(sharing.producers).toHaveLength(7);
      // The screen producer is published as `<participantId>:screen`.
      const base = (pid: string) => pid.replace(/:screen$/, '');
      const screen = sharing.producers.filter((p) => p.kind === 'video' && p.participantId.endsWith(':screen'));
      expect(screen, 'one screen producer').toHaveLength(1);
      const hankVideos = sharing.producers.filter((p) => p.kind === 'video' && base(p.participantId) === base(screen[0].participantId));
      expect(hankVideos, 'camera + screen from the sharer').toHaveLength(2);
      for (const v of hankVideos) expect(sharing.consumers.filter((c) => c.producerId === v.id)).toHaveLength(2);

      await hank.page.getByTestId('call-dock-share').click();
      for (const peer of [carol, bob]) {
        await expect.poll(() => hankTileAspect(peer.page), { timeout: 10_000, message: `${peer.as} sees Hank's camera again` }).toBeLessThan(1.5);
      }
      await expect.poll(async () => `${(await mediaOf(sfu, lobby))!.producers.length}/${(await mediaOf(sfu, lobby))!.consumers.length}`, { timeout: 10_000 }).toBe('6/12');
    } finally {
      await leaveAll(all);
      for (const u of all) await u.dispose();
    }
  });
});
