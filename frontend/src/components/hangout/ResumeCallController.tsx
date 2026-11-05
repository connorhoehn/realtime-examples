// frontend/src/components/hangout/ResumeCallController.tsx
//
// Self-contained controller for the resume-call dialog — moved out of
// AppLayout in Wave C3 (hangout domain extraction). Keeps the hook +
// dialog binding in one place. The controller doesn't render anything
// when there's no resumable call, so it's safe to mount unconditionally.
//
// UX audit 2026-08-24 identity hardening:
//   - SELF-FILTER: the participant list and the "You were in a call
//     with X" caller label must never name the local user (the audit
//     caught "You were in a call with Hank Anderson" shown to Hank —
//     he was the caller, and callerName was blindly used).
//   - NAME RESOLUTION: raw dev ids (`dev-carol`) rendered as chips.
//     Presence metadata carries displayName; the parent passes a
//     resolver and we prefer it over whatever the resume API scraped.
//     Anything that still looks like a raw id/UUID collapses to
//     "Someone" — raw identifiers never render.

import { ResumeCallDialog } from '@connorhoehn/ui-components/shared';
import { isDocumentCallLobby } from '../doc-editor/call/documentCallModel';
import { useActiveCallResume } from '../../hooks/useActiveCallResume';
import { safeDisplayLabel } from '../../utils/identityDisplay';
import type { GatewayMessage } from '../../types/gateway';

export function ResumeCallController({
  idToken,
  userId,
  onMessage,
  sendMessage,
  openHangout,
  hangoutOpen,
  currentLobbyName = null,
  resolveDisplayName,
}: {
  idToken: string | null;
  userId: string | null;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  sendMessage: (msg: Record<string, unknown>) => void;
  openHangout: (
    lobbyName?: string,
    targetUserIds?: string[],
    targetDisplayNames?: string[],
    audioOnly?: boolean,
    isJoiner?: boolean,
    mode?: 'dm' | 'room',
    participantId?: string | null,
    recordingEnabled?: boolean,
    joinCallId?: string,
  ) => void;
  hangoutOpen: boolean;
  /** The lobby this browser's own call is on, if any. A resumable call on
   *  it is the call you are in — never offered back to you (A15). */
  currentLobbyName?: string | null;
  /** Presence-backed userId → displayName lookup. Null/undefined result
   *  falls through to the resume API's own name fields. */
  resolveDisplayName?: (userId: string) => string | null;
}) {
  const { activeCall, durationMs, dismiss, suppress } = useActiveCallResume({
    idToken,
    localUserId: userId,
    onMessage,
    sendMessage,
    currentLobbyName,
  });

  const resolve = (uid: string): string | null => {
    if (!resolveDisplayName) return null;
    try { return resolveDisplayName(uid) ?? null; } catch { return null; }
  };

  // Build participant list — index-paired userIds + names from the API,
  // minus SELF (the server should filter, but the audit proved it can
  // leak the caller's own row), names resolved via presence first.
  const participants = activeCall
    ? activeCall.participantUserIds
        .map((uid, i) => ({ uid, rawName: activeCall.participantNames?.[i] ?? uid }))
        .filter(({ uid }) => !userId || uid !== userId)
        .map(({ uid, rawName }) => ({
          userId: uid,
          name: resolve(uid) ?? safeDisplayLabel(rawName, uid),
        }))
    : [];

  // Caller label for the dialog body. When the LOCAL user was the
  // caller, "You were in a call with <you>" is nonsense — describe the
  // OTHER side instead (first other participants' names).
  let callerLabel: string;
  if (activeCall && userId && activeCall.callerId === userId) {
    callerLabel = composeNames(participants.map((p) => p.name));
  } else {
    callerLabel = activeCall
      ? (resolve(activeCall.callerId)
          ?? safeDisplayLabel(activeCall.callerName, activeCall.callerId))
      : 'Someone';
  }

  // Suppress the dialog while the hangout overlay is already open (e.g.
  // the user accepted via toast before the fetch settled).
  // A document call resumes in its own dock (DocumentCallController); the
  // overlay's reconnect dialog would open a second surface on the same lobby.
  const shouldShow = !!activeCall && !hangoutOpen && !isDocumentCallLobby(activeCall.lobbyName);

  return (
    <ResumeCallDialog
      open={shouldShow}
      onClose={dismiss}
      onReconnect={() => {
        if (!activeCall) return;
        // Reuse the existing IncomingCallToast Join path — same shape
        // openHangout(lobbyName, [], [], false, isJoiner=true) so we
        // land in the SAME SFU channel as the surviving peer.
        // Rejoin THE call, not a new one (A16). The gateway holds the call
        // in its rejoin grace since this tab's socket dropped, and only an
        // `invite` or `accepted` for its callId registers the new socket
        // and cancels the grace; the session also speaks for that callId.
        // Before, the resumed session minted a fresh callId and sent
        // neither, so 30 s later the grace expired, the gateway ended the
        // call and patched the card to "Call ended" while both people were
        // still talking.
        const others = Array.from(new Set([activeCall.callerId, ...activeCall.participantUserIds]))
          .filter((uid) => !!uid && uid !== userId);
        try {
          sendMessage({
            service: 'call',
            action: 'accepted',
            callId: activeCall.callId,
            callerId: userId,
            targetUserIds: others,
            lobbyName: activeCall.lobbyName,
          });
        } catch { /* fire-and-forget: the grace then ends the call as before */ }
        openHangout(activeCall.lobbyName, [], [], false, true, undefined, undefined, undefined, activeCall.callId);
        // Session-only hide. NOT the durable dismiss(): rejoining must
        // leave the server-side resume index intact so a refresh
        // mid-call can offer resume again.
        suppress();
      }}
      callerName={callerLabel}
      lobbyName={activeCall?.lobbyName ?? ''}
      elapsedMs={durationMs}
      participants={participants}
    />
  );
}

/** "Alice", "Alice & Bob", "Alice, Bob & 2 others" — for the caller
 *  label when the local user originated the call. */
function composeNames(names: string[]): string {
  const clean = names.filter(Boolean);
  if (clean.length === 0) return 'others';
  if (clean.length === 1) return clean[0]!;
  if (clean.length === 2) return `${clean[0]} & ${clean[1]}`;
  return `${clean[0]}, ${clean[1]} & ${clean.length - 2} other${clean.length - 2 > 1 ? 's' : ''}`;
}

