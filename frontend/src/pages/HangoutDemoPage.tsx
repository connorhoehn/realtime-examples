// frontend/src/pages/HangoutDemoPage.tsx
//
// Standalone full-page hangout demo backed by LVS (live-video-streaming).
//
// How it works:
//   1. useVideoCall — calls platform-api /api/video/sessions (findOrCreate=true)
//      to land both browser tabs in the same SFU channel.
//   2. useHangoutEmbed — takes the returned stageToken + participantId, acquires
//      camera/mic, joins the @local-ivs/web-broadcast Stage, and tracks remote
//      participants.
//   3. StreamVideo — imperatively sets srcObject on <video> elements so React
//      never touches the MediaStream DOM attribute path.
//
// Required env vars:
//   VITE_PLATFORM_API_URL — base URL of platform-api (e.g. http://localhost:3001)
//   VITE_VIDEO_ENDPOINT   — LVS service base URL (e.g. http://localhost:3901);
//                           useHangoutEmbed reads this directly.
//
// Two-browser test:
//   Open /hangout-demo in two tabs → click "Start hangout" in each → both see
//   the other's video tile after the WHIP/WHEP handshake completes (~1-2 s).

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useVideoCall } from '../hooks/useVideoCall';
import { useLVSHangout } from '@connorhoehn/realtime-modules/client/video';
import { useActiveSpeaker } from '@connorhoehn/ui-components/video';
import { HangoutLayout } from '@connorhoehn/ui-components/video';
import type { HangoutLayoutParticipant } from '@connorhoehn/ui-components/video';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useWebSocketContext } from '../contexts/WebSocketContext';

// ---------------------------------------------------------------------------
// StreamVideo — imperatively attaches MediaStream to <video> ref
// ---------------------------------------------------------------------------

function StreamVideo({ stream, muted = false }: { stream: MediaStream; muted?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.srcObject !== stream) el.srcObject = stream;
  }, [stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 8, background: '#0f172a' }}
    />
  );
}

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

