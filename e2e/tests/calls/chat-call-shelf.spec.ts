// e2e/tests/calls/chat-call-shelf.spec.ts
//
// The chat call shelf (CHAT-CALL-SHELF-AUDIT-GOAL.md, lane A): a call you are
// on, in the conversation it belongs to, docks as the mockup-02 `CallDock`
// directly above the composer (`HangoutShelfDock`, the `'shelf'` chrome in
// HangoutOverlay, the chat dock target in MessagesPage).
//
//   A1  DM call, both sides: the shelf lands ≤ 1 s after `accepted`, names the
//       DM, counts 2 people, runs a clock, and the wire stays quiet (no
//       `call.status` echo).
//   A3  Pop out and come back: the same MediaStreams on the floating tiles;
//       leaving the conversation and returning re-docks exactly once.
//   A4  The side pane keeps the shelf: every shelf control opens
//       `?panel=call:<tab>`, URL and pane agree both ways, closing never
//       undocks, a document beside the chat keeps it.
//   A6  Leave: the shelf goes, the composer stays, the peer's tile drops
//       ≤ 3 s, the DM gets the ended card, the SFU loses the leaver.
//   A11 Ringing is not a call: the caller's shelf reads "Calling <name>…"
//       (no clock, no count, Leave reads Cancel) until the accept, then
//       "2 people · 00:0x" with no "1 person" step.
//   A15 Hanging up with the SFU down: the DM row's LIVE and the card clear
//       ≤ 3 s on both sides; once the SFU is back the platform record is
//       ended (platform-api settles /end without LVS and reconciles later).
//   A16 Reload + Reconnect rejoins the SAME call: the card stays "Call in
//       progress · Live" past the gateway's 30 s rejoin grace.
//
// Entry is the DM header's own call button (`dm-thread-video-call`) — the
// shelf only exists on a conversation. Frames are read off the gateway socket
// with CDP (helpers/gatewayFrames.ts): the frame is the proof, not the DOM.

import { expect, test, type Page } from '@playwright/test';
import { execSync } from 'child_process';
import { createUserPair, type UserHandle } from '../../fixtures';
import { GatewayFrameRecorder } from '../../helpers/gatewayFrames';
import { Hangout } from '../../page-objects';
import { DdbVerifier, SfuVerifier } from '../../verifiers';

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';

function dmLobby(a: UserHandle, b: UserHandle): string {
  return `dm:${[a.userId, b.userId].sort().join(':')}`;
}

async function openDm(me: UserHandle, other: UserHandle): Promise<void> {
  await me.page.goto(`/social/chat/dm/${other.userId}?as=${me.asParam}`);
  await me.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
}

/** Caller rings from the DM header; callee accepts from the toast. */
async function startDmCall(caller: UserHandle, callee: UserHandle): Promise<void> {
  await caller.page.getByTestId('dm-thread-video-call').click();
  await new Hangout(callee.page).acceptIncomingCall();
  await caller.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
  await callee.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
}

/** Remote tiles on the shelf (the dock's own tiles, not the floating grid). */
async function shelfRemoteCount(page: Page): Promise<number> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="call-dock-tiles"] [data-testid^="call-tile-"]'))
      .filter((e) => {
        const id = e.getAttribute('data-testid') ?? '';
        return id !== 'call-tile-row' && !id.endsWith('-ring') && e.getAttribute('data-is-local') !== 'true';
      }).length,
  );
}

/** `MediaStream` ids bound to the overlay's <video> elements, sorted. */
async function overlayStreamIds(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="hangout-overlay"] video'))
      .map((v) => ((v as HTMLVideoElement).srcObject as MediaStream | null)?.id ?? '')
      .filter(Boolean)
      .sort(),
  );
}

/** The dock's `mm:ss` clock, in seconds. */
async function shelfClockSeconds(page: Page): Promise<number> {
  const meta = await page.getByTestId('call-dock-meta').innerText();
  const m = /(\d+):(\d{2})/.exec(meta);
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}

async function leaveFromShelf(page: Page): Promise<void> {
  await page.getByTestId('call-dock-leave').click();
  // A confirm appears only when there is a choice to make; otherwise Leave leaves.
  const confirm = page.getByTestId('call-dock-leave-confirm-leave');
  if (await confirm.isVisible({ timeout: 1_000 }).catch(() => false)) await confirm.click();
}

