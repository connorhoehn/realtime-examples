// e2e/tests/recordings/dm-visibility.spec.ts
//
// Problem 1 regression test (2026-05-23). DM (1:1) call recordings used to
// be invisible on the /recordings page even though group hangouts worked.
// Root cause: when the LVS webhook's Redis arn-index lookup missed (common
// in dev between DM start/end), the platform-api persisted the recording
// under an empty lobbyName + no startedBy → zero fan-out rows written →
// listByUser never returned it.
//
// This test asserts the SLO baseline: a DM call's recording surfaces on
// /api/recordings within 10s of call-end (the user's ask), AND the FE
// list renders the DM badge so users can recognise the row at a glance.

import { test, expect } from '@playwright/test';
import { createUser } from '../../fixtures';
import { TEST_USERS } from '../../fixtures';
import { createRestClient, WsClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';

const TEST_TIMEOUT_MS = 45_000;
// User's SLO: list must surface a DM recording inside 10s of call-end.
const LIST_VISIBILITY_BUDGET_MS = 10_000;

test.describe('recordings/dm-visibility', () => {
  test.setTimeout(TEST_TIMEOUT_MS);

  const ddb = new DdbVerifier();
  const rest = createRestClient();

  const lobbyName = `dm:${TEST_USERS.hank.userId}:${TEST_USERS.carol.userId}`;
  let createdRecordings: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    for (const { callId, recordingId } of createdRecordings) {
      await ddb.deleteRecording(callId, recordingId).catch(() => { /* */ });
    }
    createdRecordings = [];
  });

  test('DM recording appears on /api/recordings within 10s of call-end', async ({
    browser,
  }) => {
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const carolWs = await WsClient.connectAs({ userName: 'carol' });
    const callId = `e2e-dm-vis-${Date.now()}`;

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

      // 5s of media is enough for the SFU to flush at least one segment.
      await new Promise((resolve) => setTimeout(resolve, 5_000));

      // Stamp the call-end timestamp so we can measure list-visibility latency.
      const callEndAt = Date.now();
      hankWs.call.end({ callId, lobbyName });
      carolWs.call.end({ callId, lobbyName });

      // SLO check — Hank's user-scoped /api/recordings list must contain
      // the new recording inside LIST_VISIBILITY_BUDGET_MS of call-end.
      const hankRest = rest.withUser('hank');
      let visibleAfterMs = -1;
      let visibleRecordingId: string | undefined;
      const start = Date.now();
      while (Date.now() - callEndAt < LIST_VISIBILITY_BUDGET_MS) {
        const listResp = await hankRest.recordings.list({ limit: 20 });
        const dmItems = listResp.items.filter((item) => {
          const lobby = (item as Record<string, unknown>).lobbyName as string | undefined;
          return lobby === lobbyName;
        });
        if (dmItems.length > 0) {
          visibleAfterMs = Date.now() - callEndAt;
          visibleRecordingId = (dmItems[0] as Record<string, unknown>).recordingId as string;
          createdRecordings.push({
            callId: (dmItems[0] as Record<string, unknown>).callId as string,
            recordingId: visibleRecordingId,
          });
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      // eslint-disable-next-line no-console
      console.log(`[dm-visibility] DM recording surfaced after ${visibleAfterMs}ms (budget ${LIST_VISIBILITY_BUDGET_MS}ms, poll start ${start - callEndAt}ms after end)`);
      expect(visibleAfterMs, 'DM recording must surface within 10s of call-end').toBeGreaterThan(0);
      expect(visibleAfterMs).toBeLessThan(LIST_VISIBILITY_BUDGET_MS);
      expect(visibleRecordingId).toBeTruthy();

      // FE smoke — Hank's /recordings page renders the DM badge.
      const hank = await createUser(browser, { as: 'hank', path: '/recordings' });
      try {
        await hank.page.waitForLoadState('networkidle', { timeout: 15_000 });
        // Wait for the recording row to render (uses the data-recording-id
        // attribute from ui-components RecordingList).
        await hank.page
          .locator(`[data-recording-id="${visibleRecordingId}"]`)
          .click({ timeout: 10_000 });
        // The detail panel renders the DM badge (Chip tone=purple,
        // data-testid=recording-dm-badge added by RecordingsPage).
        await expect(hank.page.locator('[data-testid="recording-dm-badge"]'))
          .toBeVisible({ timeout: 5_000 });
      } finally {
        await hank.dispose();
      }
    } finally {
      await hankWs.close();
      await carolWs.close();
    }
  });
});
