// frontend/src/components/doc-editor/VideoCallPanel.tsx
//
// Side panel for video calling within the document editor.
// Backend: live-video-streaming via @connorhoehn/lvs-react WHIP/WHEP hooks.
// UI: VideoGrid + useActiveSpeaker from @connorhoehn/ui-components/video.

import { useCallback, useState, useMemo, useRef, useEffect } from 'react';
import type { DocumentMeta } from '../../types/document';
import { useVideoCall } from '../../hooks/useVideoCall';
import {
  LVSHangoutSessionProvider,
  useLVSHangoutShared,
  type SessionMember,
} from '@connorhoehn/lvs-react';
import {
  VideoGrid,
  CallControls,
  useActiveSpeaker,
  type Participant as VideoGridParticipant,
} from '@connorhoehn/ui-components/video';
import { Button } from '../ui/Panel';
import { useMediaEffectsContextOptional } from '../../contexts/MediaEffectsContext';

interface VideoCallPanelProps {
  documentId: string;
  userId: string;
  idToken: string | null;
  meta: DocumentMeta | null;
  updateMeta: (partial: Partial<DocumentMeta>) => void;
  sendMessage: (msg: Record<string, unknown>) => void;
  onClose: () => void;
  onDockToSidebar?: () => void;
  isDocked?: boolean;
  onUndock?: () => void;
  onCallEnd?: () => void;
}

const basePanelStyle: React.CSSProperties = {
  background: '#111827',
  border: '1px solid #374151',
  borderRadius: 12,
  overflow: 'hidden',
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '4px 8px',
  borderBottom: '1px solid #374151',
  flexShrink: 0,
};

function ParticipantVideo({ stream, isLocal }: { stream: MediaStream; isLocal: boolean }) {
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
      muted={isLocal}
      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
    />
  );
}

function ScreenShareTile({ stream, userId, cameraStream, isLocal }: {
  stream: MediaStream;
  userId: string;
  cameraStream?: MediaStream;
  isLocal: boolean;
}) {
  const screenRef = useRef<HTMLVideoElement>(null);
  const pipRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = screenRef.current;
    if (el && el.srcObject !== stream) el.srcObject = stream;
  }, [stream]);

  useEffect(() => {
    const el = pipRef.current;
    if (el && cameraStream && el.srcObject !== cameraStream) el.srcObject = cameraStream;
  }, [cameraStream]);

  return (
    <div style={{
      position: 'relative',
      aspectRatio: '16 / 9',
      background: '#000',
      borderRadius: 10,
      overflow: 'hidden',
      border: '2px solid #3b82f6',
    }}>
      <video ref={screenRef} autoPlay playsInline muted
        style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
      {isLocal && cameraStream && (
        <video ref={pipRef} autoPlay playsInline muted style={{
          position: 'absolute', bottom: 8, right: 8, width: 144,
          aspectRatio: '16 / 9', objectFit: 'cover', borderRadius: 8,
          border: '2px solid rgba(255,255,255,0.3)',
        }} />
      )}
      <div style={{
        position: 'absolute', bottom: 6, left: 6,
        background: 'rgba(59, 130, 246, 0.8)', color: '#fff',
        fontSize: 11, fontWeight: 500, padding: '3px 8px', borderRadius: 999,
      }}>
        {userId}'s screen
      </div>
    </div>
  );
}

function toGridParticipants(
  members: SessionMember[],
  activeSpeakerId: string | null,
): VideoGridParticipant[] {
  return members.map(m => ({
    id: m.participantId,
    displayName: m.displayName || m.userId || m.participantId,
    isLocal: m.isSelf,
    isSpeaking: m.participantId === activeSpeakerId,
    videoElement: m.streams[0] ? (
      <ParticipantVideo stream={m.streams[0]} isLocal={m.isSelf} />
    ) : undefined,
  }));
}