async function cleanup(pair: { a: UserHandle; b: UserHandle; disposeAll: () => Promise<void> }): Promise<void> {
  await new Hangout(pair.a.page).hangUp().catch(() => {});
  await new Hangout(pair.b.page).hangUp().catch(() => {});
  await pair.disposeAll();
}


/** The DM rail row for `peerName` shows LIVE; the card count that reads live. */
async function liveState(page: Page, peerName: string): Promise<{ rowLive: boolean; cardLive: number }> {
  return page.evaluate((name) => {
    const rows = Array.from(document.querySelectorAll('[data-testid="conversation-row"]')).filter((r) => (r as HTMLElement).innerText.includes(name));
    return {
      rowLive: rows.some((r) => /\bLIVE\b/.test((r as HTMLElement).innerText)),
      cardLive: document.querySelectorAll('[data-testid="call-activity-card-live"]').length,
    };
  }, peerName);
}

const SFU_HEALTH = 'http://localhost:3901/api/health';
async function sfuUp(): Promise<boolean> {
  try { return (await fetch(SFU_HEALTH)).status === 200; } catch { return false; }
}
/** SIGTERM the host SFU (the lvs-sfu Tilt resource); `restoreSfu` brings it back. */
function killSfu(): void {
  const pid = execSync('lsof -nP -iTCP:3901 -sTCP:LISTEN -t').toString().trim().split('\n')[0];
  execSync(`kill -TERM ${pid}`);
}
async function restoreSfu(): Promise<void> {
  if (await sfuUp()) return;
  execSync('tilt trigger lvs-sfu --port=11350');
  // Tilt's restart of the host SFU has measured 85–95 s under a loaded
  // stack (two A15 runs on 2026-09-30 timed out at 90 s with the SFU up
  // seconds later), so allow three minutes.
  await expect.poll(sfuUp, { timeout: 180_000, intervals: [500] }).toBe(true);
}
/**
 * Wait until platform-api's SFU circuit breaker (src/lib/sfu-breaker.ts:
 * opens after 5 failures, half-opens 30 s later, one success closes it) lets
 * calls through again. An SFU outage — A14's in chat-call-shelf-sfu, or this
 * file's A15 — opens it, and a call created inside that window fails with
 * "Call failed"; a fixed 35 s sleep from the kill was not enough, because the
 * breaker opens on the LAST failure (retries keep failing until the SFU is
 * back), not at the kill.
 *
 * platform-api's /health does not report the breaker, so this reads it the
 * way a call does: GET /api/video/sessions/:id/recording goes through the
 * breaker (a 503 while it is open, 502/504 while the SFU is still down) and,
 * once the reset has passed, is the half-open probe whose success closes it.
 * Any session record of `lobby` serves — it never changes state.
 */
async function waitForSfuBreakerClosed(user: UserHandle, lobby: string, sessionId?: string): Promise<void> {
  await restoreSfu();
  const sid = sessionId
    ?? (await new DdbVerifier().listVideoSessions(lobby)).map((r) => r.sessionId).find((v): v is string => typeof v === 'string');
  // No call has ever been made in this lobby this run: nothing to probe with,
  // and the breaker was last exercised elsewhere. The SFU is up; go on.
  if (!sid) return;
  await expect.poll(async () => {
    const r = await fetch(
      `http://localhost:13001/api/video/sessions/${sid}/recording?lobbyName=${encodeURIComponent(lobby)}`,
      { headers: { Authorization: `Bearer ${devToken(user.userId)}` } },
    ).catch(() => null);
    return r?.status ?? 0;
  }, { timeout: 90_000, intervals: [1_000], message: "platform-api's SFU breaker closed (a video call reaches LVS)" }).toBeLessThan(500);
}
/** A dev bearer platform-api accepts for `userId` (SKIP_AUTH dev stack). */
function devToken(userId: string): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=/g, '');
  return `eyJhbGciOiJub25lIn0.${b64({ sub: userId, email: `${userId}@local.dev`, org_id: 'dev-org', exp: 9999999999 })}.dev`;
}

