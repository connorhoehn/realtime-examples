// frontend/src/components/doc-editor/VideoCallPanel.tsx
//
// Side panel for video calling within the document editor.
// Backend: live-video-streaming via @connorhoehn/lvs-react WHIP/WHEP hooks.
// UI: ui-components video primitives (VideoGrid / StreamVideo / CallControls).
//
// THEMING: the panel scopes itself with `data-theme="dark"`. Call chrome is
// dark by convention even in a light document, and ui-components 2.105.0
// made the token palette scope-aware — so a wrapper flips every token
// underneath it and the whole subtree can use ordinary token utilities.
// That replaces the hand-rolled hex palette this file used to carry
// (#111827 / #374151 / #9ca3af …), which drifted from the design system
// and could not follow it.
//
// CLASS CONSTRAINT: this app has NO Tailwind build — it gets only
// ui-components' precompiled CSS, so a class absent from that file renders
// NOTHING. Every utility here was verified present in
// node_modules/@connorhoehn/ui-components/dist/ui-components.css. Arbitrary
// values (text-[11px]) are dead by construction; the few exact sizes that
// matter stay as inline styles rather than becoming silent no-ops.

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
  StreamVideo,
  useActiveSpeaker,
  type Participant as VideoGridParticipant,
} from '@connorhoehn/ui-components/video';
import { Button, IconButton } from '@connorhoehn/ui-components';
import { useMediaEffectsContextOptional } from '../../contexts/MediaEffectsContext';
import { usePublishCallIdentity } from '../../hooks/useCallIdentity';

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

function ScreenShareTile({ stream, userId, cameraStream, isLocal }: {
  stream: MediaStream;
  userId: string;
  cameraStream?: MediaStream;
  isLocal: boolean;
}) {
  return (
    <div
      className="relative overflow-hidden rounded-lg bg-black"
      style={{ aspectRatio: '16 / 9', border: '2px solid var(--color-info)' }}
    >
      {/* Screen content is letterboxed, not cropped — `object-contain` keeps
          shared slides/code readable where object-cover would clip them. */}
      <StreamVideo stream={stream} muted className="h-full w-full object-contain" />
      {isLocal && cameraStream && (
        <div
          className="absolute overflow-hidden rounded-lg"
          style={{
            bottom: 8,
            right: 8,
            width: 144,
            aspectRatio: '16 / 9',
            border: '2px solid color-mix(in srgb, var(--color-text-primary) 30%, transparent)',
          }}
        >
          <StreamVideo stream={cameraStream} muted />
        </div>
      )}
      <div
        className="absolute text-xs"
        style={{
          bottom: 6,
          left: 6,
          padding: '3px 8px',
          borderRadius: 999,
          background: 'color-mix(in srgb, var(--color-info) 80%, transparent)',
          color: 'var(--color-text-inverse)',
        }}
      >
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
      // Local video must stay muted or the user hears themselves.
      <StreamVideo stream={m.streams[0]} muted={m.isSelf} />
    ) : undefined,
  }));
}

/** Centred status/CTA block — the panel's four non-call states share it. */
function PanelMessage({ tone = 'secondary', children }: {
  tone?: 'secondary' | 'danger';
  children: React.ReactNode;
}) {
  return (
    <div className={`p-4 text-center text-sm ${tone === 'danger' ? 'text-danger' : 'text-text-secondary'}`}>
      {children}
    </div>
  );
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
      <PanelMessage tone="danger">
        <div className="mb-3">{error}</div>
        <Button variant="secondary" onClick={onEndCall}>Close</Button>
      </PanelMessage>
    );
  }

  if (!isJoined) {
    return <PanelMessage>Connecting to video…</PanelMessage>;
  }

  return (
    <div
      className="flex flex-col"
      onMouseEnter={() => setShowControls(true)}
      onMouseLeave={() => setShowControls(false)}
    >
      {screenSharer?.screenStream && (
        <div className="p-2" style={{ paddingBottom: 0 }}>
          <ScreenShareTile
            stream={screenSharer.screenStream}
            userId={screenSharer.displayName || screenSharer.userId || screenSharer.participantId}
            cameraStream={screenSharer.streams[0]}
            isLocal={screenSharer.isSelf}
          />
        </div>
      )}

      <div className="p-2">
        <VideoGrid participants={gridParticipants} />
      </div>

      {/* Controls fade in on hover. They stay MOUNTED and focusable while
          hidden so keyboard users are not locked out of ending the call. */}
      <div
        className={`border-t border-border shrink-0 transition-opacity ${showControls ? 'opacity-100' : 'opacity-0'}`}
        onFocus={() => setShowControls(true)}
      >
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

      <div className="text-center text-xs text-text-tertiary" style={{ padding: '2px 0 4px' }}>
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

  // Publish this tab's call identity so document presence can correlate a
  // collaborator's caret with their live call participant. The consuming
  // side (useAwareness) is already wired; this is the producing half.
  // Cleared automatically when the call ends or the panel unmounts.
  usePublishCallIdentity(
    callState === 'active' && participantId
      ? { participantId, sessionId: meta?.activeCallSessionId ?? null }
      : null,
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
    // `data-theme="dark"` scopes the token palette for this subtree — see
    // the file header. Everything below paints from tokens, so the panel
    // follows the design system instead of a private hex palette.
    <div
      data-theme="dark"
      data-testid="doc-video-panel"
      className="overflow-hidden rounded-xl border border-border bg-surface"
    >
      <div className="flex items-center justify-between border-b border-border shrink-0 px-2 py-1">
        <span className="text-xs text-text-secondary">Video</span>
        <div className="flex items-center gap-1">
          {onDockToSidebar && !isDocked && (
            <IconButton
              aria-label="Dock to sidebar"
              title="Dock to sidebar"
              variant="ghost"
              size="sm"
              onClick={onDockToSidebar}
            >
              {'←'}
            </IconButton>
          )}
          {isDocked && onUndock && (
            <IconButton
              aria-label="Undock from sidebar"
              title="Undock from sidebar"
              variant="ghost"
              size="sm"
              onClick={onUndock}
            >
              {'→'}
            </IconButton>
          )}
          <IconButton
            aria-label="Close video"
            title="Close video"
            variant="ghost"
            size="sm"
            onClick={onClose}
          >
            {'✕'}
          </IconButton>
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
          <PanelMessage>
            {callState === 'creating' ? 'Starting call…' : 'Joining call…'}
          </PanelMessage>
        )}

        {callState === 'error' && (
          <PanelMessage tone="danger">
            <div className="mb-3">{error}</div>
            <Button variant="primary" onClick={() => startCall()}>Try Again</Button>
          </PanelMessage>
        )}

        {callState === 'idle' && (
          <PanelMessage>
            {hasActiveCall && activeCallSessionId ? (
              <>
                <div className="mb-3">A call is in progress on this document.</div>
                <Button variant="primary" onClick={() => joinCall(activeCallSessionId)}>
                  Join Call
                </Button>
              </>
            ) : (
              <>
                <div className="mb-3">
                  Start a video call with collaborators on this document.
                </div>
                {/* Wrap: Button's onClick passes the MouseEvent and startCall
                    takes an options bag — don't let the event leak into the
                    options position. */}
                <Button variant="primary" onClick={() => startCall()}>
                  Start Call
                </Button>
              </>
            )}
          </PanelMessage>
        )}
      </div>
    </div>
  );
}
