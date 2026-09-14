// frontend/e2e/doc-gutter-call-dock-stream.spec.ts
//
// Does a LIVE WebRTC stream survive being docked into the document gutter?
//
// ## Why this spec exists
//
// `DocumentCallAffordance` moves the call widget into the document page's
// gutter with a React portal (`HangoutOverlay.tsx` — `dockElement ?
// createPortal(widget, dockElement) : widget`). React reconciles a portal by
// its container element, so the design rests on one claim: the container is
// created once and only ever RE-PARENTED, therefore the subtree — and with it
// the <video> and its MediaStream — stays mounted across the move.
//
// That claim has only ever been checked by a unit test
// (`src/components/doc-editor/__tests__/DocumentEditorPageDock.test.tsx`),
// which fakes the session at the hook boundary and never holds a real
// MediaStream. It asserts that the same ELEMENT is offered across a dock. It
// cannot see whether frames keep arriving.
//
// So this spec runs a real two-participant call through the real SFU and
// measures the stream itself across the dock:
//
//   • the remote MediaStreamTrack stays readyState === 'live' and un-muted,
//   • getStats() framesDecoded / bytesReceived keep INCREASING,
//   • the <video> element's currentTime advances,
//   • the set of RTCPeerConnection objects does not change — a new pc means
//     the call renegotiated, i.e. it did NOT survive,
//   • the <video> DOM node is the same object before and after (each node is
//     stamped with a sequence tag on first sight, so a remount is visible even
//     if the media somehow survived it).
//
// Every number is sampled BEFORE the dock and several times AFTER, with a real
// wait in between: a stream that has died takes a moment to stop advancing, so
// a single post-dock reading proves nothing.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080
//   platform-api  http://localhost:13001
//   LVS SFU       http://localhost:3901
//
// All four must be up — this spec asserts on real media and has no mock path.
// Fake camera/mic come from the chromium launch flags on the `chromium-webrtc`
// project in playwright.config.ts.
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/doc-gutter-call-dock-stream.spec.ts \
//       --project=chromium-webrtc --retries=0 --workers=1

import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// The dataTransfer type the call widget writes on drag, and the dock id the
// document page registers under. Duplicated as literals rather than imported:
// this file runs in the Playwright process, and pulling
// `@connorhoehn/ui-components/video` in would drag React into it. Both values
// are pinned by DocumentEditorPageDock.test.tsx, which DOES import them — if
// the library ever changes them, that unit test fails first.
const CALL_DOCK_DRAG_TYPE = 'application/x-call-dock';
const DOC_DOCK_ID = 'doc-editor-gutter';

const SFU_BASE_URL = process.env.SFU_BASE_URL ?? 'http://localhost:3901';
const SFU_ADMIN_TOKEN = process.env.SFU_ADMIN_TOKEN ?? 'admin';

// ---------------------------------------------------------------------------
// In-page instrumentation
// ---------------------------------------------------------------------------

/**
 * Installed before any app code runs.
 *
 * Records every RTCPeerConnection the app constructs and every local track
 * getUserMedia hands out. The local-track ids are what lets a sample tell a
 * REMOTE <video> from the self-view without depending on any testid.
 */
const INSTRUMENT = `
(() => {
  // Changes on every document load. The Vite dev server full-reloads the tab
  // whenever a source file it serves changes, which wipes every counter below
  // AND drops the call — so a reload has to be reported as a reload, not as a
  // stream that vanished.
  window.__bootId = Math.random().toString(36).slice(2, 10);
  window.__vseq = 0;
  // Strong refs to every <video> ever mounted, so a node React has REMOVED is
  // still inspectable (isConnected === false) rather than merely absent.
  window.__vnodes = [];
  window.__localTrackIds = new Set();

  const OrigPC = window.RTCPeerConnection;
  if (OrigPC) {
    window.__pcs = [];
    const WrappedPC = function (...args) {
      const pc = new OrigPC(...args);
      pc.__pcTag = 'pc' + (window.__pcs.length + 1);
      window.__pcs.push(pc);
      return pc;
    };
    WrappedPC.prototype = OrigPC.prototype;
    Object.setPrototypeOf(WrappedPC, OrigPC);
    window.RTCPeerConnection = WrappedPC;
  }

  const md = navigator.mediaDevices;
  if (md && md.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (...args) => {
      const s = await orig(...args);
      for (const t of s.getTracks()) window.__localTrackIds.add(t.id);
      return s;
    };
  }
  if (md && md.getDisplayMedia) {
    const orig = md.getDisplayMedia.bind(md);
    md.getDisplayMedia = async (...args) => {
      const s = await orig(...args);
      for (const t of s.getTracks()) window.__localTrackIds.add(t.id);
      return s;
    };
  }
})();
`;

