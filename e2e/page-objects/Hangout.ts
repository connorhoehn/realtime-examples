import type { Page, Locator } from '@playwright/test';

/**
 * Hangout — drives a call from the places the app starts one today, and
 * reads the call chrome (HangoutOverlay.tsx) whichever form it takes.
 *
 * Entry points (2026-09): the header "Start hangout" button and the
 * per-person presence 📞 are gone (15cf3dd8). A call starts from the
 * conversation it belongs to:
 *   - a DM or group DM: the thread header's `dm-thread-video-call` /
 *     `dm-thread-audio-call` (ConversationSurface, testId `dm-thread`).
 *     Once someone in the conversation is on a call they read "Join the
 *     call …" and join it instead of ringing.
 *   - a room: the room header's single `dm-thread-call` (a room decides
 *     audio vs video itself).
 *   - the callee answers from `incoming-call-toast`.
 * On the conversation, the call docks as the shelf above the composer
 * (`[data-testid="hangout-overlay"][data-chrome="shelf"]`); anywhere else
 * — or after "Pop out" — it is the floating overlay with the tile grid.
 *
 * The older specs were written against the floating chrome (remote-tile,
 * spotlight, the tile grid), so `openHangout` pops the caller's call out
 * by default; pass `{ chrome: 'shelf' }` to stay docked. The readers below
 * (getRemoteTiles, hangUp) understand both.
 */
export interface RemoteTile {
  name: string;
  hasVideo: boolean;
  hasAudio: boolean;
  isAvatar: boolean;
}

export interface SpotlightContent {
  type: 'screen' | 'camera' | null;
  sourceUserName?: string;
}

/** Someone to call: a userId (`dev-…`) or anything carrying one (UserHandle). */
export type CallPeer = string | { userId: string };

export interface OpenCallOptions {
  /** Where the caller's call should end up. `floating` (default) pops the
   *  shelf out so the tile grid the older specs read is on screen. */
  chrome?: 'floating' | 'expanded' | 'shelf';
}

const SHELF = '[data-testid="hangout-overlay"][data-chrome="shelf"]';

function peerIds(to: CallPeer | CallPeer[]): string[] {
  return (Array.isArray(to) ? to : [to]).map((p) => (typeof p === 'string' ? p : p.userId));
}

/** The lobby a DM (or group DM) call lives in: `dm:<sorted member ids>`. */
export function dmLobbyName(...members: CallPeer[]): string {
  return `dm:${peerIds(members).sort().join(':')}`;
}

export class Hangout {
  constructor(public readonly page: Page) {}

  /** The hangout overlay root. */
  get overlay(): Locator {
    return this.page.locator(
      '[data-testid="hangout-overlay"], [role="dialog"][aria-label*="hangout" i]'
    ).first();
  }

  /** The local user's self-view tile (ParticipantTile data-testid="local-tile"). */
  get localTile(): Locator {
    return this.overlay.locator('[data-testid="local-tile"]').first();
  }

  /** True when the local tile is currently rendering its avatar fallback
   *  (data-track-kind="avatar") rather than a live video element. */
  async isLocalAvatar(): Promise<boolean> {
    const tile = this.localTile;
    if ((await tile.count()) === 0) return false;
    const kind = await tile.getAttribute('data-track-kind');
    return kind === 'avatar';
  }

  /** The DM / group-DM header's video call button ("Start a video call",
   *  or "Join the call with video" once someone here is on a call). */
  get startVideoButton(): Locator {
    return this.page.getByTestId('dm-thread-video-call');
  }

  /** The DM / group-DM header's audio call button. */
  get startAudioButton(): Locator {
    return this.page.getByTestId('dm-thread-audio-call');
  }

  /** A room header's single call button (the room picks audio vs video). */
  get roomCallButton(): Locator {
    return this.page.getByTestId('dm-thread-call');
  }

  /** The shelf form of the call (docked above the composer). */
  get shelf(): Locator {
    return this.page.locator(SHELF);
  }

  /** `?as=` of the current tab, so a navigation keeps the same identity
   *  even in a page that never stored one. */
  private asSuffix(): string {
    try {
      const as = new URL(this.page.url()).searchParams.get('as');
      return as ? `?as=${encodeURIComponent(as)}` : '';
    } catch {
      return '';
    }
  }

