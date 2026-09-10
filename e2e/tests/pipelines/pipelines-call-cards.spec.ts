// e2e/tests/pipelines/pipelines-call-cards.spec.ts
//
// A real audio call in a recording-enabled room ends in TWO cards in the
// room's chat, each posted by a pipeline run:
//   - `recording-finalize` → "recording  Call recording (N min) — ready to watch"
//   - `call-transcription` → "transcript …" (word count, or "No speech was found")
//
// Grace starts the call from the conversation header, stays 12s so the SFU
// writes at least one segment, hangs up, and waits for the cards. Headless
// Chrome has no microphone, so getUserMedia is stubbed with an AudioContext
// oscillator (needs no permission).
//
//   npx playwright test tests/pipelines/pipelines-call-cards.spec.ts --retries=0 --workers=1
//
// The room `pipeline-live` (audio-only, recording on) is created if missing.

import { expect, test } from '@playwright/test';
import { api, ApiError, getRun, listRuns, pollUntil } from '../../helpers/pipelines';

const ROOM_SLUG = 'pipeline-live';
const LOBBY = `room:${ROOM_SLUG}`;
const IN_CALL_MS = 12_000;

async function ensureRoom(): Promise<void> {
  try {
    await api(`/api/rooms/${ROOM_SLUG}`);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 404) throw err;
    await api('/api/rooms', {
      method: 'POST',
      body: {
        name: 'Pipeline Live',
        slug: ROOM_SLUG,
        visibility: 'org',
        settings: { audioOnly: true, recordingEnabled: true, softCap: 25 },
      },
    });
  }
}

test.describe('pipelines/call-cards', () => {
  test.setTimeout(120_000);

  test('an audio call in a recording room yields recording + transcript cards from pipeline runs', async ({ page }) => {
    await ensureRoom();
    const callStartedAt = new Date();

    // No microphone in headless Chrome: hand the app a MediaStream from an
    // oscillator. AudioContext + createMediaStreamDestination need no
    // permission, unlike the real device path.
    await page.addInitScript(() => {
      const md = navigator.mediaDevices;
      if (!md) return;
      md.getUserMedia = async () => {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        osc.frequency.value = 440;
        const gain = ctx.createGain();
        gain.gain.value = 0.2;
        const dst = ctx.createMediaStreamDestination();
        osc.connect(gain).connect(dst);
        osc.start();
        void ctx.resume();
        return dst.stream;
      };
      md.enumerateDevices = async () => [];
    });

    // ── 1. Start the call from the conversation header ───────────────────
    await page.goto(`/social/chat/c/${LOBBY}?as=grace`);
    const callButton = page.getByTestId('dm-thread-call');
    await expect(callButton).toBeVisible({ timeout: 30_000 });
    await expect(callButton).toBeEnabled({ timeout: 30_000 });
    await callButton.click();

    // The embedded call panel's hang-up control is the proof we are in.
    const leave = page.getByTestId('media-controls-leave');
    await expect(leave, 'the call never connected — no hang-up control appeared').toBeVisible({ timeout: 45_000 });
    const failed = page.getByTestId('hangout-failed-banner');
    await expect(failed).toHaveCount(0);

    // Long enough for the SFU to write a segment; the fixed wait IS the test
    // input (a 0s call has nothing to record).
    await page.waitForTimeout(IN_CALL_MS);
    await expect(failed, 'the call failed while in progress').toHaveCount(0);
    await leave.click();
    await expect(leave).toHaveCount(0, { timeout: 15_000 });

    // ── 2. Hang-up starts a recording-finalize run for THIS call ─────────
    //
    // The room's chat keeps the cards of every earlier call, so the cards
    // are addressed by run id (`data-run-id`), never by text alone. The list
    // is only used to DISCOVER the run: its status column lags the detail
    // endpoint (observed `running` in the list after the detail said
    // `completed`), so status is read from `GET …/runs/:id`.
    const finalize = await pollUntil(
      'a recording-finalize run started for this call',
      () => listRuns('recording-finalize'),
      (rs) => rs.some((r) => new Date(r.startedAt ?? 0) > callStartedAt),
      { timeoutMs: 60_000, intervalMs: 2_000 },
    ).then((rs) => rs.find((r) => new Date(r.startedAt ?? 0) > callStartedAt)!);

    const cardFor = (runId: string) =>
      page.locator(`[data-testid="agent-run-card"][data-run-id="${runId}"]`);

    // ── 3. The recording card, posted to this room by the announce step ──
    const recordingCard = cardFor(finalize.runId);
    await expect(recordingCard, 'no "Call recording" card was posted for this call').toBeVisible({ timeout: 60_000 });
    await expect(recordingCard).toContainText('Call recording');

    const finalizeDone = await pollUntil(
      `recording-finalize run ${finalize.runId} completed`,
      () => getRun('recording-finalize', finalize.runId),
      (r) => r.status === 'completed' || r.status === 'failed',
      { timeoutMs: 60_000, intervalMs: 2_000 },
    );
    expect(finalizeDone.status, JSON.stringify(finalizeDone.error ?? '')).toBe('completed');
    expect(finalizeDone.steps?.resolve?.output?.lobbyName).toBe(LOBBY);
    expect(finalizeDone.steps?.['await-compose']?.output?.composeStatus).toBe('ok');
    // Not asserted: `steps.announce.output.posted`. In a COMPLETED run the
    // snapshot still shows the announce step as `running` with no output
    // (the card it posted is on screen), so the card is the evidence here.
    await expect(recordingCard).toContainText('ready to watch');
    await expect(recordingCard.getByTestId('agent-run-card-phase')).toHaveText('Updated', { timeout: 30_000 });
    await expect(recordingCard).toContainText(/Recording ready|Updated/);

    // ── 4. The transcript card, from the child call-transcription run ────
    //
    // Found through the runs list rather than
    // `steps['start-transcription'].output.transcriptionRunId`: in the
    // completed run's snapshot the two tail steps (announce,
    // start-transcription) stay `running` with no output, every time.
    const transcriptionRunId = await pollUntil(
      'a call-transcription run started for this call',
      () => listRuns('call-transcription'),
      (rs) => rs.some((r) => new Date(r.startedAt ?? 0) > callStartedAt && r.steps?.trigger?.output?.lobbyName === LOBBY),
      { timeoutMs: 30_000, intervalMs: 2_000 },
    ).then((rs) => rs.find((r) => new Date(r.startedAt ?? 0) > callStartedAt && r.steps?.trigger?.output?.lobbyName === LOBBY)!.runId);

    const transcriptCard = cardFor(transcriptionRunId);
    await expect(transcriptCard, 'no transcript card was posted for this call').toBeVisible({ timeout: 60_000 });
    await expect(transcriptCard).toContainText('transcript');

    const transcription = await pollUntil(
      `call-transcription run ${transcriptionRunId} completed`,
      () => getRun('call-transcription', transcriptionRunId),
      (r) => r.status === 'completed' || r.status === 'failed',
      { timeoutMs: 60_000, intervalMs: 2_000 },
    );
    expect(transcription.status, JSON.stringify(transcription.error ?? '')).toBe('completed');
    await expect(transcriptCard.getByTestId('agent-run-card-phase')).toHaveText('Updated', { timeout: 30_000 });
    await expect(transcriptCard).toContainText(/Transcript ready|No speech was found|Updated/);
  });
});
