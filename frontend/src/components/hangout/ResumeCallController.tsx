// frontend/src/components/hangout/ResumeCallController.tsx
//
// Self-contained controller for the resume-call dialog — moved out of
// AppLayout in Wave C3 (hangout domain extraction). Keeps the hook +
// dialog binding in one place. The controller doesn't render anything
// when there's no resumable call, so it's safe to mount unconditionally.

import { ResumeCallDialog } from '@connorhoehn/ui-components';
import { useActiveCallResume } from '../../hooks/useActiveCallResume';
import type { GatewayMessage } from '../../types/gateway';

export function ResumeCallController({
  idToken,
  userId,
  onMessage,
  openHangout,
  hangoutOpen,
}: {
  idToken: string | null;
  userId: string | null;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  openHangout: (
    lobbyName?: string,
    targetUserIds?: string[],
    targetDisplayNames?: string[],
    audioOnly?: boolean,
    isJoiner?: boolean,
  ) => void;
  hangoutOpen: boolean;
}) {
  const { activeCall, durationMs, dismiss } = useActiveCallResume({
    idToken,
    localUserId: userId,
    onMessage,
  });

  // Resolve a friendly caller label using the same UUID-suppression rule
  // HangoutOverlay applies elsewhere — never leak a raw cognitoSub into
  // the dialog body. Inlined here (vs lifting to ui-components) because
  // the UUID heuristic is gateway-FE specific; the dialog itself accepts
  // already-resolved names.
  const callerLabel = safeResumeName(activeCall?.callerName, activeCall?.callerId);

  // Build participant list — index-paired userIds + names from the API.
  // Filter out any names that look like raw UUIDs (defensive — the
  // gateway should already have done this; this is belt-and-suspenders).
  const participants = activeCall
    ? activeCall.participantUserIds.map((uid, i) => {
        const rawName = activeCall.participantNames?.[i] ?? uid;
        return {
          userId: uid,
          name: safeResumeName(rawName, uid),
        };
      })
    : [];

  // Suppress the dialog while the hangout overlay is already open (e.g.
  // the user accepted via toast before the fetch settled).
  const shouldShow = !!activeCall && !hangoutOpen;

  return (
    <ResumeCallDialog
      open={shouldShow}
      onClose={dismiss}
      onReconnect={() => {
        if (!activeCall) return;
        // Reuse the existing IncomingCallToast Join path — same shape
        // openHangout(lobbyName, [], [], false, isJoiner=true) so we
        // land in the SAME SFU channel as the surviving peer.
        openHangout(activeCall.lobbyName, [], [], false, true);
        dismiss();
      }}
      callerName={callerLabel}
      lobbyName={activeCall?.lobbyName ?? ''}
      elapsedMs={durationMs}
      participants={participants}
    />
  );
}

/**
 * Mirror of HangoutOverlay.safeDisplayName, scoped to resume-dialog
 * use. Suppresses raw UUIDs in favor of a "Someone" fallback so the
 * dialog body never reads "You were in a call with 7f3e2a1b-...".
 */
const _RESUME_UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
function safeResumeName(name: string | null | undefined, fallbackId: string | null | undefined): string {
  if (name && !_RESUME_UUID_RX.test(name)) return name;
  if (fallbackId && !_RESUME_UUID_RX.test(fallbackId)) return fallbackId;
  return 'Someone';
}
