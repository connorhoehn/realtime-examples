// frontend/src/components/doc-editor/call/documentCallModel.ts
//
// Pure mapping from the document call's state (RM `useDocumentCall`, SPEC §5.3)
// to what the call surfaces show: the header action, the toolbar label, the
// dock's meta line, the people rows, the review-document rows, the start
// drawer's collaborators and counts, the incoming popover's copy. No React, no
// I/O — every rule the mockups state lives here once and is unit-tested.
//
// The input types mirror SPEC §4.1 / §5.3 structurally, so the hook's return
// value is assignable to them without a cast once lane B publishes it.

export type DocumentCallPhase = 'idle' | 'starting' | 'connecting' | 'active' | 'reconnecting' | 'ended' | 'error';
export type ParticipantCallState = 'in-call' | 'left' | 'reconnecting' | 'ringing' | 'missed' | 'declined' | 'notified';
export type Presence = 'online' | 'away' | 'offline';

export interface CallParticipantLike {
  userId: string;
  displayName: string;
  avatarUrl?: string | undefined;
  color?: string | undefined;
  state: ParticipantCallState;
  audioOn: boolean;
  cameraOn: boolean;
  screenSharing: boolean;
  presenting: boolean;
  isHost: boolean;
  location?: { documentId: string; sectionId: string | null; sectionTitle: string | null } | undefined;
  /** View only: the host stopped this person publishing; they stay in the call. */
  publishRevoked?: boolean | undefined;
}

/** A participant's `access` for the library's rows and tiles: only set when less than full. */
export function participantAccess(p: Pick<CallParticipantLike, 'publishRevoked'>): { access?: 'view-only' } {
  return p.publishRevoked ? { access: 'view-only' } : {};
}

export interface CallMetaLike {
  callId: string;
  documentId: string;
  title: string;
  documentIds: string[];
  hostUserId: string;
  media: 'video' | 'audio';
  startedAt: number;
  presenting: { documentId: string; userId: string; since: number } | null;
}

/** The part of `useDocumentCall`'s return this model reads. */
export interface DocumentCallStateLike {
  call: CallMetaLike | null;
  phase: DocumentCallPhase;
  joined: boolean;
  isHost: boolean;
  elapsedMs: number | null;
  participants: CallParticipantLike[];
  following: { userId: string; location: CallParticipantLike['location'] | null } | null;
}

// ── Counts and times ─────────────────────────────────────────────────────

/** People actually on the call: in it or dropping back in. Invitees are not "in the call". */
export function inCallCount(participants: readonly CallParticipantLike[]): number {
  return participants.filter((p) => p.state === 'in-call' || p.state === 'reconnecting').length;
}

/** "09:41", "1:02:05". Negative or missing reads as 00:00. */
export function formatElapsed(ms: number | null | undefined): string {
  const total = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function peopleLabel(count: number): string {
  return count === 1 ? '1 person' : `${count} people`;
}

/** The dock's and the panel's meta line: "4 people · 09:41", "Connecting…", "Reconnecting…". */
export function callMetaLine(phase: DocumentCallPhase, count: number, elapsedMs: number | null): { text: string; tone: 'default' | 'warning' } {
  if (phase === 'starting' || phase === 'connecting') return { text: 'Connecting…', tone: 'default' };
  if (phase === 'reconnecting') return { text: 'Reconnecting…', tone: 'warning' };
  return { text: `${peopleLabel(Math.max(1, count))} · ${formatElapsed(elapsedMs)}`, tone: 'default' };
}

// ── Header action and toolbar ────────────────────────────────────────────

export interface HeaderCallAction {
  /** What pressing it does. */
  intent: 'start' | 'toggle-panel' | 'join';
  label: string;
  /** Green phone (success tone) while a call exists. */
  live: boolean;
}

/**
 * The document head's call action (SPEC §2.2 row 15, §2.7): `Call` with no
 * call, `Call · N` while you are in it, `Join · N` while one runs without you.
 */
export function headerCallAction(state: Pick<DocumentCallStateLike, 'call' | 'joined' | 'phase' | 'participants'>, knownCount?: number): HeaderCallAction {
  const ended = !state.call || state.phase === 'ended' || (state.call as { endedAt?: number }).endedAt != null;
  if (ended && !state.joined) return { intent: 'start', label: 'Call', live: false };
  const count = Math.max(inCallCount(state.participants), knownCount ?? 0, state.joined ? 1 : 0);
  if (state.joined) return { intent: 'toggle-panel', label: `Call · ${count}`, live: true };
  // A call record with nobody in it is not a call to join: start a new one.
  if (count === 0) return { intent: 'start', label: 'Call', live: false };
  return { intent: 'join', label: `Join · ${count}`, live: true };
}

/** "Lost the call — <reason>" without doubling a prefix the reason already has. */
export function lostCallMessage(reason: string): string {
  const r = reason.trim();
  return /^lost the call/i.test(r) ? r : `Lost the call — ${r}`;
}

/** A network failure in plain words; any other reason as it came. */
export function describeCallError(reason: string): string {
  const r = reason.trim();
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(r)) return 'the server could not be reached';
  return r || 'something went wrong';
}

