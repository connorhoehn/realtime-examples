/**
 * Which recordings a conversation's Calls tab will open.
 *
 * This used to ask `!!composedUrl`, and platform-api never assigns that field
 * — its own source says "nothing in RecordingManager ever assigns
 * record.composedUrl". So the test marked EVERY recording unplayable: the
 * exact opposite of the failure it was written to prevent, and it would have
 * hidden all ten recordings in this workspace behind "Still being assembled".
 *
 * `composeStatus` is the real signal. The interesting case is the absent one:
 * half the rows predate the field, and hiding a working recording is a worse
 * error than opening one that turns out not to be there — especially since
 * the detail view resolves the true state on selection anyway.
 */
import { describe, expect, it } from 'vitest';
import { isRecordingPlayable, lobbyForChannel, dedupeRecordings } from '../useChannelRecordings';

describe('isRecordingPlayable', () => {
  it('opens a composed recording', () => {
    expect(isRecordingPlayable('ok')).toBe(true);
  });

  // Degraded means imperfect, not absent — there is still something to watch.
  it('opens a degraded one', () => {
    expect(isRecordingPlayable('degraded')).toBe(true);
  });

  it('will not open one that is still composing', () => {
    expect(isRecordingPlayable('queued')).toBe(false);
    expect(isRecordingPlayable('running')).toBe(false);
  });

  it('will not open one that never will', () => {
    expect(isRecordingPlayable('failed')).toBe(false);
    expect(isRecordingPlayable('skipped')).toBe(false);
  });

  // The rows that predate the field. Hiding them is the worse mistake.
  it('opens a row whose status was never recorded', () => {
    expect(isRecordingPlayable(undefined)).toBe(true);
  });
});

describe('lobbyForChannel', () => {
  it('maps a DM channel to the lobby its calls run in', () => {
    expect(lobbyForChannel('chat:dm:a:b')).toBe('dm:a:b');
  });

  // A room's chat channel IS its lobby — one name for one place.
  it('maps a room to itself', () => {
    expect(lobbyForChannel('room:standup')).toBe('room:standup');
  });

  // Returning something here would make the tab fetch the whole account's
  // history and label it "this conversation".
  it('gives a channel with no lobby of its own nothing', () => {
    expect(lobbyForChannel('general')).toBeNull();
    expect(lobbyForChannel(null)).toBeNull();
  });
});


// --------------------------------------------------------------------
// `/api/recordings` has returned one call twice. The server keyed its
// fan-out index on `${startedAt}#${recordingId}` while synthesizing
// `startedAt` from its own clock, so a redelivered webhook opened a second
// row 30ms from the first — eight rows, seven recordings, all of them one
// person's. Fixed upstream; the list keeps its own guard because a call
// rendered twice is a bug the reader sees directly.
// --------------------------------------------------------------------
describe('dedupeRecordings', () => {
  it('renders one row for a recording the API returned twice', () => {
    const out = dedupeRecordings([
      { recordingId: 'rec-a', startedAt: '2026-09-07T10:30:33.787Z' },
      { recordingId: 'rec-a', startedAt: '2026-09-07T10:30:33.757Z' },
      { recordingId: 'rec-b', startedAt: '2026-09-07T10:03:09.650Z' },
    ]);
    expect(out.map((r) => r.recordingId)).toEqual(['rec-a', 'rec-b']);
  });

  it('keeps the first copy — the API returns newest-first', () => {
    const out = dedupeRecordings([
      { recordingId: 'rec-a', startedAt: '2026-09-07T10:30:33.787Z' },
      { recordingId: 'rec-a', startedAt: '2026-09-07T10:30:33.757Z' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].startedAt).toBe('2026-09-07T10:30:33.787Z');
  });

  it('preserves order and content when there is nothing to collapse', () => {
    const rows = [
      { recordingId: 'a', durationMs: 1 },
      { recordingId: 'b', durationMs: 2 },
    ];
    expect(dedupeRecordings(rows)).toEqual(rows);
  });

  it('handles an empty list', () => {
    expect(dedupeRecordings([])).toEqual([]);
  });
});
