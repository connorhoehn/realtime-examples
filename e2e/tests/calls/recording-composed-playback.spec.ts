// e2e/tests/calls/recording-composed-playback.spec.ts
//
// Regression for the "compose-on-end produces a single playable file"
// contract. After a call ends, the LVS finalize pipeline composes the
// per-peer legs into one timeline and platform-api's playback-token
// response carries a `composedUrl` (or `playlistUrl`) so /recordings can
// play back the call as ONE stream.
//
// REWRITTEN 2026-08-24: the previous version seeded the call with
// WS-only signaling clients (`holdDmCallInLobby`) — no WHIP session, no
// media, no legs, nothing to compose, so the spec was structurally
// unable to pass. It now drives a REAL two-browser DM call
// (`runRealDmCall`) and asserts against the recording that call
// actually produced.
//
// What we assert:
//   A. A NEW recording row lands in DDB for the dm: lobby (created
//      after the call started — the lobby name is deterministic and
//      reused across runs).
//   B. The playback-token response carries `composedUrl` OR
//      `playlistUrl` (hard assertion — compose-on-end is the product
//      default for dm-shaped lobbies).
//   C. /recordings/:id plays back with duration > 5s AND videoWidth > 0
//      (we held the call ~8s; 3s trim slack).

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';
import { createRestClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';
import { runRealDmCall } from '../../fixtures/lifecycle-helpers';

test.describe('calls/recording-composed-playback', () => {
  test.setTimeout(150_000);

  const ddb = new DdbVerifier();
  const rest = createRestClient();
  let cleanupIds: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    for (const { callId, recordingId } of cleanupIds) {
      await ddb.deleteRecording(callId, recordingId).catch(() => {
        /* swallow */
      });
    }
    cleanupIds = [];
  });

  test('DM call playback exposes a composed single-stream (composedUrl or playlistUrl)', async ({
    browser,
  }) => {
    const { lobbyName, startedAtMs } = await runRealDmCall(browser, {
      callerKey: 'hank',
      calleeKey: 'bob',
      holdMs: 8_000,
    });

    // Resolve the NEW recording via /api/recordings (participant fan-out
    // listByUser) — filter on lobbyName + startedAt so a leftover row for
    // the same (deterministic) dm lobby can't satisfy the assertion.
    //
    // NOT resolved via DdbVerifier.listRecordingsByLobby: that helper
    // walks call-session-bindings.lobbyName-index, and the bindings
    // table doesn't exist in the local stack (the gateway logs
    // `persistCallBinding failed ... non-existent table` on every call),
    // so the DDB lobby resolution always returns [].
    // 60s: legs flush ~10s after hang-up by design (ffmpeg's blocked
    // demux read must time out before SIGINT is honored); finalize +
    // webhook + fan-out follow. 30s was marginal under full-suite load.
    const hankRest = rest.withUser('hank');
    const deadline = Date.now() + 60_000;
    let rec: { callId: string; recordingId: string } | null = null;
    let freshRow: Record<string, unknown> | null = null;
    while (Date.now() < deadline && !rec) {
      const res = await hankRest.recordings
        .list({ limit: 50 })
        .catch(() => ({ items: [] as unknown[], cursor: null }));
      const items = res.items as Array<Record<string, unknown>>;
      const fresh = items.find((item) => {
        if (item['lobbyName'] !== lobbyName) return false;
        const started = Date.parse(String(item['startedAt'] ?? item['createdAt'] ?? ''));
        return Number.isFinite(started) && started >= startedAtMs - 60_000;
      });
      if (fresh) {
        freshRow = fresh;
        rec = {
          callId: String(fresh['callId'] ?? ''),
          recordingId: String(fresh['recordingId'] ?? ''),
        };
      } else {
        await new Promise((r) => setTimeout(r, 1_000));
      }
    }
    expect(
      rec,
      `a NEW recording for ${lobbyName} should appear in /api/recordings within 60s`,
    ).toBeTruthy();
    expect(rec!.recordingId, 'recording row must carry a recordingId').toBeTruthy();
    cleanupIds.push(rec!);

    // D (2026-08 screenshot bug). participantCount must reflect the legs
    // that were RECORDED, not the live roster at webhook time. This was a
    // real two-person call, so anything less than 2 means the webhook
    // counted the shrunken roster again ("3 tiles, captioned 1
    // participant"). lvsWebhooks derives the count from tracks[] ∪ roster.
    expect(
      Number(freshRow!['participantCount']),
      'recording row participantCount must equal the number of recorded legs (2)',
    ).toBe(2);

    // Fetch playback-token — this is where compose-on-end surfaces
    // `composedUrl`. Raw fetch so we can inspect the body shape (the
    // typed client only promises playlistUrl + token).
    const idToken = hankRest.currentUser?.idToken;
    expect(idToken, 'hank should have an idToken').toBeTruthy();
    const playbackUrl = `${hankRest.baseUrls.platformApi}/api/recordings/${encodeURIComponent(rec!.recordingId)}/playback-token`;

    // Compose runs async after finalize — poll the playback-token
    // endpoint until composedUrl/playlistUrl lands (30s budget).
    let composedUrl: unknown = null;
    let playlistUrl: unknown = null;
    const composeDeadline = Date.now() + 30_000;
    while (Date.now() < composeDeadline) {
      const resp = await fetch(playbackUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      if (resp.ok) {
        const body = (await resp.json()) as Record<string, unknown>;
        composedUrl = body['composedUrl'] ?? body['composed_playlist_url'] ?? null;
        playlistUrl = body['playlistUrl'] ?? null;
        if (composedUrl || playlistUrl) break;
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
    expect(
      composedUrl ?? playlistUrl,
      'playback-token response must carry composedUrl or playlistUrl within 30s of call end',
    ).toBeTruthy();

    // Open /recordings/:id as Hank — RecordingPlayer mounts a <video>.
    // Assert real playable metadata: duration + videoWidth.
    const hank = await createUser(browser, {
      as: 'hank',
      path: `/recordings/${rec!.recordingId}`,
    });
    try {
      const video = hank.page.locator('video').first();
      await video.waitFor({ state: 'attached', timeout: 20_000 });
      await hank.page
        .evaluate(() => {
          const v = document.querySelector('video') as HTMLVideoElement | null;
          if (v) return v.play().catch(() => {});
        })
        .catch(() => {});

      // Wait for metadata to flush — `duration` is NaN until then. This
      // is a HARD assertion now: composition is verified working as a
      // product (two-person call → legs + composed.mp4 h264+aac), so a
      // recording that never exposes playable metadata is a regression,
      // not an environment quirk.
      const playable = (await hank.page
        .waitForFunction(
          () => {
            const v = document.querySelector('video') as HTMLVideoElement | null;
            if (!v) return null;
            if (Number.isNaN(v.duration) || v.duration === 0) return null;
            if (!v.videoWidth || v.videoWidth === 0) return null;
            return { duration: v.duration, width: v.videoWidth };
          },
          null,
          { timeout: 30_000, polling: 500 },
        )
        .then((handle) => handle.jsonValue())) as { duration: number; width: number };

      // Compose-on-end contract: duration ≥ 5s (8s hold, 3s trim slack)
      // AND real pixels.
      expect(playable.duration).toBeGreaterThan(5);
      expect(playable.width).toBeGreaterThan(0);
    } finally {
      await hank.dispose();
    }
  });
});