/**
 * The dock's error banner (SPEC §2.2 error state). A call this browser was in
 * reads "Lost the call — …" with Rejoin; a join that never connected (the
 * popover's Join call, an invite link) reads "Couldn't join the call — …"
 * with Try again, so a failed join is never silent.
 */
export function callErrorBanner(reason: string, everInCall: boolean): { title: string; retryLabel: string } {
  const r = describeCallError(reason);
  return everInCall
    ? { title: lostCallMessage(r), retryLabel: 'Rejoin' }
    : { title: `Couldn't join the call — ${r}`, retryLabel: 'Try again' };
}

/**
 * Whether the dock is drawn: while in the call, and — for a call this browser
 * joined or tried to join — while it connects (SPEC §2.5: Join call mounts
 * the dock in `connecting`), after it ended, and when it failed. A failed
 * *start* stays in the start drawer, which has its own banner.
 */
export function dockShown(input: { inCall: boolean; attempted: boolean; phase: DocumentCallPhase }): boolean {
  if (input.inCall) return true;
  if (!input.attempted) return false;
  return input.phase === 'connecting' || input.phase === 'ended' || input.phase === 'error';
}

/**
 * The top bar's Call button (SPEC §2.1 note): `Start call` on a document with
 * no call, `In call` while in a call, `Call` everywhere else (including a
 * document whose call is ringing you — mockup 05).
 */
export function toolbarCallLabel(input: { onDocument: boolean; documentCallLive: boolean; inDocumentCall: boolean; inOtherCall: boolean }): string {
  if (input.inDocumentCall || input.inOtherCall) return 'In call';
  return input.onDocument && !input.documentCallLive ? 'Start call' : 'Call';
}

// ── Start drawer ─────────────────────────────────────────────────────────

export function defaultCallTitle(documentTitle: string | null | undefined): string {
  const t = (documentTitle ?? '').trim();
  return t ? `${t} review` : 'Document review';
}

/** An emptied title reverts to the default (SPEC §2.1 row 2). */
export function commitCallTitle(next: string, documentTitle: string | null | undefined): string {
  const t = next.trim();
  return t || defaultCallTitle(documentTitle);
}

export function peopleSelectedLabel(n: number): string {
  if (n <= 0) return 'No one selected';
  return n === 1 ? '1 person selected' : `${n} people selected`;
}

export const PRESENCE_LABEL: Record<Presence, string> = { online: 'Online', away: 'Away', offline: 'Offline' };

export interface DirectoryPersonLike {
  userId: string;
  displayName: string;
  avatarUrl?: string | undefined;
  color?: string | undefined;
  presence: Presence;
}

export interface CollaboratorRowModel {
  userId: string;
  name: string;
  avatarUrl?: string;
  color?: string;
  presence: Presence;
  statusLabel: string;
  disabledReason?: string;
}

/**
 * The start drawer's "Document collaborators" rows: everyone who shares the
 * document, self excluded (you are always in your own call), in the order the
 * directory gave them. De-duplicated by user id.
 */
export function collaboratorRows(people: readonly DirectoryPersonLike[], selfUserId: string | null): CollaboratorRowModel[] {
  const seen = new Set<string>();
  const rows: CollaboratorRowModel[] = [];
  for (const p of people) {
    if (!p.userId || seen.has(p.userId) || p.userId === selfUserId) continue;
    seen.add(p.userId);
    rows.push({
      userId: p.userId,
      name: p.displayName || p.userId,
      ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}),
      ...(p.color ? { color: p.color } : {}),
      presence: p.presence,
      statusLabel: PRESENCE_LABEL[p.presence],
    });
  }
  return rows;
}

