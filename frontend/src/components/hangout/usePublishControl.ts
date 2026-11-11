// frontend/src/components/hangout/usePublishControl.ts
//
// Who may publish in a call, from both ends.
//
// The host's side: only the call's host may revoke or grant a participant's
// publishing, from the ⋯ on that person's row (`publishRowMenu`). Each change is confirmed first and its outcome is toasted; a
// refusal that says we are not the host (403) takes the control away for the
// rest of the call. `usePublishChange` is that confirm-and-apply step, shared
// by the hangout (platform-api through `gatewayApi`, the host read from the
// session record) and the document call (realtime-modules' `useDocumentCall`
// `revokePublish` / `grantPublish`).
//
// The participant's side: when LVS revokes our publishing, the session hook
// has already stopped the camera and microphone and keeps us in the call as a
// viewer (`publishRevoked`). We tell the user, and the call's controls stay
// off with the reason. A grant never starts the camera on its own: it offers
// "Turn on camera and mic", which calls `startPublishing()` — the session then
// refreshes the stage token (forceRefresh) before its first publish.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionMember } from '@connorhoehn/lvs-react';
import type { DropdownMenuSection } from '@connorhoehn/ui-components/shared';
import {
  fetchCallHost,
  grantPublish,
  revokePublish,
  VideoSessionApiError,
} from './lvs-port/gatewayApi';

type Toast = (message: string, opts?: { type?: 'info' | 'success' | 'warning' | 'error'; actionLabel?: string; onAction?: () => void; durationMs?: number }) => void;

/** Someone the host may change: the id the change is keyed by (participant id in a hangout, user id in a document call). */
export interface PublishTarget {
  id: string;
  name: string;
  viewOnly: boolean;
}

export interface PendingPublishChange extends PublishTarget {
  action: 'revoke' | 'grant';
}

/** Why our own mic, camera and share are off, or undefined while we may publish. Same words as realtime-modules' call docks. */
export function publishDisabledReason(state: { publishRevoked?: boolean | undefined; canPublish?: boolean | undefined }): string | undefined {
  if (state.publishRevoked) return 'The host made you view-only';
  if (state.canPublish === false) return 'You joined as a viewer';
  return undefined;
}

/**
 * The notice over the stage while we are view-only, the host's reason as
 * written. CallNoticePill wraps to two lines and puts anything longer in a
 * tooltip that hover and Tab both reach, so the reason is never cut short here.
 */
export function revokedPillMessage(reason: string | null): string {
  return reason
    ? `The host made you view-only: ${reason}. You can still watch and listen.`
    : 'The host made you view-only. You can still watch and listen.';
}

export function revokedNotice(reason: string | null): string {
  return reason
    ? `The host turned off your camera and microphone (${reason}). You can still watch and listen.`
    : 'The host turned off your camera and microphone. You can still watch and listen.';
}

// ── the participant's side ───────────────────────────────────────────────────

