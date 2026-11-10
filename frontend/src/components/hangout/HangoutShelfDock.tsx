// frontend/src/components/hangout/HangoutShelfDock.tsx
//
// The hangout you are on, drawn as the mockup-02 shelf (UI `CallDock`) above a
// conversation's composer — the chat counterpart of the document editor's
// `CallDockBinding`. HangoutOverlay renders it on its embedded branch when the
// active dock target asks for `layout: 'shelf'`, through the same permanent
// portal host as the 'panel' and 'row' chromes; this file only maps the
// overlay's state onto `CallDockProps`. Nothing about the call changes here.

import { memo, useMemo, type ReactNode } from 'react';
import {
  CallDock,
  type CallDockParticipant,
  type CallDockPhase,
  type DevicePreferences,
  type HangoutLayoutParticipant,
} from '@connorhoehn/ui-components/video';
import { useMediaDevices } from '@connorhoehn/realtime-modules/client/video';
import type { HangoutPhase } from '../../hooks/useHangoutMachine';
import { useCompactCallDock } from '../../hooks/useCompactCallDock';

/** The hangout machine's phase, as the dock's (same buckets as CallDockBinding.PHASE). */
export const SHELF_PHASE: Record<HangoutPhase, CallDockPhase> = {
  idle: 'connecting',
  creating: 'connecting',
  joining: 'connecting',
  connecting: 'connecting',
  live: 'active',
  reconnecting: 'reconnecting',
  failed: 'error',
};

export interface HangoutShelfDockProps {
  /** The conversation's name (`#general`, `Alice Chen`). */
  title: string;
  phase: HangoutPhase;
  /**
   * The caller's side of a 1:1 or group ring before anyone accepts: the
   * dock's `calling` phase ("Calling <name>…", no clock, no head count,
   * Leave reads Cancel) instead of a one-person call with a running clock.
   * Only while the call itself is up — a reconnect or failure still shows.
   */
  callingTo: string | null;
  /** Distinct people on the call, you included. */
  participantCount: number;
  /** The overlay's call clock, in seconds. */
  durationSeconds: number;
  /** The same tiles the row and panel chromes draw (`layoutLocal` / `layoutRemotes`). */
  local: HangoutLayoutParticipant | null;
  remotes: HangoutLayoutParticipant[];
  activeSpeakerId: string | null;
  /** The remote participant sharing a screen, if any — Share is theirs until they stop. */
  screenSharer: { id: string; name: string } | null;
  /**
   * The screen being shared (yours or a peer's), drawn IN the sharer's tile —
   * CallTileRow's contract: "the shared stream is the host's `videoElement`".
   * The sharer's own voice rides their camera stream, so a remote sharer's
   * camera element moves to the tile's audio sink instead of unmounting.
   */
  screenShare: { participantId: string; element: ReactNode } | null;
  isMuted: boolean;
  isCameraOn: boolean;
  isScreenSharing: boolean;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onToggleScreenShare: () => void;
  /** Set while we may not publish (the host made us view-only): mic, camera and share are off, with this as why. */
  publishDisabledReason?: string;
  devicePreferences: DevicePreferences;
  onDeviceChange: (next: DevicePreferences) => void;
  /** Which call side-panel tab is open (Chat / People / Effects / Devices / Captions). */
  sideTab: string | null;
  onSideTabChange: (tab: string | null) => void;
  /** Effects is offered only while a camera track exists. */
  effectsAvailable: boolean;
  /** Reactions trigger, recording chip, side-panel toggles — before the gear. */
  extras: ReactNode;
  onPopOut: () => void;
  onLeave: () => void;
  onRejoin: () => void;
}

/**
 * Memoised: the overlay re-renders several times a second (members re-derived
 * on its 1 Hz tick, WHEP health, the speaker detector). The shelf renders when
 * one of its own props changes — the clock once a second — and the overlay
 * hands it stable handlers and extras (C4 of the shelf audit).
 */
