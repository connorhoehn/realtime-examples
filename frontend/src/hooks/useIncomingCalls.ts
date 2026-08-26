// frontend/src/hooks/useIncomingCalls.ts
//
// Listens for incoming `service:'call'` events from the gateway and surfaces
// the most recent unresolved invite to the consumer. Self-filters by callerId
// so the initiator's own other tabs don't ring themselves — this is the v1
// minimum filter (no backend userId→clientIds index required).

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GatewayMessage } from '../types/gateway';

export interface IncomingCall {
  callId: string;
  callerId: string;
  callerName: string;
  lobbyName: string;
  /** True when the invite specifically targeted this user (vs an ambient
   * broadcast). Drives the banner copy ("calling you" vs "started a call"). */
  targeted: boolean;
  /** 'invite' — somebody is calling you into a lobby you're not in.
   *  'knock'  — somebody OUTSIDE a call you're already in is asking to be
   *             let in (2026-08-25 consent model). Same `invite` verb on
   *             the wire (the gateway's action vocabulary is fixed), with
   *             `knock: true` in the payload; the UI and the answer are
   *             completely different, so the distinction is modelled here
   *             rather than left to the toast to sniff. */
  kind: 'invite' | 'knock';
  receivedAt: number;
}

export interface UseIncomingCallsOptions {
  /** Stable callback registrar — gateway message bus. */
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  /** Local user's id — used to filter out self-invites. */
  localUserId: string | null;
  /** Auto-expire incoming calls older than this (ms). Default 60s. */
  ttlMs?: number;
  /** Fired when a pending invite silently ages out — the callee never
   *  answered. Lets the consumer leave a "Missed call from X" trace
   *  instead of the ring just evaporating (UX audit: "no missed-call
   *  record on either side"). */
  onExpired?: (call: IncomingCall) => void;
  /** Fired when somebody ADMITS a knock we sent: an `invite` carrying
   *  `admit: true`. Never queued as a ring — the user already asked to
   *  join, so making them answer a phone call would be absurd. */
  onAdmitted?: (info: { callId: string; lobbyName: string; callerId: string; callerName: string }) => void;
}

export interface UseIncomingCallsReturn {
  /** Most recent un-dismissed incoming call (or null). */
  current: IncomingCall | null;
  /** Dismiss the current invite (banner stops showing). */
  dismiss: () => void;
  /** Mark the current invite as accepted (banner stops; consumer joins lobby). */
  accept: () => void;
}

