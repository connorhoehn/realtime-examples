// frontend/src/components/hangout/lvs-port/gatewayApi.ts
//
// Adapter: LVS api.ts surface → gateway auth stack.
//
// LVS's HangoutRoom calls:
//   api.joinHangout(arn, { userId, displayName, role })
//   api.channelReady(arn)
//   api.listChannels()
//
// In the gateway we have:
//   - IdentityContext: real userId + displayName (no fake user-${random})
//   - useVideoCall → platform-api POST /api/video/sessions (create + join)
//   - LVSProvider at App.tsx: baseUrl = VITE_VIDEO_ENDPOINT || 'http://localhost:3901'
//   - No direct SFU admin-bearer token in the browser; platform-api mints the
//     stage JWT and forwards it from the SFU join response.
//
// This module exports functions with the SAME call signatures as LVS's api
// object so ported LVS components can import from here instead of ../../lib/api
// without touching their own call sites.
//
// Token refresh: `refreshToken` below rotates the stage token for the
// participant join minted (platform-api POST /refresh-token, never the SFU
// directly). The token provider handed to the SDK (hooks/useStageTokenProvider)
// calls it before the token expires and, after a publish grant, on lvs-client's
// `{ forceRefresh: true }` ask.

import { PLATFORM_API_URL } from '../../../utils/platformApi';

// ── Types (mirror LVS api.ts exports that HangoutRoom actually uses) ─────────

export interface JoinHangoutBody {
  userId: string;
  displayName?: string;
  role?: 'publisher' | 'subscriber';
}

export interface JoinHangoutResult {
  token: string;
  participantId: string;
  /** platform-api's session id: what refresh-token and the publish routes key on. */
  sessionId?: string;
  websocketUrl?: string;
  expiresAt?: number;
  role?: string;
  displayName?: string;
}

export interface ChannelReady {
  state: 'empty' | 'pending' | 'ready';
  totalProducers: number;
  readyProducers: number;
  participants: Array<{ participantId: string; kinds: string[]; ready: boolean }>;
}

export interface Channel {
  arn: string;
  name: string;
  recordingConfiguration?: { enabled: boolean; destination: string };
}

// ── Auth header helper ────────────────────────────────────────────────────────

function authHeaders(idToken: string | null): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken) h['Authorization'] = `Bearer ${idToken}`;
  return h;
}

// ── joinHangout ───────────────────────────────────────────────────────────────
//
// Maps to platform-api's create+join flow (identical to useVideoCall.startCall
// + joinSession) but expressed as a single Promise so LVS HangoutRoom's
// handleJoin callback doesn't need to change shape.
//
// lobbyName = arn so that two gateway users for the same LVS channel land in
// the same SFU room, exactly as the LVS UI intends.
//
// platform-api response: { sessionId, token, participantId, userId }
// We return { token, participantId, sessionId } — the token pair HangoutRoom
// joins with, and the session id its token refreshes name.

export async function joinHangout(
  arn: string,
  body: JoinHangoutBody,
  idToken: string | null,
): Promise<JoinHangoutResult> {
  // Step 1: find-or-create the SFU session for this ARN.
  const createRes = await fetch(`${PLATFORM_API_URL}/api/video/sessions`, {
    method: 'POST',
    headers: authHeaders(idToken),
    body: JSON.stringify({
      lobbyName: arn,
      displayName: body.displayName,
      findOrCreate: true,
    }),
  });
  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({ error: 'Session create failed' }));
    throw new Error((err as { error: string }).error || `HTTP ${createRes.status}`);
  }
  const { sessionId } = (await createRes.json()) as { sessionId: string };

  // Step 2: join — platform-api proxies to SFU POST /api/sessions/:arn/join
  // and returns the stage JWT.
  const joinRes = await fetch(`${PLATFORM_API_URL}/api/video/sessions/${sessionId}/join`, {
    method: 'POST',
    headers: authHeaders(idToken),
    body: JSON.stringify({
      lobbyName: arn,
      displayName: body.displayName,
      userId: body.userId,
      role: body.role ?? 'publisher',
    }),
  });
  if (!joinRes.ok) {
    const err = await joinRes.json().catch(() => ({ error: 'Join failed' }));
    throw new Error((err as { error: string }).error || `HTTP ${joinRes.status}`);
  }
  const data = (await joinRes.json()) as { token: string; participantId: string; userId: string };
  return { token: data.token, participantId: data.participantId, sessionId };
}

// ── Errors ────────────────────────────────────────────────────────────────────
//
// What a refused video-session call means to a caller:
//   not-host         403 on grant/revoke: only the call's host may change it
//   publish-revoked  403 `publish_revoked`: publishing is revoked for this
//                    participant until the host grants it back
//   role-locked      409 on refresh: the participant's recorded role is fixed;
//                    only the host's grant changes it
//   call-ended       409 on grant/revoke (the call is not active), 410 anywhere
//   not-found        404: the session or participant is not (or no longer) there
//   invalid          400: the request itself was wrong
//   unauthorized     401: the sign-in was refused (a newer id token may pass)
//   unavailable      5xx: platform-api or the video service is down
// `final` is true when repeating the same request cannot succeed.