export const HangoutShelfDock = memo(function HangoutShelfDock({
  title,
  phase,
  callingTo,
  participantCount,
  durationSeconds,
  local,
  remotes,
  activeSpeakerId,
  screenSharer,
  screenShare,
  isMuted,
  isCameraOn,
  isScreenSharing,
  onToggleMute,
  onToggleCamera,
  onToggleScreenShare,
  publishDisabledReason,
  devicePreferences,
  onDeviceChange,
  sideTab,
  onSideTabChange,
  effectsAvailable,
  extras,
  onPopOut,
  onLeave,
  onRejoin,
}: HangoutShelfDockProps) {
  const devices = useMediaDevices();
  const compact = useCompactCallDock();

  const participants = useMemo<CallDockParticipant[]>(() => {
    const toDock = (p: HangoutLayoutParticipant, isLocal: boolean): CallDockParticipant => {
      const base: CallDockParticipant = {
        ...p,
        userId: p.id,
        isLocal,
        cameraOn: isLocal ? isCameraOn : !!p.videoElement,
        audioOn: !p.isMuted,
        screenSharing: isLocal ? isScreenSharing : screenSharer?.id === p.id,
        presenting: false,
        connection: 'connected',
      };
      if (!screenShare || screenShare.participantId !== p.id) return base;
      return {
        ...base,
        videoElement: screenShare.element,
        cameraOn: true,
        screenSharing: true,
        // A local camera preview is muted — nothing to keep playing.
        ...(!isLocal && p.videoElement ? { audioElement: p.videoElement } : {}),
      };
    };
    return [...(local ? [toDock(local, true)] : []), ...remotes.map((r) => toDock(r, false))];
  }, [local, remotes, isCameraOn, isScreenSharing, screenSharer, screenShare]);

  const toggleTab = (tab: string) => onSideTabChange(sideTab === tab ? null : tab);
  const ringing = callingTo !== null && (phase === 'live' || phase === 'connecting');
  const dockPhase: CallDockPhase = ringing ? 'calling' : SHELF_PHASE[phase];
  // Your own tile never wears the speaking ring (mockups 02/06).
  const otherSpeaker = activeSpeakerId && activeSpeakerId !== local?.id ? activeSpeakerId : null;

  return (
    <CallDock
      title={title}
      participantCount={participantCount}
      elapsedMs={!ringing && (phase === 'live' || phase === 'reconnecting') ? durationSeconds * 1000 : null}
      phase={dockPhase}
      {...(ringing && callingTo ? { callingTo } : {})}
      participants={participants}
      localParticipantId={local?.id ?? ''}
      activeSpeakerId={otherSpeaker}
      mic={{
        on: !isMuted,
        onToggle: onToggleMute,
        devices: devices.microphones,
        ...(devicePreferences.microphoneId ? { selectedDeviceId: devicePreferences.microphoneId } : {}),
        // Saved for the next join: a live microphone swap is not reachable
        // from the overlay (see the Devices tab note in HangoutOverlay).
        onSelectDevice: (id) => onDeviceChange({ ...devicePreferences, microphoneId: id }),
        permission: devices.permission.microphone,
        ...(publishDisabledReason ? { disabledReason: publishDisabledReason } : {}),
      }}
      camera={{
        on: isCameraOn,
        onToggle: onToggleCamera,
        devices: devices.cameras,
        ...(devicePreferences.cameraId ? { selectedDeviceId: devicePreferences.cameraId } : {}),
        onSelectDevice: (id) => onDeviceChange({ ...devicePreferences, cameraId: id }),
        permission: devices.permission.camera,
        ...(effectsAvailable ? { extraItems: [{ label: 'Blur background…', onSelect: () => onSideTabChange('effects') }] } : {}),
        ...(publishDisabledReason ? { disabledReason: publishDisabledReason } : {}),
      }}
      screenShare={{
        on: isScreenSharing,
        ...(publishDisabledReason
          ? { disabledReason: publishDisabledReason }
          : screenSharer && !isScreenSharing ? { disabledReason: `${screenSharer.name} is sharing` } : {}),
        onToggle: onToggleScreenShare,
      }}
      onOpenPeople={() => toggleTab('people')}
      peopleOpen={sideTab === 'people'}
      onOpenSettings={() => toggleTab('devices')}
      extras={extras}
      onPopOut={onPopOut}
      onLeave={onLeave}
      {...(dockPhase === 'error'
        ? {
            error: {
              // The transport could not recover (the SFU went away or
              // refused us): nothing on the call is live any more, and a
              // Rejoin starts a fresh session in the same call.
              title: 'Lost the call',
              message: 'the connection to the call service dropped and did not come back',
              retryLabel: 'Rejoin',
              onRetry: onRejoin,
            },
            onDismiss: onLeave,
          }
        : {})}
      compact={compact}
      data-testid="call-dock"
    />
  );
});

export default HangoutShelfDock;
