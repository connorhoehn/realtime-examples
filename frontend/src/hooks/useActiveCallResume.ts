// frontend/src/hooks/useActiveCallResume.ts
//
// Detect on mount whether the gateway has an active call session the user
// was part of (typical case: page refresh / tab crash mid-call). When
// present, expose the call metadata so AppLayout can show
// <ResumeCallDialog> and offer a one-click rejoin via the existing
// openHangout flow.
//
// Endpoint contract (PINNED — backed by gateway's
// src/realtime-fanout/call/resume-route.ts):
//
//   GET <gateway>/api/calls/active
//     Authorization: Bearer <cognito id-token>
//     200 → { calls: [{ callId, lobbyName, callerId, callerName,
//                       startedAt (ISO), durationMs, participantUserIds,
//                       participantNames }] }
//
// UX audit 2026-08-24 — two hard rules added after stale resume dialogs
// repeatedly click-shielded the whole app:
//
//   1. VALIDATE BEFORE SHOW. The resume endpoint reads a durable
//      userId→callId index with a 4h TTL; entries from crashed sessions
//      pass its liveness filter when the router can't prove death. So
//      before surfacing the dialog we ask CallService's `status` query
//      verb whether the call's lobby REALLY has this call live. Anything
//      other than "active with the same callId" is treated as stale:
//      durably dismissed (see rule 2) and never shown. A missing reply
//      (WS down) fails CLOSED — no dialog. The server side reaps dead
//      index entries on the same status query, so one validation heals
//      the index for every future session too.
//
//   2. DISMISSAL IS DURABLE. Dismissed callIds are persisted to
//      localStorage (so the same stale call can't re-pop after reload)
//      AND reported to the server via the `forget` verb (so a fresh
//      browser/profile doesn't resurrect it either).
//
// Reconnect dispatch: reuses the existing openHangout(lobbyName, [], [],
// false, true /* isJoiner */) shape from AppLayout — same call site as
// the IncomingCallToast Join button.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GatewayMessage } from '../types/gateway';

export interface ResumableCall {
    callId: string;
    lobbyName: string;
    callerId: string;
    callerName: string | null;
    /** ISO-8601. Server-anchored — survives page refreshes / clock drift. */
    startedAt: string;
    /** Wall-clock ms since startedAt (computed server-side at response time). */
    durationMs: number;
    participantUserIds: string[];
    participantNames: string[];
}

export interface UseActiveCallResumeOptions {
    /** Cognito ID token — fetch is skipped when null/empty. */
    idToken: string | null;
    /** Local user's id. The endpoint already filters by authed user; this
     *  is passed so callbacks can self-filter the WS `call/accepted`
     *  echo (to auto-dismiss the dialog if the user accepts the call
     *  via the normal IncomingCallToast path). */
    localUserId: string | null;
    /** Stable callback registrar — gateway message bus. */
    onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
    /** Gateway send fn — drives the pre-show `status` validation and the
     *  durable server-side `forget` on dismissal. */
    sendMessage: (msg: Record<string, unknown>) => void;
    /**
     * Override the default debounce-after-mount before the initial
     * fetch fires. Lower in tests so reload→dialog happens faster.
     * Default 800ms — covers the typical WS-reconnect window so we don't
     * race CallService's invite-replay path.
     */
    initialDelayMs?: number;
    /** Override the status-validation reply budget (ms). Default 3500. */
    validateTimeoutMs?: number;
    /**
     * The lobby this browser's own call is on right now, if any. A candidate
     * on that lobby is the call you are IN, not one to resume: it is
     * suppressed for the session whichever lands first — the validation or
     * the join (A15). The accepted echo cannot cover this alone: a fetch
     * that goes out a moment after you start or accept a call returns that
     * call, validates `live` after the echo has passed, and used to sit
     * behind the open overlay until you hung up — then pop "Reconnect to
     * your call?" over the call you had just left.
     */
    currentLobbyName?: string | null;
}