interface RemoteVideo {
  /**
   * Stable per-DOM-node tag, assigned the first time this spec sees the node.
   * A tag that appears for the first time AFTER the dock is a node React
   * mounted during the move — i.e. the subtree did not survive intact.
   */
  tag: string;
  /** When the tag was assigned, so a "new" node is unambiguous. */
  firstSeenAt: number;
  /** Still in the document. False means React unmounted this node. */
  connected: boolean;
  /** What this element is currently playing. */
  bound: 'remote' | 'local' | 'empty';
  currentTime: number;
  videoWidth: number;
  paused: boolean;
  /** True when this <video> is inside the document gutter's dock host. */
  inGutter: boolean;
  tracks: Array<{ id: string; kind: string; readyState: string; muted: boolean }>;
}

interface Sample {
  at: number;
  /** Identifies the document load. A change means the tab reloaded under us. */
  bootId: string;
  /** Tags of every RTCPeerConnection ever constructed, in construction order. */
  pcTags: string[];
  pcStates: string[];
  /** Sum of inbound-rtp(video).framesDecoded across all peer connections. */
  framesDecoded: number;
  bytesReceived: number;
  /** Remote receiver tracks, by peer connection. */
  receiverTracks: Array<{ kind: string; readyState: string; muted: boolean }>;
  remoteVideos: RemoteVideo[];
  /** EVERY <video> ever mounted, including the ones React has since removed. */
  allVideos: RemoteVideo[];
  /** Which dock the widget currently reports it is sitting in, if any. */
  widgetDockId: string | null;
  widgetCount: number;
}

/**
 * One reading of everything that matters. Deliberately does NOT reach for the
 * hangout's own testids for the media facts — those describe what the UI
 * BELIEVES; readyState / framesDecoded / currentTime describe what the pipe is
 * actually doing.
 */
