// Which conversation a document belongs to.
//
// Nothing on a document used to say which room it was in — `sourceId` is
// written as '' at every creation site — so the only signal was whichever call
// session happened to be active while you looked. The in-page chat panel and
// the header's "Share to #room" therefore appeared and disappeared for reasons
// a reader could not see: open the same page from the document list rather
// than from a room, and its conversation was gone.
//
// These two functions are the whole rule, and they live here rather than
// inline in DocumentEditorPage so a test exercises the real thing instead of a
// copy of it.

/** The lobby prefix rooms use, e.g. `room:design`. */
const ROOM_PREFIX = 'room:';

/** Just the fields these decisions read. */
export interface RoomBearingMeta {
  roomLobby?: string;
}

/**
 * The lobby to act on: the one the document remembers, else the one it is
 * being read inside right now.
 */
export function effectiveRoomLobby(
  meta: RoomBearingMeta | null | undefined,
  sessionRoomLobby: string | null,
): string | null {
  return meta?.roomLobby ?? sessionRoomLobby ?? null;
}

/**
 * The lobby to WRITE into meta, or null to write nothing.
 *
 * Null before the CRDT has synced (`meta` is null until the document arrives,
 * and writing then races the sync), null when there is no room to learn, and
 * null when the document already knows one — a page that remembers a room is
 * not re-pointed because someone opened it mid-call from somewhere else. The
 * document belongs to one conversation, and silently reassigning it would take
 * the history away from the people using it. It is also null when the value
 * would not change, because the write goes to a Y.Map and an unconditional
 * write on every render is a sync storm.
 *
 * And null for a lobby that is not a ROOM — the same rule
 * `roomLobbyFromShareTarget` states below, for the same reason, because these
 * two are the only writers of the field and they disagreed.
 *
 * Not every session lobby is a place. `HangoutDomainProvider` names a 1:1 call
 * `dm:<sorted user ids>`, a group call the same way, and the header's plain
 * Hangout button `global-hangout`. A call is a moment: it is fine for
 * `effectiveRoomLobby` to fall back to one so the panel shows the in-call
 * thread WHILE the call is up, and wrong to write it down, because this field
 * is permanent and takes precedence over everything after it. What that cost,
 * concretely, before this guard:
 *
 *   * Opening any document while on a DM call — the common case, since sending
 *     someone a page you are writing is the reason both surfaces are in the
 *     same product — pinned that document to `dm:alice:bob` FOREVER. Its chat
 *     panel then joined `chat:call:dm:alice:bob`, a thread that stops existing
 *     when the call ends, and every room notice went there.
 *   * Because the field is never overwritten, sharing that page into #design
 *     afterwards could not repair it: `roomLobbyFromShareTarget` sees a
 *     remembered lobby and declines. The document was permanently homed in a
 *     dead call.
 *   * The label function stripped only the `room:` prefix and passed anything
 *     else through, so the panel header rendered `#dm:alice:bob` — raw user ids
 *     where a room name belongs, which is the leak this page refuses
 *     everywhere else. `roomSlugFromLobby` now answers null for those.
 *
 * A room lobby is durable, addressable and named, which is what makes it worth
 * remembering. Nothing else here is.
 */
export function roomLobbyToRemember(
  meta: RoomBearingMeta | null | undefined,
  sessionRoomLobby: string | null,
): string | null {
  if (!meta || meta.roomLobby || !sessionRoomLobby) return null;
  return sessionRoomLobby.startsWith(ROOM_PREFIX) ? sessionRoomLobby : null;
}

/**
 * The room's slug, or null when the lobby is not a room at all.
 *
 * Deliberately null rather than the lobby itself for a call lobby. The old
 * version returned an unrecognised lobby unchanged, which is how `dm:alice:bob`
 * reached the panel heading as `#dm:alice:bob` — raw user ids where a room name
 * belongs. Every caller here wants a NAME, and a call lobby has none; "no name"
 * is the honest answer and the heading falls back to "Conversation".
 */
export function roomSlugFromLobby(lobby: string | null | undefined): string | null {
  if (!lobby || !lobby.startsWith(ROOM_PREFIX)) return null;
  return lobby.slice(ROOM_PREFIX.length) || null;
}

/** What the page can consult to put a name to a lobby. */
export interface RoomNamingSources {
  /** The lobby the panel's channel was derived from — the one to NAME. */
  lobby: string | null;
  /** The lobby the reader is sitting in right now, if any. */
  sessionLobby: string | null;
  /** What the live session calls its room. Only a ROOM session has these. */
  sessionRoomName?: string | null;
  sessionRoomSlug?: string | null;
  /**
   * Every room this user can see, live. `UpdateRoomInput` has no `slug`, so a
   * rename never moves the channel — but it does move the name, and this is
   * the only source that hears about it.
   */
  rooms?: ReadonlyArray<{ slug?: string | null; name?: string | null }>;
}