function ActiveCallView({ onEndCall }: {
  onEndCall: () => void;
}) {
  // Shared LVS session from the LVSHangoutSessionProvider boundary below.
  const {
    members, isJoined, isScreenSharing, error,
    toggleMute, toggleCamera, startScreenShare, stopScreenShare, leave,
  } = useLVSHangoutShared();

  const { activeSpeakerId } = useActiveSpeaker({ participants: members });

  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [showControls, setShowControls] = useState(false);

  const gridParticipants = useMemo(
    () => toGridParticipants(members, activeSpeakerId),
    [members, activeSpeakerId],
  );

  const screenSharer = members.find(m => Boolean(m.screenStream));

  const handleEndCall = () => {
    leave();
    onEndCall();
  };

  if (error) {
    return (
      <div style={{ padding: 16, textAlign: 'center', color: '#dc2626', fontSize: 13 }}>
        {error}
        <br />
        <Button onClick={onEndCall} style={{ marginTop: 12 }}>Close</Button>
      </div>
    );
  }

  if (!isJoined) {
    return (
      <div style={{ padding: 20, textAlign: 'center', color: '#6b7280', fontSize: 13 }}>
        Connecting to video...
      </div>
    );
  }

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column' }}
      onMouseEnter={() => setShowControls(true)}
      onMouseLeave={() => setShowControls(false)}
    >
      {screenSharer?.screenStream && (
        <div style={{ padding: 6, paddingBottom: 0 }}>
          <ScreenShareTile
            stream={screenSharer.screenStream}
            userId={screenSharer.displayName || screenSharer.userId || screenSharer.participantId}
            cameraStream={screenSharer.streams[0]}
            isLocal={screenSharer.isSelf}
          />
        </div>
      )}

      <div style={{ padding: 6 }}>
        <VideoGrid participants={gridParticipants} />
      </div>

      <div style={{
        borderTop: '1px solid #374151',
        opacity: showControls ? 1 : 0,
        transition: 'opacity 0.2s',
        flexShrink: 0,
      }}>
        <CallControls
          mode="video"
          isMuted={isMuted}
          isCameraOn={!isCameraOff}
          isScreenSharing={isScreenSharing}
          onToggleMute={() => { setIsMuted(!isMuted); toggleMute(!isMuted); }}
          onToggleCamera={() => { setIsCameraOff(!isCameraOff); toggleCamera(isCameraOff); }}
          onToggleScreenShare={() => isScreenSharing ? stopScreenShare() : startScreenShare()}
          onEndCall={handleEndCall}
        />
      </div>

      <div style={{ textAlign: 'center', fontSize: 10, color: '#6b7280', padding: '2px 0 4px' }}>
        {members.length} in call
      </div>
    </div>
  );
}

