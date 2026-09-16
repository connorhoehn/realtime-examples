// frontend/src/hooks/useCallLog.ts
//
// The call history, as the person sees it. Rows come from platform-api's call
// log (`/api/calls/log`), which the reporter (`useCallLogReporter`) fills from
// the frames every client already receives. Before this a call nobody answered
// left no trace: the invite was a broadcast and the banner aged out. See
// CallLogRepository in platform-api for the model.

import { useCallback, useEffect, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

export type CallOutcome = 'ringing' | 'answered' | 'missed' | 'declined' | 'cancelled';
/**
 * `joined` is a call you walked into — a room, or the shared hangout. It is
 * aimed at a PLACE, not at a person, so neither ring direction fits it. See
 * CallLogRepository in platform-api for the same note server-side.
 */
export type CallDirection = 'incoming' | 'outgoing' | 'joined';
export type CallLogFilter = 'all' | 'missed' | 'incoming' | 'outgoing' | 'voicemail';

export interface CallLogEntry {
  userId: string;
  callId: string;
  direction: CallDirection;
  callerId: string;
  callerName?: string;
  targetUserIds: string[];
  lobbyName: string;
  audioOnly: boolean;
  outcome: CallOutcome;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  durationMs?: number;
  sessionId?: string;
  seenAt?: string;
  /** A message the caller left when this went unanswered. */
  voicemailId?: string;
  voicemailDurationMs?: number;
}

export interface CallEventReport {
  callId: string;
  action: 'invite' | 'accepted' | 'declined' | 'cancelled' | 'ended' | 'missed' | 'joined';
  callerId: string;
  callerName?: string;
  targetUserIds: string[];
  lobbyName: string;
  audioOnly?: boolean;
  kind?: 'invite' | 'knock';
  sessionId?: string;
  at?: string;
}

const headers = (idToken: string) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` });

/** Fire-and-forget; the server reducer is idempotent so a retry is harmless. */
export async function reportCallEvent(idToken: string, event: CallEventReport): Promise<void> {
  try {
    await fetch(`${PLATFORM_API_URL}/api/calls/log/events`, { method: 'POST', headers: headers(idToken), body: JSON.stringify(event) });
  } catch (err) {
    console.warn('[call-log] report failed', (err as Error).message);
  }
}

/** mm:ss, or h:mm:ss past an hour. `—` when a call was never answered. */
export function formatCallDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** The other party's id(s), from the row's point of view. */
export function counterpartsOf(row: CallLogEntry, me: string): string[] {
  // A call you joined has no counterpart: the place is the other end, and the
  // people in it came and went. Naming the row's `callerId` here would print
  // your OWN name in the With column, since a join is reported by the joiner.
  if (row.direction === 'joined') return row.targetUserIds.filter((id) => id !== me);
  return row.direction === 'outgoing' ? row.targetUserIds.filter((id) => id !== me) : [row.callerId];
}

export const SHARED_HANGOUT_LOBBY = 'global-hangout';

/** Lobbies anyone may walk into. A `dm:`/`dmg:` lobby is a call between people. */
export function isPlaceLobby(lobbyName: string): boolean {
  return lobbyName === SHARED_HANGOUT_LOBBY || lobbyName.startsWith('room:');
}

/**
 * What to call the place a call happened in, when there is no person to name.
 * Derived from the lobby rather than stored on the row: a room's title can be
 * renamed after the fact and a stored copy would keep showing the old one.
 */
export function placeLabelOf(lobbyName: string): string | null {
  if (lobbyName === SHARED_HANGOUT_LOBBY) return 'Shared hangout';
  if (lobbyName.startsWith('room:')) {
    const slug = lobbyName.slice('room:'.length).replace(/[-_]+/g, ' ').trim();
    if (!slug) return 'Room';
    return slug.charAt(0).toUpperCase() + slug.slice(1);
  }
  return null;
}

export function useCallLog(idToken: string | null, filter: CallLogFilter): { calls: CallLogEntry[]; loading: boolean; error: string | null; refresh: () => void } {
  const [calls, setCalls] = useState<CallLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!idToken) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/calls/log?filter=${filter}&limit=200`, { headers: headers(idToken) });
        if (!res.ok) throw new Error(`Could not load calls (${res.status})`);
        const body = (await res.json()) as { calls: CallLogEntry[] };
        if (!cancelled) { setCalls(body.calls); setError(null); }
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [idToken, filter, tick]);

  return { calls, loading, error, refresh };
}

/**
 * Fired on `window` when this person marks their missed calls seen, so every
 * mounted counter — the nav badge is a different hook instance from the Calls
 * page's — drops to zero at once instead of on its next poll.
 */
export const CALL_LOG_SEEN_EVENT = 'call-log:seen';

/** The badge: missed incoming calls not yet looked at. Polls; `refresh` for a nudge. */
export function useMissedCallCount(idToken: string | null, pollMs = 30_000): { missed: number; refresh: () => void; markSeen: () => Promise<void> } {
  const [missed, setMissed] = useState(0);
  const [tick, setTick] = useState(0);
  const tokenRef = useRef(idToken);
  useEffect(() => { tokenRef.current = idToken; }, [idToken]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!idToken) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/calls/log/unseen`, { headers: headers(idToken) });
        if (!res.ok) return;
        const body = (await res.json()) as { missed: number };
        if (!cancelled) setMissed(body.missed);
      } catch { /* the badge is best-effort */ }
    };
    void load();
    const t = setInterval(load, pollMs);
    const onSeen = () => setMissed(0);
    window.addEventListener(CALL_LOG_SEEN_EVENT, onSeen);
    return () => { cancelled = true; clearInterval(t); window.removeEventListener(CALL_LOG_SEEN_EVENT, onSeen); };
  }, [idToken, pollMs, tick]);

  const markSeen = useCallback(async () => {
    const token = tokenRef.current;
    if (!token) return;
    try {
      await fetch(`${PLATFORM_API_URL}/api/calls/log/seen`, { method: 'POST', headers: headers(token) });
      setMissed(0);
      window.dispatchEvent(new Event(CALL_LOG_SEEN_EVENT));
    } catch { /* best-effort */ }
  }, []);

  return { missed, refresh, markSeen };
}
