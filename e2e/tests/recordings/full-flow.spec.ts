// e2e/tests/recordings/full-flow.spec.ts
//
// End-to-end recording write + read for a DM call.
//
// Scenario:
//   1. Two users (hank + carol) connect via the WS client and stage a DM
//      call (recording enabled by default for DM lobbies).
//   2. Both stay in the call long enough that the SFU writes at least one
//      HLS segment.
//   3. Both hang up, triggering the platform-api recording-finalize hook.
//   4. DdbVerifier confirms a row landed in `video-call-recordings` keyed
//      by lobby, with non-zero segment count + duration.
//   5. The frontend `/recordings` page lists the new recording so the user
//      can play it back.

import { test, expect } from '@playwright/test';
import { createUser } from '../../fixtures';
import { TEST_USERS } from '../../fixtures';
import { createRestClient, WsClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';

const TEST_TIMEOUT_MS = 60_000;

test.describe('recordings/full-flow', () => {
  test.setTimeout(TEST_TIMEOUT_MS);

  const ddb = new DdbVerifier();
  const rest = createRestClient();

  // Stable, test-scoped lobby name so re-runs don't collide with other suites.
  const lobbyName = `dm:${TEST_USERS.hank.userId}:${TEST_USERS.carol.userId}`;
  let createdRecordingIds: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    // Best-effort cleanup of the recordings produced during the test —
    // afterEach runs even on failure.
    for (const { callId, recordingId } of createdRecordingIds) {
      await ddb.deleteRecording(callId, recordingId).catch(() => {
        /* swallow — cleanup best-effort */
      });
    }
    createdRecordingIds = [];
  });

  test('DM call writes a recording row + appears on /recordings', async ({
    browser,
  }) => {
    // 1) Stage the call via WS: hank invites, carol accepts.
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const carolWs = await WsClient.connectAs({ userName: 'carol' });

    const callId = `e2e-call-${Date.now()}`;
    try {
      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.carol.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });

      // Carol receives the invite — accept once it lands so the SFU is
      // signalled to start recording.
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

      // 2) Stay in the call long enough for the SFU to flush a recording
      //    segment (mediasoup-recorder writes ~2s HLS chunks).
      await new Promise((resolve) => setTimeout(resolve, 8_000));

      // 3) Both hang up — server-side hooks pick up the participant-exit
      //    events and finalise the recording row.
      hankWs.call.end({ callId, lobbyName });
      carolWs.call.end({ callId, lobbyName });
    } finally {
      await hankWs.close();
      await carolWs.close();
    }

    // 4) DDB verifier — wait for the recording row keyed by lobby. The
    //    finalise pipeline runs async after the SFU closes the producers,
    //    so allow up to 30s (the verifier default).
    const recording = await ddb.waitForRecordingByLobby(lobbyName, 30_000);
    expect(recording).toBeTruthy();
    expect(recording.recordingId).toBeTruthy();
    createdRecordingIds.push({
      callId: recording.callId,
      recordingId: recording.recordingId,
    });

    // Confirm non-zero duration + segment count (any non-zero number is
    // proof the SFU actually wrote media — exact values vary with codec
    // negotiation timing).
    const durationMs = Number(
      (recording as Record<string, unknown>).durationMs ??
        (recording as Record<string, unknown>).duration ??
        0,
    );
    const segmentCount = Number(
      (recording as Record<string, unknown>).segmentCount ??
        (recording as Record<string, unknown>).segments ??
        0,
    );
    expect(durationMs).toBeGreaterThan(0);
    expect(segmentCount).toBeGreaterThan(0);

    // Participants[] should include both userIds — proves the per-user
    // recording-participant join row was written.
    const participants = (recording as Record<string, unknown>)
      .participants as unknown;
    const participantIds = Array.isArray(participants)
      ? participants
          .map((p) =>
            typeof p === 'string'
              ? p
              : (p as Record<string, unknown>)?.userId,
          )
          .filter(Boolean)
      : [];
    expect(participantIds).toEqual(
      expect.arrayContaining([TEST_USERS.hank.userId, TEST_USERS.carol.userId]),
    );

    // 5) Frontend — navigate to /recordings as Hank and confirm the
    //    new recording is listed. We don't depend on a specific list-row
    //    selector; just assert the recordingId is somewhere in the DOM.
    const hank = await createUser(browser, {
      as: 'hank',
      path: '/recordings',
    });
    try {
      // The page fetches /api/recordings on mount. Give the request a
      // bounded window to land before scraping the DOM.
      await hank.page.waitForLoadState('networkidle', { timeout: 15_000 });
      const bodyText = await hank.page.locator('body').innerText();
      expect(bodyText).toContain(recording.recordingId);
    } finally {
      await hank.dispose();
    }

    // Cross-check via REST that the recording is reachable through the
    // platform-api list endpoint — same path the FE uses.
    const hankRest = rest.withUser('hank');
    const listResp = await hankRest.recordings.list({
      limit: 50,
      lobbyName,
    });
    const ids = listResp.items
      .map((item) => (item as Record<string, unknown>).recordingId)
      .filter(Boolean);
    expect(ids).toContain(recording.recordingId);
  });
});
