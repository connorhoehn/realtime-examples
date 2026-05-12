// frontend/src/components/hangout/HangoutOverlay.tsx
//
// Free-floating hangout widget mounted in the app shell.
// Lets a user start/join a hangout from anywhere in the app, independent
// of any document. Uses CallWidget from @connorhoehn/ui-components/video
// for the UI and useVideoCall / useHangoutEmbed for the call lifecycle.
//
// Backend: hits the same /api/video/sessions/* endpoints as the document
// editor's VideoCallPanel, just with a global sentinel documentId so the
// session doesn't collide with any real doc.

import { useState, useMemo, useCallback, useEffect } from 'react';
import {
  CallWidget,
  type CallWidgetState,
  type CallWidgetParticipant,
} from '@connorhoehn/ui-components/video';
import { useVideoCall } from '../../hooks/useVideoCall';
import { useHangoutEmbed } from '../../lib/video/useHangoutEmbed';
import { useIdentityContext } from '../../contexts/IdentityContext';

const GLOBAL_HANGOUT_ID = 'global-hangout';

interface HangoutSessionProps {
  stageToken: string;
  participantId: string;
  userId: string;
  displayName: string;
  onEnd: () => void;
  minimized: boolean;
  onToggleMinimize: () => void;
}

function HangoutSession({
  stageToken,
  participantId,
  userId,
  displayName,
  onEnd,
  minimized,
  onToggleMinimize,
}: HangoutSessionProps) {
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
  } = useHangoutEmbed({ stageToken, userId, participantId });

  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOn, setIsCameraOn] = useState(true);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    if (!isJoined) return;
    const start = Date.now();
    const t = setInterval(() => setDuration(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [isJoined]);

  const localParticipant = participants.find(p => p.isLocal);
  const remoteParticipants = participants.filter(p => !p.isLocal);

  const widgetLocal = useMemo<CallWidgetParticipant | undefined>(() => {
    if (!localParticipant) {
      return {
        id: participantId,
        displayName,
        videoStream: null,
      };
    }
    return {
      id: localParticipant.participantId,
      displayName,
      videoStream: localParticipant.streams[0] ?? null,
    };
  }, [localParticipant, participantId, displayName]);

  // Filter out "ghost" remote participants — those that the SFU emitted a
  // producer.added event for but never delivered media for. Almost always
  // these are our OWN producers: the @local-ivs Stage token doesn't carry
  // the WHIP-assigned participantId as a JWT claim, so the shim can't
  // recognize its own producers and counts them as remotes. Real remotes
  // always have at least one stream within a couple seconds of joining.
  const widgetRemote = useMemo<CallWidgetParticipant[]>(() =>
    remoteParticipants
      .filter(p => p.streams.length > 0)
      .map(p => ({
        id: p.participantId,
        displayName: p.userId,
        videoStream: p.streams[0] ?? null,
        isMuted: false,
      })),
  [remoteParticipants]);

  const handleEnd = useCallback(() => {
    leave();
    onEnd();
  }, [leave, onEnd]);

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

  const widgetState: CallWidgetState = error ? 'ended'
    : !isJoined ? 'connecting'
    : 'active';

  return (
    <CallWidget
      state={widgetState}
      mode="video"
      participants={widgetRemote}
      localParticipant={widgetLocal}
      duration={duration}
      isMuted={isMuted}
      isCameraOn={isCameraOn}
      isScreenSharing={isScreenSharing}
      onEndCall={handleEnd}
      onToggleMute={handleToggleMute}
      onToggleCamera={handleToggleCamera}
      onToggleScreenShare={handleToggleScreenShare}
      onMinimize={onToggleMinimize}
      minimized={minimized}
      position="bottom-right"
      draggable
    />
  );
}

export interface HangoutOverlayProps {
  open: boolean;
  onClose: () => void;
  sendMessage: (msg: Record<string, unknown>) => void;
}

/**
 * Renders nothing when `open` is false. When opened, kicks off a global
 * hangout session and surfaces it as a floating CallWidget that stays
 * visible across route changes (mounted at the AppLayout level).
 */
export function HangoutOverlay({ open, onClose, sendMessage }: HangoutOverlayProps) {
  const { idToken, displayName } = useIdentityContext();
  const [minimized, setMinimized] = useState(false);

  const {
    callState,
    stageToken,
    participantId,
    userId: callUserId,
    error,
    startCall,
    endCall,
  } = useVideoCall({
    documentId: GLOBAL_HANGOUT_ID,
    // findOrCreate makes platform-api hand back the existing active session
    // for the `global-hangout` lobby instead of creating a new SFU channel
    // every click. That's what lets a second browser (or incognito tab)
    // join the same call the first user started.
    findOrCreate: true,
    idToken,
    meta: null,
    updateMeta: () => { /* hangout is not document-scoped */ },
    sendMessage,
    displayName,
  });

  // Kick off the call when the overlay is opened.
  useEffect(() => {
    if (open && callState === 'idle') {
      void startCall();
    }
  }, [open, callState, startCall]);

  // If the session create/join fails (e.g. platform-api unreachable), close
  // the overlay so the user can retry. The error is surfaced via console.
  useEffect(() => {
    if (open && callState === 'error') {
      console.error('[HangoutOverlay] call failed:', error);
      const t = setTimeout(() => onClose(), 1500);
      return () => clearTimeout(t);
    }
  }, [open, callState, error, onClose]);

  const handleEnd = useCallback(() => {
    void endCall();
    onClose();
    setMinimized(false);
  }, [endCall, onClose]);

  if (!open) return null;

  // Active call — defer to HangoutSession (mounts useHangoutEmbed only
  // once we have a valid stage token, so we don't grab camera prematurely).
  if (callState === 'active' && stageToken && participantId && callUserId) {
    return (
      <HangoutSession
        stageToken={stageToken}
        participantId={participantId}
        userId={callUserId}
        displayName={displayName}
        onEnd={handleEnd}
        minimized={minimized}
        onToggleMinimize={() => setMinimized(m => !m)}
      />
    );
  }

  // Pre-join phase — show CallWidget in 'connecting' state so the user
  // sees activity and can cancel.
  const widgetState: CallWidgetState =
    callState === 'error' ? 'ended'
    : callState === 'creating' || callState === 'joining' ? 'connecting'
    : 'idle';

  if (widgetState === 'idle') return null;

  return (
    <CallWidget
      state={widgetState}
      mode="video"
      participants={[]}
      localParticipant={{ id: 'local', displayName, videoStream: null }}
      callerName={error ?? undefined}
      onEndCall={handleEnd}
      onDecline={handleEnd}
      position="bottom-right"
      draggable
    />
  );
}

export default HangoutOverlay;
