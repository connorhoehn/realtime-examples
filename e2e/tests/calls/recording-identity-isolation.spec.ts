// GATE (2026-08-25 audit): e2e test calls must NOT pollute a real dev
// user's recordings list.
//
// The suite used to run as the same eight shared dev identities a human
// uses in this browser, so every fake-camera test call on a
// recording-armed lobby landed in the operator's "Past Calls"
// (participant-gated on userId). Fixtures now default to per-run
// ISOLATED subjects (fixtures/runIdentity.ts) — this spec is the bite:
//
//   1. Run a real recorded call with (isolated) hank + carol.
//   2. The recording MUST appear for the isolated identity that made it
//      (proves the recording pipeline still works end-to-end, and that
//      this spec isn't green because recording broke entirely).
//   3. The SAME recording MUST be absent for the SHARED `dev-hank`
//      subject — what a human browsing as Hank actually sees.
//
// If someone reverts fixtures to shared identities, step 3 goes red.

import { expect, test } from '@playwright/test';
import { createUserPair } from '../../fixtures';
import { createRestClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';
import { optInToCallRecording } from '../../fixtures/lifecycle-helpers';
import { Hangout, dmLobbyName } from '../../page-objects';

interface RecordingRow {
  recordingId?: string;
  callId?: string;
  startedAt?: string;
  lobbyName?: string;
}

test.describe('calls/recording-identity-isolation', () => {
  test.setTimeout(180_000);

  const ddb = new DdbVerifier();
  let cleanup: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    for (const { callId, recordingId } of cleanup) {
      await ddb.deleteRecording(callId, recordingId).catch(() => { /* */ });
    }
    cleanup = [];
  });

  test('a test call records for its isolated identity but never for the shared dev user', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'hank' }, b: { as: 'carol' } });
    expect(pair.a.userId, 'fixtures must default to isolated identities').toMatch(/^dev-e2e-hank-/);
    // The call is a DM (started from the DM header), and a DM call records
    // only when both people have opted in.
    await optInToCallRecording(pair.a.asParam);
    await optInToCallRecording(pair.b.asParam);
    const callStartedAt = new Date().toISOString();
    try {
      const hank = new Hangout(pair.a.page);
      const carol = new Hangout(pair.b.page);
      await hank.openHangout(pair.b);
      await carol.acceptIncomingCall();
      await hank.waitForRemoteCount(1, 20_000);
      // Hold long enough for the recorder to capture real segment bytes.
      await pair.a.page.waitForTimeout(6_000);
      await hank.hangUp();
      await carol.hangUp().catch(() => { /* ended by peer */ });
    } finally {
      await pair.disposeAll();
    }

    // 2. The recording appears for the ISOLATED identity.
    const rest = createRestClient();
    const asIsolated = rest.withUser(pair.a.asParam);
    let mine: RecordingRow | undefined;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !mine) {
      const { items } = await asIsolated.recordings.list({ limit: 50 });
      mine = (items as RecordingRow[]).find(
        (r) => (r.startedAt ?? '') >= callStartedAt && r.lobbyName === dmLobbyName(pair.a, pair.b),
      );
      if (!mine) await new Promise((r) => setTimeout(r, 2_000));
    }
    expect(
      mine,
      'the isolated identity must see its own new recording (else recording itself broke and this gate proves nothing)',
    ).toBeTruthy();
    if (mine?.callId && mine.recordingId) {
      cleanup.push({ callId: mine.callId, recordingId: mine.recordingId });
    }

    // 3. The SHARED dev-hank subject must NOT see it.
    const asSharedHank = rest.withUser('hank', { isolated: false });
    const shared = await asSharedHank.recordings.list({ limit: 100 });
    const leaked = (shared.items as RecordingRow[]).find(
      (r) => r.recordingId === mine!.recordingId,
    );
    expect(
      leaked,
      `test recording ${mine!.recordingId} leaked into the SHARED dev-hank list — test identities are polluting real users' Past Calls again`,
    ).toBeUndefined();
  });
});