export interface UseActiveCallResumeReturn {
    /** The currently-surfacing resumable call, or null. The hook
     *  intentionally returns only the FIRST resumable call — multi-call
     *  fanout would clutter the UI. Power users with concurrent
     *  sessions can resume each one in turn. */
    activeCall: ResumableCall | null;
    /** Snapshot millis since the call started. Component reads this once
     *  for the dialog's elapsedMs prop and re-derives the live tick. */
    durationMs: number;
    /** Hide the dialog without rejoining. Durable: persisted to
     *  localStorage AND reported to the server (`forget` verb), so the
     *  same callId can never re-surface — not this session, not after a
     *  reload, not in a fresh browser. */
    dismiss: () => void;
    /** Hide the dialog for THIS session only (no durable memory, no
     *  server forget). Used by the Reconnect path: the user is rejoining
     *  the call, so a later refresh must still be able to offer resume
     *  for the same callId. */
    suppress: () => void;
    /** True while a resume fetch is in flight (initial mount). */
    loading: boolean;
    /** Manual re-trigger — useful after auth refresh or explicit retry. */
    refetch: () => void;
}

// ---------------------------------------------------------------------------
// Durable dismissal storage
// ---------------------------------------------------------------------------

const DISMISSED_STORAGE_KEY = 'calls:resume-dismissed:v1';
/** Anything older than the server's 4h call TTL can't resurface anyway —
 *  prune at 6h so the map never grows unbounded. */
const DISMISSED_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function loadDismissedFromStorage(): Map<string, number> {
    const out = new Map<string, number>();
    try {
        const raw = window.localStorage?.getItem(DISMISSED_STORAGE_KEY);
        if (!raw) return out;
        const parsed = JSON.parse(raw) as Record<string, number>;
        const cutoff = Date.now() - DISMISSED_MAX_AGE_MS;
        for (const [callId, ts] of Object.entries(parsed)) {
            if (typeof ts === 'number' && ts > cutoff) out.set(callId, ts);
        }
    } catch { /* corrupted / unavailable storage — start clean */ }
    return out;
}

function persistDismissed(map: Map<string, number>): void {
    try {
        const obj: Record<string, number> = {};
        for (const [k, v] of map) obj[k] = v;
        window.localStorage?.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(obj));
    } catch { /* best-effort */ }
}

function getGatewayHttpBase(): string | null {
    try {
        const wsUrl = (import.meta.env as Record<string, string | undefined>).VITE_WS_URL;
        if (!wsUrl) return null;
        const u = new URL(wsUrl);
        const httpProto = u.protocol === 'wss:' ? 'https:' : 'http:';
        return `${httpProto}//${u.host}`;
    } catch {
        return null;
    }
}

