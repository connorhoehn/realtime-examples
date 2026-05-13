// frontend/src/components/hangout/HangoutOverlay.tsx
//
// Free-floating hangout widget mounted in the app shell. Two responsibilities:
//   1. Manages the local call lifecycle (start/join/leave) via useVideoCall
//      + useHangoutEmbed against a stable `global-hangout` lobby name.
//   2. Broadcasts a call-invite event over the gateway WebSocket when the
//      call transitions to active, so other connected sessions surface an
//      incoming-call banner and can click Join to land in the same lobby.
//
// The actual hangout video grid is rendered via @connorhoehn/ui-components's
// HangoutLayout passed into CallWidget's `layoutComponent` slot — so the
// widget handles drag/minimize/controls while HangoutLayout owns the
// multi-person geometry (active speaker spotlight when sharing screen,
// 1 / 2 / 2x2 / 3x3 grid otherwise).

import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  CallWidget,
  HangoutLayout,
  type CallWidgetState,
  type CallWidgetParticipant,
  type HangoutLayoutParticipant,
} from '@connorhoehn/ui-components/video';
import { useVideoCall } from '../../hooks/useVideoCall';
import { useHangoutEmbed } from '../../lib/video/useHangoutEmbed';
import { useActiveSpeaker } from '@connorhoehn/ui-components/video';
import { useIdentityContext } from '../../contexts/IdentityContext';
import type { GatewayMessage } from '../../types/gateway';

/** Sentinel lobby name used by the broadcast 📞 Hangout header button. */
export const GLOBAL_HANGOUT_ID = 'global-hangout';

// Helper: wire a MediaStream into a <video> ref and yield the element for the
// HangoutLayout `videoElement` slot. Manages the imperative srcObject set
// outside the render loop (React doesn't pass MediaStream through the DOM
// attribute system).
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
      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
    />
  );
}

interface HangoutSessionProps {
  stageToken: string;
  participantId: string;
  userId: string;
  displayName: string;
  callId: string;
  /** Lobby this session is in — included in the invite payload so receivers
   * know which room to join. */
  lobbyName: string;
  /** When populated, the invite is delivered ONLY to those users' tabs
   * (1-element = 1:1 ring; N-element = group call). Empty = broadcast to
   * every session (ambient hangout). */
  targetUserIds: string[];
  /** Display names paired with targetUserIds — used to compose the caller-
   * side "Calling Alice…" / "Calling Alice & Bob…" / "Calling 3 people…"
   * status text. Length should match targetUserIds when provided. */
  targetDisplayNames: string[];
  onEnd: () => void;
  /** Fired alongside onEnd when the 30s ring timeout elapses without any
   * callee joining. Lets the parent show a "<names> didn't answer" toast. */
  onCalleeNoAnswer?: (label: string) => void;
  minimized: boolean;
  onToggleMinimize: () => void;
  sendMessage: (msg: Record<string, unknown>) => void;
}

/**
 * Compose the user-facing ringing label from a list of display names.
 *   []                 → ''
 *   ['Alice']          → 'Alice'
 *   ['Alice', 'Bob']   → 'Alice & Bob'
 *   ['A', 'B', 'C']    → '3 people'
 */