test.describe('calls/chat-call-shelf', () => {
  test.setTimeout(150_000);

  test('A1: a DM call docks as the shelf above the composer on both sides, and the wire stays quiet', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    const sfu = new SfuVerifier();
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      const recHank = await GatewayFrameRecorder.attach(hank.context, hank.page);
      const recCarol = await GatewayFrameRecorder.attach(carol.context, carol.page);

      const t0 = Date.now();
      await hank.page.getByTestId('dm-thread-video-call').click();
      await recHank.waitFor('call.invite', { since: t0 });
      await recCarol.waitFor('call.invite', { since: t0 });
      await new Hangout(carol.page).acceptIncomingCall();
      const accepted = await recHank.waitFor('call.accepted', { since: t0, timeoutMs: 15_000 });

      // The caller's shelf lands within 1 s of `accepted`.
      await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 5_000 });
      expect(Date.now() - accepted.t, 'shelf ≤ 1 s after accepted').toBeLessThanOrEqual(1_000);
      await carol.page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 });

      for (const [me, other] of [[hank, carol], [carol, hank]] as const) {
        const dock = me.page.getByTestId('chat-panel-dock-slot');
        // The shelf is in the chat panel's dock slot, and the slot sits
        // directly on top of the composer.
        await expect(dock.getByTestId('call-dock')).toBeVisible();
        const touching = await me.page.evaluate(() => {
          const slot = document.querySelector('[data-testid="chat-panel-dock-slot"]');
          const composer = document.querySelector('[data-testid="chat-panel-composer-slot"]');
          if (!slot || !composer) return false;
          return slot.nextElementSibling === composer
            && Math.abs(slot.getBoundingClientRect().bottom - composer.getBoundingClientRect().top) <= 1;
        });
        expect(touching, 'dock slot directly above the composer').toBe(true);
        await expect(me.page.getByTestId('call-dock-title')).toContainText(other.displayName);
        await expect(me.page.getByTestId('call-dock-meta')).toContainText('2 people');
      }

      // The call goes both ways: a remote tile on each shelf.
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 15_000 }).toBe(1);
      await expect.poll(() => shelfRemoteCount(carol.page), { timeout: 15_000 }).toBe(1);

      // The clock runs from the accept.
      const c1 = await shelfClockSeconds(hank.page);
      expect(c1).toBeGreaterThanOrEqual(0);
      expect(c1).toBeLessThanOrEqual(Math.ceil((Date.now() - accepted.t) / 1000) + 1);
      await hank.page.waitForTimeout(3_000);
      expect(await shelfClockSeconds(hank.page)).toBeGreaterThan(c1);

      // Frame order: invite → accepted → the callee's roster announcement.
      await recHank.waitFor('call.user-status', { since: accepted.t, timeoutMs: 10_000 });

      // Quiet wire while docked: no `call.status` echo (≤ 6/min; 30 s ⇒ ≤ 3).
      const holdFrom = Date.now();
      await hank.page.waitForTimeout(30_000);
      for (const rec of [recHank, recCarol]) {
        expect(rec.select('call.status', holdFrom).length, 'call.status frames in 30 s docked').toBeLessThanOrEqual(3);
      }

      // SFU: one session with both publishers.
      const ch = await sfu.channelForLobby(dmLobby(hank, carol));
      expect(ch, 'SFU channel for the DM lobby').not.toBeNull();
      await expect.poll(async () => {
        const s = await sfu.channelState(ch!.arn);
        return s.producers.filter((p) => p.kind === 'video').length;
      }, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

      await recHank.detach();
      await recCarol.detach();
    } finally {
      await cleanup(pair);
    }
  });

  test('A3: pop out keeps the same streams; leaving and returning re-docks once', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      // A message keeps the DM in the rail while another view is open.
      const input = hank.page.getByTestId('chat-panel').locator('[contenteditable="true"]').first();
      await input.click();
      await input.pressSequentially(`shelf a3 ${Date.now().toString(36)}`);
      await input.press('Enter');
      await startDmCall(hank, carol);
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 15_000 }).toBe(1);
      await hank.page.waitForTimeout(2_000);

      const docked = await overlayStreamIds(hank.page);
      expect(docked.length).toBe(2);

      // Count every chrome the overlay takes from here on.
      await hank.page.evaluate(() => {
        const w = window as unknown as { __chrome: string[] };
        const read = () => document.querySelector('[data-testid="hangout-overlay"]')?.getAttribute('data-chrome') ?? 'floating';
        w.__chrome = [read()];
        new MutationObserver(() => {
          const now = read();
          if (now !== w.__chrome[w.__chrome.length - 1]) w.__chrome.push(now);
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-chrome'] });
      });

      await hank.page.getByTestId('call-dock-popout').click();
      await expect(hank.page.locator(SHELF)).toHaveCount(0);
      await expect(hank.page.getByTestId('hangout-overlay')).toHaveCount(1);
      expect(await overlayStreamIds(hank.page), 'same MediaStreams after pop-out').toEqual(docked);

      // Leave the conversation, then come back to it.
      await hank.page.getByTestId('dm-rail-shelf-activity').click();
      await hank.page.waitForTimeout(1_500);
      await expect(hank.page.locator(SHELF)).toHaveCount(0);
      await hank.page
        .locator('li', { has: hank.page.getByTestId(`dm-rail-list-row-menu-chat:${dmLobby(hank, carol)}`) })
        .getByTestId('conversation-row')
        .click();
      await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 });
      await hank.page.waitForTimeout(5_000);

      const chromes = await hank.page.evaluate(() => (window as unknown as { __chrome: string[] }).__chrome);
      // shelf → floating (pop-out) → shelf (return): two transitions, no flapping.
      expect(chromes, `chrome transitions: ${chromes.join(' → ')}`).toEqual(['shelf', 'floating', 'shelf']);
      expect(await overlayStreamIds(hank.page), 'same MediaStreams after re-dock').toEqual(docked);
    } finally {
      await cleanup(pair);
    }
  });

  test('A4: the call side pane opens beside the shelf, follows the URL both ways, and never undocks it', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    const page = hank.page;
    const panelParam = () => new URL(page.url()).searchParams.get('panel');
    const pane = page.getByTestId('chat-call-side-panel');
    const stillDocked = async () => {
      await expect(page.locator(SHELF)).toHaveCount(1);
      await expect(page.getByTestId('chat-panel-dock-slot').getByTestId('call-dock')).toBeVisible();
    };
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      await startDmCall(hank, carol);
      const dock = page.getByTestId('call-dock');

      // Every shelf destination: People, the gear (Devices), and the extras' toggles.
      const opens: Array<[string, string]> = [
        ['call-dock-people', 'people'],
        ['call-dock-settings', 'devices'],
        ['call-chat-open', 'chat'],
        ['media-effects-open', 'effects'],
      ];
      // People and Devices are the dock's own People button and gear; the
      // extras' toggles do not repeat them.
      await expect(dock.getByTestId('call-dock-extras').getByTestId('call-people-open')).toHaveCount(0);
      await expect(dock.getByTestId('call-dock-extras').getByTestId('call-side-panel-open-devices')).toHaveCount(0);
      for (const [control, tab] of opens) {
        await dock.getByTestId(control).click();
        await expect.poll(panelParam, { message: `${control} → ?panel=call:${tab}` }).toBe(`call:${tab}`);
        await expect(pane).toBeVisible();
        await expect(pane.getByTestId(`call-side-panel-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
        await stillDocked();
      }

      // Pane → URL.
      await pane.getByTestId('call-side-panel-tab-people').click();
      await expect.poll(panelParam).toBe('call:people');
      await pane.getByTestId('call-side-panel-tab-chat').click();
      await expect.poll(panelParam).toBe('call:chat');
      // URL → pane (history).
      await page.goBack();
      await expect.poll(panelParam).toBe('call:people');
      await expect(pane.getByTestId('call-side-panel-tab-people')).toHaveAttribute('aria-selected', 'true');
      await stillDocked();

      // Closing the pane leaves the shelf where it is.
      await pane.getByTestId('call-side-panel-close').click();
      await expect.poll(panelParam).toBeNull();
      await expect(pane).toHaveCount(0);
      await stillDocked();

      // Another view of the conversation (Documents) has no composer and no
      // dock slot: the call floats there instead of docking out of sight, and
      // comes back to the shelf on Chat. A document opened beside the chat
      // keeps the shelf. The view tabs carry no testid yet, so these steps go
      // by role.
      await page.getByTestId('dm-thread-header').getByRole('tab', { name: /^Documents/ }).click();
      await expect(page.locator(SHELF)).toHaveCount(0);
      await expect(page.getByTestId('hangout-overlay')).toBeVisible();
      await page.getByTestId('channel-documents-create').click();
      await expect.poll(() => new URL(page.url()).searchParams.get('doc')).not.toBeNull();
      await page.getByTestId('dm-thread-header').getByRole('tab', { name: /^Chat/ }).click();
      await page.locator(SHELF).waitFor({ state: 'attached', timeout: 10_000 });
      await stillDocked();
    } finally {
      await cleanup(pair);
    }
  });

  test('A6: leaving from the shelf removes it, keeps the composer, ends the card, frees the SFU seat', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const hank = pair.a;
    const carol = pair.b;
    const sfu = new SfuVerifier();
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      await startDmCall(hank, carol);
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 15_000 }).toBe(1);

      const ch = await sfu.channelForLobby(dmLobby(hank, carol));
      expect(ch).not.toBeNull();
      await expect.poll(async () => (await sfu.channelState(ch!.arn)).participantIds.length, { timeout: 30_000 }).toBe(2);

      // The host ending for everyone is not offered on a conversation shelf.
      await expect(hank.page.getByTestId('call-dock-end-for-everyone')).toHaveCount(0);

      const t = Date.now();
      await leaveFromShelf(carol.page);

      // The leaver: no shelf, no overlay, the composer is still there.
      await expect(carol.page.locator(SHELF)).toHaveCount(0);
      await expect(carol.page.getByTestId('hangout-overlay')).toHaveCount(0);
      await expect(carol.page.getByTestId('chat-panel-composer-slot')).toBeVisible();

      // The other side: the tile is gone within 3 s (the call ends with it).
      await expect.poll(() => shelfRemoteCount(hank.page), { timeout: 3_000 }).toBe(0);
      expect(Date.now() - t).toBeLessThanOrEqual(3_500);

      // The DM's card says the call ended, on both sides.
      for (const u of [hank, carol]) {
        const card = u.page.getByTestId('call-activity-card').last();
        await expect(card).toBeVisible({ timeout: 10_000 });
        await expect(u.page.getByTestId('call-activity-card-live')).toHaveCount(0, { timeout: 10_000 });
        await expect(u.page.getByTestId('call-activity-card-join')).toHaveCount(0);
      }

      // The SFU lets the seats go.
      await expect.poll(async () => {
        const live = await sfu.channelForLobby(dmLobby(hank, carol));
        if (!live) return 0;
        return (await sfu.channelState(live.arn)).participantIds.length;
      }, { timeout: 30_000 }).toBe(0);
    } finally {
      await cleanup(pair);
    }
  });

  test('A11: a ring reads "Calling <name>…" with no clock or count, then 2 people from the accept', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const { a: hank, b: carol } = pair;
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      const rec = await GatewayFrameRecorder.attach(hank.context, hank.page);
      const t0 = Date.now();
      await hank.page.getByTestId('dm-thread-video-call').click();
      await hank.page.locator(SHELF).waitFor({ state: 'attached', timeout: 15_000 });
      await new Hangout(carol.page).acceptButton.waitFor({ timeout: 15_000 });
      await hank.page.waitForTimeout(2_500);
      const dock = hank.page.getByTestId('call-dock');
      await expect(dock).toHaveAttribute('data-phase', 'calling');
      const meta = await hank.page.getByTestId('call-dock-meta').innerText();
      expect(meta).toContain(`Calling ${carol.displayName}`);
      expect(meta, 'no clock while ringing').not.toMatch(/\d+:\d\d/);
      expect(meta, 'no head count while ringing').not.toMatch(/person|people/);
      await expect(hank.page.getByTestId('call-dock-leave')).toContainText('Cancel');
      await expect(hank.page.getByTestId('call-dock-share')).toBeDisabled();

      await new Hangout(carol.page).acceptIncomingCall();
      await rec.waitFor('call.accepted', { since: t0, timeoutMs: 15_000 });
      // From the accept: "2 people", a clock from 00:00, never "1 person".
      const seen: string[] = [];
      for (let i = 0; i < 12; i++) {
        seen.push(await hank.page.getByTestId('call-dock-meta').innerText());
        await hank.page.waitForTimeout(150);
      }
      expect(seen.filter((m) => /1 person/.test(m)), `metas after accept: ${seen.join(' | ')}`).toEqual([]);
      await expect(hank.page.getByTestId('call-dock-meta')).toContainText('2 people');
      expect(await shelfClockSeconds(hank.page)).toBeLessThanOrEqual(3);
      await rec.detach();
    } finally {
      await cleanup(pair);
    }
  });

  test('A15: hanging up with the SFU down clears LIVE and the card within 3 s; the record ends when the SFU is back', async ({ browser }) => {
    test.skip(!!process.env.CI, 'kills the host SFU (local Tilt stack only)');
    test.setTimeout(360_000);
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const { a: hank, b: carol } = pair;
    const ends: Array<{ status: number; url: string }> = [];
    let killedAt = 0;
    hank.page.on('response', (r) => { if (/\/api\/video\/sessions\/[^/]+\/end/.test(r.url())) ends.push({ status: r.status(), url: r.url() }); });
    try {
      // Never start inside an earlier outage's breaker window (A14 runs just
      // before this file): the call would fail to be created, not hang up.
      await waitForSfuBreakerClosed(hank, dmLobby(hank, carol));
      await openDm(carol, hank);
      await openDm(hank, carol);
      await startDmCall(hank, carol);
      await expect(hank.page.getByTestId('call-dock-meta')).toContainText('2 people', { timeout: 15_000 });
      const peerOfHank = carol.displayName.split(' ')[0];
      const peerOfCarol = hank.displayName.split(' ')[0];
      await expect.poll(async () => (await liveState(hank.page, peerOfHank)).rowLive, { timeout: 30_000 }).toBe(true);
      // The outage must hit an ESTABLISHED call. Killing the SFU the moment
      // the row read LIVE caught it mid-setup ~1 run in 4: carol's client was
      // still subscribing (it hit the dead SFU and sent /end at once), and
      // hank's Leave went out as a ring `cancelled`, so neither side's LIVE
      // was cleared by a hang-up. Both shelves on 2 people, both seats on the
      // SFU, and a running clock first.
      await expect(carol.page.getByTestId('call-dock-meta')).toContainText('2 people', { timeout: 15_000 });
      const sfu = new SfuVerifier();
      const ch = await sfu.channelForLobby(dmLobby(hank, carol));
      expect(ch, 'SFU channel for the DM lobby').not.toBeNull();
      await expect.poll(async () => (await sfu.channelState(ch!.arn)).participantIds.length, { timeout: 30_000 }).toBe(2);
      await expect.poll(() => shelfClockSeconds(hank.page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);

      killSfu();
      killedAt = Date.now();
      await hank.page.waitForTimeout(3_000);
      await leaveFromShelf(hank.page);
      const t = Date.now();
      await expect.poll(async () => {
        const h = await liveState(hank.page, peerOfHank);
        const c = await liveState(carol.page, peerOfCarol);
        return !h.rowLive && h.cardLive === 0 && !c.rowLive && c.cardLive === 0;
      }, { timeout: 3_000, intervals: [100] }).toBe(true);
      expect(Date.now() - t).toBeLessThanOrEqual(3_000);
      expect(ends[0]?.status, 'platform-api answers the hang-up even with the SFU down').toBe(200);

      await restoreSfu();
      const sid = /sessions\/([^/]+)\/end/.exec(ends[0].url)![1];
      const lobby = dmLobby(hank, carol);
      await expect.poll(async () => {
        const r = await fetch(`http://localhost:13001/api/video/sessions/${sid}?lobbyName=${encodeURIComponent(lobby)}`, { headers: { Authorization: `Bearer ${devToken(hank.userId)}` } });
        return ((await r.json().catch(() => null)) as { status?: string } | null)?.status ?? null;
      }, { timeout: 90_000, intervals: [2_000], message: 'platform record reconciled to ended' }).toBe('ended');
    } finally {
      // This outage opened the breaker; leave it closed for the next test
      // (A16 creates a call at once).
      const sid = ends[0] ? /sessions\/([^/]+)\/end/.exec(ends[0].url)?.[1] : undefined;
      if (killedAt) await waitForSfuBreakerClosed(hank, dmLobby(hank, carol), sid);
      else await restoreSfu();
      await cleanup(pair);
    }
  });

  test('A16: reload + Reconnect rejoins the same call — the card stays live past the rejoin grace', async ({ browser }) => {
    test.setTimeout(180_000);
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    const { a: hank, b: carol } = pair;
    try {
      await openDm(carol, hank);
      await openDm(hank, carol);
      const rec = await GatewayFrameRecorder.attach(hank.context, hank.page);
      await startDmCall(hank, carol);
      await expect(hank.page.getByTestId('call-dock-meta')).toContainText('2 people', { timeout: 15_000 });
      await carol.page.reload();
      await carol.page.getByTestId('resume-call-reconnect').click({ timeout: 20_000 });
      await carol.page.locator(SHELF).waitFor({ state: 'attached', timeout: 20_000 });
      const t = Date.now();
      // The gateway's rejoin grace is 30 s: past it, the call is still live.
      await hank.page.waitForTimeout(36_000);
      expect(rec.select('call.ended', t - 10_000), 'no ended frame for the call').toHaveLength(0);
      for (const u of [hank, carol]) {
        await expect(u.page.getByTestId('call-activity-card-live').last()).toBeVisible();
        await expect(u.page.getByTestId('call-dock-meta')).toContainText('2 people');
      }
      await rec.detach();
    } finally {
      await cleanup(pair);
    }
  });
});
