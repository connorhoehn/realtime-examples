// frontend/src/components/hangout/usePublishControl.ts
//
// Who may publish in a call, from both ends.
//
// The host's side: platform-api lets only the call's host revoke or grant a
// participant's publishing (`hostOf`: the document-review host, else whoever
// started the session). The hook reads that from the session record and
// compares it with the caller's platform-api user id — the same id
// platform-api's check uses (join's `userId`). If the server disagrees (403),
// the control goes away. Each change is confirmed first, and its outcome is
// toasted.
//
// The participant's side: when LVS revokes our publishing, lvs-react has
// already stopped the camera and microphone and keeps us in the call as a
// viewer (`publishRevoked`). We tell the user, and the call's controls stay
// off. A grant never starts the camera on its own: it offers "Turn on camera
// and mic", which calls `startPublishing()` — lvs-client then refreshes the
// stage token (forceRefresh) before its first publish.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionMember } from '@connorhoehn/lvs-react';
import {
  fetchCallHost,
  grantPublish,
  revokePublish,
  VideoSessionApiError,
} from './lvs-port/gatewayApi';

type Toast = (message: string, opts?: { type?: 'info' | 'success' | 'warning' | 'error'; actionLabel?: string; onAction?: () => void; durationMs?: number }) => void;

export interface PublishControlParticipant {
  participantId: string;
  name: string;
  viewOnly: boolean;
}

export interface PendingPublishChange {
  participantId: string;
  name: string;
  action: 'revoke' | 'grant';
}

export type UsePublishControlOptions = UseHostPublishControlOptions & UseLocalPublishStateOptions;
export type UsePublishControlResult = HostPublishControl & LocalPublishState;

export function revokedNotice(reason: string | null): string {
  return reason
    ? `The host turned off your camera and microphone (${reason}). You can still watch and listen.`
    : 'The host turned off your camera and microphone. You can still watch and listen.';
}

export interface UseLocalPublishStateOptions {
  /** The local publish state from useLVSHangout. */
  publishRevoked: boolean;
  publishRevokedReason: string | null;
  startPublishing: (() => Promise<boolean>) | null;
  toast: Toast | null;
  /** Our publishing was revoked: the call's own mic/camera state goes off. */
  onRevoked?: () => void;
  /** We are publishing again after a grant. */
  onPublishingStarted?: () => void;
}

export interface LocalPublishState {
  /** Our own publishing is revoked. */
  revoked: boolean;
  revokedReason: string | null;
  /** Granted back and not publishing yet: offer to start. */
  grantReady: boolean;
  starting: boolean;
  start: () => void;
}

/**
 * The participant's side: tells the user when the host revokes or grants
 * their publishing (toasts; the grant's toast carries the start action) and
 * starts publishing only when asked.
 */
export function useLocalPublishState(opts: UseLocalPublishStateOptions): LocalPublishState {
  const { publishRevoked, publishRevokedReason, startPublishing, toast, onRevoked, onPublishingStarted } = opts;
  const latest = useRef({ toast, onRevoked, onPublishingStarted, startPublishing });
  useEffect(() => { latest.current = { toast, onRevoked, onPublishingStarted, startPublishing }; });

  // ── our own publishing ──────────────────────────────────────────────────
  const [grantReady, setGrantReady] = useState(false);
  const [starting, setStarting] = useState(false);
  const start = useCallback(() => {
    const startFn = latest.current.startPublishing;
    if (!startFn || starting) return;
    setStarting(true);
    startFn()
      .then((ok) => {
        if (ok) {
          setGrantReady(false);
          latest.current.onPublishingStarted?.();
        } else {
          latest.current.toast?.('Your camera and microphone are still turned off by the host', { type: 'warning' });
        }
      })
      .catch((err: unknown) => {
        const message = err instanceof Error && err.message ? err.message : 'Could not turn on your camera and microphone';
        latest.current.toast?.(message, { type: 'error' });
      })
      .finally(() => setStarting(false));
  }, [starting]);
  const startRef = useRef(start);
  useEffect(() => { startRef.current = start; }, [start]);

  // Starts false: joining while revoked (LVS admits a revoked participant as a
  // viewer) is told the same way as being revoked mid-call.
  const wasRevoked = useRef(false);
  useEffect(() => {
    if (publishRevoked === wasRevoked.current) return;
    wasRevoked.current = publishRevoked;
    if (publishRevoked) {
      setGrantReady(false);
      latest.current.onRevoked?.();
      latest.current.toast?.(revokedNotice(publishRevokedReason), { type: 'warning' });
    } else {
      setGrantReady(true);
      latest.current.toast?.('The host let you turn your camera and mic back on', {
        type: 'info',
        actionLabel: 'Turn on camera and mic',
        onAction: () => startRef.current(),
      });
    }
  }, [publishRevoked, publishRevokedReason]);

  return {
    revoked: publishRevoked,
    revokedReason: publishRevokedReason,
    grantReady: grantReady && !publishRevoked,
    starting,
    start,
  };
}

