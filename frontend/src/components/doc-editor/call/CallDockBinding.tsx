// frontend/src/components/doc-editor/call/CallDockBinding.tsx
//
// The in-call dock (mockup 02, SPEC §2.2): UI `CallDock` fed by the app-wide
// controller — the call's title and clock, the review documents, the tiles
// (each person's LVS stream), mic / camera device menus, share, People,
// Documents, settings, pop-out and Leave. Mounted in `EditorShell`'s footer
// ABOVE the composer, so the composer keeps the window's bottom edge.

import { useEffect, useMemo, useRef, useState } from 'react';
import { CallDock, StreamVideo, type CallDockParticipant, type CallDockPhase } from '@connorhoehn/ui-components/video';
import { useNavigateOptional } from '../../../hooks/useNavigateOptional';
import { useDocumentCallOptional } from './documentCallContext';
import { callErrorBanner, describeCallError, dockShown, formatElapsed, meterLevel, presenterOf, screenShareDisabledReason, tileName, tileOrder } from './documentCallModel';

/** A tile's stream, played at the chosen volume through the chosen speaker. */
function DockTileVideo({ stream, muted, volume, sinkId }: { stream: MediaStream; muted: boolean; volume: number; sinkId?: string | undefined }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, volume));
    if (sinkId && el.setSinkId) void el.setSinkId(sinkId).catch(() => { /* keep the default output */ });
  }, [volume, sinkId, stream]);
  return <StreamVideo stream={stream} muted={muted} videoRef={ref} />;
}

