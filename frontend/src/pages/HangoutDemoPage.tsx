// frontend/src/pages/HangoutDemoPage.tsx
//
// Standalone full-page hangout demo backed by LVS. Renders the same
// chrome as the in-channel HangoutOverlay so a fix in one place
// surfaces in the other — the global CLAUDE.md "Frontend component
// discipline (LOAD-BEARING)" rule mandates the demo page use the
// SAME ui-components primitives prod does, instead of a parallel
// hand-rolled implementation that can hide regressions.
//
// Composites used (all from @connorhoehn/ui-components):
//   PageHeader   — title + connection chip + action buttons
//   Banner       — error surface
//   Button       — every clickable affordance (no <button> elements)
//   Chip         — status badge (Connected / Connecting / Failed)
//   EmptyState   — idle / error / waiting screens
//   HangoutLayout, StreamVideo — video grid + per-tile rendering
//
// Two-browser test:
//   Open /hangout-demo in two tabs → click "Start hangout" in each →
//   both see the other's video tile after WHIP/WHEP completes.

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useVideoCall } from '../hooks/useVideoCall';
import { useLVSHangout } from '@connorhoehn/realtime-modules/client/video';
import {
  HangoutLayout,
  StreamVideo,
  useActiveSpeaker,
  type HangoutLayoutParticipant,
} from '@connorhoehn/ui-components/video';
import {
  Banner,
  Button,
  Chip,
  EmptyState,
  PageHeader,
} from '@connorhoehn/ui-components';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useWebSocketContext } from '../contexts/WebSocketContext';

// Stable lobby name — all tabs that click "Start hangout" land here.
const DEMO_LOBBY = 'hangout-demo';

// ---------------------------------------------------------------------------
// Active session view — rendered once stageToken is available
// ---------------------------------------------------------------------------

interface ActiveHangoutProps {
  stageToken: string;
  participantId: string;
  userId: string;
  displayName: string;
  onLeave: () => void;
}

