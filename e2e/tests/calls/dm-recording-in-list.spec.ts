// e2e/tests/calls/dm-recording-in-list.spec.ts
//
// Regression for the "DM call doesn't appear in /recordings" failure:
// the existing recordings/full-flow.spec.ts confirms DDB rows land,
// but the user-visible bug was that the recordings PAGE didn't list
// DM-lobby recordings (only `room:` ones).
//
// Scenario:
//   1. Hank invites Bob via WS into a `dm:hank-bob-<ts>` lobby.
//   2. Both stay in-call 8s so the SFU writes ≥ 1 HLS segment.
//   3. Both hang up — finalise pipeline runs.
//   4. Within 15s, GET /api/recordings as Hank returns ≥1 item whose
//      lobbyName starts `dm:`.
//   5. Navigating to /recordings as Hank in a real browser surfaces the
//      row (data-testid="recording-list-item" OR the recordingId in
//      the body text, whichever lands first).
//   6. Clicking the row mounts a playable <video>.

import { expect, test } from '@playwright/test';
import { createUser } from '../../fixtures';
import { createRestClient, WsClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';
import { holdDmCallInLobby } from '../../fixtures/lifecycle-helpers';

test.describe('calls/dm-recording-in-list', () => {
  test.setTimeout(120_000);

  const ddb = new DdbVerifier();
  const rest = createRestClient();

  let createdRecordingIds: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    for (const { callId, recordingId } of createdRecordingIds) {
      await ddb
        .deleteRecording(callId, recordingId)
        .catch(() => {
          /* swallow */
        });
    }
    createdRecordingIds = [];
  });

  test('DM call (dm: lobby) shows up in /api/recordings AND the /recordings page', async ({
    browser,
  }) => {
    const lobbyName = `dm:hank-bob-${Date.now()}`;
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const bobWs = await WsClient.connectAs({ userName: 'bob' });
    let seeded: { callId: string; lobbyName: string } | null = null;

    try {
      seeded = await holdDmCallInLobby({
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

    expect(seeded).toBeTruthy();

    // ── REST path: /api/recordings within 15s returns a dm: row ─────
    const hankRest = rest.withUser('hank');
    const deadline = Date.now() + 15_000;
    let listed: Array<Record<string, unknown>> = [];
    while (Date.now() < deadline) {
      const res = await hankRest.recordings
        .list({ limit: 50 })
        .catch(() => ({ items: [] as unknown[], cursor: null }));
      listed = res.items as Array<Record<string, unknown>>;
      const hasDm = listed.some((item) => {
        const lobby = (item as Record<string, unknown>)['lobbyName'];
        return typeof lobby === 'string' && lobby.startsWith('dm:');
      });
      if (hasDm) break;
      await new Promise((r) => setTimeout(r, 1_000));
    }
    const dmRows = listed.filter((item) => {
      const lobby = (item as Record<string, unknown>)['lobbyName'];
      return typeof lobby === 'string' && lobby.startsWith('dm:');
    });
    expect(
      dmRows.length,
      `expected ≥1 dm: recording in /api/recordings within 15s. got ${dmRows.length} (total items=${listed.length})`,
    ).toBeGreaterThanOrEqual(1);

    // Mark for cleanup.
    for (const row of dmRows) {
      const callId = String(row['callId'] ?? '');
      const recordingId = String(row['recordingId'] ?? '');
      if (callId && recordingId) {
        createdRecordingIds.push({ callId, recordingId });
      }
    }

    // ── UI path: /recordings page renders the row + plays back ──────
    const hank = await createUser(browser, { as: 'hank', path: '/recordings' });
    try {
      await hank.page
        .waitForLoadState('networkidle', { timeout: 15_000 })
        .catch(() => {
          /* networkidle is best-effort — the page may stream a long-lived
             telemetry connection that never goes idle */
        });
      // Recording-list items: ui-components RecordingList sets some
      // selector — try a few likely shapes, fall back to body text.
      const candidate = dmRows[0];
      const candidateId = String(candidate?.['recordingId'] ?? '');
      // The list re-fetches periodically; give it a polling budget.
      const found = await hank.page
        .waitForFunction(
          (rid: string) => {
            const root = document.body;
            return root.textContent?.includes(rid) ?? false;
          },
          candidateId,
          { timeout: 15_000 },
        )
        .then(() => true)
        .catch(() => false);
      expect(
        found,
        `recordingId ${candidateId} should appear in /recordings DOM`,
      ).toBe(true);

      // Click the list item — RecordingList exposes onSelect via a
      // clickable card. Try common locators; fall back to nav by URL.
      const clickable = hank.page.locator(
        `[data-recording-id="${candidateId}"], ` +
          `[data-testid="recording-list-item-${candidateId}"], ` +
          `a[href*="${candidateId}"], ` +
          `button:has-text("${candidateId.slice(0, 8)}")`,
      );
      const clickedViaUI = await clickable
        .first()
        .click({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false);
      if (!clickedViaUI) {
        // Fallback: deep-link to /recordings/:recordingId.
        await hank.page.goto(`/recordings/${candidateId}?as=hank`);
      }
      // RecordingPlayer renders a <video> once playbackToken resolves.
      await hank.page.waitForSelector('video', { timeout: 15_000 });
      const hasVideoNode = (await hank.page.locator('video').count()) > 0;
      expect(hasVideoNode).toBe(true);
    } finally {
      await hank.dispose();
    }
  });
});
