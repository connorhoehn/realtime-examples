// frontend/src/hooks/useIncomingCalls.ts
//
// Listens for incoming `service:'call'` events from the gateway and surfaces
// the most recent unresolved invite to the consumer. Self-filters by callerId
// so the initiator's own other tabs don't ring themselves — this is the v1
// minimum filter (no backend userId→clientIds index required).

import { useEffect, useState } from 'react';
import type { GatewayMessage } from '../types/gateway';

export interface IncomingCall {
  callId: string;
  callerId: string;
  callerName: string;
  lobbyName: string;
  /** True when the invite specifically targeted this user (vs an ambient
   * broadcast). Drives the banner copy ("calling you" vs "started a call"). */
  targeted: boolean;
  receivedAt: number;
}

export interface UseIncomingCallsOptions {
  /** Stable callback registrar — gateway message bus. */
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  /** Local user's id — used to filter out self-invites. */
  localUserId: string | null;
  /** Auto-expire incoming calls older than this (ms). Default 60s. */
  ttlMs?: number;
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
}: UseIncomingCallsOptions): UseIncomingCallsReturn {
  const [current, setCurrent] = useState<IncomingCall | null>(null);

  useEffect(() => {
    const unregister = onMessage((msg: GatewayMessage) => {
      // The gateway broadcasts `{type:'call', action, data, timestamp}`.
      if ((msg as unknown as { type: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action: string; data?: Record<string, unknown> };
      const data = m.data ?? {};
      const callId = typeof data.callId === 'string' ? data.callId : null;
      const callerId = typeof data.callerId === 'string' ? data.callerId : null;
      if (!callId || !callerId) return;

      // Cancellation / end / accept-by-someone-else — clear matching banner.
      if (m.action === 'ended' || m.action === 'cancelled') {
        setCurrent((cur) => (cur && cur.callId === callId ? null : cur));
        return;
      }

      if (m.action !== 'invite') return;

      // Self-filter: don't ring my own tabs when I'm the caller.
      if (localUserId && callerId === localUserId) return;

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
      const incoming: IncomingCall = {
        callId,
        callerId,
        callerName: (typeof data.callerName === 'string' && data.callerName) || callerId,
        lobbyName: (typeof data.lobbyName === 'string' && data.lobbyName) || 'global-hangout',
        // Targeted when the invite names us specifically (1:1 or group).
        // Broadcast invites have an empty target set and reach every session.
        targeted: !!(localUserId && targets.has(localUserId)),
        receivedAt: Date.now(),
      };

      setCurrent((cur) => {
        // Don't replace an already-displayed banner for the same call (idempotent
        // re-broadcasts) or a more recent in-progress one.
        if (cur && cur.callId === incoming.callId) return cur;
        return incoming;
      });
    });
    return unregister;
  }, [onMessage, localUserId]);

  // TTL: if the banner sits unanswered too long, drop it.
  useEffect(() => {
    if (!current) return;
    const remaining = current.receivedAt + ttlMs - Date.now();
    if (remaining <= 0) {
      setCurrent(null);
      return;
    }
    const t = setTimeout(() => setCurrent(null), remaining);
    return () => clearTimeout(t);
  }, [current, ttlMs]);

  return {
    current,
    dismiss: () => setCurrent(null),
    accept: () => setCurrent(null),
  };
}
