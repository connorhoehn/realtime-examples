// frontend/src/components/hangout/ActiveCallDiscoveryController.tsx
//
// F3 — active-call discovery for NON-participants. On WS connect the
// controller asks the gateway's CallService "is there a call running in
// the shared lobby?" via the `status` query verb (realtime-modules
// 2026-08-21) and surfaces ui-components' <ActiveCallBanner> when the
// answer is yes. This is the journey the invite/resume paths can't
// cover: the user opened the app AFTER a group call started and was
// never rung.
//
// Complementary, non-overlapping with the other two call surfaces:
//   - IncomingCallToast   → I was just invited (live ring)
//   - ResumeCallController → I was IN this call and refreshed
//   - this controller     → a call exists that I'm simply not part of
//
// Self-filter: when the status reply lists me as a participant, the
// resume dialog owns the journey — render nothing.

import { useCallback, useEffect, useRef, useState } from 'react';

import { ActiveCallBanner } from '@connorhoehn/ui-components/shared';
import { useIncomingCalls } from '../../hooks/useIncomingCalls';
import { isRawId } from '../../utils/identityDisplay';
import type { GatewayMessage } from '../../types/gateway';

/** The one broadcast lobby the app's header call button uses. DM and
 *  room lobbies are invite/link-driven — discovery only makes sense for
 *  the shared space. */
const DISCOVERY_LOBBY = 'global-hangout';

/** Re-query debounce after in-lobby call activity (user-status frames). */
const REQUERY_DEBOUNCE_MS = 1500;

interface ActiveCallInfo {
  callId: string;
  lobbyName: string;
  callerId: string;
  callerName: string | null;
  startedAt: string | null;
  participantCount: number;
  participantUserIds: string[];
}

export function ActiveCallDiscoveryController({
  connectionState,
  sendMessage,
  onMessage,
  localUserId,
  openHangout,
  hangoutOpen,
  resolveDisplayName,
}: {
  connectionState: string;
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  localUserId: string | null;
  openHangout: (
    lobbyName?: string,
    targetUserIds?: string[],
    targetDisplayNames?: string[],
    audioOnly?: boolean,
    isJoiner?: boolean,
  ) => void;
  hangoutOpen: boolean;
  /** Presence-backed userId → displayName lookup (UX audit 2026-08-24:
   *  the banner face pile derived initials from raw dev ids — "De De").
   *  Null result falls through to the raw-id suppression below. */
  resolveDisplayName?: (userId: string) => string | null;
}) {
  // Raw machine ids (UUIDs, dev-*, long hex) must never render — the
  // face pile builds initials from these names.
  const safeName = (id: string): string => {
    if (resolveDisplayName) {
      try {
        const resolved = resolveDisplayName(id);
        if (resolved) return resolved;
      } catch { /* fall through */ }
    }
    return isRawId(id) ? 'Someone' : id;
  };
  const [activeCall, setActiveCall] = useState<ActiveCallInfo | null>(null);
  // While an incoming-call toast is ringing, the banner is redundant —
  // and its "Join call" button sits in the same accessibility tree as
  // the toast's "Join", which confuses users (and screen readers) with
  // two join affordances for the same call. Ring wins; banner defers.
  const { current: ringingInvite } = useIncomingCalls({ onMessage, localUserId });
  // Dismissals are per-callId for the tab's lifetime — a NEW call in the
  // same lobby should re-surface the banner.
  const dismissedRef = useRef<Set<string>>(new Set());
  const requeryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const query = useCallback(() => {
    try {
      sendMessage({ service: 'call', action: 'status', lobbyName: DISCOVERY_LOBBY });
    } catch { /* WS not ready — the connect effect will retry */ }
  }, [sendMessage]);

  // Ask on every (re)connect. Reconnects matter: the call may have
  // started while we were offline.
  useEffect(() => {
    if (connectionState !== 'connected') return;
    query();
  }, [connectionState, query]);

  useEffect(() => {
    const unregister = onMessage((msg) => {
      const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
      if (m.type !== 'call') return;

      if (m.action === 'active-call') {
        const d = m.data ?? {};
        if (d.lobbyName !== DISCOVERY_LOBBY) return;
        const callId = typeof d.callId === 'string' ? d.callId : null;
        if (d.active !== true || !callId) {
          setActiveCall(null);
          return;
        }
        const participantUserIds = Array.isArray(d.participantUserIds)
          ? (d.participantUserIds as unknown[]).filter((u): u is string => typeof u === 'string')
          : [];
        setActiveCall({
          callId,
          lobbyName: typeof d.lobbyName === 'string' ? d.lobbyName : DISCOVERY_LOBBY,
          callerId: typeof d.callerId === 'string' ? d.callerId : '',
          callerName: typeof d.callerName === 'string' ? d.callerName : null,
          startedAt: typeof d.startedAt === 'string' ? d.startedAt : null,
          participantCount: typeof d.participantCount === 'number' ? d.participantCount : participantUserIds.length,
          participantUserIds,
        });
        return;
      }

      // Live refresh: someone joined/left the discovery lobby (or a call
      // ended). Debounced re-query keeps the banner truthful mid-session
      // without tracking call state client-side.
      if (m.action === 'user-status' || m.action === 'ended') {
        const d = m.data ?? (m as Record<string, unknown>);
        const lobby = typeof (d as Record<string, unknown>).lobbyName === 'string'
          ? (d as Record<string, unknown>).lobbyName
          : null;
        if (lobby !== null && lobby !== DISCOVERY_LOBBY) return;
        if (requeryTimerRef.current) clearTimeout(requeryTimerRef.current);
        requeryTimerRef.current = setTimeout(query, REQUERY_DEBOUNCE_MS);
      }
    });
    return () => {
      unregister();
      if (requeryTimerRef.current) clearTimeout(requeryTimerRef.current);
    };
  }, [onMessage, query]);

  if (!activeCall || hangoutOpen) return null;
  if (ringingInvite) return null;
  if (dismissedRef.current.has(activeCall.callId)) return null;
  // I'm already in (or listed in) this call — the resume dialog owns it.
  if (localUserId && activeCall.participantUserIds.includes(localUserId)) return null;

  const elapsedMs = activeCall.startedAt
    ? Math.max(0, Date.now() - new Date(activeCall.startedAt).getTime())
    : 0;

  return (
    <div className="fixed bottom-4 left-1/2 z-[10000] w-full max-w-lg -translate-x-1/2 px-4">
      <ActiveCallBanner
        open
        lobbyLabel={activeCall.lobbyName}
        elapsedMs={elapsedMs}
        participants={activeCall.participantUserIds.map((uid) => ({
          userId: uid,
          name: safeName(uid),
        }))}
        participantCount={activeCall.participantCount}
        onJoin={() => {
          openHangout(activeCall.lobbyName, [], [], false, true /* isJoiner */);
          setActiveCall(null);
        }}
        onDismiss={() => {
          dismissedRef.current.add(activeCall.callId);
          setActiveCall(null);
        }}
      />
    </div>
  );
}