/**
 * The name to show for the conversation the document is actually pointed at.
 *
 * ## Why this is one function and not two expressions
 *
 * The channel and the heading used to be derived from different places: the
 * channel from `effectiveRoomLobby` (which PREFERS the remembered room), the
 * heading from the live call session (which knows only the room you are
 * calling from). On a call in #standup with a document that remembers #design,
 * the panel heading — and the header's "Chat · #standup" button, from the same
 * value — named #standup over #design's thread. Nothing was broken except the
 * one thing a heading exists to do, which is tell you where what you type is
 * about to land.
 *
 * So the label is derived FROM the lobby the channel came from, and the
 * session is consulted only when it is describing that same lobby.
 *
 * ## Order, and why
 *
 *   1. The rooms list, by slug. It is live — `room.updated` patches it — so a
 *      renamed room is named correctly here and nowhere else. A remembered
 *      room the reader is not currently in has no other source at all.
 *   2. The live session, but ONLY when it is describing this same lobby.
 *   3. The slug. Ugly next to a real name, but it is genuinely this room's
 *      address, and a room that has not loaded yet is better named by its slug
 *      than by nothing.
 *   4. Null for a lobby that is not a room. See `roomSlugFromLobby`.
 */
export function roomLabelFor({
  lobby,
  sessionLobby,
  sessionRoomName,
  sessionRoomSlug,
  rooms,
}: RoomNamingSources): string | null {
  if (!lobby) return null;
  const slug = roomSlugFromLobby(lobby);
  if (slug) {
    const named = rooms?.find((r) => r.slug === slug)?.name;
    if (named) return named;
  }
  if (lobby === sessionLobby) {
    const live = sessionRoomName ?? sessionRoomSlug;
    if (live) return live;
  }
  return slug;
}

/**
 * The lobby to adopt when the reader SHARES this page into `channel`, or null.
 *
 * Sharing a page into a room is the clearest statement anyone makes about
 * where it belongs — clearer than the ambient one the page learns from a call
 * session — and until now it taught the page nothing. Someone could post a
 * document into #design every week and its own chat panel would still say it
 * had no conversation.
 *
 * Only ROOM destinations qualify. `roomFeedChannel` returns a `room:` lobby
 * unchanged, so for a room the channel IS the lobby and the mapping is exact;
 * a call feed is `chat:call:<lobby>`, possibly truncated and hashed, which
 * cannot be reversed — and a call is a moment rather than a place, so it is
 * the wrong thing to make a document's home anyway.
 *
 * As with the session path, a page that already knows its room keeps it:
 * sharing a copy of something into a second room does not move it.
 */
export function roomLobbyFromShareTarget(
  meta: RoomBearingMeta | null | undefined,
  channel: string | null | undefined,
): string | null {
  if (!meta || meta.roomLobby || !channel) return null;
  return channel.startsWith(ROOM_PREFIX) ? channel : null;
}

/** What `homeRoomNotice` needs to decide whether the reader is somewhere else. */
export interface HomeRoomNoticeInput {
  /** The lobby the panel's channel came from — the document's home. */
  lobby: string | null;
  /** The lobby the reader is sitting in right now, if any. */
  sessionLobby: string | null;
  /** The name shown for `lobby`, from `roomLabelFor`. */
  lobbyLabel: string | null;
  /** The name of the room the reader is in, when that room has one. */
  sessionLabel?: string | null;
}

/**
 * "You are reading this somewhere other than where its conversation lives."
 *
 * `effectiveRoomLobby` PREFERS the room the document remembers over the room
 * you are calling from, and that preference is correct — the page belongs to
 * one conversation and opening it from elsewhere must not move it. It was
 * also completely invisible. Open a page from #general that was started in
 * #design and the panel quietly shows #design's thread: the heading names the
 * right room, but nothing says it is a DIFFERENT room from the one you came
 * from, so the reader's own conversation appears to have gone missing and a
 * message typed here lands somewhere they did not choose.
 *
 * That is the whole bug this sentence fixes. The rule stays out of the
 * component so a test exercises the decision rather than a rendering of it.
 *
 * Null — say nothing — in every case where there is no contrast to draw:
 *
 *   * No session lobby. Opened from the documents list, there is no "here"
 *     for the home room to differ from, and the heading already names it.
 *   * The two lobbies are the same. The common case; a notice on every
 *     document you open from its own room is noise that trains people to
 *     stop reading notices.
 *   * The home lobby has no NAME — a DM or ad-hoc call lobby, for which
 *     `roomSlugFromLobby` answers null on purpose. "Your conversation lives
 *     in #dm:alice:bob" leaks raw user ids to say nothing useful.
 */
export function homeRoomNotice({
  lobby,
  sessionLobby,
  lobbyLabel,
  sessionLabel,
}: HomeRoomNoticeInput): string | null {
  if (!lobby || !sessionLobby || lobby === sessionLobby) return null;
  const home = lobbyLabel ?? roomSlugFromLobby(lobby);
  if (!home) return null;
  // The room you are in is named only when it IS a room. A call lobby has no
  // name (same reason as above), so the sentence drops the contrast rather
  // than inventing one.
  return sessionLabel
    ? `This page's conversation lives in #${home}, not the #${sessionLabel} you opened it from.`
    : `This page's conversation lives in #${home} — the room it belongs to, not where you are now.`;
}
