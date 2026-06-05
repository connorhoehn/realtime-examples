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
// Token refresh: LVS's HangoutRoom passes this function as useLVSHangout's
// getAuthToken callback. When the SDK calls it mid-call we POST to
// platform-api's /refresh-token (not the SFU directly) so the gateway's
// auth stack stays in the loop.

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
// We return { token, participantId } — the only fields HangoutRoom consumes.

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
  return { token: data.token, participantId: data.participantId };
}

// ── refreshToken ──────────────────────────────────────────────────────────────
//
// Called mid-call when the SFU SDK needs a fresh stage JWT (TTL ~1h by
// default). LVS HangoutRoom passes api.joinHangout as useLVSHangout's
// getAuthToken; in the gateway we map that to this lighter endpoint so we
// don't re-create the session — only mint a new participant token for an
// existing session.
//
// Falls back to joinHangout if the session has already ended (404/410).

export async function refreshToken(
  sessionId: string,
  arn: string,
  body: JoinHangoutBody,
  idToken: string | null,
): Promise<string> {
  const res = await fetch(
    `${PLATFORM_API_URL}/api/video/sessions/${sessionId}/refresh-token`,
    {
      method: 'POST',
      headers: authHeaders(idToken),
      body: JSON.stringify({ lobbyName: arn, userId: body.userId, role: body.role ?? 'publisher' }),
    },
  );
  if (res.status === 404 || res.status === 410) {
    // Session ended; fall back to a full rejoin (this re-creates the SFU
    // room and returns a fresh token — same recovery path useVideoCall uses).
    const joined = await joinHangout(arn, body, idToken);
    return joined.token;
  }
  if (!res.ok) throw new Error(`refresh-token: HTTP ${res.status}`);
  const data = (await res.json()) as { token: string };
  return data.token;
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
