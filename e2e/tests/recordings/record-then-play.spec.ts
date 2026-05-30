// e2e/tests/recordings/record-then-play.spec.ts
//
// Scenario: record a short DM session, then verify playback end-to-end.
//
// Stages:
//   1. Stage a DM call via the WS clients, stay in for ~10s so the SFU
//      writes HLS segments, hang up — same setup as full-flow.spec.ts.
//   2. Poll DDB until the finalised recording row appears.
//   3. Run the playback assertion FIVE TIMES against the same recording:
//      - navigate to /recordings/<id>
//      - capture all HTTP responses for .m3u8 and .ts URLs — all must
//        return 200 within the assertion window
//      - attach an error listener to the playback <video>; no error
//        event may fire during the 4s observation window
//      - the playback <video> must render variance-positive pixel data
//        (reuse videoFrameVerifier from shard A — catches solid-color
//        / decoder-stall failure mode the existing list-membership
//        check misses)
//
// Why 5x on the PLAYBACK side only: the record cycle is ~10s; running
// it 5x bloats the spec to >1 minute and surfaces flake mostly on the
// finalize-async path, which full-flow.spec.ts already exercises. The
// intermittent failure surface for shard C is playback: decoder
// warmup, manifest staleness, segment fetch races, HLS lib quirks.
// One recording + five independent playback attempts gives much
// better signal-per-second than five full record cycles.

import { test, expect } from '@playwright/test';
import { createUser, TEST_USERS } from '../../fixtures';
import { WsClient } from '../../clients';
import { DdbVerifier, expectVideoIsRendering } from '../../verifiers';

const TEST_TIMEOUT_MS = 120_000;
const PLAYBACK_RUNS = 5;
const PLAYBACK_OBSERVE_MS = 4_000;

test.describe('recordings/record-then-play', () => {
  test.setTimeout(TEST_TIMEOUT_MS);

  const ddb = new DdbVerifier();
  const lobbyName = `dm:${TEST_USERS.hank.userId}:${TEST_USERS.carol.userId}`;
  let cleanupRow: { callId: string; recordingId: string } | null = null;

  test.afterEach(async () => {
    if (cleanupRow) {
      await ddb
        .deleteRecording(cleanupRow.callId, cleanupRow.recordingId)
        .catch(() => {
          /* best-effort */
        });
      cleanupRow = null;
    }
  });

  test('record once, play back 5x; every run lands HLS 200 + variance-positive frames', async ({
    browser,
  }) => {
    // 1) Record a short DM session.
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const carolWs = await WsClient.connectAs({ userName: 'carol' });

    const callId = `e2e-record-${Date.now()}`;
    try {
      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.carol.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });

      await carolWs.waitFor((msg) => {
        const data = (msg.data as Record<string, unknown> | undefined) ?? {};
        return (
          (msg.action === 'invite' || msg.type === 'call:invite') &&
          data.callId === callId
        );
      }, 15_000);

      carolWs.call.accept({
        callId,
        callerId: TEST_USERS.hank.userId,
        lobbyName,
        targetUserIds: [TEST_USERS.hank.userId, TEST_USERS.carol.userId],
      });

      // ~10s in-call so the SFU writes multiple HLS segments.
      await new Promise((resolve) => setTimeout(resolve, 10_000));

      hankWs.call.end({ callId, lobbyName });
      carolWs.call.end({ callId, lobbyName });
    } finally {
      await hankWs.close();
      await carolWs.close();
    }

    // 2) Wait for finalised recording row.
    const recording = await ddb.waitForRecordingByLobby(lobbyName, 30_000);
    expect(recording, 'finalised recording row should land in DDB').toBeTruthy();
    cleanupRow = {
      callId: recording.callId,
      recordingId: recording.recordingId,
    };

    // 3) Run the playback assertion PLAYBACK_RUNS times. Each iteration
    //    uses a fresh BrowserContext so cached manifest / segment data
    //    doesn't mask a regression in the cold-load path.
    for (let runIdx = 1; runIdx <= PLAYBACK_RUNS; runIdx++) {
      const tag = `[run ${runIdx}/${PLAYBACK_RUNS}]`;
      const hank = await createUser(browser, {
        as: 'hank',
        path: `/recordings/${encodeURIComponent(recording.recordingId)}`,
      });
      try {
        // Capture HLS-related responses. Anything matching .m3u8 or .ts
        // must come back 200. Failures here name the failing URL.
        const hlsFailures: Array<{ url: string; status: number }> = [];
        const seenHlsUrls = new Set<string>();
        hank.page.on('response', (resp) => {
          const url = resp.url();
          if (!/\.(m3u8|ts)(\?|$)/i.test(url)) return;
          seenHlsUrls.add(url);
          const status = resp.status();
          if (status !== 200) {
            hlsFailures.push({ url, status });
          }
        });

        // Catch error events on the playback <video>. The recordings
        // page mounts <RecordingPlayer> from ui-components/video — the
        // underlying element is a <video>. We attach the listener via
        // page-init script so it survives any later DOM rewrites.
        await hank.page.addInitScript(() => {
          (window as unknown as { __videoErrors: string[] }).__videoErrors = [];
          const handler = (e: Event) => {
            const target = e.target as HTMLVideoElement | null;
            const code = target?.error?.code ?? 'unknown';
            const msg = target?.error?.message ?? 'no message';
            (window as unknown as { __videoErrors: string[] }).__videoErrors.push(
              `code=${code} message=${msg} src=${target?.currentSrc ?? ''}`,
            );
          };
          document.addEventListener('error', handler, true);
        });

        // Wait for the playback page to mount + the <video> element to
        // attach. The playback target may live anywhere in the main pane;
        // pick the first <video> outside the sidebar.
        const playbackVideo = hank.page.locator('main video, [data-testid*="player"] video').first();
        await playbackVideo.waitFor({ state: 'attached', timeout: 20_000 });

        // Observe for PLAYBACK_OBSERVE_MS — HLS manifest + first segment
        // typically land within ~2s; the extra budget catches re-fetch
        // intermittency.
        await hank.page.waitForTimeout(PLAYBACK_OBSERVE_MS);

        // No error events should have fired on the <video>.
        const videoErrors = await hank.page.evaluate(
          () => (window as unknown as { __videoErrors: string[] }).__videoErrors ?? [],
        );
        expect(
          videoErrors,
          `${tag} <video> error events fired during playback`,
        ).toEqual([]);

        // All HLS URLs the page hit must have been 200.
        expect(
          hlsFailures,
          `${tag} HLS responses with non-200 status: ${JSON.stringify(hlsFailures)}`,
        ).toEqual([]);

        // We should have observed AT LEAST one HLS URL fetch — if zero,
        // the player never even tried to load media (failure mode worth
        // surfacing distinct from "loaded but black").
        expect(
          seenHlsUrls.size,
          `${tag} expected ≥1 HLS (.m3u8/.ts) response, saw 0`,
        ).toBeGreaterThan(0);

        // Pixel-variance gate. After PLAYBACK_OBSERVE_MS the decoder
        // should have produced at least one full frame; if not, the
        // verifier names the failure precisely.
        await expectVideoIsRendering(playbackVideo, { timeoutMs: 5_000 });
      } finally {
        await hank.dispose();
      }
    }
  });
});
