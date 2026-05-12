// frontend/src/components/hangout/IncomingCallToast.tsx
//
// App-shell-mounted listener that surfaces incoming hangout invitations as a
// Slack-Huddles-style banner in the top-right. Clicking Join opens the
// HangoutOverlay (parent passes onJoin), which automatically lands in the
// same global-hangout lobby via findOrCreate.

import { CallStartedBanner } from '@connorhoehn/ui-components/video';
import { useIncomingCalls } from '../../hooks/useIncomingCalls';
import type { GatewayMessage } from '../../types/gateway';

export interface IncomingCallToastProps {
  /** Gateway message-bus registrar. */
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  /** Local user's id — filters out self-invites. */
  localUserId: string | null;
  /** Called when the user clicks Join. Parent should open HangoutOverlay. */
  onJoin: () => void;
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
        context="hangout"
        onJoin={() => { accept(); onJoin(); }}
        onDismiss={dismiss}
      />
    </div>
  );
}