/**
 * Who gets rung and who only gets the link (SPEC §4.3): with `ring` on, online
 * and away people are rung; offline people are invited too (the gateway turns
 * that into a notification). With `ring` off nobody is rung.
 */
export function inviteTargets(selected: readonly string[], ring: boolean): string[] {
  return ring ? [...new Set(selected)] : [];
}

/** Why `Start call` is disabled, or null when it is not (SPEC §2.1 row 17). */
export function startDisabledReason(input: { title: string; permission: 'prompt' | 'granted' | 'denied' | 'unavailable'; micOn: boolean; cameraOn: boolean; starting: boolean }): string | null {
  if (input.starting) return 'Starting…';
  if (!input.title.trim()) return 'Give the call a title';
  if (input.permission === 'prompt' && (input.micOn || input.cameraOn)) return 'Waiting for microphone and camera permission';
  return null;
}

// ── Review documents ─────────────────────────────────────────────────────

export interface ReviewDocumentItemModel {
  id: string;
  title: string;
  subline?: string;
  selected?: boolean;
  removable?: boolean;
}

/**
 * Review-document rows. The host document is first while it is listed; every row is removable.
 * In the call (`trailing:'open'`): the presented one reads "Presenting ·
 * <name>" and is selected; the row after it reads "Up next".
 */
export function reviewDocumentItems(input: {
  documentIds: readonly string[];
  hostDocumentId: string;
  titleOf: (id: string) => string | undefined;
  presenting?: { documentId: string; name: string } | null;
}): ReviewDocumentItemModel[] {
  // The host document leads when it is in the list; it can be removed like any
  // other (the mockups draw its ×), and then the call simply has fewer — or no —
  // review documents. The page stays open and the call goes on.
  const hasHost = input.documentIds.includes(input.hostDocumentId);
  const ids = hasHost ? [input.hostDocumentId, ...input.documentIds.filter((id) => id !== input.hostDocumentId)] : [...input.documentIds];
  const unique = [...new Set(ids)];
  const presentedIndex = input.presenting ? unique.indexOf(input.presenting.documentId) : -1;
  return unique.map((id, i) => {
    const item: ReviewDocumentItemModel = {
      id,
      title: input.titleOf(id) || 'Untitled document',
      removable: true,
    };
    if (presentedIndex >= 0 && i === presentedIndex && input.presenting) {
      item.subline = `Presenting · ${input.presenting.name}`;
      item.selected = true;
    } else if (presentedIndex >= 0 && i === presentedIndex + 1) {
      item.subline = 'Up next';
    }
    return item;
  });
}

// ── People ───────────────────────────────────────────────────────────────

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** Who is presenting, by name, or null. */
export function presenterOf(call: CallMetaLike | null, participants: readonly CallParticipantLike[]): { documentId: string; userId: string; name: string } | null {
  if (!call?.presenting) return null;
  const who = participants.find((p) => p.userId === call.presenting!.userId);
  return { documentId: call.presenting.documentId, userId: call.presenting.userId, name: firstName(who?.displayName ?? 'Someone') };
}

export interface PresentControl {
  label: 'Present this document' | 'Stop presenting';
  /** What pressing it sends: the document to present, or null to stop. */
  next: string | null;
  disabledReason?: string;
}

/**
 * `Present this document` / `Stop presenting` (SPEC §2.6 row 7). Disabled while
 * someone else presents — unless you host, who may take over.
 */
export function presentControl(input: { selfUserId: string; isHost: boolean; currentDocumentId: string; presenting: { userId: string; name: string } | null }): PresentControl {
  if (input.presenting?.userId === input.selfUserId) return { label: 'Stop presenting', next: null };
  if (input.presenting && !input.isHost) {
    return { label: 'Present this document', next: input.currentDocumentId, disabledReason: `${input.presenting.name} is presenting` };
  }
  return { label: 'Present this document', next: input.currentDocumentId };
}

export interface CallPersonModel {
  userId: string;
  name: string;
  avatarUrl?: string;
  color?: string;
  isLocal: boolean;
  isHost: boolean;
  state: ParticipantCallState;
  audioOn: boolean;
  cameraOn: boolean;
  screenSharing: boolean;
  presenting: boolean;
  access?: 'view-only';
}

/**
 * The side panel's people rows: you first, then the host, then everyone in
 * the call, then invitees (ringing, missed, declined) and people who left.
 */