export type VideoSessionErrorCode =
  | 'not-host'
  | 'publish-revoked'
  | 'role-locked'
  | 'call-ended'
  | 'not-found'
  | 'invalid'
  | 'unauthorized'
  | 'forbidden'
  | 'unavailable';

export class VideoSessionApiError extends Error {
  readonly status: number;
  readonly code: VideoSessionErrorCode;
  /** platform-api's `reason`, when it sent one (`publish_revoked`). */
  readonly reason?: string;
  /** The participant's recorded role, on a 409 from refresh-token. */
  readonly role?: 'publisher' | 'subscriber';
  readonly final: boolean;

  constructor(opts: {
    status: number;
    code: VideoSessionErrorCode;
    message: string;
    reason?: string;
    role?: 'publisher' | 'subscriber';
  }) {
    super(opts.message);
    this.name = 'VideoSessionApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.reason = opts.reason;
    this.role = opts.role;
    this.final = opts.code !== 'unavailable' && opts.code !== 'unauthorized';
  }
}

type SessionOp = 'refresh' | 'publish-control' | 'read';

const DEFAULT_MESSAGES: Record<VideoSessionErrorCode, string> = {
  'not-host': 'Only the host can change who may publish',
  'publish-revoked': 'The host has turned off your camera and microphone',
  'role-locked': 'Your role in this call is fixed; only the host can change it',
  'call-ended': 'This call has ended',
  'not-found': 'That person is no longer in this call',
  invalid: 'The request was not valid',
  unauthorized: 'Your sign-in was refused; sign in again',
  forbidden: 'You do not have access to this call',
  unavailable: 'The call service is unavailable; try again',
};

function codeFor(op: SessionOp, status: number, reason: string | undefined): VideoSessionErrorCode {
  if (status === 403) {
    if (reason === 'publish_revoked') return 'publish-revoked';
    return op === 'publish-control' ? 'not-host' : 'forbidden';
  }
  if (status === 409) return op === 'refresh' ? 'role-locked' : 'call-ended';
  if (status === 410) return 'call-ended';
  if (status === 404) return 'not-found';
  if (status === 400) return 'invalid';
  if (status === 401) return 'unauthorized';
  return 'unavailable';
}

async function sessionError(res: Response, op: SessionOp): Promise<VideoSessionApiError> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; reason?: unknown; role?: unknown };
  const reason = typeof body.reason === 'string' ? body.reason : undefined;
  const role = body.role === 'publisher' || body.role === 'subscriber' ? body.role : undefined;
  const code = codeFor(op, res.status, reason);
  const message = typeof body.error === 'string' && body.error ? body.error : DEFAULT_MESSAGES[code];
  return new VideoSessionApiError({ status: res.status, code, message, reason, role });
}

function sessionPath(sessionId: string): string {
  return `${PLATFORM_API_URL}/api/video/sessions/${encodeURIComponent(sessionId)}`;
}

// ── refreshToken ──────────────────────────────────────────────────────────────
//
// Rotate the stage JWT (TTL ~1h) for the participant join minted, mid-call,
// without re-creating the session. platform-api checks the participant is the
// caller's own and LVS mints the role it recorded for it: the joined role, or
// the one a host's grant / revoke set since. No `role` is sent — the browser
// cannot choose it, and a 409 says the recorded one stands.
//
// A refusal rejects with VideoSessionApiError; there is no fallback to a fresh
// join, which would mint a different participant than the one the SDK is
// publishing as.

export interface RefreshedStageToken {
  token: string;
  expiresAt?: string;
  participantId?: string;
  role?: 'publisher' | 'subscriber';
}

export async function refreshToken(
  sessionId: string,
  body: { lobbyName: string; participantId: string },
  idToken: string | null,
): Promise<RefreshedStageToken> {
  const res = await fetch(`${sessionPath(sessionId)}/refresh-token`, {
    method: 'POST',
    headers: authHeaders(idToken),
    body: JSON.stringify({ lobbyName: body.lobbyName, participantId: body.participantId }),
  });
  if (!res.ok) throw await sessionError(res, 'refresh');
  const data = (await res.json()) as RefreshedStageToken;
  return {
    token: data.token,
    ...(data.expiresAt !== undefined ? { expiresAt: data.expiresAt } : {}),
    ...(data.participantId !== undefined ? { participantId: data.participantId } : {}),
    ...(data.role !== undefined ? { role: data.role } : {}),
  };
}

