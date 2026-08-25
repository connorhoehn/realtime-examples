// e2e/tests/calls/dm-recording-transcript.spec.ts
//
// GATE for the call-recording transcription pipeline (2026-08-24):
// a REAL DM call must end with a transcript.json on disk for the new
// recording, produced by the OpenSuperWhisper host engine
// (transcription-worker-host Tilt local_resource → MQ
// transcription-job-queued → engine seam → merge → storage).
//
// What broke before (so this spec can't silently rot):
//   - the k8s worker pod was dead (ImagePullBackOff after colima disk
//     pressure GC'd the Tilt-built image) → nothing consumed the queue;
//   - event-catalog wraps jobs as {eventName, payload, metadata} but
//     the worker read recordingId at the TOP level → every job was
//     "malformed" and deleted even when the pod ran.
//
// Assertions are structural, not lexical: Chrome's fake-camera audio is
// a synthetic tone, and Whisper's classic output for near-silence is
// "Thank you." / "*music*" hallucinations. We assert the transcript
// EXISTS, carries the right recordingId, names the engine that produced
// it (so a faster-whisper run can't greenwash this gate), and has
// non-empty text — never specific words.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { createRestClient } from '../../clients';
import { DdbVerifier } from '../../verifiers';
import { runRealDmCall } from '../../fixtures/lifecycle-helpers';

// Same hostPath the SFU writes recordings to and the worker writes
// transcript.json into (Tiltfile LVS_RECORDINGS_DIR).
const RECORDINGS_DIR =
  process.env.LVS_RECORDINGS_DIR ??
  path.resolve(__dirname, '../../../.tilt-lvs-recordings');

// Mirror of LVS arnSafe() / worker _arn_safe().
const arnSafe = (arn: string): string => arn.replace(/[^A-Za-z0-9._-]/g, '_');

test.describe('calls/dm-recording-transcript', () => {
  // Call (~40s) + recording finalize (~60s worst-case) + queue poll +
  // ~20s/leg transcription. 300s leaves headroom on a loaded machine.
  test.setTimeout(300_000);

  const ddb = new DdbVerifier();
  const rest = createRestClient();

  let created: Array<{ callId: string; recordingId: string }> = [];

  test.afterEach(async () => {
    for (const { callId, recordingId } of created) {
      await ddb.deleteRecording(callId, recordingId).catch(() => {});
    }
    created = [];
  });

  test('real DM call produces transcript.json via the opensuperwhisper engine', async ({
    browser,
  }) => {
    const { lobbyName, startedAtMs } = await runRealDmCall(browser, {
      callerKey: 'hank',
      calleeKey: 'bob',
      holdMs: 8_000,
    });

    // ── 1. The recording row lands in /api/recordings (≤60s) ────────
    const hankRest = rest.withUser('hank');
    let row: Record<string, unknown> | null = null;
    const rowDeadline = Date.now() + 60_000;
    while (Date.now() < rowDeadline && !row) {
      const res = await hankRest.recordings
        .list({ limit: 50 })
        .catch(() => ({ items: [] as unknown[], cursor: null }));
      row =
        (res.items as Array<Record<string, unknown>>).find((item) => {
          if (item['lobbyName'] !== lobbyName) return false;
          const started = Date.parse(String(item['startedAt'] ?? item['createdAt'] ?? ''));
          return Number.isFinite(started) && started >= startedAtMs - 60_000;
        }) ?? null;
      if (!row) await new Promise((r) => setTimeout(r, 1_000));
    }
    expect(row, `new recording row for ${lobbyName} within 60s`).toBeTruthy();

    const recordingId = String(row!['recordingId'] ?? '');
    const callId = String(row!['callId'] ?? '');
    const channelArn = String(row!['channelArn'] ?? '');
    expect(recordingId).toBeTruthy();
    if (callId && recordingId) created.push({ callId, recordingId });

    // ── 2. transcript.json appears on disk (worker consumed the job) ─
    // Resolve the path from channelArn when the row carries it, else
    // scan for the recordingId directory (row shape drift tolerance).
    const findTranscript = (): string | null => {
      if (channelArn) {
        const p = path.join(RECORDINGS_DIR, arnSafe(channelArn), recordingId, 'transcript.json');
        return fs.existsSync(p) ? p : null;
      }
      for (const arnDir of fs.readdirSync(RECORDINGS_DIR)) {
        const p = path.join(RECORDINGS_DIR, arnDir, recordingId, 'transcript.json');
        if (fs.existsSync(p)) return p;
      }
      return null;
    };

    let transcriptPath: string | null = null;
    const transcriptDeadline = Date.now() + 150_000;
    while (Date.now() < transcriptDeadline && !transcriptPath) {
      transcriptPath = findTranscript();
      if (!transcriptPath) await new Promise((r) => setTimeout(r, 2_000));
    }
    expect(
      transcriptPath,
      `transcript.json for ${recordingId} under ${RECORDINGS_DIR} within 150s — ` +
        'is the transcription-worker-host Tilt resource running?',
    ).toBeTruthy();

    // ── 3. Structural + provenance assertions ────────────────────────
    const doc = JSON.parse(fs.readFileSync(transcriptPath!, 'utf8')) as {
      recordingId: string;
      engine: string;
      timestampGranularity: string;
      speakerCount: number;
      segments: Array<{ text: string; speakerId: string; startMs: number; endMs: number }>;
    };
    expect(doc.recordingId).toBe(recordingId);
    // The engine name is recorded by the worker's merge step — this is
    // what stops the gate passing on the wrong engine.
    expect(doc.engine).toBe('opensuperwhisper');
    // Text-only engine → leg-granular timeline, declared honestly.
    expect(doc.timestampGranularity).toBe('leg');
    expect(Array.isArray(doc.segments)).toBe(true);
    // Fake-camera audio still transcribes to SOMETHING (near-silence
    // hallucinations); require non-empty combined text, no exact words.
    const combined = doc.segments.map((s) => s.text).join(' ').trim();
    expect(combined.length, 'combined transcript text must be non-empty').toBeGreaterThan(0);
    for (const seg of doc.segments) {
      expect(seg.speakerId).toBeTruthy();
      expect(seg.endMs).toBeGreaterThanOrEqual(seg.startMs);
    }

    // ── 4. API surface (soft) — transcript endpoint acknowledges the
    // job. 200 = ready (summary consumer finished), 202 = pending/
    // processing (LLM summary still running). Both prove the platform-
    // api ⇄ worker contract; the LLM step is outside this gate.
    const apiRes = await fetch(
      `${hankRest.baseUrls.platformApi}/api/recordings/${encodeURIComponent(recordingId)}/transcript`,
      { headers: { Authorization: `Bearer ${hankRest.currentUser?.idToken}` } },
    ).catch(() => null);
    if (apiRes) {
      expect(
        [200, 202],
        `GET /api/recordings/:id/transcript → ${apiRes.status}`,
      ).toContain(apiRes.status);
    }
  });
});