export function callPeople(participants: readonly (CallParticipantLike & { isSelf?: boolean })[], joinSeq?: ReadonlyMap<string, number>): CallPersonModel[] {
  // Host first, then people in the call in join order, then invitees, then leavers (mockup 06).
  const rank = (p: CallParticipantLike & { isSelf?: boolean }) =>
    p.isHost ? 0 : p.state === 'in-call' || p.state === 'reconnecting' ? 1 : p.state === 'left' ? 3 : 2;
  const seq = (id: string) => joinSeq?.get(id) ?? Number.MAX_SAFE_INTEGER;
  return participants
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || seq(a.p.userId) - seq(b.p.userId) || a.i - b.i)
    .map(({ p }) => ({
      userId: p.userId,
      name: p.displayName,
      ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}),
      ...(p.color ? { color: p.color } : {}),
      isLocal: !!p.isSelf,
      isHost: p.isHost,
      state: p.state,
      audioOn: p.audioOn,
      cameraOn: p.cameraOn,
      screenSharing: p.screenSharing,
      presenting: p.presenting,
      ...participantAccess(p),
    }));
}

/**
 * Tiles: the host first, then everyone in the call in the order they joined
 * (`joinSeq`, first seen in the call; unknown sorts last in roster order).
 * Invitees and leavers have no tile. Mockup 02 (the host's view): You, Alice, Frank, Bob.
 */
export function tileOrder<T extends CallParticipantLike>(participants: readonly T[], _selfUserId: string, joinSeq?: ReadonlyMap<string, number>): T[] {
  const onCall = participants.filter((p) => p.state === 'in-call' || p.state === 'reconnecting');
  return byHostThenJoin(onCall, joinSeq);
}

function byHostThenJoin<T extends CallParticipantLike>(list: readonly T[], joinSeq?: ReadonlyMap<string, number>): T[] {
  const seq = (id: string) => joinSeq?.get(id) ?? Number.MAX_SAFE_INTEGER;
  return list
    .map((p, i) => ({ p, i }))
    .sort((a, b) => Number(b.p.isHost) - Number(a.p.isHost) || seq(a.p.userId) - seq(b.p.userId) || a.i - b.i)
    .map(({ p }) => p);
}

/** The tile label: "You" for yourself, the display name otherwise. */
export function tileName(p: Pick<CallParticipantLike, 'userId' | 'displayName'>, selfUserId: string): string {
  return p.userId === selfUserId ? 'You' : p.displayName;
}

/** Screen share is one at a time: another sharer disables yours with their name. */
export function screenShareDisabledReason(participants: readonly CallParticipantLike[], selfUserId: string): string | undefined {
  const other = participants.find((p) => p.screenSharing && p.userId !== selfUserId && p.state === 'in-call');
  return other ? `${firstName(other.displayName)} is sharing` : undefined;
}

// ── Follow ───────────────────────────────────────────────────────────────

/** The follow bar's words: name and the section they are in ("Following Alice · Session flow"). */
export function followBarCopy(following: DocumentCallStateLike['following'], participants: readonly CallParticipantLike[]): { name: string; location?: string } | null {
  if (!following) return null;
  const who = participants.find((p) => p.userId === following.userId);
  const name = firstName(who?.displayName ?? 'someone');
  const section = following.location?.sectionTitle ?? who?.location?.sectionTitle ?? null;
  return section ? { name, location: section } : { name };
}

// ── Incoming ─────────────────────────────────────────────────────────────

/** Compact below 1440 px, with a queue, or while already in a call (SPEC §2.5). */
export function incomingCompact(input: { viewportWidth: number; queueLength: number; inCall: boolean }): boolean {
  return input.viewportWidth < 1440 || input.queueLength > 1 || input.inCall;
}

export function incomingCopy(input: { compact: boolean; documentCount: number; participantCount: number }): { invited: string; moreDocuments: string | null; inCall: string } {
  const more = Math.max(0, input.documentCount - 1);
  const n = input.participantCount;
  if (input.compact) {
    return { invited: 'invited you', moreDocuments: more > 0 ? `+${more}` : null, inCall: n > 0 ? `${n} in call` : 'Nobody has joined yet' };
  }
  return {
    invited: 'invited you to a review',
    moreDocuments: more > 0 ? `+${more} document${more === 1 ? '' : 's'}` : null,
    inCall: n === 0 ? 'Nobody has joined yet' : `${peopleLabel(n)} in the call`,
  };
}