async function sample(page: Page): Promise<Sample> {
  return page.evaluate(async () => {
    const pcs: RTCPeerConnection[] = (window as never as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const localIds: Set<string> =
      (window as never as { __localTrackIds?: Set<string> }).__localTrackIds ?? new Set();

    let framesDecoded = 0;
    let bytesReceived = 0;
    const receiverTracks: Array<{ kind: string; readyState: string; muted: boolean }> = [];

    for (const pc of pcs) {
      for (const r of pc.getReceivers()) {
        if (r.track) {
          receiverTracks.push({ kind: r.track.kind, readyState: r.track.readyState, muted: r.track.muted });
        }
      }
      try {
        const stats = await pc.getStats();
        stats.forEach((rep: Record<string, unknown>) => {
          if (rep.type === 'inbound-rtp' && rep.kind === 'video') {
            framesDecoded += (rep.framesDecoded as number) ?? 0;
            bytesReceived += (rep.bytesReceived as number) ?? 0;
          }
        });
      } catch {
        /* a closed pc throws — the pcStates list already records that */
      }
    }

    const gutter = document.querySelector('[data-testid="doc-call-dock-content"]');

    // Register (and keep a strong reference to) every <video> the app has ever
    // mounted. The register is what makes "the node was removed from the DOM"
    // distinguishable from "the node is still there but the stream moved to a
    // different one" — querySelectorAll alone cannot tell those apart, because
    // a removed node simply stops being returned.
    type Tagged = HTMLVideoElement & { __vtag?: string; __vseen?: number };
    const reg = (window as never as { __vnodes: Tagged[] }).__vnodes;
    for (const v of Array.from(document.querySelectorAll('video'))) {
      const el = v as Tagged;
      if (!el.__vtag) {
        const w = window as never as { __vseq: number };
        w.__vseq += 1;
        el.__vtag = 'v' + w.__vseq;
        el.__vseen = Date.now();
        reg.push(el);
      }
    }

    const classify = (el: Tagged) => {
      const stream = el.srcObject as MediaStream | null;
      const tracks = (stream?.getTracks() ?? []).map((t) => ({
        id: t.id,
        kind: t.kind,
        readyState: t.readyState,
        muted: t.muted,
      }));
      // Remote = carries at least one track getUserMedia never gave us.
      const isRemote = tracks.length > 0 && tracks.some((t) => !localIds.has(t.id));
      return { tracks, isRemote };
    };

    const remoteVideos: RemoteVideo[] = [];
    const allVideos = reg.map((el) => {
      const { tracks, isRemote } = classify(el);
      const row = {
        tag: el.__vtag!,
        firstSeenAt: el.__vseen!,
        /** Still attached to the document, i.e. NOT unmounted by React. */
        connected: el.isConnected,
        bound: tracks.length === 0 ? ('empty' as const) : isRemote ? ('remote' as const) : ('local' as const),
        currentTime: el.currentTime,
        videoWidth: el.videoWidth,
        paused: el.paused,
        inGutter: !!gutter && gutter.contains(el),
        tracks,
      };
      if (row.connected && isRemote) remoteVideos.push(row);
      return row;
    });

    const widget = document.querySelector('[data-call-widget], [data-testid="call-widget"]')
      ?? document.querySelector('[data-call-dock-id]');

    return {
      at: Date.now(),
      bootId: (window as never as { __bootId?: string }).__bootId ?? 'unknown',
      pcTags: pcs.map((p) => (p as never as { __pcTag: string }).__pcTag),
      pcStates: pcs.map((p) => `${p.connectionState}/${p.iceConnectionState}`),
      framesDecoded,
      bytesReceived,
      receiverTracks,
      remoteVideos,
      allVideos,
      widgetDockId: widget?.getAttribute('data-call-dock-id') ?? null,
      widgetCount: document.querySelectorAll('[data-call-dock-id], [data-call-state]').length,
    };
  });
}

/**
 * Everything the call chrome is currently exposing, for failure messages.
 *
 * The dock affordances only render when the widget is in its default chrome
 * AND at least one page has registered a dock target, so "the button isn't
 * there" has several distinct causes and a bare locator timeout names none of
 * them.
 */
async function widgetChrome(page: Page): Promise<string> {
  const d = await page.evaluate(() => ({
    chromes: Array.from(document.querySelectorAll('[data-chrome], [data-call-state]')).map((e) => ({
      testid: e.getAttribute('data-testid'),
      chrome: e.getAttribute('data-chrome'),
      mode: e.getAttribute('data-call-widget-mode'),
      state: e.getAttribute('data-call-state'),
      dockId: e.getAttribute('data-call-dock-id'),
    })),
    callTestids: [
      ...new Set(
        Array.from(document.querySelectorAll('[data-testid]'))
          .map((e) => e.getAttribute('data-testid')!)
          .filter((t) => /call|dock|hangout|widget/i.test(t)),
      ),
    ],
    url: location.href,
  }));
  return JSON.stringify(d);
}

/**
 * The remote video the per-element assertions are about.
 *
 * The call chrome binds the SAME remote MediaStream to more than one <video>
 * (a spotlight plus a filmstrip tile), and `videoWidth` is the stream's
 * intrinsic size, so every one of them reads 1280. Ordering by width alone
 * therefore picks an arbitrary member of a tie and makes a stable element look
 * like it was swapped. Tie-break on the oldest node so the choice is
 * deterministic across samples.
 */
function primaryRemote(s: Sample): RemoteVideo | undefined {
  return [...s.remoteVideos].sort(
    (a, b) => b.videoWidth - a.videoWidth || a.firstSeenAt - b.firstSeenAt || a.tag.localeCompare(b.tag),
  )[0];
}

/**
 * Refuses to read a measurement taken across a page reload.
 *
 * The Vite dev server full-reloads the tab when a source file changes, and a
 * reload wipes the peer connections along with every counter — which looks
 * exactly like a stream that died at the dock. Different fact, so say so.
 */
function assertSameLoad(a: Sample, b: Sample, what: string): void {
  expect(
    b.bootId,
    `the tab RELOADED during "${what}" (${a.bootId} → ${b.bootId}), so this run measured nothing. ` +
      `Almost always the Vite dev server full-reloading on a source change — re-run on a quiet tree.`,
  ).toBe(a.bootId);
}

/** Every <video> currently bound to a remote stream, by node tag. */
function remoteTags(s: Sample): string[] {
  return s.remoteVideos.map((v) => v.tag).sort();
}

/** The furthest-advanced playback clock among the remote videos. */
function maxCurrentTime(s: Sample): number {
  return s.remoteVideos.reduce((m, v) => Math.max(m, v.currentTime), 0);
}

function fmt(label: string, s: Sample): string {
  return [
    `${label}:`,
    `pcs=[${s.pcTags.join(',')}]`,
    `state=[${s.pcStates.join(',')}]`,
    `framesDecoded=${s.framesDecoded}`,
    `bytesReceived=${s.bytesReceived}`,
    `dockId=${s.widgetDockId ?? 'floating'}`,
    `remoteVideos=[${s.remoteVideos
      .map(
        (v) =>
          `${v.tag} t=${v.currentTime.toFixed(3)} ${v.videoWidth}px gutter=${v.inGutter} ${v.tracks
            .map((t) => `${t.kind}:${t.readyState}${t.muted ? ':MUTED' : ''}`)
            .join('|')}`,
      )
      .join(' ; ')}]`,
    `nodes=[${s.allVideos
      .map((v) => `${v.tag}:${v.connected ? v.bound : 'REMOVED'}`)
      .join(',')}]`,
  ].join(' ');
}

// ---------------------------------------------------------------------------
// Users + call establishment
// ---------------------------------------------------------------------------

interface CallUser {
  page: Page;
  context: BrowserContext;
  as: string;
}

/**
 * Hard-ends any call still running in the shared lobby.
 *
 * Every calls spec in this repo shares `global-hangout`; a previous run's
 * session held open by the gateway's rejoin grace pops a resume dialog over
 * this one's first click. Best-effort — if the SFU is unreachable the spec
 * proceeds and fails on its own merits.
 */
async function resetSharedLobby(): Promise<void> {
  try {
    const res = await fetch(`${SFU_BASE_URL}/api/sessions/by-lobby/global-hangout`, {
      headers: { Authorization: `Bearer ${SFU_ADMIN_TOKEN}` },
    });
    if (!res.ok) return;
    const body = (await res.json()) as { sessionId?: string };
    if (!body.sessionId) return;
    await fetch(`${SFU_BASE_URL}/api/sessions/${encodeURIComponent(body.sessionId)}/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SFU_ADMIN_TOKEN}` },
      body: JSON.stringify({ hard: true, reason: 'e2e doc-gutter dock spec' }),
    });
  } catch {
    /* SFU unreachable — proceed */
  }
}

