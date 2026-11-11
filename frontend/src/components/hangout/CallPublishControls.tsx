// frontend/src/components/hangout/CallPublishControls.tsx
//
// The call's publish-permission surfaces, drawn with library composites only:
//
//   PublishChangeConfirm   the confirm step before a change (ConfirmDialog).
//   LocalPublishNotice     what a participant whose publishing was revoked, or
//                          granted back, sees over the stage (CallNoticePill),
//                          with the start button after a grant.
//
// The state behind them, and the host's per-row menu (`publishRowMenu`), are
// in usePublishControl.

import { Button, ConfirmDialog } from '@connorhoehn/ui-components/shared';
import { CallNoticePill } from '@connorhoehn/ui-components/video';
import type { StageTokenRefusal } from '../../lib/stageTokenProvider';
import { revokedPillMessage, type PendingPublishChange } from './usePublishControl';

export function PublishChangeConfirm({
  pending,
  busy,
  onConfirm,
  onCancel,
}: {
  pending: PendingPublishChange | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const revoke = pending?.action === 'revoke';
  return (
    <ConfirmDialog
      open={pending !== null}
      title={revoke ? `Make ${pending?.name ?? ''} view only?` : `Let ${pending?.name ?? ''} publish again?`}
      body={revoke
        ? 'Their camera, microphone and screen share stop now. They stay in the call and can still watch and listen.'
        : 'They can turn their camera and microphone back on. Nothing starts until they choose to.'}
      confirmLabel={revoke ? 'Make view only' : 'Allow to publish'}
      tone={revoke ? 'caution' : 'info'}
      confirmDisabled={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

export function LocalPublishNotice({
  revoked,
  revokedReason,
  grantReady,
  starting,
  onStart,
  refusal,
}: {
  revoked: boolean;
  revokedReason: string | null;
  grantReady: boolean;
  starting: boolean;
  onStart: () => void;
  refusal: StageTokenRefusal | null;
}) {
  if (revoked) {
    return (
      <CallNoticePill
        show
        tone="warning"
        message={revokedPillMessage(revokedReason)}
        data-testid="call-publish-revoked-notice"
      />
    );
  }
  if (grantReady) {
    return (
      <CallNoticePill
        show
        tone="info"
        message={refusal ? refusal.message : 'The host let you turn your camera and mic back on'}
        data-testid="call-publish-granted-notice"
        actions={(
          <Button variant="primary" size="sm" onClick={onStart} disabled={starting} data-testid="call-publish-start">
            {starting ? 'Starting…' : 'Turn on camera and mic'}
          </Button>
        )}
      />
    );
  }
  if (refusal) {
    return (
      <CallNoticePill
        show
        tone="warning"
        message={refusal.message}
        data-testid="call-token-refused-notice"
      />
    );
  }
  return null;
}