export interface UseLocalPublishStateOptions {
  /** The local publish state from the call's session hook. */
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

// ── the host's side ──────────────────────────────────────────────────────────

/** A roster or people-list row's host action (`rowMenu` sections), or null for a row the host cannot change (themselves, someone not in the call). */
export function publishRowMenu(
  target: PublishTarget | null | undefined,
  onSelect: (target: PublishTarget) => void,
  busy = false,
): DropdownMenuSection[] | null {
  if (!target) return null;
  return [{
    items: [{
      label: target.viewOnly ? 'Allow to publish' : 'Make view only',
      description: target.viewOnly
        ? 'They can turn their camera and mic back on'
        : 'They stay in the call to watch and listen',
      danger: !target.viewOnly,
      ...(busy ? { disabled: true, disabledReason: 'Changing who can publish…' } : {}),
      onSelect: () => onSelect(target),
      'data-testid': `call-publish-row-${target.id}`,
    }],
  }];
}

export interface UsePublishChangeOptions {
  /** Make the change on the server. Rejects when it is refused. */
  apply: (change: PendingPublishChange) => Promise<void>;
  /** The refusal means we are not the host: the control goes away. */
  isNotHost: (err: unknown) => boolean;
  toast: Toast | null;
}

export interface PublishChangeControl {
  /** The server said we are not the host; hide the control from now on. */
  refused: boolean;
  /** Ask to change this person (opens the confirm step). */
  request: (target: PublishTarget) => void;
  pending: PendingPublishChange | null;
  busy: boolean;
  confirm: () => void;
  cancel: () => void;
}

/** The host's confirmed revoke / grant: request, confirm, apply, toast. */
export function usePublishChange({ apply, isNotHost, toast }: UsePublishChangeOptions): PublishChangeControl {
  const latest = useRef({ apply, isNotHost, toast });
  useEffect(() => { latest.current = { apply, isNotHost, toast }; });
  const [pending, setPending] = useState<PendingPublishChange | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const request = useCallback((target: PublishTarget) => {
    setPending({ ...target, action: target.viewOnly ? 'grant' : 'revoke' });
  }, []);
  const cancel = useCallback(() => { if (!busy) setPending(null); }, [busy]);
  const confirm = useCallback(() => {
    if (!pending || busy) return;
    const change = pending;
    setBusy(true);
    latest.current.apply(change)
      .then(() => {
        latest.current.toast?.(
          change.action === 'revoke'
            ? `${change.name} is now view-only`
            : `${change.name} can turn their camera and mic back on`,
          { type: 'success' },
        );
      })
      .catch((err: unknown) => {
        if (latest.current.isNotHost(err)) setRefused(true);
        const message = err instanceof Error && err.message ? err.message : 'Could not change who may publish';
        latest.current.toast?.(message, { type: 'error' });
      })
      .finally(() => {
        setBusy(false);
        setPending(null);
      });
  }, [pending, busy]);
  return { refused, request, pending, busy, confirm, cancel };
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

export interface HostPublishControl extends Omit<PublishChangeControl, 'refused'> {
  isHost: boolean;
  /** Every remote participant, keyed by participant id, with what the host last set. */
  participants: PublishTarget[];
}

/**
 * The hangout host's side: whether we are the host (platform-api's `hostOf`:
 * the document-review host, else whoever started the session, compared with
 * join's `userId`), each remote participant's standing, and the confirmed
 * grant / revoke through platform-api.
 */
export function useHostPublishControl(opts: UseHostPublishControlOptions): HostPublishControl {
  const { sessionId, lobbyName, selfUserId, idToken, remoteMembers, nameOf, toast } = opts;
  const idTokenRef = useRef(idToken);
  useEffect(() => { idTokenRef.current = idToken; }, [idToken]);

  const [host, setHost] = useState<{ sessionId: string; userId: string | null } | null>(null);
  useEffect(() => {
    if (!sessionId || !lobbyName) return undefined;
    let live = true;
    fetchCallHost(sessionId, lobbyName, idTokenRef.current)
      .then((userId) => { if (live) setHost({ sessionId, userId }); })
      .catch(() => { if (live) setHost({ sessionId, userId: null }); });
    return () => { live = false; };
  }, [sessionId, lobbyName]);

  // What the host last set, until the member's own flag (from LVS's stage
  // frame) says the same thing.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const participants = useMemo<PublishTarget[]>(() => {
    const seen = new Set<string>();
    const out: PublishTarget[] = [];
    for (const m of remoteMembers) {
      if (seen.has(m.participantId)) continue;
      seen.add(m.participantId);
      const override = overrides[m.participantId];
      out.push({
        id: m.participantId,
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

  const apply = useCallback(async (change: PendingPublishChange) => {
    if (!sessionId) throw new Error('The call has not started yet');
    const call = change.action === 'revoke' ? revokePublish : grantPublish;
    await call(sessionId, change.id, { lobbyName }, idTokenRef.current);
    setOverrides((prev) => ({ ...prev, [change.id]: change.action === 'revoke' }));
  }, [sessionId, lobbyName]);
  const { refused, ...change } = usePublishChange({
    apply,
    isNotHost: (err) => err instanceof VideoSessionApiError && err.code === 'not-host',
    toast,
  });

  const isHost = !refused
    && !!selfUserId
    && !!sessionId
    && host !== null
    && host.sessionId === sessionId
    && host.userId === selfUserId;

  return { isHost, participants, ...change };
}

export type UsePublishControlOptions = UseHostPublishControlOptions & UseLocalPublishStateOptions;
export type UsePublishControlResult = HostPublishControl & LocalPublishState;

export function usePublishControl(opts: UsePublishControlOptions): UsePublishControlResult {
  const host = useHostPublishControl(opts);
  const local = useLocalPublishState(opts);
  return { ...host, ...local };
}
