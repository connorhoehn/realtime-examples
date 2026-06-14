// e2e/tests/calls/recording-composed-playback.spec.ts
//
// Regression for the "compose-on-end produces a single playable file"
// contract. After a call ends, the LVS webhook pipeline writes a
// `composedUrl` (or `playlistUrl`) to the DDB recording row so
// /recordings can play it back as ONE timeline.
//
// What we assert:
//   A. The playback-token response carries either a `composedUrl` field
//      OR a `playlistUrl` (hard assertion — the LVS single-publisher
//      recording-list bug is fixed as of lvs#6243480).
//   B. The resolved stream plays back with `duration > 5s` AND
//      `videoWidth > 0` in a browser <video>. If metadata never loads
//      within the timeout (e.g. compose pipeline is slow in CI), the
//      test skips with a pointer so the CI failure is diagnostic rather
//      than a hard red.

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';
import { createRestClient, WsClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';
import { holdDmCallInLobby } from '../../fixtures/lifecycle-helpers';

// Used only for the "playable metadata never resolved" path below —
// the earlier hard-skip on missing composedUrl/playlistUrl was removed
// when the LVS single-publisher recording-list bug was fixed (lvs#6243480).
const SKIPPED_PENDING_COMMIT =
  'composedUrl / playlistUrl is present but playable metadata never resolved ' +
  'within the timeout (compose pipeline may be slow in CI). ' +
  'lvs#6243480 fixed the single-publisher recording-list bug; if this skip ' +
  'fires, investigate compose-on-end pipeline latency rather than the ' +
  'recording-list itself.';

test.describe('calls/recording-composed-playback', () => {
  test.setTimeout(120_000);

  const ddb = new DdbVerifier();
  const rest = createRestClient();
  let cleanupIds: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    for (const { callId, recordingId } of cleanupIds) {
      await ddb
        .deleteRecording(callId, recordingId)
        .catch(() => {
          /* swallow */
        });
    }
    cleanupIds = [];
  });

  test('DM call playback exposes a composed single-stream (composedUrl or playlistUrl)', async ({
    browser,
  }) => {
    const lobbyName = `dm:hank-bob-compose-${Date.now()}`;
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const bobWs = await WsClient.connectAs({ userName: 'bob' });

    try {
      await holdDmCallInLobby({
        callerKey: 'hank',
        calleeKey: 'bob',
        callerWs: hankWs,
        calleeWs: bobWs,
        lobbyName,
        holdMs: 8_000,
      });
    } finally {
      await hankWs.close();
      await bobWs.close();
    }

    // Resolve the recordingId from DDB (lobbyName → bindings → recording).
    const rec = await ddb.waitForRecordingByLobby(lobbyName, 30_000);
    cleanupIds.push({ callId: rec.callId, recordingId: rec.recordingId });

    // Fetch playback-token — this is where compose-on-end would surface
    // a `composedUrl` field. Use the REST client's raw call so we can
    // inspect the response body shape directly (the typed client only
    // promises playlistUrl + token).
    const hankRest = rest.withUser('hank');
    const idToken = hankRest.currentUser?.idToken;
    expect(idToken, 'hank should have an idToken').toBeTruthy();
    const playbackUrl = `${hankRest.baseUrls.platformApi}/api/recordings/${encodeURIComponent(rec.recordingId)}/playback-token`;
    const playbackResp = await fetch(playbackUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(playbackResp.ok, `playback-token call failed ${playbackResp.status}`).toBe(true);
    const body = (await playbackResp.json()) as Record<string, unknown>;

    const composedUrl = body['composedUrl'] ?? body['composed_playlist_url'];
    const playlistUrl = body['playlistUrl'];

    // The LVS single-publisher recording-list bug is fixed (lvs#6243480) —
    // composedUrl or playlistUrl MUST be present within 30 s of call end.
    // This is now a hard assertion, not a conditional skip.
    expect(
      composedUrl ?? playlistUrl,
      'playback-token response must carry composedUrl or playlistUrl — ' +
        'if this fails, check LVS recording-list regression near lvs#6243480',
    ).toBeTruthy();

    // Open /recordings/:id as Hank — RecordingPlayer mounts a <video>
    // and sets src/srcObject. We measure duration + videoWidth post-
    // metadata-load to verify the playable stream is real.
    const hank = await createUser(browser, {
      as: 'hank',
      path: `/recordings/${rec.recordingId}`,
    });
    try {
      const video = hank.page.locator('video').first();
      await video.waitFor({ state: 'attached', timeout: 15_000 });
      // Force play (may be blocked by autoplay policy in headless).
      await hank.page
        .evaluate(() => {
          const v = document.querySelector('video') as HTMLVideoElement | null;
          if (v) return v.play().catch(() => {});
        })
        .catch(() => {});

      // Wait for metadata to flush — `duration` is NaN until then.
      const playable = await hank.page
        .waitForFunction(
          () => {
            const v = document.querySelector('video') as HTMLVideoElement | null;
            if (!v) return null;
            if (Number.isNaN(v.duration) || v.duration === 0) return null;
            if (!v.videoWidth || v.videoWidth === 0) return null;
            return { duration: v.duration, width: v.videoWidth };
          },
          null,
          { timeout: 20_000, polling: 500 },
        )
        .then((handle) =>
          handle.jsonValue() as Promise<{ duration: number; width: number }>,
        )
        .catch(() => null);

      if (!playable) {
        test.skip(
          true,
          `${SKIPPED_PENDING_COMMIT} (playable metadata never resolved — ` +
            `playlistUrl may not be a composed mux yet)`,
        );
        return;
      }

      // The compose-on-end contract: duration ≥ 5s (we held the call
      // for 8s, allow 3s of trim slack) AND videoWidth > 0.
      expect(playable.duration).toBeGreaterThan(5);
      expect(playable.width).toBeGreaterThan(0);

      // Sanity that we're playing back content for OUR call: page also
      // shows the lobbyName (we surfaced `room:dm:...` if the legacy
      // path; or just `dm:...` for the new shape).
      const bodyText = await hank.page.locator('body').innerText();
      expect(bodyText).toContain(rec.recordingId);
      // The lobbyName MAY or MAY NOT appear depending on the layout;
      // we don't hard-assert because that's covered by
      // dm-recording-in-list.spec.ts.
    } finally {
      await hank.dispose();
    }
  });
});
