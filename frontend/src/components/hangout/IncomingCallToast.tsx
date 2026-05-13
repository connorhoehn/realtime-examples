// frontend/src/components/hangout/IncomingCallToast.tsx
//
// App-shell-mounted listener that surfaces incoming hangout invitations as a
// Slack-Huddles-style banner in the top-right. Clicking Join opens the
// HangoutOverlay via the parent (parent passes onJoin), passing through the
// invite's `lobbyName` and `callerId` so the joiner lands in the same room
// the caller initiated (broadcast OR direct DM).

import { CallStartedBanner } from '@connorhoehn/ui-components/video';
import { useIncomingCalls } from '../../hooks/useIncomingCalls';
import type { GatewayMessage } from '../../types/gateway';

export interface IncomingCallToastProps {
  /** Gateway message-bus registrar. */
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  /** Local user's id — filters out self-invites + determines "targeted" framing. */
  localUserId: string | null;
  /** Called when the user clicks Join. Parent should open HangoutOverlay
   * with this lobbyName (so findOrCreate puts the joiner in the SAME SFU
   * channel as the caller, regardless of whether it's a broadcast hangout
   * or a direct DM). */
  onJoin: (lobbyName: string) => void;
}

export function IncomingCallToast({ onMessage, localUserId, onJoin }: IncomingCallToastProps) {
  const { current, dismiss, accept } = useIncomingCalls({ onMessage, localUserId });

  if (!current) return null;

  return (
    <div
      style={{
        position: 'fixed',
        top: 16,
        right: 16,
        zIndex: 10000,
        maxWidth: 360,
      }}
    >
      <CallStartedBanner
        callerName={current.callerName}
        // 'calling' for targeted 1:1 invites; 'started' for ambient
        // broadcast hangouts. Same banner component, different copy.
        mode={current.targeted ? 'calling' : 'started'}
        context={current.targeted ? undefined : 'hangout'}
        onJoin={() => { accept(); onJoin(current.lobbyName); }}
        onDismiss={dismiss}
      />
    </div>
  );
}