function composeRingingLabel(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names.length} people`;
}

function HangoutSession({
  stageToken,
  participantId,
  userId,
  displayName,
  callId,
  lobbyName,
  targetUserIds,
  targetDisplayNames,
  onEnd,
  onCalleeNoAnswer,
  minimized,
  onToggleMinimize,
  sendMessage,
}: HangoutSessionProps) {
  const isTargeted = targetUserIds.length > 0;
  const ringingLabel = composeRingingLabel(targetDisplayNames);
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

  // Broadcast a call invite EXACTLY ONCE per call (on first transition to
  // joined). Other connected sessions filter by callerId and surface a
  // CallStartedBanner. Receivers can click Join to enter the same lobby.
  const invitedRef = useRef(false);
  useEffect(() => {
    if (!isJoined || invitedRef.current) return;
    invitedRef.current = true;
    try {
      sendMessage({
        service: 'call',
        action: 'invite',
        data: {
          callId,
          lobbyName,
          callerId: userId,
          callerName: displayName,
          // When non-empty, gateway routes only to those users' tabs.
          // When empty, gateway broadcasts to everyone else (ambient).
          ...(isTargeted ? { targetUserIds } : {}),
        },
      });
    } catch (e) {
      console.warn('[HangoutSession] invite send failed', e);
    }
  }, [isJoined, callId, userId, displayName, sendMessage, lobbyName, isTargeted, targetUserIds]);

  const localParticipant = participants.find(p => p.isLocal);
  const remoteParticipants = participants.filter(p => !p.isLocal);

  // Filter "ghost" remotes (no stream attached) — typically the user's own
  // producers re-emitted because the JWT doesn't carry the SFU's
  // whip-<timestamp> participantId. Real remotes always have streams.
  const realRemoteParticipants = useMemo(
    () => remoteParticipants.filter(p => p.streams.length > 0),
    [remoteParticipants],
  );

  // Targeted-call ringing timeout. For targeted (1:1 or group) calls only,
  // if no callee has joined within 30s, auto-end so the caller's "Calling X…"
  // doesn't hang forever. Ambient/broadcast hangouts have no timeout — the
  // caller can sit alone in the lobby indefinitely.
  const TARGETED_RING_TIMEOUT_MS = 30_000;
  useEffect(() => {
    if (!isTargeted) return;
    if (!isJoined) return;
    if (realRemoteParticipants.length > 0) return;
    const t = setTimeout(() => {
      console.info('[HangoutSession] targeted call timed out — no answer');
      onCalleeNoAnswer?.(ringingLabel);
      onEnd();
    }, TARGETED_RING_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [isTargeted, ringingLabel, isJoined, realRemoteParticipants.length, onEnd, onCalleeNoAnswer]);

  const { activeSpeakerId } = useActiveSpeaker({
    participants: [
      ...(localParticipant ? [{ participantId: localParticipant.participantId, streams: localParticipant.streams }] : []),
      ...realRemoteParticipants.map(p => ({ participantId: p.participantId, streams: p.streams })),
    ],
  });

  // Build layout participants. ParticipantTile is purely presentational —
  // we pre-render <video> elements with srcObject attached.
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
    () => realRemoteParticipants.map(p => ({
      id: p.participantId,
      displayName: p.userId,
      videoElement: p.streams[0] ? <StreamVideo stream={p.streams[0]} /> : undefined,
    })),
    [realRemoteParticipants],
  );

  // If anyone is screen-sharing, surface that as the spotlight content.
  const screenSharer = participants.find(p => p.screenStream);
  const spotlightContent = screenSharer?.screenStream
    ? <StreamVideo stream={screenSharer.screenStream} muted={screenSharer.isLocal} />
    : undefined;

  // CallWidget still needs CallWidgetParticipant[] for its own controls
  // logic (mute/camera display, "X in call" count) — strip it down.
  const widgetLocal = useMemo<CallWidgetParticipant>(() => ({
    id: localParticipant?.participantId ?? participantId,
    displayName,
    videoStream: localParticipant?.streams[0] ?? null,
  }), [localParticipant, participantId, displayName]);

  const widgetRemote = useMemo<CallWidgetParticipant[]>(
    () => realRemoteParticipants.map(p => ({
      id: p.participantId,
      displayName: p.userId,
      videoStream: p.streams[0] ?? null,
      isMuted: false,
    })),
    [realRemoteParticipants],
  );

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
      // Drop in the multi-person layout. CallWidget keeps the chrome
      // (drag/minimize/controls); HangoutLayout owns the inner geometry.
      // When this is a targeted 1:1 call and the callee hasn't joined yet,
      // overlay a "Calling <name>..." status pill so the caller knows the
      // invite went out and is awaiting acceptance.
      layoutComponent={
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>
          <HangoutLayout
            participants={layoutRemotes}
            localParticipant={layoutLocal}
            mode="auto"
            activeSpeakerId={activeSpeakerId}
            spotlightContent={spotlightContent}
          />
          {isTargeted && realRemoteParticipants.length === 0 && (
            <div
              style={{
                position: 'absolute',
                top: 12,
                left: '50%',
                transform: 'translateX(-50%)',
                padding: '6px 12px',
                borderRadius: 9999,
                background: 'rgba(0, 0, 0, 0.65)',
                color: 'white',
                fontSize: 13,
                fontWeight: 500,
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
              }}
            >
              Calling {ringingLabel || 'user'}…
            </div>
          )}
        </div>
      }
    />
  );
}

export interface HangoutOverlayProps {
  open: boolean;
  onClose: () => void;
  sendMessage: (msg: Record<string, unknown>) => void;
  /** Gateway message-bus registrar — used to listen for decline events
   * routed back from the callee so the caller's overlay can close
   * immediately instead of waiting for the 30s ring timeout. */
  onMessage?: (handler: (msg: GatewayMessage) => void) => () => void;
  /** Lobby name to create-or-join. Default = the global ambient hangout. For
   * direct 1:1 calls, pass `dm:${[callerId, calleeId].sort().join(':')}`;
   * for group calls, include every participantId in the sorted list so
   * everyone's findOrCreate lands in the same SFU channel. */
  lobbyName?: string;
  /** When non-empty, the invite is delivered only to those users' tabs.
   * 1-element = 1:1 ring; N-element = group call. Empty = broadcast. */
  targetUserIds?: string[];
  /** Display names paired with targetUserIds — drives the caller-side
   * "Calling Alice…" / "Calling Alice & Bob…" / "Calling 3 people…"
   * indicator. Ignored when targetUserIds is empty. */
  targetDisplayNames?: string[];
  /** Called when the 30s ring timeout fires without any callee joining.
   * Parent typically surfaces a "<label> didn't answer" toast. */
  onCalleeNoAnswer?: (label: string) => void;
  /** Called when a callee explicitly declines the invite. Parent typically
   * surfaces a "<label> declined" toast. */
  onCalleeDeclined?: (label: string) => void;
}

/**
 * Renders nothing when `open` is false. When opened, kicks off a hangout
 * session (broadcast or targeted) and surfaces it as a floating CallWidget
 * that stays visible across route changes (mounted at the AppLayout level).
 */
export function HangoutOverlay({
  open,
  onClose,
  sendMessage,
  onMessage,
  lobbyName = GLOBAL_HANGOUT_ID,
  targetUserIds = [],
  targetDisplayNames = [],
  onCalleeNoAnswer,
  onCalleeDeclined,
}: HangoutOverlayProps) {
  const isTargeted = targetUserIds.length > 0;
  const ringingLabel = composeRingingLabel(targetDisplayNames);
  const { idToken, displayName } = useIdentityContext();
  const [minimized, setMinimized] = useState(false);
  // Stable callId per overlay-open session — used to dedup invite broadcasts
  // and correlate accept/decline events.
  const [callId] = useState(() => `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const {
    callState,
    stageToken,
    participantId,
    userId: callUserId,
    error,
    startCall,
    endCall,
  } = useVideoCall({
    documentId: lobbyName,
    findOrCreate: true,
    idToken,
    meta: null,
    updateMeta: () => { /* hangout is not document-scoped */ },
    sendMessage,
    displayName,
  });

  useEffect(() => {
    if (open && callState === 'idle') {
      void startCall();
    }
  }, [open, callState, startCall]);

  useEffect(() => {
    if (open && callState === 'error') {
      console.error('[HangoutOverlay] call failed:', error);
      const t = setTimeout(() => onClose(), 1500);
      return () => clearTimeout(t);
    }
  }, [open, callState, error, onClose]);

  const handleEnd = useCallback(() => {
    void endCall();
    // Tell the rest of the room the call ended — banner can auto-dismiss.
    // Targeted calls send `ended` only to those users; broadcast fan-outs.
    try {
      sendMessage({
        service: 'call',
        action: 'ended',
        data: {
          callId,
          callerId: callUserId,
          lobbyName,
          ...(isTargeted ? { targetUserIds } : {}),
        },
      });
    } catch (_) { /* */ }
    onClose();
    setMinimized(false);
  }, [endCall, onClose, sendMessage, callId, callUserId, lobbyName, isTargeted, targetUserIds]);

  // Listen for decline events routed back from any callee. When this overlay
  // is the original caller (targeted) and the matching callId is declined,
  // close immediately instead of waiting for the 30s timeout. For group
  // calls, a single decline still closes the call — keeps the UX simple;
  // refine later if "partial accept" semantics are wanted.
  useEffect(() => {
    if (!onMessage) return;
    if (!isTargeted) return;
    const unregister = onMessage((msg) => {
      if ((msg as unknown as { type?: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action?: string; data?: Record<string, unknown> };
      if (m.action !== 'declined') return;
      const data = m.data ?? {};
      if (typeof data.callId !== 'string' || data.callId !== callId) return;
      console.info('[HangoutOverlay] callee declined — closing overlay');
      onCalleeDeclined?.(ringingLabel);
      handleEnd();
    });
    return unregister;
  }, [onMessage, isTargeted, ringingLabel, callId, handleEnd, onCalleeDeclined]);

  if (!open) return null;

  if (callState === 'active' && stageToken && participantId && callUserId) {
    return (
      <HangoutSession
        stageToken={stageToken}
        participantId={participantId}
        userId={callUserId}
        displayName={displayName}
        callId={callId}
        lobbyName={lobbyName}
        targetUserIds={targetUserIds}
        targetDisplayNames={targetDisplayNames}
        onEnd={handleEnd}
        onCalleeNoAnswer={onCalleeNoAnswer}
        minimized={minimized}
        onToggleMinimize={() => setMinimized(m => !m)}
        sendMessage={sendMessage}
      />
    );
  }

  const widgetState: CallWidgetState =
    callState === 'error' ? 'ended'
    : callState === 'creating' || callState === 'joining' ? 'connecting'
    : 'idle';

  if (widgetState === 'idle') return null;

  // While creating/joining a targeted call, surface "Calling <label>..." in
  // the widget chrome via callerName so Frank sees feedback before Carol's
  // tab even fires its accept event.
  const pendingCallerName = isTargeted && ringingLabel
    ? `Calling ${ringingLabel}…`
    : (error ?? undefined);

  return (
    <CallWidget
      state={widgetState}
      mode="video"
      participants={[]}
      localParticipant={{ id: 'local', displayName, videoStream: null }}
      callerName={pendingCallerName}
      onEndCall={handleEnd}
      onDecline={handleEnd}
      position="bottom-right"
      draggable
    />
  );
}

export default HangoutOverlay;
