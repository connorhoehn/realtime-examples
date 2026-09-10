// What the call card says about recording, and where a document call's card goes.
//
// A call that ends leaves a card in its conversation (server.ts onCallEnded).
// Whether it was RECORDED is a decision platform-api made when the session
// was created — `{ enabled, reason }` on the session row — and the card is
// the place people look for it afterwards. The gateway has only the lobby
// name at call end (the participants have hung up, so there is no user token
// to borrow), so it asks platform-api's admin surface for the lobby's latest
// decision and stamps the answer onto the card's metadata:
//
//   recorded: true                           — a recording will announce itself
//   recorded: false, notRecordedReason: …    — the card explains why not
//   (nothing)                                — unknown; the card says nothing
//
// Absent is a real third state. A card must never read "we could not ask" as
// "not recorded".

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CHANNEL_NAME_LENGTH = 100;

export interface RecordingDecision {
  enabled: boolean;
  reason: string;
}

export type CallCardRecordingFields =
  | { recorded: true }
  | { recorded: false; notRecordedReason: string }
  | Record<string, never>;

/** Tri-state metadata fields from a decision (or the lack of one). */
export function callCardRecordingFields(decision: RecordingDecision | null | undefined): CallCardRecordingFields {
  if (!decision || typeof decision.enabled !== 'boolean') return {};
  return decision.enabled
    ? { recorded: true }
    : { recorded: false, notRecordedReason: typeof decision.reason === 'string' ? decision.reason : 'unknown' };
}

export interface FetchDecisionOptions {
  baseUrl?: string;
  /** platform-api admin secret (ADMIN_TOKEN); the route is admin-gated. */
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * The lobby's latest recording decision from platform-api, or null when it
 * cannot be had — unset URL, timeout, non-2xx, a row with no decision. Never
 * throws: recording a call must never break ending one.
 */
export async function fetchRecordingDecision(
  lobbyName: string,
  opts: FetchDecisionOptions = {},
): Promise<RecordingDecision | null> {
  const baseUrl = (opts.baseUrl ?? process.env.PLATFORM_API_URL ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl || !lobbyName) return null;
  const token = opts.token ?? process.env.PLATFORM_API_ADMIN_TOKEN ?? process.env.ADMIN_TOKEN ?? process.env.VIDEO_ADMIN_TOKEN ?? '';
  const doFetch = opts.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 2000);
  try {
    const res = await doFetch(
      `${baseUrl}/api/admin/video/recording-decision?lobbyName=${encodeURIComponent(lobbyName)}`,
      { signal: ctl.signal, headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { recording?: RecordingDecision | null } | null;
    const rec = body?.recording;
    return rec && typeof rec.enabled === 'boolean' ? { enabled: rec.enabled, reason: String(rec.reason ?? '') } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `<lobby>` → `chat:call:<lobby>`, hashed past the channel cap. Byte-for-byte
 * the frontend's roomFeedChannel (useShareToRoom.ts) — the thread a document's
 * chat panel joins for the document's call.
 */
export function callFeedChannelForLobby(lobbyName: string): string {
  if (lobbyName.startsWith('room:')) return lobbyName;
  const plain = `chat:call:${lobbyName}`;
  if (plain.length <= MAX_CHANNEL_NAME_LENGTH) return plain;
  let h = 0;
  for (let i = 0; i < lobbyName.length; i++) h = ((h * 31) + lobbyName.charCodeAt(i)) | 0;
  return `chat:call:${lobbyName.slice(0, 60)}-${Math.abs(h).toString(36)}`;
}

/**
 * The conversation a finished call's card belongs in. realtime-modules'
 * `channelForLobby` knows DMs, groups and rooms; a DOCUMENT call — whose lobby
 * is the document's UUID — was a gap there (null, so the card was dropped).
 * That rule lives in a SHA-pinned package with a committed dist, so the gap is
 * closed here instead, the same way platform-api closes it for its own cards.
 */
export function channelForCallCard(
  lobbyName: string | null | undefined,
  sharedRule: (lobby: string | null | undefined) => string | null,
): string | null {
  const shared = sharedRule(lobbyName);
  if (shared) return shared;
  if (lobbyName && UUID_RX.test(lobbyName)) return callFeedChannelForLobby(lobbyName);
  return null;
}
