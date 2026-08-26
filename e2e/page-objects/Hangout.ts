import type { Page, Locator } from '@playwright/test';

/**
 * Hangout — wraps the in-channel video overlay (HangoutOverlay.tsx).
 *
 * The overlay is mounted via the AppLayout floating "Start hangout" /
 * "Start audio call" buttons (both carry aria-label hooks). Once open,
 * it renders a tile grid of remote peers + a controls bar. Selectors
 * lean on aria-labels and roles so a Tailwind refactor doesn't break
 * the suite.
 *
 * Tile structure: each remote peer renders a <video> bound to the
 * incoming MediaStream, wrapped in a container that exposes the peer's
 * display name. We probe the <video> readyState + srcObject to
 * differentiate "video tile" vs. "avatar placeholder" without a
 * dedicated data-testid.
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

  /** "Start hangout" button in the channel header. */
  get startVideoButton(): Locator {
    return this.page.getByRole('button', { name: /start hangout/i });
  }

  /** "Start audio call" button in the channel header. */
  get startAudioButton(): Locator {
    return this.page.getByRole('button', { name: /start audio call/i });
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
   * Opens the hangout overlay. If lobbyName is provided and the UI
   * exposes a lobby-picker, callers should override; for now this just
   * clicks the channel header's "Start hangout" button.
   */
  async openHangout(_lobbyName?: string): Promise<void> {
    await this.startVideoButton.click();
    await this.overlay.waitFor({ state: 'attached', timeout: 15_000 });
  }

  async openAudioCall(): Promise<void> {
    await this.startAudioButton.click();
    await this.overlay.waitFor({ state: 'attached', timeout: 15_000 });
  }

  /** Accepts an incoming-call toast. */
  async acceptIncomingCall(): Promise<void> {
    await this.acceptButton.waitFor({ state: 'visible', timeout: 15_000 });
    await this.acceptButton.click();
    await this.overlay.waitFor({ state: 'attached', timeout: 15_000 });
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
    await this.overlay.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  }

  async toggleCamera(): Promise<void> {
    await this.cameraButton.click();
  }

  async toggleMute(): Promise<void> {
    await this.micButton.click();
  }

  async startScreenShare(): Promise<void> {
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
      .locator('[data-testid="invite-to-call-open"], [data-testid="add-participant-button"]')
      .first();
  }

  get inviteDialog(): Locator {
    // 2026-08-25: the invite surface moved into CallSettingsDialog's
    // People tab (the invite trigger opens it there); the standalone
    // InviteToCallDialog testid is kept for any legacy mounts. The
    // candidate rows + confirm button keep their testids either way.
    return this.page
      .locator('[data-testid="invite-to-call-dialog"], [data-testid="call-settings-dialog"]')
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
    await this.page
      .locator('[data-testid="invite-to-call-confirm"]')
      .click({ timeout: 5_000 });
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