export default function VideoCallPanel({
  documentId,
  userId,
  idToken,
  meta,
  updateMeta,
  sendMessage,
  onClose,
  onDockToSidebar,
  isDocked,
  onUndock,
  onCallEnd,
}: VideoCallPanelProps) {
  const {
    callState, stageToken, participantId, userId: callUserId,
    error, hasActiveCall, startCall, joinCall, endCall,
  } = useVideoCall({ documentId, idToken, meta, updateMeta, sendMessage, displayName: userId });

  // Stable getAuthToken (hub#1287 pattern): without it the hook falls back
  // to the app-level LVSProvider's empty-token sentinel and StageDiscovery
  // throws "getAuthToken returned an empty token" — the embedded doc call
  // never connects. Read the freshest stageToken through a ref so the
  // callback identity stays stable across renders.
  const stageTokenRef = useRef(stageToken);
  useEffect(() => { stageTokenRef.current = stageToken; }, [stageToken]);
  const getAuthToken = useCallback(() => {
    const tok = stageTokenRef.current;
    if (!tok) throw new Error('stage token not yet available');
    return tok;
  }, []);

  // Shared camera-effects engine (same instance the hangout overlay uses).
  // Read through a ref so the transform's identity stays stable — the
  // provider opts feed useLVSHangout's lifecycle effect.
  const effectsCtl = useMediaEffectsContextOptional();
  const effectsCtlRef = useRef(effectsCtl);
  useEffect(() => { effectsCtlRef.current = effectsCtl; }, [effectsCtl]);
  const transformVideoTrack = useMemo(
    () => (track: MediaStreamTrack) => effectsCtlRef.current?.attach(track) ?? track,
    [],
  );

  const prevCallStateRef = useRef(callState);
  useEffect(() => {
    if (prevCallStateRef.current === 'active' && callState === 'idle') {
      onCallEnd?.();
    }
    prevCallStateRef.current = callState;
  }, [callState, onCallEnd]);

  const activeCallSessionId = meta?.activeCallSessionId;

  return (
    <div style={basePanelStyle}>
      <div style={headerStyle}>
        <span style={{ fontSize: 11, fontWeight: 600, color: '#9ca3af', margin: 0 }}>Video</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {onDockToSidebar && !isDocked && (
            <button type="button" onClick={onDockToSidebar} title="Dock to sidebar" style={{
              width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: 'none', borderRadius: 4, background: 'transparent', color: '#9ca3af',
              cursor: 'pointer', fontSize: 12, lineHeight: 1, padding: 0,
            }}>{'←'}</button>
          )}
          {isDocked && onUndock && (
            <button type="button" onClick={onUndock} title="Undock from sidebar" style={{
              width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: 'none', borderRadius: 4, background: 'transparent', color: '#9ca3af',
              cursor: 'pointer', fontSize: 12, lineHeight: 1, padding: 0,
            }}>{'→'}</button>
          )}
          <button type="button" onClick={onClose} title="Close video" style={{
            width: 22, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
            border: 'none', borderRadius: 4, background: 'transparent', color: '#9ca3af',
            cursor: 'pointer', fontSize: 14, lineHeight: 1, padding: 0,
          }}>{'✕'}</button>
        </div>
      </div>

      <div>
        {callState === 'active' && stageToken && participantId && callUserId && (
          // Mount the shared LVS session ONCE at this boundary so the grid,
          // screen-share tile, and controls all read the same session.
          // transformVideoTrack: the shared media-effects engine processes
          // the outgoing camera here too, so a filter chosen in the hangout
          // overlay also applies to doc-editor calls. Identity passthrough
          // when no effect is active (or no provider is mounted).
          <LVSHangoutSessionProvider
            opts={{ stageToken, userId: callUserId, participantId, getAuthToken, transformVideoTrack }}
          >
            <ActiveCallView onEndCall={endCall} />
          </LVSHangoutSessionProvider>
        )}

        {(callState === 'creating' || callState === 'joining') && (
          <div style={{ padding: 16, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>
            {callState === 'creating' ? 'Starting call...' : 'Joining call...'}
          </div>
        )}

        {callState === 'error' && (
          <div style={{ padding: 16, textAlign: 'center' }}>
            <div style={{ color: '#f87171', fontSize: 13, marginBottom: 12 }}>{error}</div>
            <Button variant="primary" onClick={() => startCall()}>Try Again</Button>
          </div>
        )}

        {callState === 'idle' && (
          <div style={{ padding: 16, textAlign: 'center' }}>
            {hasActiveCall && activeCallSessionId ? (
              <>
                <div style={{ fontSize: 13, color: '#d1d5db', marginBottom: 12 }}>
                  A call is in progress on this document.
                </div>
                <Button variant="primary" onClick={() => joinCall(activeCallSessionId)}>
                  Join Call
                </Button>
              </>
            ) : (
              <>
                <div style={{ fontSize: 13, color: '#9ca3af', marginBottom: 12 }}>
                  Start a video call with collaborators on this document.
                </div>
                {/* Wrap: Button's onClick passes the MouseEvent (ui-components
                    2.33.0 typing) and startCall takes an options bag — don't
                    let the event leak into the options position. */}
                <Button variant="primary" onClick={() => startCall()}>
                  Start Call
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
