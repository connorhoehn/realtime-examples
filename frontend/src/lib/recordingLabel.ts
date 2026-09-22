// frontend/src/lib/recordingLabel.ts
//
// One rule, in one place, for turning a recording row into words a person
// reads. Two surfaces need it — the Recordings list (RecordingsPage.tsx)
// and the deck editor's "start from a transcript" picker (deckApi.ts) —
// and until now each carried its own half-copy, which is how the picker
// ended up naming a DM by participants alone ("Frank Davis") while the
// list said "DM · Frank Davis & Connor Hoehn" for the very same call.
//
// Everything here reads only fields the recording row actually carries.
// No meeting title is invented — `lobbyName` is a wire id
// (`dm:dev-connor:dev-frank`), never something a person wrote.

import { isDmLobby } from '@connorhoehn/realtime-modules/call';

export interface RecordingLabelParticipant {
  userId: string;
  displayName?: string;
}

export interface RecordingLabelRow {
  lobbyName?: string;
  participants?: readonly RecordingLabelParticipant[];
}

export interface RecordingPerson {
  id: string;
  name: string;
}

/**
 * `dm:alice:bob` → `['alice', 'bob']`. `[]` for anything else, including
 * the hashed `dmg:<sha1>` groups, whose members the string cannot reveal —
 * use `isDmLobby`, never a non-empty result here, to ask whether a lobby
 * is a DM at all.
 */
export function dmParticipantIdsFromLobby(lobbyName?: string): string[] {
  if (!lobbyName || !lobbyName.startsWith('dm:')) return [];
  return lobbyName
    .slice(3)
    .split(':')
    .filter((s) => s.length > 0);
}

/** `room:design` → `'design'`. `undefined` for anything else. */
export function roomSlugFromLobby(lobbyName?: string): string | undefined {
  return lobbyName?.startsWith('room:') ? lobbyName.slice(5) : undefined;
}

/**
 * Who was on the call, as `{ id, name }` — `participants[]` preferred (it
 * carries real display names), the `dm:` lobby string as the last resort
 * for rows written before the API denormalized identities onto it.
 *
 * `excludeUserId`, when given, drops that person from the list so a DM
 * reads as "the other person", not as your own name in a DM with
 * yourself.
 */
export function recordingParticipants(row: RecordingLabelRow, excludeUserId?: string): RecordingPerson[] {
  const named = (row.participants ?? []).filter(
    (p): p is RecordingLabelParticipant => !!p?.userId,
  );
  const people: RecordingPerson[] = named.length > 0
    ? named.map((p) => ({ id: p.userId, name: p.displayName || p.userId }))
    : dmParticipantIdsFromLobby(row.lobbyName).map((id) => ({ id, name: id }));
  return excludeUserId ? people.filter((p) => p.id !== excludeUserId) : people;
}

/**
 * The Recordings list's row label: "DM · Alice & Bob", "DM · Alice",
 * "DM · 4 people", "#design", or the raw lobby name for anything else
 * (`doc:`, global hangouts). `'—'` when the row has no lobby at all.
 */
export function recordingListLabel(row: RecordingLabelRow): string {
  const lobbyName = row.lobbyName;
  if (!lobbyName) return '—';
  if (isDmLobby(lobbyName)) {
    const names = recordingParticipants(row).map((p) => p.name);
    if (names.length === 2) return `DM · ${names[0]} & ${names[1]}`;
    // "1 person", not "1 people" — a ghost row with a single known
    // participant used to render "DM · 1 people".
    if (names.length === 1) return `DM · ${names[0]}`;
    if (names.length > 2) return `DM · ${names.length} people`;
    return 'DM';
  }
  const slug = roomSlugFromLobby(lobbyName);
  if (slug) return `#${slug}`;
  return lobbyName;
}

/** An ISO instant, in the viewer's own zone: `"Sep 22, 08:30"`. */
function localDateTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  const datePart = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const timePart = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${datePart}, ${timePart}`;
}

/** `1_800_000` (ms) → `"30 min"`. `undefined` for anything not a real duration. */
function minutesLabel(durationMs?: number): string | undefined {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return undefined;
  const minutes = Math.max(1, Math.round(durationMs / 60000));
  return `${minutes} min`;
}

export interface RecordingPickerRow extends RecordingLabelRow {
  /** Wins over everything derived below, when the row already carries one. */
  title?: string;
  label?: string;
  startedAt?: string;
  durationMs?: number;
}

/**
 * The deck editor's "start from a transcript" picker label, e.g.
 * `"Call with Frank Davis · Sep 22, 08:30 · 30 min"` or
 * `"#design · Sep 22, 08:30 · 30 min"` for a room recording.
 *
 * A `title`/`label` the row already carries wins outright — today's
 * `/api/recordings` rows don't send one, but a row that does should never
 * have its own words replaced by a derivation.
 */
export function recordingPickerLabel(row: RecordingPickerRow, excludeUserId?: string): string {
  const given = row.title || row.label;
  if (given) return given;

  const lobbyName = row.lobbyName;
  let base: string;
  if (lobbyName && isDmLobby(lobbyName)) {
    const names = recordingParticipants(row, excludeUserId).map((p) => p.name);
    if (names.length === 1) base = `Call with ${names[0]}`;
    else if (names.length === 2) base = `Call with ${names[0]} & ${names[1]}`;
    else if (names.length > 2) base = `Call with ${names.length} people`;
    else base = 'Call';
  } else {
    const slug = roomSlugFromLobby(lobbyName);
    base = slug ? `#${slug}` : (lobbyName || 'Recording');
  }

  const parts = [base, localDateTime(row.startedAt), minutesLabel(row.durationMs)]
    .filter((p): p is string => !!p);
  return parts.join(' · ');
}

/** A `RecordingLabelParticipant` off an unknown JSON value, or `undefined`. */
function toParticipant(value: unknown): RecordingLabelParticipant | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const rec = value as Record<string, unknown>;
  if (typeof rec.userId !== 'string') return undefined;
  return {
    userId: rec.userId,
    ...(typeof rec.displayName === 'string' ? { displayName: rec.displayName } : {}),
  };
}

/**
 * A `RecordingPickerRow` off a raw `/api/recordings` JSON row. Every field
 * is read defensively — the wire payload is `Record<string, unknown>`, not
 * a type this module controls.
 */
export function toRecordingPickerRow(item: Record<string, unknown>): RecordingPickerRow {
  const participants = Array.isArray(item.participants)
    ? item.participants.map(toParticipant).filter((p): p is RecordingLabelParticipant => !!p)
    : undefined;
  return {
    ...(typeof item.lobbyName === 'string' ? { lobbyName: item.lobbyName } : {}),
    ...(participants ? { participants } : {}),
    ...(typeof item.title === 'string' ? { title: item.title } : {}),
    ...(typeof item.label === 'string' ? { label: item.label } : {}),
    ...(typeof item.startedAt === 'string' ? { startedAt: item.startedAt } : {}),
    ...(typeof item.durationMs === 'number' ? { durationMs: item.durationMs } : {}),
  };
}
