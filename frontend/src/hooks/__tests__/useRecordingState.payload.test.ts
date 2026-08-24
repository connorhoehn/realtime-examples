// Contract pin for recordingStateFromPayload — the parser for LVS's
// `recording.state.changed` stage-WS push.
//
// The wire contract (sfu.recording.state.changed in LVS
// event-declarations.js) is `{ channelArn, isRecording: boolean,
// recordingId?, startedAt? }`. A 2026-08 regression had the parser
// reading a nonexistent `state: 'recording'` string, so every push
// parsed as "not recording": the REC pill never lit, and a genuine
// recording-started push actively CLEARED the correct poll-seeded
// state. These tests pin the contract shape so that can't recur.

import { describe, expect, it } from 'vitest';
import { recordingStateFromPayload } from '../useRecordingState';

describe('recordingStateFromPayload', () => {
  it('parses the canonical contract shape: isRecording=true', () => {
    const out = recordingStateFromPayload({
      channelArn: 'arn:local:ivs:channel/abc',
      isRecording: true,
      recordingId: '2026-08-24T19-31-14-346Z-ace0a2c5',
      startedAt: '2026-08-24T19:31:14.346Z',
    });
    expect(out).toEqual({
      isRecording: true,
      recordingId: '2026-08-24T19-31-14-346Z-ace0a2c5',
      startedAt: '2026-08-24T19:31:14.346Z',
    });
  });

  it('parses the canonical contract shape: isRecording=false clears id + startedAt', () => {
    const out = recordingStateFromPayload({
      channelArn: 'arn:local:ivs:channel/abc',
      isRecording: false,
      recordingId: 'rec-1',
      startedAt: '2026-08-24T19:31:14.346Z',
    });
    expect(out).toEqual({ isRecording: false, recordingId: null, startedAt: null });
  });

  it('falls back to the legacy string shape when isRecording is absent', () => {
    expect(
      recordingStateFromPayload({ state: 'recording', recordingId: 'rec-2' }).isRecording,
    ).toBe(true);
    expect(recordingStateFromPayload({ state: 'stopped' }).isRecording).toBe(false);
  });

  it('a boolean isRecording wins over a contradictory legacy state string', () => {
    expect(
      recordingStateFromPayload({ isRecording: true, state: 'stopped' }).isRecording,
    ).toBe(true);
    expect(
      recordingStateFromPayload({ isRecording: false, state: 'recording' }).isRecording,
    ).toBe(false);
  });
});