export function useIncomingCalls({
  onMessage,
  localUserId,
  ttlMs = 60_000,
  onExpired,
  onAdmitted,
}: UseIncomingCallsOptions): UseIncomingCallsReturn {
  // Ref-held so the gateway subscription below never has to re-register
  // (re-registering drops in-flight frames).
  const onExpiredRef = useRef(onExpired);
  useEffect(() => { onExpiredRef.current = onExpired; }, [onExpired]);
  const onAdmittedRef = useRef(onAdmitted);
  useEffect(() => { onAdmittedRef.current = onAdmitted; }, [onAdmitted]);
  // FIFO queue of pending invites. `current` is always queue[0]. When the
  // user dismisses or accepts, queue.shift() promotes the next invite to
  // current. Without this, a second invite arriving mid-ring would silently
  // replace the first (no decline emitted, caller stuck thinking they're
  // still being heard). De-dup on callId keeps idempotent re-broadcasts
  // from stacking the same call twice.
  const [queue, setQueue] = useState<IncomingCall[]>([]);
  const current = queue.length > 0 ? queue[0] : null;

  useEffect(() => {
    const unregister = onMessage((msg: GatewayMessage) => {
      // The gateway broadcasts `{type:'call', action, data, timestamp}`.
      if ((msg as unknown as { type: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action: string; data?: Record<string, unknown> };
      const data = m.data ?? {};
      const callId = typeof data.callId === 'string' ? data.callId : null;
      const callerId = typeof data.callerId === 'string' ? data.callerId : null;
      // Only log frames that are actually about incoming-call lifecycle.
      // The gateway routes room-join 'user-status' / 'participant-state'
      // frames over the SAME `type:'call'` service (rooms ARE just lobbies
      // under the hood — see CallService.ts L735 RoomService bridge), so
      // logging every inbound frame here floods the console any time
      // someone joins a room. The hook still bails at the `action !== 'invite'`
      // guard below; this just keeps the console focused on real call events.
      if (m.action === 'invite' || m.action === 'ended' || m.action === 'cancelled' || m.action === 'accepted') {
        console.info('[useIncomingCalls] inbound', { action: m.action, callId, callerId, localUserId, targetUserIds: data.targetUserIds, lobbyName: data.lobbyName });
      }
      if (!callId || !callerId) return;

      // Cancellation / end / accept-by-someone-else — drop matching invite
      // from the queue. `accepted` is the multi-tab dismiss path: when Carol
      // accepts on tab 1, tabs 2-3 must drop the same-callId invite from
      // their queues (otherwise they keep ringing).
      if (m.action === 'ended' || m.action === 'cancelled' || m.action === 'accepted') {
        setQueue((q) => q.filter((inv) => inv.callId !== callId));
        return;
      }

      if (m.action !== 'invite') return;

      // Admission of a knock we sent — join, don't ring.
      if (data.admit === true) {
        if (localUserId && callerId === localUserId) return;
        onAdmittedRef.current?.({
          callId,
          lobbyName: typeof data.lobbyName === 'string' ? data.lobbyName : '',
          callerId,
          callerName: (typeof data.callerName === 'string' && data.callerName) || callerId,
        });
        return;
      }

      // Self-filter: don't ring my own tabs when I'm the caller.
      if (localUserId && callerId === localUserId) {
        console.info('[useIncomingCalls] dropped — self-filter (callerId===localUserId)', { callerId, localUserId });
        return;
      }

      // Accept either targetUserIds[] (preferred, supports group calls) or
      // legacy single targetUserId. Empty/missing = ambient broadcast.
      const targets = new Set<string>();
      if (Array.isArray(data.targetUserIds)) {
        for (const id of data.targetUserIds) {
          if (typeof id === 'string' && id.length) targets.add(id);
        }
      }
      if (typeof data.targetUserId === 'string' && data.targetUserId.length) {
        targets.add(data.targetUserId);
      }
      // Replay-style invite (server replays in-flight invites on connect):
      // anchor receivedAt to the ORIGINAL timestamp so the TTL countdown
      // reflects time-already-ringing, not time-since-this-tab-opened.
      let receivedAt = Date.now();
      if (data.replayed === true && typeof data.originalTimestamp === 'string') {
        const parsed = Date.parse(data.originalTimestamp);
        if (Number.isFinite(parsed)) receivedAt = parsed;
      }
      const incoming: IncomingCall = {
        callId,
        callerId,
        callerName: (typeof data.callerName === 'string' && data.callerName) || callerId,
        lobbyName: (typeof data.lobbyName === 'string' && data.lobbyName) || 'global-hangout',
        // Targeted when the invite names us specifically (1:1 or group).
        // Broadcast invites have an empty target set and reach every session.
        targeted: !!(localUserId && targets.has(localUserId)),
        kind: data.knock === true ? 'knock' : 'invite',
        receivedAt,
      };

      setQueue((q) => {
        // De-dup idempotent re-broadcasts (same callId already in queue).
        if (q.some((inv) => inv.callId === incoming.callId)) {
          console.info('[useIncomingCalls] dedup — already in queue', { callId: incoming.callId });
          return q;
        }
        console.info('[useIncomingCalls] QUEUED', { callId: incoming.callId, targeted: incoming.targeted, queueLenAfter: q.length + 1 });
        return [...q, incoming];
      });
    });
    return unregister;
  }, [onMessage, localUserId]);

  // TTL: if the banner sits unanswered too long, drop it from the queue
  // WITHOUT firing a decline. This is the single source of truth for invite
  // expiry — the CallStartedBanner's own autoExpireSec is disabled by the
  // consumer (IncomingCallToast passes autoExpireSec={0}) precisely because
  // the banner's expire path fires onDismiss, which the consumer interprets
  // as an explicit decline. Owning the timer here lets us "age out" silently.
  // Keyed on callId so a TTL fire for a stale (already-dismissed) invite
  // doesn't clobber a freshly-promoted one.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!current) return;
    const expiringCallId = current.callId;
    const remaining = current.receivedAt + ttlMs - Date.now();
    const expiring = current;
    const fire = () => {
      setQueue((q) => q.filter((inv) => inv.callId !== expiringCallId));
      onExpiredRef.current?.(expiring);
    };
    if (remaining <= 0) {
      // Drop on next tick — avoid setState during effect setup.
      timerRef.current = setTimeout(fire, 0);
    } else {
      timerRef.current = setTimeout(fire, remaining);
    }
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [current, ttlMs]);

  // Stable handlers — avoid re-renders in IncomingCallToast when the hook
  // returns a fresh closure on every render. Both pop the head of the
  // queue; the next pending invite (if any) auto-promotes to current.
  const dismiss = useCallback(() => setQueue((q) => q.slice(1)), []);
  const accept = useCallback(() => setQueue((q) => q.slice(1)), []);

  return { current, dismiss, accept };
}
