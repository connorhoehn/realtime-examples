// frontend/src/components/hangout/CallPublishControls.tsx
//
// The call's publish-permission surfaces, drawn with library composites only:
//
//   PublishPermissionMenu  the host's "Who can publish" menu (DropdownMenu):
//                          one row per participant, its state ("Can publish" /
//                          "View only") as the row's second line.
//   PublishChangeConfirm   the confirm step before a change (ConfirmDialog).
//   LocalPublishNotice     what a participant whose publishing was revoked, or
//                          granted back, sees over the stage (CallNoticePill),
//                          with the start button after a grant.
//
// The state behind them is usePublishControl.

import { Button, ConfirmDialog, DropdownMenu } from '@connorhoehn/ui-components/shared';
import { CallNoticePill } from '@connorhoehn/ui-components/video';
import type { StageTokenRefusal } from '../../lib/stageTokenProvider';
import { revokedNotice, type PendingPublishChange, type PublishControlParticipant } from './usePublishControl';

export function PublishPermissionMenu({
  participants,
  onSelect,
  disabled = false,
}: {
  participants: PublishControlParticipant[];
  onSelect: (participantId: string) => void;
  disabled?: boolean;
}) {
  return (
    <DropdownMenu
      trigger="Who can publish"
      triggerLabel="Change who can publish in this call"
      triggerVariant="secondary"
      triggerTestId="call-publish-menu-trigger"
      disabled={disabled || participants.length === 0}
      align="start"
      data-testid="call-publish-menu"
      sections={[{
        label: 'Camera and microphone',
        caption: 'View-only people stay in the call and can still watch and listen.',
        scroll: participants.length > 6,
        items: participants.map((p) => ({
          label: p.name,
          description: p.viewOnly ? 'View only' : 'Can publish',
          trailing: p.viewOnly ? 'Allow' : 'Make view-only',
          danger: !p.viewOnly,
          onSelect: () => onSelect(p.participantId),
          'data-testid': `call-publish-row-${p.participantId}`,
        })),
      }]}
    />
  );
}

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
      title={revoke ? `Make ${pending?.name ?? ''} view-only?` : `Let ${pending?.name ?? ''} publish again?`}
      body={revoke
        ? 'Their camera, microphone and screen share stop now. They stay in the call and can still watch and listen.'
        : 'They can turn their camera and microphone back on. Nothing starts until they choose to.'}
      confirmLabel={revoke ? 'Make view-only' : 'Allow'}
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
        message={revokedNotice(revokedReason)}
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
