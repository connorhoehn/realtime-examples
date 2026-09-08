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
  roomSlugFromLobby,
  roomLabelFor,
  roomLobbyFromShareTarget,
  homeRoomNotice,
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

  // Not every session lobby is a place, and this field is permanent.
  //
  // HangoutDomainProvider names a 1:1 call `dm:<sorted ids>`, a group call the
  // same way, and the plain Hangout button `global-hangout`. Remembering one
  // pinned the document to a thread that stops existing when the call ends
  // (`chat:call:<lobby>`), could never be repaired — the share path declines to
  // move a page that already knows a room — and printed the raw lobby, user
  // ids and all, as the chat panel's heading.
  //
  // The transient reading is untouched: `effectiveRoomLobby` still falls back
  // to the live call below, so the in-call thread shows WHILE the call is up.
  it('does not write down a 1:1 call lobby', () => {
    expect(roomLobbyToRemember({}, 'dm:dev-alice:dev-bob')).toBeNull();
  });

  it('does not write down the ad-hoc hangout lobby', () => {
    expect(roomLobbyToRemember({}, 'global-hangout')).toBeNull();
  });

  it('agrees with the share path, which refused these all along', () => {
    // Two writers of one field. They disagreed, and the looser one won,
    // because it ran first and the field is never overwritten.
    const lobby = 'dm:dev-alice:dev-bob';
    expect(roomLobbyToRemember({}, lobby)).toBeNull();
    expect(roomLobbyFromShareTarget({}, `chat:call:${lobby}`)).toBeNull();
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

describe('reading a slug out of a lobby', () => {
  it('strips the lobby prefix, which is not part of the name', () => {
    expect(roomSlugFromLobby('room:design')).toBe('design');
  });

  it('has NO slug for a lobby that is not a room', () => {
    // This used to return the lobby unchanged, and that is how
    // `#dm:dev-alice:dev-bob` reached the panel heading — raw user ids where a
    // room name belongs. A call lobby has no name; null is the honest answer.
    expect(roomSlugFromLobby('dm:dev-alice:dev-bob')).toBeNull();
    expect(roomSlugFromLobby('global-hangout')).toBeNull();
    expect(roomSlugFromLobby('standup-2026-09')).toBeNull();
  });

  it('has no slug for no room', () => {
    expect(roomSlugFromLobby(null)).toBeNull();
    expect(roomSlugFromLobby(undefined)).toBeNull();
    expect(roomSlugFromLobby('room:')).toBeNull();
  });
});

// The heading and the channel used to be derived from different places: the
// channel from the room the document REMEMBERS, the heading from the room the
// reader happens to be calling from. They agree most of the time, which is why
// it survived — and when they disagree the heading names the wrong room over
// the right room's thread.
describe('naming the conversation the document is pointed at', () => {
  const rooms = [
    { slug: 'design', name: 'Design Guild' },
    { slug: 'standup', name: 'Standup' },
  ];

  it('names the room the CHANNEL came from, not the room the call is in', () => {
    // On a call in #standup, reading a document that remembers #design: the
    // panel shows #design's thread, so it must say #design.
    expect(roomLabelFor({
      lobby: 'room:design',
      sessionLobby: 'room:standup',
      sessionRoomName: 'Standup',
      sessionRoomSlug: 'standup',
      rooms,
    })).toBe('Design Guild');
  });

  it('uses the live rooms list, so a RENAMED room is not stuck on its slug', () => {
    // `UpdateRoomInput` has no `slug`, so a rename never moves the channel —
    // only the name. A remembered room carries the lobby and nothing else, and
    // this list is the only thing that hears about the rename.
    expect(roomLabelFor({ lobby: 'room:design', sessionLobby: null, rooms }))
      .toBe('Design Guild');
  });

  it('falls back to the live session when it is describing this same lobby', () => {
    expect(roomLabelFor({
      lobby: 'room:support',
      sessionLobby: 'room:support',
      sessionRoomName: 'Support',
      sessionRoomSlug: 'support',
      rooms,
    })).toBe('Support');
  });

  it('does NOT take a name from a session describing a different lobby', () => {
    expect(roomLabelFor({
      lobby: 'room:archive',
      sessionLobby: 'room:standup',
      sessionRoomName: 'Standup',
      sessionRoomSlug: 'standup',
      rooms,
    })).toBe('archive');
  });

  it('falls back to the slug for a room that has not loaded yet', () => {
    // Ugly next to a real name, but it is genuinely this room's address.
    expect(roomLabelFor({ lobby: 'room:design', sessionLobby: null, rooms: [] }))
      .toBe('design');
  });

  it('never prints a call lobby, ids and all', () => {
    // The in-call thread is a real conversation and the panel shows it; it
    // just has no room NAME, so the heading says "Conversation" instead of
    // leaking `#dm:dev-alice:dev-bob`.
    expect(roomLabelFor({
      lobby: 'dm:dev-alice:dev-bob',
      sessionLobby: 'dm:dev-alice:dev-bob',
      sessionRoomName: null,
      sessionRoomSlug: null,
      rooms,
    })).toBeNull();
  });

  it('has no name for no room', () => {
    expect(roomLabelFor({ lobby: null, sessionLobby: 'room:design', rooms })).toBeNull();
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

describe('homeRoomNotice — the remembered room, said out loud', () => {
  it('contrasts the two rooms when the reader is somewhere else', () => {
    const notice = homeRoomNotice({
      lobby: 'room:design',
      sessionLobby: 'room:standup',
      lobbyLabel: 'Design Guild',
      sessionLabel: 'Standup',
    });
    expect(notice).toContain('#Design Guild');
    expect(notice).toContain('#Standup');
  });

  it('says nothing when the document is being read in its own room', () => {
    // The common case. A notice on every page opened from the room it belongs
    // to is noise, and noise is what teaches people to stop reading notices.
    expect(homeRoomNotice({
      lobby: 'room:design', sessionLobby: 'room:design',
      lobbyLabel: 'Design Guild', sessionLabel: 'Design Guild',
    })).toBeNull();
  });

  it('says nothing when the reader is nowhere — the heading already names it', () => {
    expect(homeRoomNotice({
      lobby: 'room:design', sessionLobby: null, lobbyLabel: 'Design Guild',
    })).toBeNull();
  });

  it('names the home room without a contrast when the reader is on a DM call', () => {
    // A DM or ad-hoc lobby has no name — `roomSlugFromLobby` answers null on
    // purpose — so there is no "#..." to contrast with, and inventing one
    // would put raw user ids on screen.
    const notice = homeRoomNotice({
      lobby: 'room:design',
      sessionLobby: 'dm:alice:bob',
      lobbyLabel: 'Design Guild',
      sessionLabel: null,
    });
    expect(notice).toContain('#Design Guild');
    expect(notice).not.toContain('alice');
  });

  it('says nothing when the document’s own home has no name', () => {
    // A page pinned to a call lobby (which `roomLobbyToRemember` now refuses
    // to create, but old documents carry) has nothing worth naming.
    expect(homeRoomNotice({
      lobby: 'dm:alice:bob', sessionLobby: 'room:standup',
      lobbyLabel: null, sessionLabel: 'Standup',
    })).toBeNull();
  });

  it('falls back to the slug when the room has not loaded a name yet', () => {
    expect(homeRoomNotice({
      lobby: 'room:design', sessionLobby: 'room:standup',
      lobbyLabel: null, sessionLabel: 'Standup',
    })).toContain('#design');
  });
});
