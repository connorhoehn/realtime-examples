// frontend/src/components/doc-editor/VideoCallPanel.tsx
//
// Side panel for video calling within the document editor.
// Backend: live-video-streaming via @connorhoehn/lvs-react WHIP/WHEP hooks.
// UI: ui-components video primitives (HangoutLayout / StreamVideo / CallControls).
//
// THEMING: the panel scopes itself with `data-theme="dark"`. Call chrome is
// dark by convention even in a light document, and ui-components 2.105.0
// made the token palette scope-aware — so a wrapper flips every token
// underneath it and the whole subtree can use ordinary token utilities.
// That replaces the hand-rolled hex palette this file used to carry
// (#111827 / #374151 / #9ca3af …), which drifted from the design system
// and could not follow it.
//
// TILES: `HangoutLayout` (ui-components' Meet/Teams-style tile composite)
// replaces the former hand-rolled `ScreenShareTile` + `VideoGrid` pairing.
// It is purely presentational — same as `VideoGrid` before it, it just
// takes pre-rendered `videoElement`/`screenElement` nodes — so the lvs-react
// session backend (`SessionMember[]`) is untouched; only the tile
// compositing moved into the composite. When any participant supplies a
// `screenElement`, HangoutLayout auto-flips to spotlight mode and promotes
// it to the main slot while the sharer's camera stays in the filmstrip,
// which is what the old manual PIP-in-screen-tile logic was doing by hand.
// `WrappedLVSHangoutLayout` (`@connorhoehn/ui-components/integrations/
// realtime-modules`) was considered and rejected: it drives
// `useLVSHangout` from `@connorhoehn/realtime-modules/client/video`, a
// different LVS integration than the `@connorhoehn/lvs-react` session this
// panel is deliberately pinned to (see the vite.config.ts header comment on
// the two divergent LVS paths) — adopting it would swap the call backend,
// not just the styling.
//
// Tailwind v4 runs a real build here (`@tailwindcss/vite`, see
// vite.config.ts) — arbitrary-value utilities compile fine — so the
// remaining inline styles are gone in favour of token classes.

import { useCallback, useState, useMemo, useRef, useEffect } from 'react';
import type { DocumentMeta } from '../../types/document';
import { useVideoCall } from '../../hooks/useVideoCall';
import {
  LVSHangoutSessionProvider,
  useLVSHangoutShared,
  type SessionMember,
} from '@connorhoehn/lvs-react';
import {
  HangoutLayout,
  CallControls,
  StreamVideo,
  useActiveSpeaker,
  type HangoutLayoutParticipant,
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

/** Split the flat lvs-react member list into HangoutLayout's local/remote
 *  shape, wiring each member's camera (and screen, if sharing) stream into
 *  pre-rendered `videoElement`/`screenElement` nodes. HangoutLayout uses
 *  `screenElement` to auto-promote a share into the spotlight slot — no
 *  manual PIP compositing needed here any more. */
function toHangoutParticipants(members: SessionMember[]): {
  localParticipant: HangoutLayoutParticipant | null;
  remoteParticipants: HangoutLayoutParticipant[];
} {
  let localParticipant: HangoutLayoutParticipant | null = null;
  const remoteParticipants: HangoutLayoutParticipant[] = [];

  for (const m of members) {
    const participant: HangoutLayoutParticipant = {
      id: m.participantId,
      displayName: m.displayName || m.userId || m.participantId,
      isLocal: m.isSelf,
      videoElement: m.streams[0] ? (
        // Local video must stay muted or the user hears themselves.
        <StreamVideo stream={m.streams[0]} muted={m.isSelf} />
      ) : undefined,
      screenElement: m.screenStream ? (
        // Screen content is letterboxed, not cropped — `object-contain`
        // keeps shared slides/code readable where object-cover would clip.
        <StreamVideo stream={m.screenStream} muted className="h-full w-full object-contain" />
      ) : undefined,
    };
    if (m.isSelf) {
      localParticipant = participant;
    } else {
      remoteParticipants.push(participant);
    }
  }

  return { localParticipant, remoteParticipants };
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

  const { localParticipant, remoteParticipants } = useMemo(
    () => toHangoutParticipants(members),
    [members],
  );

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
      <div className="p-2">
        <HangoutLayout
          participants={remoteParticipants}
          localParticipant={localParticipant}
          activeSpeakerId={activeSpeakerId}
        />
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

      <div className="pt-0.5 pb-1 text-center text-xs text-text-tertiary">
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
          // Mount the shared LVS session ONCE at this boundary so the tile
          // layout and controls all read the same session.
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