  /** Opens the DM (one peer) or group DM (several) with `to`. */
  async openDm(to: CallPeer | CallPeer[]): Promise<void> {
    const ids = peerIds(to);
    await this.page.goto(`/social/chat/dm/${ids.join(',')}${this.asSuffix()}`);
    await this.page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20_000 });
  }

  /**
   * Waits until the open DM's header offers to JOIN a call (someone in the
   * conversation is on one) rather than start a ring — today's stand-in
   * for the removed presence row's "Join <name>'s call". Open the DM
   * BEFORE the call starts: the header learns about other people's calls
   * from live `user-status` broadcasts, which a freshly loaded page missed.
   */
  async waitForJoinOffer(timeoutMs = 25_000): Promise<void> {
    await this.page.waitForFunction(
      () => /join/i.test(document.querySelector('[data-testid="dm-thread-video-call"]')?.getAttribute('aria-label') ?? ''),
      undefined,
      { timeout: timeoutMs },
    );
  }

  /** Opens a room's conversation (`room:<slug>`). */
  async openRoom(slug: string): Promise<void> {
    await this.page.goto(`/social/chat/c/room:${encodeURIComponent(slug)}${this.asSuffix()}`);
    await this.roomCallButton.waitFor({ state: 'visible', timeout: 20_000 });
  }

  /** The lobby the mounted call is in (`data-lobby-name` on the overlay). */
  async lobbyName(): Promise<string | null> {
    return this.page.locator('[data-testid="hangout-overlay"]').first().getAttribute('data-lobby-name', { timeout: 5_000 }).catch(() => null);
  }

  /** Pops a docked call out to the floating overlay. No-op when the call
   *  is not on the shelf. */
  async popOut(): Promise<void> {
    if ((await this.shelf.count()) === 0) return;
    await this.page.getByTestId('call-dock-popout').click({ timeout: 10_000 });
    await this.shelf.waitFor({ state: 'detached', timeout: 10_000 });
    await this.overlay.waitFor({ state: 'attached', timeout: 10_000 });
  }

  private async settle(opts: OpenCallOptions): Promise<void> {
    await this.overlay.waitFor({ state: 'attached', timeout: 15_000 });
    const chrome = opts.chrome ?? 'floating';
    if (chrome !== 'shelf') await this.keepFloating();
    if (chrome === 'expanded') await this.expand();
  }

  /** The floating widget → the expanded window (full control bar: screen
   *  share, "<n> in call", the spotlight). No-op when already expanded. */
  async expand(): Promise<void> {
    const overlay = this.page.locator('[data-testid="hangout-overlay"]').first();
    if ((await overlay.getAttribute('data-chrome').catch(() => null)) === 'expanded') return;
    const btn = this.page.getByTestId('call-widget-expand-button');
    if (await btn.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await btn.click();
      await this.page.locator('[data-testid="hangout-overlay"][data-chrome="expanded"]').waitFor({ timeout: 10_000 });
    }
  }

  /**
   * Picks one media effect (`effects-filter-bw`, `effects-bg-blur`, …).
   * Effects are previewed first and go live on Apply, so a pick is the
   * tile plus Apply. Opens the Effects tab when it is not showing.
   */
  async applyEffect(testId: string): Promise<void> {
    const tile = this.page.locator(`[data-testid="${testId}"]`).first();
    if (!(await tile.isVisible().catch(() => false))) {
      await this.page.locator('[data-testid="media-effects-open"]').first().click();
    }
    await tile.click({ timeout: 5_000 });
    const apply = this.page.getByTestId('media-effects-preview-apply');
    if (await apply.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await apply.click({ timeout: 5_000 });
    }
  }

  /** Pops the call out and makes sure it stays out: a room call mounts
   *  floating for a beat and docks once the join settles, so one look is
   *  not enough. Returns once the call has been off the shelf for 1.5 s. */
  async keepFloating(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let offSince = Date.now();
    while (Date.now() < deadline) {
      if ((await this.shelf.count()) > 0) {
        await this.popOut();
        offSince = Date.now();
      } else if (Date.now() - offSince >= 1_500) {
        return;
      }
      await this.page.waitForTimeout(150);
    }
  }

  /** "Accept" / "Join" button on the incoming-call toast. Scoped to the
   *  toast: a page-level role query collides with the ActiveCallBanner's
   *  "Join call" (strict-mode multi-match) whenever both affordances
   *  briefly coexist. */
  get acceptButton(): Locator {
    // `.first()` on BOTH halves. `incoming-call-toast` is emitted on two
    // NESTED nodes — our wrapper in IncomingCallToast.tsx (which carries
    // data-call-id) and again on CallStartedBanner's own root inside it
    // (ui-components). Without the outer .first() the locator resolves 2
    // elements; without the inner one the same button is matched twice
    // through both ancestors. Either way: strict-mode violation on click.
    // Fixing the duplicate at source needs a ui-components change — see
    // the handoff note in the calls e2e README.
    return this.page
      .locator('[data-testid="incoming-call-toast"]')
      .first()
      .getByRole('button', { name: /(accept|join|answer)/i })
      .first();
  }

  /** The knock request toast ("<name> wants to join this call"). */
  get knockToast(): Locator {
    return this.page.locator('[data-testid="knock-request-toast"]').first();
  }

  /** The busy variant of an incoming invite (you're already in a call). */
  get busyToast(): Locator {
    return this.page.locator('[data-testid="busy-invite-toast"]').first();
  }

  /** The explicit "Call ended" terminal notice. */
  get callEndedNotice(): Locator {
    return this.page.locator('[data-testid="call-ended-notice"]').first();
  }

  /** Hang-up button inside the overlay. */
  get hangUpButton(): Locator {
    return this.overlay.getByRole('button', { name: /(hang up|leave|end call)/i });
  }

  /** Camera toggle button. */
  get cameraButton(): Locator {
    return this.overlay.getByRole('button', {
      name: /(turn (on|off) camera|toggle camera|camera (on|off))/i,
    });
  }

  /** Microphone toggle button. */
  get micButton(): Locator {
    return this.overlay.getByRole('button', {
      name: /(mute|unmute|microphone)/i,
    });
  }

  /** Screen-share start button. */
  get screenShareButton(): Locator {
    return this.overlay.getByRole('button', {
      name: /(share screen|start screen share|screenshare)/i,
    });
  }

  /** Screen-share stop button (appears once sharing). */
  get stopScreenShareButton(): Locator {
    return this.overlay.getByRole('button', {
      name: /(stop sharing|stop screen share)/i,
    });
  }

  /**
   * Starts a video call from the DM header: rings `to` (one peer → their
   * DM, several → the group DM, which rings everyone in it). Without `to`
   * the call starts from whatever conversation is already open.
   */
  async openHangout(to?: CallPeer | CallPeer[], opts: OpenCallOptions = {}): Promise<void> {
    if (to !== undefined) await this.openDm(to);
    await this.startVideoButton.click({ timeout: 15_000 });
    await this.settle(opts);
  }

  /** The audio twin of openHangout (the header's audio button). */
  async openAudioCall(to?: CallPeer | CallPeer[], opts: OpenCallOptions = {}): Promise<void> {
    if (to !== undefined) await this.openDm(to);
    await this.startAudioButton.click({ timeout: 15_000 });
    await this.settle(opts);
  }

  /** The app header's one Call control (opens the people picker). */
  get callToolbarButton(): Locator {
    return this.page.getByTestId('start-call-button');
  }

  /** Clicks through to the shared `global-hangout` lobby — the header Call
   *  picker's "Open the shared hangout instead" (the ambient lobby the
   *  removed "Start hangout" button opened). Does not wait for the call:
   *  a spec driving a failure path reads whatever comes up. */
  async clickSharedHangout(): Promise<void> {
    await this.callToolbarButton.click({ timeout: 15_000 });
    await this.page.getByTestId('call-picker-open-hangout').click({ timeout: 10_000 });
  }

  /** Opens the shared `global-hangout` lobby from the header Call picker. */
  async openSharedHangout(opts: OpenCallOptions = {}): Promise<void> {
    await this.clickSharedHangout();
    await this.settle(opts);
  }

  /** Enters a room's call from the room header. */
  async openRoomCall(slug: string, opts: OpenCallOptions = {}): Promise<void> {
    await this.openRoom(slug);
    await this.roomCallButton.click({ timeout: 15_000 });
    await this.settle(opts);
  }

  /** Accepts an incoming-call toast. */
  async acceptIncomingCall(opts: { chrome?: 'floating' | 'expanded' | 'shelf' | 'as-is' } = {}): Promise<void> {
    await this.acceptButton.waitFor({ state: 'visible', timeout: 15_000 });
    await this.acceptButton.click();
    await this.overlay.waitFor({ state: 'attached', timeout: 15_000 });
    // Answering on the conversation docks the call; the older specs read
    // the floating grid, so they ask for it. Default: leave it where it is.
    if (opts.chrome === 'floating' || opts.chrome === 'expanded') await this.keepFloating();
    if (opts.chrome === 'expanded') await this.expand();
  }

  /** Hangs up and dismisses the overlay. Fail-fast contract: an
   *  already-closed overlay (test hung up mid-spec, or the call ended)
   *  is a no-op — the old unconditional click() waited the FULL test
   *  timeout for a button that no longer exists, turning every passing
   *  spec with a hangUp-in-finally into a 60s timeout. */
  async hangUp(): Promise<boolean> {
    if ((await this.overlay.count()) === 0) return false; // already closed
    let clicked = true;
    await this.hangUpButton.first().click({ timeout: 5_000 }).catch(() => {
      // Button vanished between the count and the click — same no-op.
      clicked = false;
    });
    await this.confirmLeave();
    await this.overlay.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {
      // Some flows route the overlay to a "Call ended" terminal state
      // rather than fully unmounting — that's fine.
    });
    return clicked;
  }

  /** hangUp() that REFUSES to be a silent no-op.
   *
   *  The lenient contract above exists for `finally` blocks, but a gate
   *  whose whole subject is "what happens when someone hangs up" must
   *  fail loudly if the click never landed. It used to be possible for
   *  every such spec to pass without a single hang-up occurring: the
   *  expanded chrome carried no `hangout-overlay` testid, so `overlay`
   *  resolved to nothing and hangUp() returned at the first line. */
  async hangUpOrThrow(): Promise<void> {
    if ((await this.overlay.count()) === 0) {
      throw new Error('Hangout.hangUpOrThrow: no overlay mounted — nothing to hang up');
    }
    await this.hangUpButton.first().click({ timeout: 5_000 });
    await this.confirmLeave();
    await this.overlay.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  }

  /** The shelf asks "leave or end for everyone" only when there is a
   *  choice to make; answer Leave when it does. */
  private async confirmLeave(): Promise<void> {
    const confirm = this.page.getByTestId('call-dock-leave-confirm-leave');
    if (await confirm.isVisible({ timeout: 750 }).catch(() => false)) {
      await confirm.click({ timeout: 2_000 }).catch(() => {});
    }
  }

  async toggleCamera(): Promise<void> {
    await this.cameraButton.click();
  }

  async toggleMute(): Promise<void> {
    await this.micButton.click();
  }

  async startScreenShare(): Promise<void> {
    // The compact widget has no share control; the expanded window does.
    if (!(await this.screenShareButton.first().isVisible().catch(() => false))) await this.expand();
    await this.screenShareButton.click();
  }

  async stopScreenShare(): Promise<void> {
    await this.stopScreenShareButton.click();
  }

  /**
   * Returns one entry per remote-peer tile currently mounted in the
   * overlay grid. `hasVideo` is true when the underlying <video> has a
   * non-null srcObject AND non-zero videoWidth (i.e. the stream has at
   * least one frame). `isAvatar` is true when the tile renders an
   * avatar placeholder in place of a <video>.
   */
  async getRemoteTiles(): Promise<RemoteTile[]> {
    return this.page.evaluate(() => {
      const overlay = document.querySelector(
        '[data-testid="hangout-overlay"], [role="dialog"][aria-label*="hangout" i]'
      );
      if (!overlay) return [];

      // Prefer the explicit remote-tile testid (ParticipantTile.tsx already
      // emits data-testid="remote-tile" for non-local tiles + "local-tile"
      // for the self-view). Fall back to legacy heuristics for any layout
      // that hasn't yet adopted ParticipantTile.
      let tiles = Array.from(
        overlay.querySelectorAll('[data-testid="remote-tile"]'),
      );
      if (tiles.length === 0) {
        // The shelf (CallDock) renders its own tiles: `call-tile-<id>`,
        // with `data-is-local` / `data-peer-name` / `data-track-kind`.
        tiles = Array.from(
          overlay.querySelectorAll('[data-testid="call-dock-tiles"] [data-testid^="call-tile-"]'),
        ).filter((e) => {
          const id = e.getAttribute('data-testid') ?? '';
          return id !== 'call-tile-row' && !id.endsWith('-ring') && e.getAttribute('data-is-local') !== 'true';
        });
      }
      if (tiles.length === 0) {
        const legacy = '[data-peer-id]:not([data-is-local="true"]), .hangout-tile';
        tiles = Array.from(overlay.querySelectorAll(legacy));
      }
      if (tiles.length === 0) {
        // Last-ditch fallback: any <video> outside the local-self-view
        // (assumed first <video>) is treated as a remote tile parent.
        const videos = Array.from(overlay.querySelectorAll('video'));
        tiles = videos.slice(1).map((v) => v.closest('div') ?? v);
      }

      return tiles.map((el) => {
        const trackKind = el.getAttribute('data-track-kind');
        const name =
          el.getAttribute('data-peer-name') ??
          el.getAttribute('aria-label') ??
          (el.querySelector('[data-peer-name], .peer-name')?.textContent ??
            '').trim() ??
          '';
        const video = el.querySelector('video') as HTMLVideoElement | null;
        const audio = el.querySelector('audio') as HTMLAudioElement | null;
        // Honor the explicit data-track-kind hint when ParticipantTile
        // sets it (avatar branch renders no <video> element at all).
        const hasVideo = trackKind === 'avatar'
          ? false
          : !!video && !!video.srcObject && video.videoWidth > 0;
        const hasAudio =
          (!!video && !!video.srcObject) || (!!audio && !!audio.srcObject);
        const isAvatar = trackKind === 'avatar' || !hasVideo;
        return { name, hasVideo, hasAudio, isAvatar };
      });
    });
  }

  /**
   * Returns the dominant spotlight content (the large central tile when
   * one peer is screen-sharing or pinned). Returns `{type:null}` when no
   * spotlight is active (grid view).
   */
  async getSpotlightContent(): Promise<SpotlightContent> {
    return this.page.evaluate(() => {
      const spotlight = document.querySelector(
        '[data-testid="hangout-spotlight"], [data-spotlight], .hangout-spotlight'
      );
      if (!spotlight) return { type: null };
      const isScreen =
        spotlight.getAttribute('data-spotlight-type') === 'screen' ||
        !!spotlight.querySelector('[data-track-kind="screen"]');
      const name =
        spotlight.getAttribute('data-spotlight-user') ??
        spotlight.querySelector('[data-peer-name]')?.textContent ??
        undefined;
      return {
        type: isScreen ? 'screen' : 'camera',
        sourceUserName: name ?? undefined,
      };
    });
  }

  /**
   * Polls getRemoteTiles() until at least `n` tiles render. Useful at
   * the top of a multi-user test before asserting per-tile state.
   */
  async waitForRemoteCount(n: number, timeoutMs = 20_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const tiles = await this.getRemoteTiles();
      if (tiles.length >= n) return;
      await this.page.waitForTimeout(250);
    }
    const finalCount = (await this.getRemoteTiles()).length;
    throw new Error(
      `Hangout.waitForRemoteCount: expected ≥${n} remote tiles, saw ${finalCount} after ${timeoutMs}ms`
    );
  }

  /** "Add people to this call" trigger. The two chromes reach it
   *  differently: the docked widget renders CallControls' own in-row
   *  button (`add-participant-button`, the library's testid), while the
   *  expanded stage passes our own control into MediaControlsBar's
   *  extras slot (`invite-to-call-open`). Only one chrome is mounted at
   *  a time; .first() covers the transition frame. */
  get inviteOpenButton(): Locator {
    return this.overlay
      .locator('[data-testid="invite-to-call-open"], [data-testid="add-participant-button"], [data-testid="call-people-open"]')
      .first();
  }

  get inviteDialog(): Locator {
    // 2026-08-25: the invite surface moved into CallSettingsDialog's
    // People tab (the invite trigger opens it there); the standalone
    // InviteToCallDialog testid is kept for any legacy mounts. The
    // candidate rows + confirm button keep their testids either way.
    return this.page
      .locator('[data-testid="invite-to-call-dialog"], [data-testid="call-settings-dialog"], [data-testid="call-people-panel"]')
      .first();
  }

  /** One row per invitable person, keyed by userId. */
  inviteCandidate(userId: string): Locator {
    return this.page.locator(
      `[data-testid="invite-candidate"][data-user-id="${userId}"]`,
    );
  }

  async openInviteDialog(): Promise<void> {
    await this.inviteOpenButton.click({ timeout: 5_000 });
    await this.inviteDialog.waitFor({ state: 'visible', timeout: 5_000 });
  }

  /** Opens the picker, selects each userId, and confirms. */
  async invite(userIds: string[]): Promise<void> {
    await this.openInviteDialog();
    for (const userId of userIds) {
      await this.inviteCandidate(userId).click({ timeout: 5_000 });
    }
    await this.inviteConfirmButton.click({ timeout: 5_000 });
  }

  /** The invite picker's confirm (People tab: `invite-to-call-dialog-confirm`). */
  get inviteConfirmButton(): Locator {
    return this.page
      .locator('[data-testid="invite-to-call-confirm"], [data-testid="invite-to-call-dialog-confirm"]')
      .first();
  }

  /**
   * Returns the call-duration timer text (e.g. "00:42"). Returns null
   * when the timer element isn't mounted (call hasn't started yet).
   */
  async getCallDuration(): Promise<string | null> {
    const timer = this.overlay.locator(
      '[data-testid="call-timer"], [data-call-duration]'
    );
    if ((await timer.count()) === 0) return null;
    return (await timer.first().innerText()).trim();
  }
}
