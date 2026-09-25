// frontend/src/components/call/IncomingDocumentCallPopover.tsx
//
// The ring for a document review (mockups 05 / 05b, SPEC §2.5): UI
// `IncomingCallPopover` anchored under the toolbar's Call button, over RM
// `useIncomingDocumentCalls` (via the document-call controller). DM and room
// invites keep `IncomingCallToast`'s banner; this one takes only
// `kind:'document-review'`.
//
// Join → `accept(media)` (the controller's onAccept opens the host document
// and joins with the chosen mic/camera). Not now / × → `declined {reason:
// 'not-now'}`. Busy (already in a call) → the compact form with Switch.

import { useEffect, useMemo, useState } from 'react';
import { IncomingCallPopover } from '@connorhoehn/ui-components/video';
import { useNavigateOptional } from '../../hooks/useNavigateOptional';
import { useHangoutDomainOptional } from '../../providers/HangoutDomainProvider';
import { useDocumentCallOptional } from '../doc-editor/call/documentCallContext';
import { incomingCompact } from '../doc-editor/call/documentCallModel';

function useViewportWidth(): number {
  const [w, setW] = useState(() => (typeof window === 'undefined' ? 1672 : window.innerWidth));
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

export function IncomingDocumentCallPopover({ inOtherCall }: { inOtherCall: boolean }) {
  const ctx = useDocumentCallOptional();
  const hangout = useHangoutDomainOptional();
  const navigate = useNavigateOptional();
  const width = useViewportWidth();
  const current = ctx?.incoming.current ?? null;
  const [micOn, setMicOn] = useState(true);
  const [cameraOn, setCameraOn] = useState(false);
  // Each ring starts from the call's own media: audio calls ring camera-off.
  const callId = current?.callId;
  useEffect(() => { setMicOn(true); setCameraOn(false); }, [callId]);
  const anchor = ctx?.toolbarAnchor ?? null;
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);

  if (!ctx || !current) return null;
  const busy = ctx.inDocumentCall || inOtherCall;
  const compact = incomingCompact({ viewportWidth: width, queueLength: ctx.incoming.queueLength, inCall: busy });
  const titles = current.documentTitles ?? {};
  const documents = [current.documentId, ...current.documentIds.filter((id) => id !== current.documentId)]
    .map((id) => ({ id, title: titles[id] || (id === current.documentId ? current.title.replace(/ review$/, '') : 'Document') }));
  // The invite carries who was in the call when it was SENT; the call's live
  // roster (this browser reads the document's call too) is fresher.
  const live = ctx.call.call?.callId === current.callId
    ? ctx.call.participants.filter((p) => p.state === 'in-call' || p.state === 'reconnecting')
    : [];
  const fromInvite = (current.participants ?? []).map((p) => ({ id: p.userId, name: p.displayName, ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}) }));
  const participants = live.length > fromInvite.length
    ? live.map((p) => ({ id: p.userId, name: p.displayName, ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}) }))
    : fromInvite;
  const roster = hangout ? hangout.lobbyRoster(current.lobbyName || current.documentId, current.callId) : [];
  const participantCount = Math.max(current.participantCount, live.length, roster.length);
  const { devices, av } = ctx;
  const join = () => ctx.incoming.accept({ micOn, cameraOn });

  return (
    <IncomingCallPopover
      open
      anchorRef={anchorRef}
      compact={compact}
      caller={{ name: current.callerName, ...(current.callerAvatarUrl ? { avatarUrl: current.callerAvatarUrl } : {}) }}
      title={current.title}
      documents={documents}
      onOpenDocument={(id) => navigate(`/documents/${encodeURIComponent(id)}`)}
      participants={participants}
      participantCount={participantCount}
      mic={{
        on: micOn,
        onToggle: () => setMicOn((v) => !v),
        devices: devices.microphones,
        ...(av.settings.microphoneId ? { selectedDeviceId: av.settings.microphoneId } : {}),
        onSelectDevice: (id) => av.update({ microphoneId: id }),
        permission: devices.permission.microphone,
        showLabel: true,
        'data-testid': 'incoming-call-mic',
      }}
      camera={{
        on: cameraOn,
        onToggle: () => setCameraOn((v) => !v),
        devices: devices.cameras,
        ...(av.settings.cameraId ? { selectedDeviceId: av.settings.cameraId } : {}),
        onSelectDevice: (id) => av.update({ cameraId: id }),
        permission: devices.permission.camera,
        showLabel: true,
        'data-testid': 'incoming-call-camera',
      }}
      onOpenSettings={() => ctx.dispatchSurface({ type: 'settings', tab: 'audio-video' })}
      busy={busy}
      onJoin={join}
      onSwitch={() => { void (ctx.inDocumentCall ? ctx.call.leave() : Promise.resolve()).then(join); }}
      onDecline={() => ctx.incoming.decline('not-now')}
      onDismiss={() => ctx.incoming.decline('not-now')}
      ringing
      data-testid="incoming-call-popover"
    />
  );
}

export default IncomingDocumentCallPopover;