/** A `call` frame about a document review (SPEC §5.1 `kind:'document-review'`). */
export function isDocumentCallInvite(msg: unknown): boolean {
  if (!msg || typeof msg !== 'object') return false;
  const m = msg as { type?: unknown; action?: unknown; data?: unknown };
  if (m.type !== 'call' || m.action !== 'invite') return false;
  const data = m.data as { kind?: unknown } | null | undefined;
  return !!data && typeof data === 'object' && data.kind === 'document-review';
}

// ── Mic level ────────────────────────────────────────────────────────────

/**
 * RM's `micLevel` is a linear RMS (×4, clamped). A meter reads loudness, which
 * is logarithmic: map to dBFS over a 60 dB range so speech-level input lights
 * about two thirds of the segments (mockup 03b: 6 of 10) instead of one.
 * 0 stays 0.
 */
export function meterLevel(linear: number): number {
  const rms = Math.max(0, linear) / 4;
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

// ── Resume after a reload ────────────────────────────────────────────────

/** A document call's lobby is its host document id (a UUID) — the rule platform-api uses too. */
export function isDocumentCallLobby(lobbyName: string | null | undefined): boolean {
  return !!lobbyName && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(lobbyName);
}

export const RESUME_KEY = 'doc-call:joined';
/** How long after the last write a reload still resumes (the gateway's rejoin grace is 30 s; PA keeps the session longer). */
export const RESUME_WINDOW_MS = 120_000;

export interface ResumeRecord { callId: string; documentId: string; micOn: boolean; cameraOn: boolean; at: number }

/** The call this tab was in before a reload, if it is recent enough to rejoin. */
export function readResume(raw: string | null, now: number): ResumeRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<ResumeRecord>;
    if (typeof r.callId !== 'string' || typeof r.documentId !== 'string' || typeof r.at !== 'number') return null;
    if (now - r.at > RESUME_WINDOW_MS) return null;
    return { callId: r.callId, documentId: r.documentId, micOn: r.micOn !== false, cameraOn: r.cameraOn !== false, at: r.at };
  } catch { return null; }
}

// ── Links ────────────────────────────────────────────────────────────────

export function callInviteLink(origin: string, documentId: string, callId: string): string {
  return `${origin.replace(/\/$/, '')}/documents/${encodeURIComponent(documentId)}?call=${encodeURIComponent(callId)}`;
}

/** `?call=<id>` on a document URL, or null. */
export function callIdFromSearch(search: string): string | null {
  const id = new URLSearchParams(search).get('call');
  return id && id.trim() ? id.trim() : null;
}

/** `/documents/<id>` → `<id>`; the explorer's own views (inbox, templates, data-types) are not documents. */
export function documentIdFromPath(pathname: string): string | null {
  const m = /^\/documents\/([^/?#]+)/.exec(pathname);
  if (!m) return null;
  const id = decodeURIComponent(m[1]!);
  return ['inbox', 'templates', 'data-types'].includes(id) ? null : id;
}

// ── Right-column surface ─────────────────────────────────────────────────

export type CallSurface = 'start' | 'settings' | 'panel';

/**
 * One right-column slot for the three drawers (SPEC §2.3: settings replaces the
 * panel and `Done` returns to whatever was open before).
 */
export interface CallSurfaceState {
  surface: CallSurface | null;
  /** What `Done` on settings returns to. */
  returnTo: CallSurface | null;
  settingsTab: 'audio-video' | 'effects' | 'captions';
}

export const NO_CALL_SURFACE: CallSurfaceState = { surface: null, returnTo: null, settingsTab: 'audio-video' };

export type CallSurfaceAction =
  | { type: 'open'; surface: 'start' | 'panel' }
  | { type: 'toggle'; surface: 'start' | 'panel' }
  | { type: 'settings'; tab?: CallSurfaceState['settingsTab'] }
  | { type: 'settings-done' }
  | { type: 'close' };

export function callSurfaceReducer(state: CallSurfaceState, action: CallSurfaceAction): CallSurfaceState {
  switch (action.type) {
    case 'open':
      return { ...state, surface: action.surface, returnTo: null };
    case 'toggle':
      return state.surface === action.surface ? { ...state, surface: null, returnTo: null } : { ...state, surface: action.surface, returnTo: null };
    case 'settings':
      return {
        surface: 'settings',
        returnTo: state.surface === 'settings' ? state.returnTo : state.surface,
        settingsTab: action.tab ?? state.settingsTab,
      };
    case 'settings-done':
      return { ...state, surface: state.returnTo, returnTo: null };
    case 'close':
      return { ...state, surface: null, returnTo: null };
  }
}