export function useActiveCallResume({
    idToken,
    localUserId,
    onMessage,
    sendMessage,
    initialDelayMs = 800,
    validateTimeoutMs = 3500,
    currentLobbyName = null,
}: UseActiveCallResumeOptions): UseActiveCallResumeReturn {
    const [activeCall, setActiveCall] = useState<ResumableCall | null>(null);
    const [loading, setLoading] = useState<boolean>(false);
    const [refetchTick, setRefetchTick] = useState<number>(0);
    // Dismissed callIds — never re-surface. Seeded from localStorage so
    // the memory survives reloads; every add is persisted back.
    const dismissedRef = useRef<Map<string, number> | null>(null);
    if (dismissedRef.current === null) {
        dismissedRef.current = loadDismissedFromStorage();
    }
    // Session-scoped suppressions — "don't re-surface this tab-lifetime"
    // WITHOUT durable memory. Used for the accepted-echo path: the user
    // JOINED the call, so hiding the prompt is right, but a later
    // refresh mid-call must still be able to offer resume for the same
    // callId (durable dismissal would kill the resume-after-refresh
    // journey outright).
    const sessionDismissedRef = useRef<Set<string>>(new Set());
    const tokenRef = useRef<string | null>(idToken);
    useEffect(() => { tokenRef.current = idToken; }, [idToken]);
    const sendRef = useRef(sendMessage);
    useEffect(() => { sendRef.current = sendMessage; }, [sendMessage]);
    const onMessageRef = useRef(onMessage);
    useEffect(() => { onMessageRef.current = onMessage; }, [onMessage]);
    const localUserIdRef = useRef(localUserId);
    useEffect(() => { localUserIdRef.current = localUserId; }, [localUserId]);
    const currentLobbyRef = useRef(currentLobbyName);
    useEffect(() => { currentLobbyRef.current = currentLobbyName; }, [currentLobbyName]);

    /** Mark a callId dismissed everywhere it can resurrect from: local
     *  memory, localStorage, and the server's durable resume index. */
    const dismissDurably = useCallback((callId: string) => {
        const map = dismissedRef.current!;
        if (!map.has(callId)) {
            map.set(callId, Date.now());
            persistDismissed(map);
        }
        try {
            sendRef.current({
                service: 'call',
                action: 'forget',
                callId,
                ...(localUserIdRef.current ? { callerId: localUserIdRef.current } : {}),
            });
        } catch { /* fire-and-forget */ }
    }, []);

    const dismiss = useCallback(() => {
        setActiveCall((prev) => {
            if (prev) dismissDurably(prev.callId);
            return null;
        });
    }, [dismissDurably]);

    const suppress = useCallback(() => {
        setActiveCall((prev) => {
            if (prev) sessionDismissedRef.current.add(prev.callId);
            return null;
        });
    }, []);

    const refetch = useCallback(() => {
        setRefetchTick((n) => n + 1);
    }, []);

    /**
     * Validate a resume candidate against live server truth. Sends a
     * `status` query for the call's lobby and waits for the `active-call`
     * reply. Resolves:
     *   'live'    — lobby active AND same callId → safe to show
     *   'stale'   — reply arrived, but the call is gone (inactive lobby
     *               or a different call now owns it) → durably dismiss
     *   'unknown' — no reply within budget (WS down?) → fail closed,
     *               don't show, don't burn the dismissal (a later
     *               refetch retries)
     */
    const validateCandidate = useCallback((call: ResumableCall): Promise<'live' | 'stale' | 'unknown'> => {
        return new Promise((resolve) => {
            let settled = false;
            const timers: Array<ReturnType<typeof setTimeout>> = [];
            const finish = (verdict: 'live' | 'stale' | 'unknown') => {
                if (settled) return;
                settled = true;
                for (const t of timers) clearTimeout(t);
                try { unregister(); } catch { /* */ }
                resolve(verdict);
            };
            const unregister = onMessageRef.current((msg: GatewayMessage) => {
                const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
                if (m.type !== 'call' || m.action !== 'active-call') return;
                const d = m.data ?? {};
                if (d.lobbyName !== call.lobbyName) return;
                if (d.active === true && d.callId === call.callId) finish('live');
                else finish('stale');
            });
            const query = () => {
                try {
                    sendRef.current({ service: 'call', action: 'status', lobbyName: call.lobbyName });
                } catch { /* socket not ready — retries below cover it */ }
            };
            query();
            // The WS may still be handshaking right after a reload —
            // re-send a couple of times inside the budget.
            timers.push(setTimeout(query, 1200));
            timers.push(setTimeout(query, 2400));
            timers.push(setTimeout(() => finish('unknown'), validateTimeoutMs));
        });
    }, [validateTimeoutMs]);

    // Fetch on mount + on token / refetch changes.
    useEffect(() => {
        if (!idToken) return;
        const base = getGatewayHttpBase();
        if (!base) return;
        let cancelled = false;
        const controller =
            typeof AbortController !== 'undefined' ? new AbortController() : null;

        const fetchActive = async (): Promise<void> => {
            try {
                setLoading(true);
                const res = await fetch(`${base}/api/calls/active`, {
                    method: 'GET',
                    headers: {
                        Accept: 'application/json',
                        Authorization: `Bearer ${idToken}`,
                    },
                    ...(controller ? { signal: controller.signal } : {}),
                });
                if (cancelled) return;
                if (!res.ok) return;
                const body = (await res.json().catch(() => null)) as
                    | { calls?: ResumableCall[] }
                    | null;
                if (cancelled || !body || !Array.isArray(body.calls)) return;
                // Pick the first non-dismissed call. If multiple are
                // resumable, we surface them one at a time — dismiss /
                // reconnect both progress to the next via the next
                // mount or refetch cycle.
                const next = body.calls.find(
                    (c) => c && c.callId
                        && !dismissedRef.current!.has(c.callId)
                        && !sessionDismissedRef.current.has(c.callId),
                );
                if (!next) return;
                // Rule 1 — validate before show. Stale index entries must
                // die here, silently; only a verified-live call may render
                // a modal over the app.
                const verdict = await validateCandidate(next);
                if (cancelled) return;
                if (verdict === 'live' && currentLobbyRef.current === next.lobbyName) {
                    // Already on it in this tab: session-only, so a later
                    // refresh mid-call can still offer it.
                    sessionDismissedRef.current.add(next.callId);
                } else if (verdict === 'live') {
                    setActiveCall(next);
                } else if (verdict === 'stale') {
                    console.info('[useActiveCallResume] dropping stale resumable call', {
                        callId: next.callId, lobbyName: next.lobbyName,
                    });
                    // The server-side status reap already cleared the
                    // lobby/user indexes when it answered inactive; the
                    // extra `forget` covers the different-callId case.
                    dismissDurably(next.callId);
                } else {
                    console.info('[useActiveCallResume] resume validation timed out — failing closed', {
                        callId: next.callId,
                    });
                }
            } catch (_err) {
                // Swallow — the dialog just doesn't appear. Logging would
                // spam the console on every reconnect for users with no
                // active calls (the common case).
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        // Defer the first fetch to give CallService's invite-replay
        // a window to deliver any pending invite envelopes — without this
        // a user mid-ring would see BOTH the IncomingCallToast and the
        // resume dialog for the same callId, which is confusing.
        const timer = setTimeout(() => void fetchActive(), initialDelayMs);
        return () => {
            cancelled = true;
            clearTimeout(timer);
            controller?.abort();
        };
    }, [idToken, refetchTick, initialDelayMs, validateCandidate, dismissDurably]);

    // Subscribe to WS `call/accepted` from self — when the user joins via
    // the normal IncomingCallToast path (or auto-resumes via the dialog),
    // the gateway echoes accepted back to all of the user's tabs. We use
    // that as the signal to dismiss the resume dialog so a successful
    // join doesn't leave the prompt floating on top of the overlay.
    // Deliberately NOT a server-side forget: the user is IN the call —
    // only the local surface should hide.
    useEffect(() => {
        if (!localUserId) return;
        const unregister = onMessage((msg: GatewayMessage) => {
            const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
            if (m.type !== 'call' || m.action !== 'accepted') return;
            const callerId = typeof m.data?.callerId === 'string' ? (m.data!.callerId as string) : null;
            const callId = typeof m.data?.callId === 'string' ? (m.data!.callId as string) : null;
            // Only self-dismiss when the accept belongs to a call we're
            // tracking (otherwise an unrelated accepted echo would
            // suppress an unrelated resume prompt).
            setActiveCall((prev) => {
                if (!prev) return prev;
                if (callId && prev.callId === callId) {
                    sessionDismissedRef.current.add(prev.callId);
                    return null;
                }
                // Looser match: accepted involving the prev call's
                // caller — handles the case where the accepted echo
                // arrives without a callId field.
                if (callerId && (callerId === prev.callerId || callerId === localUserId)) {
                    sessionDismissedRef.current.add(prev.callId);
                    return null;
                }
                return prev;
            });
        });
        return unregister;
    }, [onMessage, localUserId, dismissDurably]);

    // The other order: the candidate validated first, then this tab joined
    // its lobby (the overlay only hides the dialog while it is open).
    useEffect(() => {
        if (!activeCall || !currentLobbyName || activeCall.lobbyName !== currentLobbyName) return;
        sessionDismissedRef.current.add(activeCall.callId);
        setActiveCall(null);
    }, [activeCall, currentLobbyName]);

    const durationMs = activeCall ? activeCall.durationMs : 0;

    return { activeCall, durationMs, dismiss, suppress, loading, refetch };
}