// ── grantPublish / revokePublish ──────────────────────────────────────────────
//
// The call's host lets a participant publish again (grant) or makes them a
// viewer (revoke): LVS closes their camera and screen at once and refuses any
// later publish until a grant; they stay in the call. Their own client learns
// of it from the stage socket; after a grant it refreshes its token before
// publishing again, and publishes only when that person chooses to.
//
// Refusals: 403 not-host, 404 not-found, 409 call-ended (see above).

export interface PublishPermission {
  state: string;
  reason: string | null;
  by: string;
  at: string;
}

export interface PublishControlResult {
  sessionId: string;
  participantId: string;
  userId?: string;
  role: 'publisher' | 'subscriber';
  /** False when the participant was already in that state. */
  changed: boolean;
  publishPermission: PublishPermission | null;
}

export interface PublishControlBody {
  lobbyName: string;
  /** Shown to the participant; at most 256 characters. */
  reason?: string;
}

async function publishControl(
  action: 'grant-publish' | 'revoke-publish',
  sessionId: string,
  participantId: string,
  body: PublishControlBody,
  idToken: string | null,
): Promise<PublishControlResult> {
  const reason = body.reason?.trim();
  const res = await fetch(
    `${sessionPath(sessionId)}/participants/${encodeURIComponent(participantId)}/${action}`,
    {
      method: 'POST',
      headers: authHeaders(idToken),
      body: JSON.stringify({ lobbyName: body.lobbyName, ...(reason ? { reason } : {}) }),
    },
  );
  if (!res.ok) throw await sessionError(res, 'publish-control');
  return (await res.json()) as PublishControlResult;
}

export function grantPublish(
  sessionId: string,
  participantId: string,
  body: PublishControlBody,
  idToken: string | null,
): Promise<PublishControlResult> {
  return publishControl('grant-publish', sessionId, participantId, body, idToken);
}

export function revokePublish(
  sessionId: string,
  participantId: string,
  body: PublishControlBody,
  idToken: string | null,
): Promise<PublishControlResult> {
  return publishControl('revoke-publish', sessionId, participantId, body, idToken);
}

// ── fetchCallHost ─────────────────────────────────────────────────────────────
//
// The call's host as platform-api decides it for grant / revoke (`hostOf`):
// the document-review host when the session has one, else whoever started it.
// Read from GET /api/video/sessions/:id (the session record). Null when the
// record names neither.

export async function fetchCallHost(
  sessionId: string,
  lobbyName: string,
  idToken: string | null,
): Promise<string | null> {
  const res = await fetch(`${sessionPath(sessionId)}?lobbyName=${encodeURIComponent(lobbyName)}`, {
    headers: authHeaders(idToken),
  });
  if (!res.ok) throw await sessionError(res, 'read');
  const data = (await res.json()) as { hostUserId?: unknown; startedBy?: unknown };
  if (typeof data.hostUserId === 'string' && data.hostUserId) return data.hostUserId;
  if (typeof data.startedBy === 'string' && data.startedBy) return data.startedBy;
  return null;
}

// ── channelReady ──────────────────────────────────────────────────────────────
//
// LVS's green room readiness probe. The LVS SFU exposes GET
// /api/channels/:arn/ready directly; in the gateway we proxy through the
// Vite dev proxy (or VITE_VIDEO_ENDPOINT) so same-origin rules apply.
// This call does NOT need an idToken — it's a public readiness probe.

export async function channelReady(arn: string): Promise<ChannelReady> {
  const base = import.meta.env.VITE_VIDEO_ENDPOINT || '';
  const res = await fetch(`${base}/api/channels/${encodeURIComponent(arn)}/ready`);
  if (!res.ok) throw new Error(`channelReady: HTTP ${res.status}`);
  return res.json() as Promise<ChannelReady>;
}

// ── listChannels ──────────────────────────────────────────────────────────────
//
// Used by HangoutRoom only for cosmetic metadata (channel name + recording
// flag). Routes through the SFU base URL — same as channelReady above.

export async function listChannels(): Promise<Channel[]> {
  const base = import.meta.env.VITE_VIDEO_ENDPOINT || '';
  const res = await fetch(`${base}/api/channels`);
  if (!res.ok) return [];
  return res.json() as Promise<Channel[]>;
}

// ── makeApi ───────────────────────────────────────────────────────────────────
//
// Convenience factory: binds idToken so callers don't have to thread it
// through every call. Intended usage in a ported HangoutRoom:
//
//   const { userId, displayName, idToken } = useIdentityContext();
//   const api = useMemo(() => makeGatewayApi(idToken), [idToken]);
//
// The returned object is a drop-in replacement for LVS's `api` object for
// the three methods HangoutRoom actually calls.

export function makeGatewayApi(idToken: string | null) {
  return {
    joinHangout: (arn: string, body: JoinHangoutBody) =>
      joinHangout(arn, body, idToken),
    channelReady,
    listChannels,
  };
}
