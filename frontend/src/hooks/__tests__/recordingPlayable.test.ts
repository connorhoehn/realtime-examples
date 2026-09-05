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
import { isRecordingPlayable, lobbyForChannel } from '../useChannelRecordings';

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
