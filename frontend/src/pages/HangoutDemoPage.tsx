// frontend/src/pages/HangoutDemoPage.tsx
//
// Standalone full-page hangout demo backed by LVS. As of Phase 4-G
// (ui-components v2.25.0) this page is the gateway's reference
// implementation for the new composite stack:
//
//   HangoutRoomHeader          — top bar (channel name, phase, elapsed)
//   WrappedLVSHangoutLayout    — adapter that subscribes to useLVSHangout
//                                internally and renders <HangoutLayout>.
//                                overlay render-prop carries
//                                reconnecting / failed / empty state.
//   MediaControlsBar           — round mic / cam / screen-share + red Leave
//
// We still call `useLVSHangout` once at this level for the control
// affordances (toggle handlers + screen-share extraction for
// spotlightContent). WrappedLVSHangoutLayout subscribes internally for
// the tile grid — two subscriptions but the SDK dedups producers via
// _producerIndex so it's functionally one source of truth.
//
// Two-browser test:
//   Open /hangout-demo in two tabs → click "Start hangout" in each →
//   both see the other's video tile after WHIP/WHEP completes.

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useVideoCall } from '../hooks/useVideoCall';
import { useStageTokenProvider } from '../hooks/useStageTokenProvider';
import { useLVSHangout } from '@connorhoehn/realtime-modules/client/video';
import { StreamVideo } from '@connorhoehn/ui-components/video';
import {
  HangoutRoomHeader,
  MediaControlsBar,
  type HangoutPhase,
} from '@connorhoehn/ui-components/video';
import {
  WrappedLVSHangoutLayout,
  type WrappedHangoutState,
} from '@connorhoehn/ui-components/integrations/realtime-modules';
import { Banner, Button, EmptyState } from '@connorhoehn/ui-components/shared';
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
  sessionId: string | null;
  idToken: string | null;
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
  sessionId,
  idToken,
  userId,
  displayName,
  onLeave,
}: ActiveHangoutProps) {
  // The join token, refreshed through platform-api before it expires, so a
  // demo call outlives the 1-hour stage-token TTL.
  const { getAuthToken } = useStageTokenProvider({
    stageToken, sessionId, lobbyName: DEMO_LOBBY, participantId, idToken,
  });
  // We keep a thin useLVSHangout subscription here for the control
  // affordances + screen-share extraction. The tile grid below uses its
  // own subscription via WrappedLVSHangoutLayout.
  const {
    participants,
    isJoined,
    isScreenSharing,
    toggleMute,
    toggleCamera,
    startScreenShare,
    stopScreenShare,
    leave,
  } = useLVSHangout({ stageToken, userId, participantId, getAuthToken });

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

  // Screen-share extraction — fed into WrappedLVSHangoutLayout's
  // spotlightContent slot per the locked contract.
  const screenSharer = participants.find((p) => p.screenStream);
  const spotlightContent = useMemo(
    () =>
      screenSharer?.screenStream ? (
        <StreamVideo stream={screenSharer.screenStream} muted={screenSharer.isLocal} />
      ) : undefined,
    [screenSharer?.screenStream, screenSharer?.isLocal],
  );

  // Roster sizing for the header subtitle. realtime-modules' HangoutParticipant
  // has no `isOwner` field (lvs-react's legacy concept); every entry is an
  // in-call participant, so the total count is the caller count.
  const callerCount = participants.length;

  // Phase mapping for HangoutRoomHeader. Failure is surfaced via the
  // overlay render-prop instead of the phase, so we only flip to
  // 'failed' when the wrapper itself reports it.
  const phase: HangoutPhase = isJoined ? 'joined' : 'joining';

  // overlay render-prop — reconnecting / failed / empty backdrops live here.
  const renderOverlay = useCallback(
    (state: WrappedHangoutState) => (
      <>
        {state.connectionState === 'reconnecting' ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40">
            <div className="rounded-full bg-black/65 px-4 py-2 text-xs text-white">
              Reconnecting…
            </div>
          </div>
        ) : null}
        {state.error ? (
          <div className="pointer-events-none absolute left-0 right-0 top-0 px-6 pt-3">
            <Banner variant="error" title="Hangout error">
              {state.error}
            </Banner>
          </div>
        ) : null}
        {isJoined && state.remoteCount === 0 ? (
          <div
            className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-black/65 px-4 py-2 text-xs text-white"
            role="status"
          >
            Open /hangout-demo in another tab and click Start hangout to join.
          </div>
        ) : null}
      </>
    ),
    [isJoined],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <HangoutRoomHeader
        channelName="Hangout Demo"
        subtitle={`${callerCount} in call`}
        elapsedLabel={isJoined ? formatDuration(duration) : undefined}
        phase={phase}
      />

      <div className="relative min-h-0 flex-1 bg-[var(--color-surface-deep,#020617)]">
        <WrappedLVSHangoutLayout
          stageToken={stageToken}
          participantId={participantId}
          userId={userId}
          localTileLabel={displayName}
          overlay={renderOverlay}
          spotlightContent={spotlightContent}
        />
      </div>

      <div className="flex justify-center px-6 py-4">
        <MediaControlsBar
          audioOn={!isMuted}
          videoOn={isCameraOn}
          screenSharing={isScreenSharing}
          onToggleAudio={handleToggleMute}
          onToggleVideo={handleToggleCamera}
          onToggleScreenShare={handleToggleScreenShare}
          onLeave={handleLeave}
        />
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
    sessionId,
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
          sessionId={sessionId}
          idToken={idToken}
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
