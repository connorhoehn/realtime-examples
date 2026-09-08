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
 *   * `roomLabelFromLobby` strips only the `room:` prefix, so the panel header
 *     rendered `#dm:alice:bob` — raw user ids where a room name belongs, which
 *     is the leak this page refuses everywhere else.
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
 * A room's name for a label. A remembered room carries only the lobby, and
 * `room:` is the prefix, not part of what anyone calls the room.
 */
export function roomLabelFromLobby(lobby: string | null | undefined): string | null {
  if (!lobby) return null;
  return lobby.startsWith(ROOM_PREFIX) ? lobby.slice(ROOM_PREFIX.length) : lobby;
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