async function createUser(browser: Browser, as: string, nonce: string): Promise<CallUser> {
  const context = await browser.newContext({ permissions: ['microphone', 'camera'] });
  await context.addInitScript(INSTRUMENT);
  const page = await context.newPage();
  // `?as=e2e-<base>-<nonce>` mints an ISOLATED dev subject (useAuth.ts), so
  // this run never collides with a human's browser session or another spec's.
  await page.goto(`/?as=e2e-${as}-${nonce}`, { waitUntil: 'domcontentloaded' });
  // The gateway socket must be up before the call APIs will do anything.
  await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 30_000 });
  return { page, context, as };
}

/** True once this page holds a connected pc that is decoding remote video. */
async function isReceivingVideo(page: Page): Promise<boolean> {
  const s = await sample(page);
  const rv = primaryRemote(s);
  return (
    s.pcStates.some((st) => st.startsWith('connected')) &&
    s.framesDecoded > 0 &&
    !!rv &&
    rv.videoWidth > 0 &&
    rv.tracks.some((t) => t.kind === 'video' && t.readyState === 'live')
  );
}

async function waitForReceivingVideo(page: Page, label: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: Sample | null = null;
  while (Date.now() < deadline) {
    if (await isReceivingVideo(page)) return;
    last = await sample(page);
    await page.waitForTimeout(1_000);
  }
  throw new Error(
    `${label}: never reached a connected call with decoding remote video within ${timeoutMs}ms. ` +
      `Last reading — ${last ? fmt(label, last) : 'none'}`,
  );
}

