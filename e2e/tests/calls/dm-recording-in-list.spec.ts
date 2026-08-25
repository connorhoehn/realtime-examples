// e2e/tests/calls/dm-recording-in-list.spec.ts
//
// Regression for the "DM call doesn't appear in /recordings" failure:
// the recordings PAGE must list DM-lobby recordings (not only `room:`
// ones), and the row must open a playable recording.
//
// REWRITTEN 2026-08-24: the previous version seeded the call with
// WS-only signaling clients (`holdDmCallInLobby`) — no WHIP session
// ever existed on the SFU, so no recording could ever be produced and
// the spec was unconditionally red. It now drives a REAL two-browser
// DM call via the presence-list 📞 button (`runRealDmCall`), which is
// the same path a user takes: dm:<sorted ids> lobby, targeted invite,
// fake-camera media through the SFU, clean hang-up → finalize+compose.
//
// Scenario:
//   1. Hank calls Bob from the presence list; Bob accepts; both hold
//      the call ~8s so the SFU records real segment bytes; both hang up.
//   2. Within 30s, GET /api/recordings as Hank returns a NEW dm: row
//      (created after the call started — the dm lobby name is stable
//      across runs, so pre-existing rows for the same pair don't count).
//   3. The /recordings page surfaces the row (recordingId in the DOM).
//   4. Opening the recording mounts a playable <video>.

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';
import { createRestClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';
import { runRealDmCall } from '../../fixtures/lifecycle-helpers';

test.describe('calls/dm-recording-in-list', () => {
  test.setTimeout(150_000);

  const ddb = new DdbVerifier();
  const rest = createRestClient();

  let createdRecordingIds: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    for (const { callId, recordingId } of createdRecordingIds) {
      await ddb.deleteRecording(callId, recordingId).catch(() => {
        /* swallow */
      });
    }
    createdRecordingIds = [];
  });

  test('DM call (dm: lobby) shows up in /api/recordings AND the /recordings page', async ({
    browser,
  }) => {
    // Snapshot recordings that already exist for this pair — the dm:
    // lobby name is deterministic, so only a row NEW since the call
    // proves this call was recorded.
    const { lobbyName, startedAtMs } = await runRealDmCall(browser, {
      callerKey: 'hank',
      calleeKey: 'bob',
      holdMs: 8_000,
    });

    // ── REST path: /api/recordings returns a NEW dm: row ────────────
    // 60s budget: the leg ffmpegs flush ~10s AFTER hang-up by design
    // (SIGINT is only honored once ffmpeg's blocked demux read times
    // out — see LVS RecordingManager stop escalation), then finalize +
    // webhook + participant fan-out run; under full-suite machine load
    // the 30s budget was marginal (observed 40s worst-case).
    const hankRest = rest.withUser('hank');
    const deadline = Date.now() + 60_000;
    let newRow: Record<string, unknown> | null = null;
    while (Date.now() < deadline && !newRow) {
      const res = await hankRest.recordings
        .list({ limit: 50 })
        .catch(() => ({ items: [] as unknown[], cursor: null }));
      const items = res.items as Array<Record<string, unknown>>;
      newRow =
        items.find((item) => {
          if (item['lobbyName'] !== lobbyName) return false;
          const started = Date.parse(String(item['startedAt'] ?? item['createdAt'] ?? ''));
          // Allow 60s of clock skew headroom — SFU stamps startedAt.
          return Number.isFinite(started) && started >= startedAtMs - 60_000;
        }) ?? null;
      if (!newRow) await new Promise((r) => setTimeout(r, 1_000));
    }
    expect(
      newRow,
      `expected a NEW recording for ${lobbyName} (startedAt >= call start) in /api/recordings within 60s`,
    ).toBeTruthy();

    const callId = String(newRow!['callId'] ?? '');
    const recordingId = String(newRow!['recordingId'] ?? '');
    expect(recordingId, 'recording row must carry a recordingId').toBeTruthy();
    if (callId && recordingId) {
      createdRecordingIds.push({ callId, recordingId });
    }

    // ── UI path: /recordings page renders the row + plays back ──────
    const hank = await createUser(browser, { as: 'hank', path: '/recordings' });
    try {
      // ui-components RecordingList renders one
      // [data-testid="recording-row"][data-recording-id="<id>"] per
      // recording — the raw id lives in the attribute, not in text.
      // The list re-fetches periodically; give it a polling budget.
      const row = hank.page.locator(`[data-recording-id="${recordingId}"]`);
      await expect(
        row.first(),
        `recording row for ${recordingId} should appear on /recordings`,
      ).toBeVisible({ timeout: 20_000 });

      // Open the recording via the row itself (RecordingList rows are
      // role=button when clickable); deep-link as fallback.
      const clickedViaUI = await row
        .first()
        .click({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false);
      if (!clickedViaUI) {
        // Keep the SAME (isolated) identity on the direct-URL fallback —
        // a bare ?as=hank would re-mint the shared dev-hank subject and
        // the participant-gated recording would 403.
        await hank.page.goto(`/recordings/${recordingId}?as=${hank.asParam}`);
      }
      // RecordingPlayer renders a <video> once playbackToken resolves.
      await hank.page.waitForSelector('video', { timeout: 20_000 });
      expect((await hank.page.locator('video').count()) > 0).toBe(true);
    } finally {
      await hank.dispose();
    }
  });
});
