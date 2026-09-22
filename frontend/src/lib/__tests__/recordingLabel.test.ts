// frontend/src/lib/__tests__/recordingLabel.test.ts
//
// Two surfaces read a recording row: the Recordings list and the deck
// editor's "start from a transcript" picker. These tests pin the rule they
// share — room, DM (with and without display names), and the picker's
// extra date/duration suffix.

import { describe, expect, it } from 'vitest';
import {
  dmParticipantIdsFromLobby,
  recordingListLabel,
  recordingParticipants,
  recordingPickerLabel,
  roomSlugFromLobby,
  toRecordingPickerRow,
} from '../recordingLabel';

describe('roomSlugFromLobby', () => {
  it('reads the slug off a room lobby', () => {
    expect(roomSlugFromLobby('room:design')).toBe('design');
  });

  it('is undefined for anything else', () => {
    expect(roomSlugFromLobby('dm:a:b')).toBeUndefined();
    expect(roomSlugFromLobby(undefined)).toBeUndefined();
  });
});

describe('dmParticipantIdsFromLobby', () => {
  it('splits a dm lobby into member ids', () => {
    expect(dmParticipantIdsFromLobby('dm:dev-connor:dev-frank')).toEqual(['dev-connor', 'dev-frank']);
  });

  it('is empty for a hashed group or a non-dm lobby', () => {
    expect(dmParticipantIdsFromLobby('dmg:abc123')).toEqual([]);
    expect(dmParticipantIdsFromLobby('room:design')).toEqual([]);
    expect(dmParticipantIdsFromLobby(undefined)).toEqual([]);
  });
});

describe('recordingParticipants', () => {
  it('prefers participants[] display names over raw ids', () => {
    const row = {
      lobbyName: 'dm:dev-connor:dev-frank',
      participants: [
        { userId: 'dev-connor', displayName: 'Connor Hoehn' },
        { userId: 'dev-frank', displayName: 'Frank Davis' },
      ],
    };
    expect(recordingParticipants(row)).toEqual([
      { id: 'dev-connor', name: 'Connor Hoehn' },
      { id: 'dev-frank', name: 'Frank Davis' },
    ]);
  });

  it('falls back to raw ids from the lobby string when there is no participants[]', () => {
    expect(recordingParticipants({ lobbyName: 'dm:dev-connor:dev-frank' })).toEqual([
      { id: 'dev-connor', name: 'dev-connor' },
      { id: 'dev-frank', name: 'dev-frank' },
    ]);
  });

  it('falls back to the raw id when a participant has no display name', () => {
    const row = { lobbyName: 'dm:dev-connor:dev-frank', participants: [{ userId: 'dev-frank' }] };
    expect(recordingParticipants(row)).toEqual([{ id: 'dev-frank', name: 'dev-frank' }]);
  });

  it('excludes a given userId, e.g. the caller themself', () => {
    const row = {
      lobbyName: 'dm:dev-connor:dev-frank',
      participants: [
        { userId: 'dev-connor', displayName: 'Connor Hoehn' },
        { userId: 'dev-frank', displayName: 'Frank Davis' },
      ],
    };
    expect(recordingParticipants(row, 'dev-connor')).toEqual([{ id: 'dev-frank', name: 'Frank Davis' }]);
  });
});

describe('recordingListLabel', () => {
  it('labels a room recording by its slug', () => {
    expect(recordingListLabel({ lobbyName: 'room:design' })).toBe('#design');
  });

  it('labels a two-person dm by both names', () => {
    const row = {
      lobbyName: 'dm:dev-connor:dev-frank',
      participants: [
        { userId: 'dev-connor', displayName: 'Connor Hoehn' },
        { userId: 'dev-frank', displayName: 'Frank Davis' },
      ],
    };
    expect(recordingListLabel(row)).toBe('DM · Connor Hoehn & Frank Davis');
  });

  it('labels a lone known participant in the singular', () => {
    const row = { lobbyName: 'dm:dev-connor:dev-frank', participants: [{ userId: 'dev-frank', displayName: 'Frank Davis' }] };
    expect(recordingListLabel(row)).toBe('DM · Frank Davis');
  });

  it('labels a group dm by a count once past two people', () => {
    const row = {
      lobbyName: 'dm:a:b:c',
      participants: [{ userId: 'a' }, { userId: 'b' }, { userId: 'c' }],
    };
    expect(recordingListLabel(row)).toBe('DM · 3 people');
  });

  it('falls back to the raw lobby name for anything else, and — for none at all', () => {
    expect(recordingListLabel({ lobbyName: 'doc:some-id' })).toBe('doc:some-id');
    expect(recordingListLabel({})).toBe('—');
  });
});

describe('recordingPickerLabel', () => {
  it('names a dm call by the other participant, with date and duration', () => {
    const row = {
      lobbyName: 'dm:dev-connor:dev-frank',
      participants: [
        { userId: 'dev-connor', displayName: 'Connor Hoehn' },
        { userId: 'dev-frank', displayName: 'Frank Davis' },
      ],
      startedAt: '2026-09-22T08:30:00Z',
      durationMs: 30 * 60 * 1000,
    };
    const label = recordingPickerLabel(row, 'dev-connor');
    expect(label.startsWith('Call with Frank Davis · ')).toBe(true);
    expect(label.endsWith('30 min')).toBe(true);
  });

  it('names a room recording by its slug, with date and duration', () => {
    const row = { lobbyName: 'room:design', startedAt: '2026-09-22T08:30:00Z', durationMs: 90_000 };
    const label = recordingPickerLabel(row);
    expect(label.startsWith('#design · ')).toBe(true);
    expect(label.endsWith('2 min')).toBe(true);
  });

  it('falls back to raw ids when there is no participants[]', () => {
    const label = recordingPickerLabel({ lobbyName: 'dm:dev-connor:dev-frank' }, 'dev-connor');
    expect(label).toBe('Call with dev-frank');
  });

  it('drops date/duration suffixes it has no data for', () => {
    expect(recordingPickerLabel({ lobbyName: 'room:design' })).toBe('#design');
  });

  it('lets a title/label the row already carries win outright', () => {
    expect(recordingPickerLabel({ lobbyName: 'dm:a:b', title: 'Sprint review' })).toBe('Sprint review');
    expect(recordingPickerLabel({ lobbyName: 'dm:a:b', label: 'Sprint review' })).toBe('Sprint review');
  });
});

describe('toRecordingPickerRow', () => {
  it('reads a raw /api/recordings JSON row defensively', () => {
    const row = toRecordingPickerRow({
      lobbyName: 'dm:dev-connor:dev-frank',
      participants: [{ userId: 'dev-frank', displayName: 'Frank Davis' }, 'not-an-object', { userId: 42 }],
      startedAt: '2026-09-22T08:30:00Z',
      durationMs: 1_800_000,
      transcriptStatus: 'ready',
    });
    expect(row).toEqual({
      lobbyName: 'dm:dev-connor:dev-frank',
      participants: [{ userId: 'dev-frank', displayName: 'Frank Davis' }],
      startedAt: '2026-09-22T08:30:00Z',
      durationMs: 1_800_000,
    });
  });
});
