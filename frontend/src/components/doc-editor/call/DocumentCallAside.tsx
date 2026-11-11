// frontend/src/components/doc-editor/call/DocumentCallAside.tsx
//
// The call side panel (mockup 06, SPEC §2.6): UI `DocumentCallPanel` bound to
// the controller — people (with follow / ring again), review documents
// (present, open, add), copy link, manage access — and `InviteToCallDialog`
// for `Invite...`. It lives in the app-wide controller's surface state, so it
// stays open across document navigation while the call lasts.
//
// A view-only person's row reads "View only"; the host's ⋯ on another
// in-call person's row adds "Make view only" / "Allow to publish", confirmed
// first (the controller's `publishChange`, RM revokePublish / grantPublish).

import { useMemo, useState } from 'react';
import { InviteToCallDialog } from '@connorhoehn/ui-components/shared';
import { PickerDialog, useToastOptional } from '@connorhoehn/ui-components/shared';
import { DocumentCallPanel } from '@connorhoehn/ui-components/video';
import { useNavigateOptional } from '../../../hooks/useNavigateOptional';
import { useDocumentCallOptional } from './documentCallContext';
import { callPeople, presentControl, presenterOf, reviewDocumentItems, type CallPersonModel } from './documentCallModel';
import { PublishChangeConfirm } from '../../hangout/CallPublishControls';
import { publishRowMenu } from '../../hangout/usePublishControl';

export interface DocumentCallAsideProps {
  /** Documents the reader can add to the review. */
  documents: readonly { id: string; title: string }[];
  onManageAccess: () => void;
  onClose: () => void;
}

export function DocumentCallAside({ documents, onManageAccess, onClose }: DocumentCallAsideProps) {
  const ctx = useDocumentCallOptional();
  const { toast } = useToastOptional() ?? {};
  const navigate = useNavigateOptional();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const call = ctx?.call;
  const meta = call?.call ?? null;
  const participants = call?.participants ?? [];
  const joinSeq = ctx?.joinSeq;
  const people = useMemo(() => callPeople(participants, joinSeq), [participants, joinSeq]);

  if (!ctx || !call || !meta) return null;

  const titleOf = (id: string) => ctx.page?.titleOf(id) ?? documents.find((d) => d.id === id)?.title;
  const presenter = presenterOf(meta, participants);
  const currentDocumentId = ctx.routeDocumentId ?? meta.documentId;
  const present = presentControl({ selfUserId: ctx.selfUserId, isHost: call.isHost, currentDocumentId, presenting: presenter });
  const items = reviewDocumentItems({ documentIds: meta.documentIds, hostDocumentId: meta.documentId, titleOf, presenting: presenter });

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(call.inviteLink); toast?.('Call link copied', { type: 'info' }); }
    catch { toast?.('Could not copy the link', { type: 'error' }); }
  };
  const inCallIds = new Set(participants.filter((p) => p.state === 'in-call' || p.state === 'reconnecting').map((p) => p.userId));
  const candidates = ctx.directory
    .filter((p) => p.userId !== ctx.selfUserId)
    .map((p) => ({ userId: p.userId, name: p.displayName, ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}), alreadyInCall: inCallIds.has(p.userId) }));
  const pickable = documents.filter((d) => !meta.documentIds.includes(d.id));
  const { publishChange } = ctx;
  const canChangePublish = call.isHost && !publishChange.refused && !!call.revokePublish && !!call.grantPublish;
  const publishMenu = (person: CallPersonModel) => (
    canChangePublish && !person.isLocal && (person.state === 'in-call' || person.state === 'reconnecting')
      ? publishRowMenu({ id: person.userId, name: person.name, viewOnly: person.access === 'view-only' }, publishChange.request, publishChange.busy)
      : null
  );

  return (
    <>
      <DocumentCallPanel
        title={meta.title}
        participantCount={call.inCallCount}
        elapsedMs={call.elapsedMs}
        people={{
          people,
          count: call.inCallCount,
          followingUserId: call.following?.userId ?? null,
          canModerate: call.isHost,
          onInvite: () => setInviteOpen(true),
          onFollow: call.follow,
          onMuteForMe: (id) => call.setMutedForMe(id, !participants.find((p) => p.userId === id)?.mutedForMe),
          onRingAgain: call.ringAgain,
          // Your own row's ⋯: your settings, and leaving.
          onOpenSelfSettings: () => ctx.dispatchSurface({ type: 'settings', tab: 'audio-video' }),
          onLeave: () => { void call.leave(); },
          ...(call.isHost ? {
            onMute: call.muteParticipant,
            onRemove: call.removeParticipant,
            onMakeHost: call.transferHost,
          } : {}),
          ...(canChangePublish ? { rowMenu: publishMenu } : {}),
        }}
        documents={{
          items,
          count: items.length,
          onOpen: (id) => navigate(`/documents/${encodeURIComponent(id)}`),
          // Removing a review document (host included) only changes the call's list.
          onRemove: (id) => {
            const ids = meta.documentIds.filter((d) => d !== id);
            void call.setDocuments(ids, Object.fromEntries(ids.map((d) => [d, titleOf(d) ?? ''])));
          },
          onAdd: () => setPickerOpen(true),
        }}
        presenting={presenter}
        currentDocumentId={currentDocumentId}
        canPresent={!present.disabledReason}
        {...(present.disabledReason ? { presentDisabledReason: present.disabledReason } : {})}
        onPresent={(id) => call.present(id)}
        onCopyLink={() => { void copyLink(); }}
        onManageAccess={onManageAccess}
        onPopOut={ctx.popOut}
        onClose={onClose}
        loading={call.phase === 'connecting' && participants.length === 0}
        data-testid="document-call-panel"
      />
      {canChangePublish && (
        <PublishChangeConfirm
          pending={publishChange.pending}
          busy={publishChange.busy}
          onConfirm={publishChange.confirm}
          onCancel={publishChange.cancel}
        />
      )}
      <InviteToCallDialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        onInvite={(ids) => { call.invite(ids); setInviteOpen(false); }}
        candidates={candidates}
        lobbyLabel={meta.title}
        shareLink={call.inviteLink}
      />
      <PickerDialog
        open={pickerOpen}
        title="Add a document to the review"
        options={pickable.map((d) => ({ id: d.id, label: d.title || 'Untitled document' }))}
        confirmLabel="Add"
        searchPlaceholder="Find a document"
        emptyText="No other documents"
        onPick={(id) => {
          setPickerOpen(false);
          const ids = [...meta.documentIds, id];
          void call.setDocuments(ids, Object.fromEntries(ids.map((d) => [d, titleOf(d) ?? ''])));
        }}
        onCancel={() => setPickerOpen(false)}
        data-testid="call-document-picker"
      />
    </>
  );
}

export default DocumentCallAside;