// ---------------------------------------------------------------------------
// The spec
// ---------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

test.describe('a live call docked into the document gutter', () => {
  // Two browser contexts + a full WHIP/WHEP negotiation through the real SFU,
  // then a multi-sample measurement window on each of three phases.
  test.setTimeout(240_000);

  let hank: CallUser;
  let carol: CallUser;

  /**
   * Which <video> nodes were carrying the call either side of each move.
   *
   * Recorded by the measurement tests and asserted on separately at the end.
   * The stream surviving and the SUBTREE surviving are two different claims,
   * and this run has to be able to report the first one green while the second
   * one fails — see the last test in this file.
   */
  const nodeIdentity: Record<string, { before: Sample; after: Sample }> = {};

  test.beforeAll(async ({ browser }) => {
    await resetSharedLobby();
    const nonce = Math.random().toString(36).slice(2, 8);
    hank = await createUser(browser, 'hank', nonce);
    carol = await createUser(browser, 'carol', nonce);

    // Hank opens the shared walk-in lobby. This broadcasts a call.invite, so
    // Carol's IncomingCallToast offers Join and both land in the SAME SFU
    // channel (findOrCreate keys on the lobby name).
    await hank.page.getByTestId('start-call-button').click();
    await hank.page.getByTestId('call-picker-open-hangout').click({ timeout: 15_000 });

    // Carol joins the SAME lobby. Two routes reach it and both are real: the
    // invite toast when the broadcast lands, and walking in through the picker
    // when it does not. Invite delivery is not what this spec is measuring, so
    // it must not be able to fail the run — but the toast path is the common
    // one, so try it first.
    const toast = carol.page.locator('[data-testid="incoming-call-toast"]').first();
    if (await toast.isVisible({ timeout: 15_000 }).catch(() => false)) {
      await toast.getByRole('button', { name: /(join|accept|answer)/i }).first().click({ timeout: 15_000 });
    } else {
      await carol.page.getByTestId('start-call-button').click();
      await carol.page.getByTestId('call-picker-open-hangout').click({ timeout: 15_000 });
    }

    // Real evidence on BOTH sides, not a spinner: a connected pc that is
    // decoding frames off a live remote track.
    await waitForReceivingVideo(hank.page, 'hank');
    await waitForReceivingVideo(carol.page, 'carol');

    // Hank walks to a document IN-APP. A page.goto() here would reload the
    // tab and take the call with it — the dock's whole premise is that the
    // widget outlives a route change because it is mounted at AppLayout level.
    await hank.page.getByRole('button', { name: /^Documents$/ }).click();
    await expect(hank.page).toHaveURL(/\/documents$/);
    const firstDoc = hank.page.getByTestId('document-card-title').first();
    await expect(firstDoc).toBeVisible({ timeout: 20_000 });
    await firstDoc.click();
    await expect(hank.page.getByTestId('document-editor-page')).toBeVisible({ timeout: 20_000 });

    // The gutter offers itself only while a call is actually running.
    await expect(hank.page.getByTestId('doc-call-dock')).toBeVisible({ timeout: 20_000 });
    await expect(hank.page.getByTestId('doc-call-dock')).toHaveAttribute('data-docked', 'false');

    // The route change must not have cost us the call.
    expect(
      await isReceivingVideo(hank.page),
      'the call died on the way to the document page, before any docking happened',
    ).toBe(true);
  });

  test.afterAll(async () => {
    await Promise.allSettled([carol?.context.close(), hank?.context.close()]);
  });

  test('the remote stream keeps flowing across the dock into the gutter', async () => {
    const page = hank.page;

    // ── Baseline. Two readings 2s apart, so we know the rate the stream was
    // running at BEFORE the move and can hold the post-dock numbers to it.
    const before1 = await sample(page);
    await page.waitForTimeout(2_000);
    const before2 = await sample(page);
    console.log(fmt('BEFORE-1', before1));
    console.log(fmt('BEFORE-2', before2));

    expect(before2.framesDecoded, 'stream was not advancing before the dock').toBeGreaterThan(
      before1.framesDecoded,
    );
    const beforeVideo = primaryRemote(before2)!;
    expect(beforeVideo.inGutter, 'video should start OUTSIDE the gutter').toBe(false);

    // ── The dock, through the real affordance: DRAG the widget by its
    // header onto the slot, which is what a user has. (The "Move call to…"
    // menu that used to be here is gone: the places a call can go are on the
    // page, and the widget's pointer-drag hit-tests the slot on release.)
    const grip = page.getByTestId('call-widget-title');
    await expect(grip, `the widget has no header to drag. Chrome: ${await widgetChrome(page)}`).toBeVisible({ timeout: 15_000 });
    const slot = page.getByTestId('doc-call-dock');
    await expect(slot).toBeVisible();
    const from = (await grip.boundingBox())!;
    const to = (await slot.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    // Two moves: the first arms the drag, the second lands the widget's box
    // over the slot so the hit-test sees the overlap.
    await page.mouse.move(from.x + 20, from.y + 20, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();

    await expect(page.getByTestId('doc-call-dock')).toHaveAttribute('data-docked', 'true', {
      timeout: 10_000,
    });
    await expect(page.locator(`[data-call-dock-id="${DOC_DOCK_ID}"]`)).toHaveCount(1, {
      timeout: 10_000,
    });

    // ── After. Sample repeatedly over 9s: a stream that has just died still
    // reports one plausible-looking frame count immediately after the move.
    const after: Sample[] = [];
    for (let i = 0; i < 4; i++) {
      await page.waitForTimeout(3_000);
      const s = await sample(page);
      after.push(s);
      console.log(fmt(`AFTER+${(i + 1) * 3}s`, s));
    }

    const last = after[after.length - 1];
    assertSameLoad(before1, last, 'dock into the gutter');
    const lastVideo = primaryRemote(last);

    // 1. The video really did move into the gutter.
    expect(lastVideo, 'no remote <video> left after the dock').toBeTruthy();
    expect(lastVideo!.inGutter, 'the call did not end up inside doc-call-dock-content').toBe(true);

    // 2. The peer connections are the SAME objects. A renegotiation would
    //    append a new pc tag; a teardown would leave the old ones closed.
    expect(last.pcTags, 'a NEW RTCPeerConnection appeared — the call renegotiated').toEqual(
      before2.pcTags,
    );
    expect(
      last.pcStates.some((st) => st.startsWith('connected')),
      'no peer connection is still in "connected"',
    ).toBe(true);

    // 3. The remote track is still live and un-muted.
    const videoTrack = lastVideo!.tracks.find((t) => t.kind === 'video');
    expect(videoTrack?.readyState, 'remote video track is no longer live').toBe('live');
    expect(videoTrack?.muted, 'remote video track went muted across the dock').toBe(false);

    // 4. Frames keep arriving — monotonic across every post-dock sample, and
    //    strictly ahead of the pre-dock baseline.
    expect(after[0].framesDecoded).toBeGreaterThan(before2.framesDecoded);
    for (let i = 1; i < after.length; i++) {
      expect(
        after[i].framesDecoded,
        `framesDecoded stalled between AFTER+${i * 3}s and AFTER+${(i + 1) * 3}s ` +
          `(${after[i - 1].framesDecoded} → ${after[i].framesDecoded})`,
      ).toBeGreaterThan(after[i - 1].framesDecoded);
      expect(after[i].bytesReceived).toBeGreaterThan(after[i - 1].bytesReceived);
    }

    // 5. The <video> element's clock advances, and never rewinds. Chromium
    //    derives currentTime for a MediaStream from the STREAM's timeline, so
    //    a clock that carries straight on through the move is evidence the
    //    same MediaStream is still feeding the element — and a clock that
    //    restarted near zero would mean a new one.
    expect(
      maxCurrentTime(after[0]),
      'the <video> clock rewound across the dock — the stream was replaced',
    ).toBeGreaterThan(maxCurrentTime(before2));
    for (let i = 1; i < after.length; i++) {
      expect(
        maxCurrentTime(after[i]),
        `<video>.currentTime stalled at ${maxCurrentTime(after[i - 1])} across the dock`,
      ).toBeGreaterThan(maxCurrentTime(after[i - 1]));
    }

    // 6. The move cost no frames. This is the assertion that actually answers
    //    the question, and the reason monotonic counters are not enough: a
    //    stream that stalled for a second and recovered still passes every
    //    "is it increasing" check. Measure the decode rate against the media
    //    clock either side of the dock and hold the crossing interval to the
    //    rate the call was already running at.
    const baselineFps =
      (before2.framesDecoded - before1.framesDecoded) /
      (maxCurrentTime(before2) - maxCurrentTime(before1));
    const acrossFps =
      (after[0].framesDecoded - before2.framesDecoded) /
      (maxCurrentTime(after[0]) - maxCurrentTime(before2));
    console.log(
      `DOCK COST: baseline ${baselineFps.toFixed(1)} fps → across-the-dock ${acrossFps.toFixed(1)} fps`,
    );
    expect(
      acrossFps,
      `the dock cost frames: ${baselineFps.toFixed(1)} fps before, ${acrossFps.toFixed(1)} fps across the move`,
    ).toBeGreaterThan(baselineFps * 0.9);

    // Hand the node identities to the last test in this file, which is the one
    // that asks whether the SUBTREE survived rather than the stream.
    nodeIdentity.dock = { before: before2, after: last };
  });

  test('popping the call back out keeps the same stream', async () => {
    const page = hank.page;

    const before = await sample(page);
    console.log(fmt('UNDOCK-BEFORE', before));
    expect(primaryRemote(before)!.inGutter).toBe(true);

    // The slot's own undock control — the one the reader sees over the video.
    await page.getByTestId('doc-call-dock-undock').click();

    await expect(page.getByTestId('doc-call-dock')).toHaveAttribute('data-docked', 'false', {
      timeout: 10_000,
    });

    const after: Sample[] = [];
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(3_000);
      const s = await sample(page);
      after.push(s);
      console.log(fmt(`UNDOCK-AFTER+${(i + 1) * 3}s`, s));
    }
    const last = after[after.length - 1];
    assertSameLoad(before, last, 'pop the call back out');
    const lastVideo = primaryRemote(last)!;

    expect(lastVideo.inGutter, 'the video is still in the gutter after popping out').toBe(false);
    expect(last.pcTags, 'a NEW RTCPeerConnection appeared on undock').toEqual(before.pcTags);
    expect(lastVideo.tracks.find((t) => t.kind === 'video')?.readyState).toBe('live');
    expect(lastVideo.tracks.find((t) => t.kind === 'video')?.muted).toBe(false);
    expect(maxCurrentTime(after[0])).toBeGreaterThan(maxCurrentTime(before));
    for (let i = 1; i < after.length; i++) {
      expect(after[i].framesDecoded).toBeGreaterThan(after[i - 1].framesDecoded);
      expect(after[i].bytesReceived).toBeGreaterThan(after[i - 1].bytesReceived);
      expect(maxCurrentTime(after[i])).toBeGreaterThan(maxCurrentTime(after[i - 1]));
    }

    nodeIdentity.undock = { before, after: last };
  });

  test('a drop that is not carrying the call leaves the video where it was', async () => {
    const page = hank.page;
    // Precondition: floating, i.e. the previous test popped it out.
    await expect(page.getByTestId('doc-call-dock')).toHaveAttribute('data-docked', 'false');

    /**
     * Dispatches a REAL drop event carrying exactly the given dataTransfer
     * types. `bubbles: true` is what lets React's delegated listener see it —
     * without it the handler under test never runs and the negative assertion
     * would pass vacuously. The positive control below is there to prove that
     * it does not.
     */
    const drop = (types: string[]) =>
      page.evaluate((t) => {
        const el =
          document.querySelector('[data-testid="doc-call-dock-dropzone"]') ??
          document.querySelector('[data-testid="doc-call-dock"]');
        if (!el) throw new Error('no dock dropzone in the document gutter');
        const dt = new DataTransfer();
        for (const type of t) dt.setData(type, type === 'text/plain' ? 'a paragraph' : '{}');
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, types);

    // The negative case: a paragraph dragged past the gutter.
    await drop(['text/plain']);
    await page.waitForTimeout(1_500);
    let s = await sample(page);
    console.log(fmt('AFTER-WRONG-DROP', s));
    expect(
      s.widgetDockId,
      'a text/plain drop moved the call — the dock is accepting any drag',
    ).toBeNull();
    expect(primaryRemote(s)!.inGutter).toBe(false);
    await expect(page.getByTestId('doc-call-dock')).toHaveAttribute('data-docked', 'false');

    // Positive control — same dispatch mechanism, correct type. Without this
    // the assertion above proves nothing: a drop that never reached React
    // would look identical.
    await drop([CALL_DOCK_DRAG_TYPE]);
    await expect(page.getByTestId('doc-call-dock')).toHaveAttribute('data-docked', 'true', {
      timeout: 10_000,
    });
    s = await sample(page);
    console.log(fmt('AFTER-CALL-DROP', s));
    expect(s.widgetDockId).toBe(DOC_DOCK_ID);
    expect(primaryRemote(s)!.inGutter).toBe(true);
  });

  // ── The claim in the source, checked directly ────────────────────────────
  //
  // `HangoutOverlay.tsx` ends with
  //
  //     return dockElement ? createPortal(widget, dockElement) : widget;
  //
  // and its comment claims React "keeps the same subtree — and therefore the
  // same <video> and its live MediaStream — mounted across the move".
  //
  // That is a stronger claim than "the stream survives", and the three tests
  // above cannot see it: the media pipeline (RTCPeerConnection, MediaStream)
  // is owned by hooks in `HangoutSession`, which sits ABOVE the portal
  // boundary, so it would survive a remount too. This test asks the narrower
  // question — was the <video> node that was carrying the call still in the
  // document afterwards, or did React unmount it and mount a replacement?
  //
  // This test used to be marked `test.fail()`, because the claim was false.
  // Docking flipped the returned child from a React ELEMENT to a React PORTAL,
  // and those carry different `$$typeof` tags, so React's single-child
  // reconciler had to delete the old fiber and mount a new one. Keeping the
  // dock TARGET element stable — which `DocumentEditorPageDock.test.tsx`
  // already pins — did not prevent that: the element-vs-portal switch WAS the
  // remount, not the container swap. Measured three times in one run and in
  // both directions, docking took the census from `v1:remote v2:local` to
  // `v1:REMOVED v2:REMOVED v3:remote v4:local`; undocking did it again, and so
  // did the drag-and-drop dock.
  //
  // Fixed 2026-09-01 in `HangoutOverlay.tsx` (`portalHost`): the widget is now
  // ALWAYS portaled, into one container created once and only ever re-PARENTED
  // with appendChild, so `containerInfo` never changes and there is no
  // element↔portal flip to reconcile across. The container and its floating
  // anchor are both `display: contents` and carry no data-* attributes, so
  // neither adds a layout box nor intercepts a `.first()` selector. Measured
  // after the fix: the census stays `v1:remote v2:local` through all three
  // moves, at 20.5 fps before the dock and 19.7 fps across it.
  //
  // It runs LAST so the three tests that answer the feature's actual question
  // report their verdict first.
  test('the <video> carrying the call is not unmounted by the move', () => {
    for (const [move, { before, after }] of Object.entries(nodeIdentity)) {
      const carriers = before.remoteVideos.map((v) => v.tag);
      const censusAfter = new Map(after.allVideos.map((v) => [v.tag, v]));
      const removed = carriers.filter((tag) => censusAfter.get(tag)?.connected === false);

      const census = after.allVideos
        .map((v) => `${v.tag}=${v.connected ? v.bound : 'REMOVED'}`)
        .join(' ');
      expect(
        removed,
        `${move}: React UNMOUNTED the <video> that was carrying the call ` +
          `(${removed.join(',')}). Node census after the move: ${census}. ` +
          `The stream itself survived — see the tests above — because the pc and ` +
          `MediaStream live above the portal boundary in HangoutSession, and a ` +
          `fresh element picked the same stream back up. This is latent, not ` +
          `live: it breaks the day anything inside the portal owns state a ` +
          `remount discards (a user-set mute, a pending play(), an effects ` +
          `pipeline, a PiP window). Fix is the trick DocumentEditorPage already ` +
          `uses for its own dockHost — create ONE container, always ` +
          `createPortal(widget, thatContainer), and only ever re-PARENT the ` +
          `container with appendChild, so containerInfo never changes.`,
      ).toEqual([]);
    }
  });
});
