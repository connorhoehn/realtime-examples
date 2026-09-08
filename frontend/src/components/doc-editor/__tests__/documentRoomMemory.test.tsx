// A document remembers which conversation it belongs to.
//
// Nothing on a document used to say which room it was in — `sourceId` is
// written as '' at every creation site — so the only signal was whichever call
// session happened to be active while you looked. The in-page chat panel and
// the header's "Share to #room" therefore appeared and disappeared for reasons
// a reader could not see: open the same page from the document list rather
// than from a room, and its conversation was gone.
//
// The rule these pin: learn once from the live session, write it to meta, and
// never silently re-point a page that already knows its room.

import { describe, it, expect } from 'vitest';
import {
  effectiveRoomLobby,
  roomLobbyToRemember,
  roomLabelFromLobby,
  roomLobbyFromShareTarget,
} from '../documentRoom';

// These are the real functions the page calls, not a copy of the predicate —
// a test that re-implements the rule it is guarding passes just as happily
// after the rule changes.

describe('a document learning its room', () => {
  it('writes the room the first time the page is read inside one', () => {
    expect(roomLobbyToRemember({}, 'room:design')).toBe('room:design');
  });

  it('writes nothing before the CRDT has synced', () => {
    // meta is null until the document arrives. Writing then would race the
    // sync and could clobber the real value.
    expect(roomLobbyToRemember(null, 'room:design')).toBeNull();
  });

  it('writes nothing when the page is not being read inside a room', () => {
    expect(roomLobbyToRemember({}, null)).toBeNull();
  });

  it('does not re-point a page that already remembers a different room', () => {
    // Opening a document mid-call from somewhere else must not move it. The
    // document belongs to one conversation; silently reassigning it would take
    // the history away from the people using it.
    expect(roomLobbyToRemember({ roomLobby: 'room:design' }, 'room:support')).toBeNull();
  });

  it('does not rewrite the same value on every render', () => {
    // The write goes to a Y.Map. Unconditional writes are a sync storm.
    expect(roomLobbyToRemember({ roomLobby: 'room:design' }, 'room:design')).toBeNull();
  });
});

describe('which room the page then acts on', () => {
  it('prefers the remembered room over the live session', () => {
    expect(effectiveRoomLobby({ roomLobby: 'room:design' }, 'room:support')).toBe('room:design');
  });

  it('falls back to the live session before anything is remembered', () => {
    expect(effectiveRoomLobby({}, 'room:support')).toBe('room:support');
  });

  it('has no room when neither source has one', () => {
    expect(effectiveRoomLobby({}, null)).toBeNull();
  });
});

describe('naming a remembered room', () => {
  it('strips the lobby prefix, which is not part of the name', () => {
    expect(roomLabelFromLobby('room:design')).toBe('design');
  });

  it('leaves a lobby that carries no prefix alone', () => {
    // Call lobbies do not all start with `room:`; slicing blindly would eat
    // the first five characters of the name.
    expect(roomLabelFromLobby('standup-2026-09')).toBe('standup-2026-09');
  });

  it('has no name for no room', () => {
    expect(roomLabelFromLobby(null)).toBeNull();
    expect(roomLabelFromLobby(undefined)).toBeNull();
  });
});


describe('adopting the room you share the page into', () => {
  it('adopts a room destination the first time', () => {
    // roomFeedChannel returns a `room:` lobby unchanged, so for a room the
    // channel IS the lobby and the mapping is exact.
    expect(roomLobbyFromShareTarget({}, 'room:design')).toBe('room:design');
  });

  it('ignores a call feed', () => {
    // `chat:call:<lobby>` is truncated and hashed past a length limit, so it
    // cannot be reversed — and a call is a moment, not a place to live.
    expect(roomLobbyFromShareTarget({}, 'chat:call:standup-2026-09')).toBeNull();
  });

  it('ignores a direct message', () => {
    expect(roomLobbyFromShareTarget({}, 'chat:dm:alice:bob')).toBeNull();
  });

  it('does not move a page that already knows its room', () => {
    // Sharing a copy of something into a second room is not a relocation.
    expect(roomLobbyFromShareTarget({ roomLobby: 'room:design' }, 'room:support')).toBeNull();
  });

  it('writes nothing before the CRDT has synced, or with no destination', () => {
    expect(roomLobbyFromShareTarget(null, 'room:design')).toBeNull();
    expect(roomLobbyFromShareTarget({}, null)).toBeNull();
    expect(roomLobbyFromShareTarget({}, '')).toBeNull();
  });
});