function formatDuration(s: number): string {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

function ActiveHangout({
  stageToken,
  participantId,
  userId,
  displayName,
  onLeave,
}: ActiveHangoutProps) {
  const {
    participants,
    isJoined,
    isScreenSharing,
    error,
    connectionState,
    toggleMute,
    toggleCamera,
    startScreenShare,
    stopScreenShare,
    leave,
  } = useLVSHangout({ stageToken, userId, participantId });

  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOn, setIsCameraOn] = useState(true);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!isJoined) return;
    const start = Date.now();
    const t = setInterval(
      () => setDuration(Math.floor((Date.now() - start) / 1000)),
      1000,
    );
    return () => clearInterval(t);
  }, [isJoined]);

  const handleToggleMute = useCallback(() => {
    setIsMuted((m) => {
      const next = !m;
      toggleMute(next);
      return next;
    });
  }, [toggleMute]);

  const handleToggleCamera = useCallback(() => {
    setIsCameraOn((c) => {
      const next = !c;
      toggleCamera(next);
      return next;
    });
  }, [toggleCamera]);

  const handleToggleScreenShare = useCallback(() => {
    if (isScreenSharing) stopScreenShare();
    else void startScreenShare();
  }, [isScreenSharing, startScreenShare, stopScreenShare]);

  const handleLeave = useCallback(() => {
    leave();
    onLeave();
  }, [leave, onLeave]);

  const localParticipant = participants.find((p) => p.isLocal);
  const remoteParticipants = participants.filter(
    (p) => !p.isLocal && p.streams.length > 0,
  );

  const { activeSpeakerId } = useActiveSpeaker({
    participants: [
      ...(localParticipant
        ? [
            {
              participantId: localParticipant.participantId,
              streams: localParticipant.streams,
            },
          ]
        : []),
      ...remoteParticipants.map((p) => ({
        participantId: p.participantId,
        streams: p.streams,
      })),
    ],
  });

  const layoutLocal = useMemo<HangoutLayoutParticipant | null>(() => {
    if (!localParticipant) return null;
    const stream = localParticipant.streams[0];
    return {
      id: localParticipant.participantId,
      displayName,
      isMuted,
      isLocal: true,
      videoElement: stream ? <StreamVideo stream={stream} muted /> : undefined,
    };
  }, [localParticipant, displayName, isMuted]);

  const layoutRemotes = useMemo<HangoutLayoutParticipant[]>(
    () =>
      remoteParticipants.map((p) => ({
        id: p.participantId,
        displayName: p.userId,
        videoElement: p.streams[0] ? <StreamVideo stream={p.streams[0]} /> : undefined,
      })),
    [remoteParticipants],
  );

  const screenSharer = participants.find((p) => p.screenStream);
  const spotlightContent = screenSharer?.screenStream ? (
    <StreamVideo stream={screenSharer.screenStream} muted={screenSharer.isLocal} />
  ) : undefined;

  const callerCount = remoteParticipants.length + 1;
  const statusChip: { tone: 'success' | 'caution' | 'danger' | 'neutral'; label: string } =
    connectionState === 'failed'
      ? { tone: 'danger', label: 'Disconnected' }
      : connectionState === 'reconnecting'
        ? { tone: 'caution', label: 'Reconnecting' }
        : isJoined
          ? { tone: 'success', label: `Connected • ${formatDuration(duration)}` }
          : { tone: 'neutral', label: 'Connecting to LVS' };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Hangout Demo"
        description={`${callerCount} in call`}
        badge={<Chip tone={statusChip.tone} size="sm">{statusChip.label}</Chip>}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant={isMuted ? 'primary' : 'ghost'}
              size="sm"
              onClick={handleToggleMute}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted ? 'Unmute' : 'Mute'}
            </Button>
            <Button
              variant={isCameraOn ? 'ghost' : 'primary'}
              size="sm"
              onClick={handleToggleCamera}
              aria-label={isCameraOn ? 'Turn off camera' : 'Turn on camera'}
            >
              {isCameraOn ? 'Camera on' : 'Camera off'}
            </Button>
            <Button
              variant={isScreenSharing ? 'primary' : 'ghost'}
              size="sm"
              onClick={handleToggleScreenShare}
              aria-label={isScreenSharing ? 'Stop sharing' : 'Share screen'}
            >
              {isScreenSharing ? 'Stop share' : 'Screen share'}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={handleLeave}
              aria-label="Leave call"
            >
              Leave
            </Button>
          </div>
        }
      />

      {error ? (
        <div className="px-6 pt-3">
          <Banner variant="error" title="Hangout error">
            {error}
          </Banner>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1 bg-[var(--color-surface-deep,#020617)]">
        {participants.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <EmptyState
              title="Joining stage"
              body="Acquiring camera and microphone."
            />
          </div>
        ) : (
          <HangoutLayout
            participants={layoutRemotes}
            localParticipant={layoutLocal}
            mode="auto"
            activeSpeakerId={activeSpeakerId}
            spotlightContent={spotlightContent}
          />
        )}

        {isJoined && remoteParticipants.length === 0 && (
          <div
            className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/65 px-4 py-2 text-xs text-slate-200"
            role="status"
          >
            Open /hangout-demo in another tab and click Start hangout to join.
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page — idle / pre-join state + owns useVideoCall
// ---------------------------------------------------------------------------

export function HangoutDemoPage() {
  const { idToken, displayName } = useIdentityContext();
  const { sendMessage } = useWebSocketContext();

  const {
    callState,
    stageToken,
    participantId,
    userId,
    error: callError,
    startCall,
    endCall,
  } = useVideoCall({
    documentId: DEMO_LOBBY,
    findOrCreate: true,
    idToken,
    meta: null,
    updateMeta: () => {
      /* no Y.js doc in this demo */
    },
    sendMessage,
    displayName,
  });

  const handleStart = useCallback(() => {
    void startCall();
  }, [startCall]);

  const handleLeave = useCallback(() => {
    void endCall();
  }, [endCall]);

  if (callState === 'active' && stageToken && participantId && userId) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ActiveHangout
          stageToken={stageToken}
          participantId={participantId}
          userId={userId}
          displayName={displayName}
          onLeave={handleLeave}
        />
      </div>
    );
  }

  if (callState === 'creating' || callState === 'joining') {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <EmptyState
          title={callState === 'creating' ? 'Creating LVS session' : 'Joining stage'}
          body="One moment — the call is starting."
        />
      </div>
    );
  }

  if (callState === 'error') {
    return (
      <div className="flex h-[60vh] flex-col items-center justify-center gap-4 px-6">
        <Banner variant="error" title="Failed to start call">
          {callError ?? 'Failed to start call.'}
        </Banner>
        <Button variant="primary" size="md" onClick={handleStart}>
          Retry
        </Button>
      </div>
    );
  }

  // Idle landing screen — uses EmptyState's built-in action affordance
  // so the CTA renders inside the same composite the system uses for
  // every other empty/landing surface.
  return (
    <div className="flex h-[60vh] items-center justify-center px-6">
      <EmptyState
        title="Hangout Demo"
        body="Backed by LVS via WHIP/WHEP. Open this page in two tabs and click Start hangout in each — both see the other's video once the stage join completes. Requires VITE_PLATFORM_API_URL and VITE_VIDEO_ENDPOINT. Camera and microphone permissions will be requested on join."
        actionLabel="Start hangout"
        onAction={handleStart}
      />
    </div>
  );
}