export interface UseHostPublishControlOptions {
  sessionId: string | null;
  lobbyName: string;
  /** The caller's platform-api user id (join's `userId`). */
  selfUserId: string;
  idToken: string | null;
  /** Remote members, one per participant. */
  remoteMembers: SessionMember[];
  nameOf: (member: SessionMember) => string;
  toast: Toast | null;
}

export interface HostPublishControl {
  isHost: boolean;
  participants: PublishControlParticipant[];
  requestChange: (participantId: string) => void;
  pending: PendingPublishChange | null;
  busy: boolean;
  confirm: () => void;
  cancel: () => void;
}

/** The host's side: whether we are the host, and the confirmed grant / revoke. */
export function useHostPublishControl(opts: UseHostPublishControlOptions): HostPublishControl {
  const { sessionId, lobbyName, selfUserId, idToken, remoteMembers, nameOf, toast } = opts;
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);
  const latest = useRef({ toast });
  useEffect(() => { latest.current = { toast }; });

  // ── host ────────────────────────────────────────────────────────────────
  const [host, setHost] = useState<{ sessionId: string; userId: string | null } | null>(null);
  const [hostRefused, setHostRefused] = useState(false);
  useEffect(() => {
    if (!sessionId || !lobbyName) return undefined;
    let live = true;
    fetchCallHost(sessionId, lobbyName, idTokenRef.current)
      .then((userId) => { if (live) setHost({ sessionId, userId }); })
      .catch(() => { if (live) setHost({ sessionId, userId: null }); });
    return () => { live = false; };
  }, [sessionId, lobbyName]);
  const isHost = !hostRefused
    && !!selfUserId
    && !!sessionId
    && host !== null
    && host.sessionId === sessionId
    && host.userId === selfUserId;

  // ── participants ────────────────────────────────────────────────────────
  // What the host last set, until the member's own flag (from LVS's stage
  // frame) says the same thing.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const participants = useMemo<PublishControlParticipant[]>(() => {
    const seen = new Set<string>();
    const out: PublishControlParticipant[] = [];
    for (const m of remoteMembers) {
      if (seen.has(m.participantId)) continue;
      seen.add(m.participantId);
      const override = overrides[m.participantId];
      out.push({
        participantId: m.participantId,
        name: nameOf(m),
        viewOnly: override ?? Boolean(m.publishRevoked),
      });
    }
    return out;
  }, [remoteMembers, overrides, nameOf]);
  useEffect(() => {
    const settled = remoteMembers.filter((m) => m.participantId in overrides && overrides[m.participantId] === Boolean(m.publishRevoked));
    if (settled.length === 0) return;
    setOverrides((prev) => {
      const next = { ...prev };
      for (const m of settled) delete next[m.participantId];
      return next;
    });
  }, [remoteMembers, overrides]);

  const [pending, setPending] = useState<PendingPublishChange | null>(null);
  const [busy, setBusy] = useState(false);
  const requestChange = useCallback((participantId: string) => {
    const p = participants.find((x) => x.participantId === participantId);
    if (!p) return;
    setPending({ participantId, name: p.name, action: p.viewOnly ? 'grant' : 'revoke' });
  }, [participants]);
  const cancel = useCallback(() => { if (!busy) setPending(null); }, [busy]);
  const confirm = useCallback(() => {
    if (!pending || !sessionId || busy) return;
    const change = pending;
    setBusy(true);
    const call = change.action === 'revoke' ? revokePublish : grantPublish;
    call(sessionId, change.participantId, { lobbyName }, idTokenRef.current)
      .then(() => {
        setOverrides((prev) => ({ ...prev, [change.participantId]: change.action === 'revoke' }));
        latest.current.toast?.(
          change.action === 'revoke'
            ? `${change.name} is now view-only`
            : `${change.name} can turn their camera and mic back on`,
          { type: 'success' },
        );
      })
      .catch((err: unknown) => {
        if (err instanceof VideoSessionApiError && err.code === 'not-host') setHostRefused(true);
        const message = err instanceof Error && err.message ? err.message : 'Could not change who may publish';
        latest.current.toast?.(message, { type: 'error' });
      })
      .finally(() => {
        setBusy(false);
        setPending(null);
      });
  }, [pending, sessionId, busy, lobbyName]);

  return { isHost, participants, requestChange, pending, busy, confirm, cancel };
}

export function usePublishControl(opts: UsePublishControlOptions): UsePublishControlResult {
  const host = useHostPublishControl(opts);
  const local = useLocalPublishState(opts);
  return { ...host, ...local };
}