function useCompactDock(): boolean {
  const query = '(max-width: 1439px)';
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setCompact(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return compact;
}

const PHASE: Record<string, CallDockPhase | null> = {
  idle: null, starting: 'connecting', connecting: 'connecting', active: 'active', reconnecting: 'reconnecting', ended: 'ended', error: 'error',
};

export function CallDockBinding() {
  const ctx = useDocumentCallOptional();
  const navigate = useNavigateOptional();
  const compact = useCompactDock();
  const call = ctx?.call;
  const lastMeta = useRef(call?.call ?? null);
  if (call?.call) lastMeta.current = call.call;
  const lvsMembers = ctx?.media?.lvsMembers;
  const volume = ctx?.av.settings.volume ?? 1;
  const sinkId = ctx?.av.settings.speakerId;
  const selfUserId = ctx?.selfUserId ?? '';
  const joinSeq = ctx?.joinSeq;

  const participants = useMemo<CallDockParticipant[]>(() => {
    if (!call) return [];
    return tileOrder(call.participants, selfUserId, joinSeq).map((p) => {
      const member = lvsMembers?.find((m) => (m.userId ?? m.participantId) === p.userId);
      const stream = p.screenSharing && member?.screenStream ? member.screenStream : member?.streams[0];
      const isLocal = p.userId === selfUserId;
      return {
        id: p.userId,
        userId: p.userId,
        displayName: tileName(p, selfUserId),
        isLocal,
        ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}),
        ...(stream ? { videoElement: <DockTileVideo stream={stream} muted={isLocal || p.mutedForMe} volume={volume} sinkId={sinkId} /> } : {}),
        cameraOn: p.cameraOn,
        audioOn: p.audioOn,
        screenSharing: p.screenSharing,
        presenting: p.presenting,
        connection: p.state === 'reconnecting' ? 'reconnecting' : 'connected',
      };
    });
  }, [call, lvsMembers, selfUserId, volume, sinkId, joinSeq]);

  // Connecting / ended / error only for a call this browser joined or tried
  // to join (not a stale record it read) — a failed join is never silent.
  if (!ctx || !call || !dockShown({ inCall: ctx.inDocumentCall, attempted: ctx.hadJoined, phase: call.phase })) return null;
  // After "End for everyone" the call record can clear before the ended line
  // shows; keep the last one we drew (SPEC §2.2 ended state).
  const meta = call.call ?? lastMeta.current;
  if (!meta) return null;
  const phase = PHASE[call.phase];
  if (!phase) return null;
  const presenter = presenterOf(meta, call.participants);
  const titleOf = (id: string) => ctx.page?.titleOf(id) ?? (id === meta.documentId ? meta.title : 'Document');
  const panelOpen = ctx.surface.surface === 'panel';
  const openPanel = () => ctx.dispatchSurface({ type: 'toggle', surface: 'panel' });
  const shareReason = screenShareDisabledReason(call.participants, selfUserId);
  const otherSpeaker = call.activeSpeakerId && call.activeSpeakerId !== selfUserId ? call.activeSpeakerId : null;
  const ended = call.ended;

  return (
    <CallDock
      title={meta.title}
      participantCount={call.inCallCount}
      elapsedMs={call.elapsedMs}
      phase={phase}
      documents={meta.documentIds.map((id) => ({ id, title: titleOf(id), ...(presenter?.documentId === id ? { presenting: true } : {}) }))}
      participants={participants}
      localParticipantId={selfUserId}
      // Your own tile never wears the speaking ring (mockups 02/06).
      activeSpeakerId={otherSpeaker}
      // The ringed tile (mockup 02/06): whom you follow, else who presents, else who speaks.
      followingUserId={call.following?.userId ?? presenter?.userId ?? otherSpeaker ?? null}
      mic={{
        on: call.self.audioOn,
        onToggle: call.toggleMic,
        devices: ctx.devices.microphones,
        ...(ctx.av.settings.microphoneId ? { selectedDeviceId: ctx.av.settings.microphoneId } : {}),
        onSelectDevice: (id) => ctx.av.update({ microphoneId: id }),
        permission: ctx.devices.permission.microphone,
        level: meterLevel(ctx.av.micLevel),
        'data-testid': 'call-dock-mic',
      }}
      camera={{
        on: call.self.cameraOn,
        onToggle: call.toggleCamera,
        devices: ctx.devices.cameras,
        ...(ctx.av.settings.cameraId ? { selectedDeviceId: ctx.av.settings.cameraId } : {}),
        onSelectDevice: (id) => ctx.av.update({ cameraId: id }),
        permission: ctx.devices.permission.camera,
        extraItems: [{ label: 'Blur background…', onSelect: () => ctx.dispatchSurface({ type: 'settings', tab: 'effects' }) }],
        'data-testid': 'call-dock-camera',
      }}
      screenShare={{
        on: call.self.screenSharing,
        ...(shareReason ? { disabledReason: shareReason } : {}),
        onToggle: () => (call.self.screenSharing ? call.stopScreenShare() : call.startScreenShare()),
      }}
      onOpenPeople={openPanel}
      onOpenDocuments={openPanel}
      peopleOpen={panelOpen}
      documentsOpen={panelOpen}
      onOpenSettings={() => ctx.dispatchSurface({ type: 'settings', tab: 'audio-video' })}
      onPopOut={ctx.popOut}
      onLeave={() => { void call.leave(); }}
      canEndForEveryone={call.isHost && call.inCallCount > 1}
      onEndForEveryone={() => { void call.endForEveryone(); }}
      onTileClick={(id) => { if (id !== selfUserId) call.follow(call.following?.userId === id ? null : id); }}
      onTitleClick={openPanel}
      onDocumentClick={(id) => navigate(`/documents/${encodeURIComponent(id)}`)}
      {...(ended ? { endedSummary: `Call ended · ${formatElapsed(ended.durationMs)}` } : {})}
      onDismiss={ctx.dismissDock}
      {...(call.error ? { error: { message: describeCallError(call.error.message), ...callErrorBanner(call.error.message, ctx.everInCall), onRetry: call.error.retry } } : {})}
      compact={compact}
      data-testid="call-dock"
    />
  );
}

export default CallDockBinding;
