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
// Reconnect dispatch: reuses the existing openHangout(lobbyName, [], [],
// false, true /* isJoiner */) shape from AppLayout — same call site as
// the IncomingCallToast Join button. We deliberately do NOT mint a
// parallel call-join path; the dialog is a thin alternate entry point
// into the same overlay flow.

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
    /**
     * Override the default 8s debounce-after-mount before the initial
     * fetch fires. Lower in tests so reload→dialog happens faster.
     * Default 800ms — covers the typical WS-reconnect window so we don't
     * race CallService's invite-replay path.
     */
    initialDelayMs?: number;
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
    /** Hide the dialog without rejoining. Subsequent fetches don't
     *  re-surface the same callId for the session lifetime. */
    dismiss: () => void;
    /** True while a resume fetch is in flight (initial mount). */
    loading: boolean;
    /** Manual re-trigger — useful after auth refresh or explicit retry. */
    refetch: () => void;
}

function getGatewayHttpBase(): string | null {
    try {
        const wsUrl = (import.meta as { env?: { VITE_WS_URL?: string } }).env?.VITE_WS_URL;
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
    initialDelayMs = 800,
}: UseActiveCallResumeOptions): UseActiveCallResumeReturn {
    const [activeCall, setActiveCall] = useState<ResumableCall | null>(null);
    const [loading, setLoading] = useState<boolean>(false);
    const [refetchTick, setRefetchTick] = useState<number>(0);
    // Dismissed callIds — never re-surface within this session.
    const dismissedRef = useRef<Set<string>>(new Set());
    const tokenRef = useRef<string | null>(idToken);
    useEffect(() => { tokenRef.current = idToken; }, [idToken]);

    const dismiss = useCallback(() => {
        setActiveCall((prev) => {
            if (prev) dismissedRef.current.add(prev.callId);
            return null;
        });
    }, []);

    const refetch = useCallback(() => {
        setRefetchTick((n) => n + 1);
    }, []);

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
                    (c) => c && c.callId && !dismissedRef.current.has(c.callId),
                );
                if (next) setActiveCall(next);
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
    }, [idToken, refetchTick, initialDelayMs]);

    // Subscribe to WS `call/accepted` from self — when the user joins via
    // the normal IncomingCallToast path (or auto-resumes via the dialog),
    // the gateway echoes accepted back to all of the user's tabs. We use
    // that as the signal to dismiss the resume dialog so a successful
    // join doesn't leave the prompt floating on top of the overlay.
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
                    dismissedRef.current.add(prev.callId);
                    return null;
                }
                // Looser match: accepted involving the prev call's
                // caller — handles the case where the accepted echo
                // arrives without a callId field.
                if (callerId && (callerId === prev.callerId || callerId === localUserId)) {
                    dismissedRef.current.add(prev.callId);
                    return null;
                }
                return prev;
            });
        });
        return unregister;
    }, [onMessage, localUserId]);

    const durationMs = activeCall ? activeCall.durationMs : 0;

    return { activeCall, durationMs, dismiss, loading, refetch };
}