function ActiveHangout({ stageToken, participantId, userId, displayName, onLeave }: ActiveHangoutProps) {
  const {
    participants,
    isJoined,
    isScreenSharing,
    error,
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
    const t = setInterval(() => setDuration(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [isJoined]);

  const handleToggleMute = useCallback(() => {
    setIsMuted(m => {
      const next = !m;
      toggleMute(next);
      return next;
    });
  }, [toggleMute]);

  const handleToggleCamera = useCallback(() => {
    setIsCameraOn(c => {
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

  const localParticipant = participants.find(p => p.isLocal);
  const remoteParticipants = participants.filter(p => !p.isLocal && p.streams.length > 0);

  const { activeSpeakerId } = useActiveSpeaker({
    participants: [
      ...(localParticipant ? [{ participantId: localParticipant.participantId, streams: localParticipant.streams }] : []),
      ...remoteParticipants.map(p => ({ participantId: p.participantId, streams: p.streams })),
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
    () => remoteParticipants.map(p => ({
      id: p.participantId,
      displayName: p.userId,
      videoElement: p.streams[0] ? <StreamVideo stream={p.streams[0]} /> : undefined,
    })),
    [remoteParticipants],
  );

  const screenSharer = participants.find(p => p.screenStream);
  const spotlightContent = screenSharer?.screenStream
    ? <StreamVideo stream={screenSharer.screenStream} muted={screenSharer.isLocal} />
    : undefined;

  const formatDuration = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${String(sec).padStart(2, '0')}`;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '0.75rem 1.5rem',
        borderBottom: '1px solid #1e293b',
        background: '#0f172a',
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 16, fontWeight: 600, color: '#f1f5f9' }}>
            Hangout Demo
          </span>
          {isJoined && (
            <span style={{ fontSize: 13, color: '#64748b', fontFamily: 'monospace' }}>
              {formatDuration(duration)}
            </span>
          )}
          {!isJoined && !error && (
            <span style={{ fontSize: 13, color: '#94a3b8' }}>Connecting to LVS...</span>
          )}
          {error && (
            <span style={{ fontSize: 13, color: '#f87171' }}>{error}</span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13, color: '#64748b' }}>
            {remoteParticipants.length + 1} in call
          </span>
          <button
            onClick={handleToggleMute}
            title={isMuted ? 'Unmute' : 'Mute'}
            style={{
              padding: '6px 12px', fontSize: 13, borderRadius: 6, cursor: 'pointer',
              border: 'none', fontFamily: 'inherit',
              background: isMuted ? '#7c3aed' : '#1e293b',
              color: '#fff',
            }}
          >
            {isMuted ? 'Unmute' : 'Mute'}
          </button>
          <button
            onClick={handleToggleCamera}
            title={isCameraOn ? 'Turn off camera' : 'Turn on camera'}
            style={{
              padding: '6px 12px', fontSize: 13, borderRadius: 6, cursor: 'pointer',
              border: 'none', fontFamily: 'inherit',
              background: isCameraOn ? '#1e293b' : '#7c3aed',
              color: '#fff',
            }}
          >
            {isCameraOn ? 'Camera on' : 'Camera off'}
          </button>
          <button
            onClick={handleToggleScreenShare}
            title={isScreenSharing ? 'Stop sharing' : 'Share screen'}
            style={{
              padding: '6px 12px', fontSize: 13, borderRadius: 6, cursor: 'pointer',
              border: 'none', fontFamily: 'inherit',
              background: isScreenSharing ? '#7c3aed' : '#1e293b',
              color: '#fff',
            }}
          >
            {isScreenSharing ? 'Stop share' : 'Screen share'}
          </button>
          <button
            onClick={handleLeave}
            style={{
              padding: '6px 14px', fontSize: 13, borderRadius: 6, cursor: 'pointer',
              border: 'none', fontFamily: 'inherit',
              background: '#dc2626', color: '#fff', fontWeight: 600,
            }}
          >
            Leave
          </button>
        </div>
      </div>

      {/* Video grid */}
      <div style={{ flex: 1, minHeight: 0, background: '#020617', position: 'relative' }}>
        {participants.length === 0 ? (
          <div style={{
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', height: '100%', color: '#64748b',
          }}>
            <div style={{ fontSize: 32, marginBottom: 12 }}>...</div>
            <div style={{ fontSize: 14 }}>Acquiring camera and joining stage</div>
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

        {/* "Open another tab" hint when alone */}
        {isJoined && remoteParticipants.length === 0 && (
          <div style={{
            position: 'absolute', bottom: 16, left: '50%', transform: 'translateX(-50%)',
            padding: '8px 16px', borderRadius: 20,
            background: 'rgba(0,0,0,0.65)', color: '#cbd5e1', fontSize: 13,
            pointerEvents: 'none', whiteSpace: 'nowrap',
          }}>
            Open /hangout-demo in another tab and click Start hangout to join
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page — idle / pre-join state + owns useVideoCall
// ---------------------------------------------------------------------------

// Stable lobby name — all tabs that click "Start hangout" land here.
const DEMO_LOBBY = 'hangout-demo';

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
    updateMeta: () => { /* no Y.js doc in this demo */ },
    sendMessage,
    displayName,
  });

  const handleStart = useCallback(() => {
    void startCall();
  }, [startCall]);

  const handleLeave = useCallback(() => {
    void endCall();
  }, [endCall]);

  // Active — hand off to the video grid view
  if (callState === 'active' && stageToken && participantId && userId) {
    return (
      <div style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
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

  // Connecting / joining — show a spinner
  if (callState === 'creating' || callState === 'joining') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60vh', gap: 16 }}>
        <div style={{ fontSize: 14, color: '#64748b' }}>
          {callState === 'creating' ? 'Creating LVS session...' : 'Joining stage...'}
        </div>
      </div>
    );
  }

  // Error state
  if (callState === 'error') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60vh', gap: 16 }}>
        <div style={{ fontSize: 14, color: '#dc2626' }}>
          {callError ?? 'Failed to start call'}
        </div>
        <button
          onClick={handleStart}
          style={{
            padding: '8px 20px', fontSize: 14, borderRadius: 6, cursor: 'pointer',
            border: 'none', background: '#3b82f6', color: '#fff', fontFamily: 'inherit',
          }}
        >
          Retry
        </button>
      </div>
    );
  }

  // Idle — landing screen
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60vh', gap: 24 }}>
      <div style={{ textAlign: 'center' }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 22, fontWeight: 600, color: '#0f172a' }}>
          Hangout Demo
        </h2>
        <p style={{ margin: 0, fontSize: 14, color: '#64748b', maxWidth: 380 }}>
          Backed by LVS via <code>@local-ivs/web-broadcast</code> (WHIP/WHEP).
          Open this page in two tabs and click Start hangout in each — both will
          see the other's video after the stage join completes.
        </p>
      </div>

      <button
        onClick={handleStart}
        style={{
          padding: '12px 28px', fontSize: 16, fontWeight: 600, borderRadius: 8,
          border: 'none', background: '#2563eb', color: '#fff', cursor: 'pointer',
          fontFamily: 'inherit', letterSpacing: '0.01em',
        }}
      >
        Start hangout
      </button>

      <div style={{ fontSize: 12, color: '#94a3b8', textAlign: 'center', maxWidth: 380 }}>
        Requires: <code>VITE_PLATFORM_API_URL</code> (platform-api) +{' '}
        <code>VITE_VIDEO_ENDPOINT</code> (LVS, e.g. http://localhost:3901).
        Camera + mic permissions will be requested on join.
      </div>
    </div>
  );
}
