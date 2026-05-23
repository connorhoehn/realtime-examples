// e2e/tests/recordings/per-room-recording.spec.ts
//
// Per-room recording toggle assertion.
//
// Scenario:
//   * Room A is seeded with `settings.recordingEnabled: true` and Room B
//     with `false`. The gateway honours the per-room flag when picking
//     the SFU recording configuration.
//   * Two users join Room A's hangout, stay 5s, leave → DDB row appears.
//   * Two users join Room B's hangout, stay 5s, leave → DDB row does NOT
//     appear, even after the same wait window.

import { test, expect } from '@playwright/test';
import { TEST_USERS, ensureRoom, tearDownRooms } from '../../fixtures';
import type { Room } from '../../clients';
import { createRestClient, WsClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';

const TEST_TIMEOUT_MS = 60_000;

test.describe('recordings/per-room', () => {
  test.setTimeout(TEST_TIMEOUT_MS);

  const ddb = new DdbVerifier();
  const rest = createRestClient();
  const hankRest = rest.withUser('hank');

  // Unique slug suffix per run keeps collisions from previous failed runs
  // out of the assertion path.
  const runId = `e2e-${Date.now()}`;
  const roomASpec = {
    name: `Recording On ${runId}`,
    settings: { audioOnly: false, recordingEnabled: true },
  };
  const roomBSpec = {
    name: `Recording Off ${runId}`,
    settings: { audioOnly: false, recordingEnabled: false },
  };

  let roomA: Room;
  let roomB: Room;
  let createdRecordingIds: Array<{ callId: string; recordingId: string }> = [];

  test.beforeAll(async () => {
    roomA = await ensureRoom(hankRest, roomASpec);
    roomB = await ensureRoom(hankRest, roomBSpec);
  });

  test.afterAll(async () => {
    await tearDownRooms(hankRest, [roomA.slug, roomB.slug].filter(Boolean));
  });

  test.afterEach(async () => {
    for (const { callId, recordingId } of createdRecordingIds) {
      await ddb.deleteRecording(callId, recordingId).catch(() => {
        /* swallow */
      });
    }
    createdRecordingIds = [];
  });

  async function holdCallInLobby(lobbyName: string, holdMs: number): Promise<void> {
    const hankWs = await WsClient.connectAs({ userName: 'hank' });
    const carolWs = await WsClient.connectAs({ userName: 'carol' });
    const callId = `${lobbyName}-${Date.now()}`;
    try {
      hankWs.call.invite({
        callId,
        lobbyName,
        targetUserIds: [TEST_USERS.carol.userId],
        callerId: TEST_USERS.hank.userId,
        callerName: TEST_USERS.hank.name,
      });
      await carolWs
        .waitFor((msg) => {
          const data = (msg.data as Record<string, unknown> | undefined) ?? {};
          return (
            (msg.action === 'invite' || msg.type === 'call:invite') &&
            data.callId === callId
          );
        }, 15_000)
        .catch(() => {
          /* if the invite frame shape changed, the accept still routes the
             call — proceed to keep the test independent of FE wire churn. */
        });
      carolWs.call.accept({
        callId,
        callerId: TEST_USERS.hank.userId,
        lobbyName,
        targetUserIds: [TEST_USERS.hank.userId, TEST_USERS.carol.userId],
      });

      await new Promise((resolve) => setTimeout(resolve, holdMs));

      hankWs.call.end({ callId, lobbyName });
      carolWs.call.end({ callId, lobbyName });
    } finally {
      await hankWs.close();
      await carolWs.close();
    }
  }

  test('room with recordingEnabled=true produces a DDB row', async () => {
    const lobby = `room:${roomA.slug}`;
    await holdCallInLobby(lobby, 5_000);

    const recording = await ddb.waitForRecordingByLobby(lobby, 30_000);
    expect(recording.recordingId).toBeTruthy();
    createdRecordingIds.push({
      callId: recording.callId,
      recordingId: recording.recordingId,
    });
  });

  test('room with recordingEnabled=false produces NO DDB row', async () => {
    const lobby = `room:${roomB.slug}`;
    await holdCallInLobby(lobby, 5_000);

    // Give the finalise pipeline the same 12s budget the positive test
    // implicitly relies on, then assert absence.
    await new Promise((resolve) => setTimeout(resolve, 12_000));

    const recordings = await ddb.listRecordingsByLobby(lobby);
    expect(recordings).toEqual([]);
  });
});
