// frontend/src/hooks/useCallLogReporter.ts
//
// Fills the call log from what this client already sees.
//
// Every call frame — `invite`, `accepted`, `declined`, `cancelled`, `ended` —
// is a gateway broadcast that reaches the caller's tabs and the rung, so one
// listener here reports each of them; the server's reducer is idempotent, so
// several tabs and both parties reporting the same frame costs nothing. The
// one thing no frame carries is a MISSED call: a ring that nobody answered
// simply stops. So this hook starts the same sixty-second clock the ringing
// banner uses and reports `missed` when it runs out with no answer, decline,
// cancel or end in between.
//
// That clock runs on BOTH ends of an invite this tab sees:
//   • an invite aimed at me — I did not pick up;
//   • an invite I sent myself — nobody picked up. Without this an outgoing
//     call sat at `ringing` for as long as the row existed (measured: an
//     eighteen-hour-old shared-hangout row still claiming to ring). `missed`
//     is the callee's word, but it is also the only outcome that means "this
//     ring produced no call", and the page already renders it as "No answer"
//     on the outgoing side; the badge and the Missed lane are both gated on
//     `direction === 'incoming'`, so reporting it here never badges the
//     caller for their own unanswered call.
//
// The clock only covers rings this tab witnessed. A targeted invite is routed
// to its targets, so the CALLER's tab never sees its own — HangoutDomain's
// no-answer handler reports that one, and a caller who closed the tab before
// either fired is caught by the server's read-time stale-ring resolution.

import { useEffect, useRef } from 'react';
import type { GatewayMessage } from '../types/gateway';
import { reportCallEvent, type CallEventReport } from './useCallLog';

export interface UseCallLogReporterOptions {
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  idToken: string | null;
  userId: string | null;
  /** Mirrors `useIncomingCalls`' TTL. */
  ringTtlMs?: number;
}

const ACTIONS = new Set(['invite', 'accepted', 'declined', 'cancelled', 'ended']);

export function useCallLogReporter({ onMessage, idToken, userId, ringTtlMs = 60_000 }: UseCallLogReporterOptions): void {
  const tokenRef = useRef(idToken);
  const meRef = useRef(userId);
  useEffect(() => { tokenRef.current = idToken; meRef.current = userId; }, [idToken, userId]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Frames already reported by this tab, so a re-broadcast is not a second POST. */
  const seen = useRef(new Set<string>());

  useEffect(() => {
    const unregister = onMessage((msg: GatewayMessage) => {
      const m = msg as unknown as { type?: string; action?: string; timestamp?: string | number; data?: Record<string, unknown> };
      if (m.type !== 'call' || !m.action || !ACTIONS.has(m.action)) return;
      const d = m.data ?? {};
      const callId = typeof d.callId === 'string' ? d.callId : null;
      const callerId = typeof d.callerId === 'string' ? d.callerId : null;
      const lobbyName = typeof d.lobbyName === 'string' ? d.lobbyName : null;
      if (!callId || !callerId || !lobbyName) return;
      // A knock is somebody asking into a call, not a call.
      if (d.knock === true || d.admit === true) return;
      const token = tokenRef.current;
      if (!token) return;

      const at = typeof m.timestamp === 'number' ? new Date(m.timestamp).toISOString() : typeof m.timestamp === 'string' ? m.timestamp : new Date().toISOString();
      // Keyed on the frame's own timestamp, not just callId+action: the DM
      // call button reuses a callId across attempts, so "invite for this call"
      // is not unique — a second ring on the same id must be reported or the
      // server never learns a new attempt started. A gateway re-broadcast of
      // the SAME frame carries the same stamp and is still skipped.
      const key = `${callId}:${m.action}:${callerId}:${at}`;
      if (!seen.current.has(key)) {
        seen.current.add(key);
        const event: CallEventReport = {
          callId,
          action: m.action as CallEventReport['action'],
          callerId,
          ...(typeof d.callerName === 'string' ? { callerName: d.callerName } : {}),
          targetUserIds: Array.isArray(d.targetUserIds) ? d.targetUserIds.filter((t): t is string => typeof t === 'string') : [],
          lobbyName,
          ...(typeof d.audioOnly === 'boolean' ? { audioOnly: d.audioOnly } : {}),
          at,
        };
        void reportCallEvent(token, event);
      }

      // The missed clock: an invite aimed at me (I did not pick up), or one I
      // sent (nobody picked up). Either way the ring produced no call.
      const me = meRef.current;
      const targets = Array.isArray(d.targetUserIds) ? (d.targetUserIds as unknown[]) : [];
      const rungMe = me !== null && callerId !== me && targets.includes(me);
      const sentByMe = me !== null && callerId === me;
      if (m.action === 'invite' && me && (rungMe || sentByMe)) {
        // Whose rows the timeout should name. As the callee, mine. As the
        // caller, everyone I rang — they missed it too, which is the same
        // report their own clock would file, and an empty list (the shared
        // hangout's ambient invite) correctly touches only my own row.
        const missedTargets = rungMe
          ? [me]
          : targets.filter((t): t is string => typeof t === 'string');
        const existing = timers.current.get(callId);
        if (existing) clearTimeout(existing);
        timers.current.set(callId, setTimeout(() => {
          timers.current.delete(callId);
          const t = tokenRef.current;
          if (!t) return;
          void reportCallEvent(t, { callId, action: 'missed', callerId, targetUserIds: missedTargets, lobbyName, at: new Date().toISOString() });
        }, ringTtlMs));
      } else if (m.action !== 'invite') {
        // Answered, declined, cancelled or ended: it was not missed.
        const t = timers.current.get(callId);
        if (t) { clearTimeout(t); timers.current.delete(callId); }
      }
    });
    return () => {
      unregister();
      timers.current.forEach((t) => clearTimeout(t));
      timers.current.clear();
    };
  }, [onMessage, ringTtlMs]);
}

export default useCallLogReporter;
