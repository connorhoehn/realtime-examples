// frontend/src/components/doc-editor/call/DocumentCallMediaSession.tsx
//
// The document call's media: one LVS session (WHIP/WHEP via
// `LVSHangoutSessionProvider`, SPEC §0 — unchanged transport), mounted by the
// controller beside the app while the call is joined. It renders nothing. It
// reports the session back up as RM's `DocumentCallMediaBinding` (members with
// their streams passed through, speaker, mic/camera/share controls), which is
// what `useDocumentCall` merges into its participants and what the dock draws.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LVSHangoutSessionProvider, useLVSHangoutShared, type SessionMember } from '@connorhoehn/lvs-react';
import { useActiveSpeaker } from '@connorhoehn/ui-components/video';
import type { DocumentCallMediaBinding } from '@connorhoehn/realtime-modules/client/video';
import { useMediaEffectsContextOptional } from '../../../contexts/MediaEffectsContext';
import { usePublishCallIdentity } from '../../../hooks/useCallIdentity';

/** What the dock needs beyond RM's binding: the tracks, and the effects swap. */
export interface DocumentCallMediaReport extends DocumentCallMediaBinding {
  /** The raw LVS members, by user id — `members[].stream` for tiles. */
  lvsMembers: SessionMember[];
  replaceLocalVideoTrack?: (track: MediaStreamTrack) => Promise<boolean>;
  error: string | null;
}

export interface DocumentCallMediaSessionProps {
  stageToken: string;
  participantId: string;
  userId: string;
  sessionId: string | null;
  /** The call's own mic/camera state (RM `self`): the LVS session is made to match it. */
  desired: { audioOn: boolean; cameraOn: boolean };
  onReport: (report: DocumentCallMediaReport | null) => void;
}

export function DocumentCallMediaSession({ stageToken, participantId, userId, sessionId, desired, onReport }: DocumentCallMediaSessionProps) {
  // Stable getAuthToken reading the freshest token (hub#1287 pattern — see VideoCallPanel).
  const tokenRef = useRef(stageToken);
  useEffect(() => { tokenRef.current = stageToken; }, [stageToken]);
  const getAuthToken = useCallback(() => tokenRef.current, []);
  // The shared effects engine processes the outgoing camera, as in the overlay.
  const effects = useMediaEffectsContextOptional();
  const effectsRef = useRef(effects);
  useEffect(() => { effectsRef.current = effects; }, [effects]);
  const transformVideoTrack = useMemo(() => (track: MediaStreamTrack) => effectsRef.current?.attach(track) ?? track, []);
  usePublishCallIdentity({ participantId, sessionId });
  return (
    <LVSHangoutSessionProvider opts={{ stageToken, userId, participantId, getAuthToken, transformVideoTrack }}>
      <MediaBridge onReport={onReport} desired={desired} />
    </LVSHangoutSessionProvider>
  );
}

function MediaBridge({ onReport, desired }: { onReport: DocumentCallMediaSessionProps['onReport']; desired: DocumentCallMediaSessionProps['desired'] }) {
  const lvs = useLVSHangoutShared();
  const { activeSpeakerId } = useActiveSpeaker({ participants: lvs.members });
  const speakerUserId = lvs.members.find((m) => m.participantId === activeSpeakerId)?.userId ?? null;
  const { toggleMute, setCameraEnabled, startScreenShare, stopScreenShare, replaceLocalVideoTrack, leave } = lvs;

  useEffect(() => {
    onReport({
      connectionState: lvs.connectionState,
      members: lvs.members.map((m) => ({
        userId: m.userId ?? m.participantId,
        participantId: m.participantId,
        displayName: m.displayName,
        // Only our own tracks say whether mic/camera are on; a remote's
        // received track stays "live" when they turn it off, so their state
        // comes from call signalling (participant-state), not from here.
        ...(m.isSelf ? {
          cameraOn: m.streams.some((s) => s.getVideoTracks().some((t) => t.enabled && t.readyState === 'live')),
          audioOn: m.streams.some((s) => s.getAudioTracks().some((t) => t.enabled && t.readyState === 'live')),
        } : {}),
        screenSharing: !!m.screenStream,
        lvs: m,
      })),
      lvsMembers: lvs.members,
      activeSpeakerUserId: speakerUserId,
      setMicEnabled: (on: boolean) => toggleMute(!on),
      setCameraEnabled,
      startScreenShare: () => startScreenShare(),
      stopScreenShare,
      replaceLocalVideoTrack,
      error: lvs.error,
    });
  }, [onReport, lvs.connectionState, lvs.members, lvs.error, speakerUserId, toggleMute, setCameraEnabled, startScreenShare, stopScreenShare, replaceLocalVideoTrack]);

  // The session publishes mic and camera as it joins; the call may have been
  // joined with either off (the popover's Camera off, Audio mode). Apply the
  // call's state once joined and on every change, so what peers receive is
  // what the controls say.
  // Only once the join's publish has settled (connected, and LVS lists our
  // own seat with its stream): toggling earlier made LVS re-acquire and
  // publish a second camera connection, and effects swaps reached only one.
  // And only when the state actually differs — no redundant republish.
  const selfPublished = lvs.members.some((m) => m.isSelf && m.streams.length > 0);
  const publishSettled = lvs.isJoined && lvs.connectionState === 'connected' && selfPublished;
  useEffect(() => {
    if (!publishSettled || lvs.isCameraEnabled === desired.cameraOn) return;
    void setCameraEnabled(desired.cameraOn);
  }, [publishSettled, lvs.isCameraEnabled, desired.cameraOn, setCameraEnabled]);
  useEffect(() => {
    if (!publishSettled) return;
    toggleMute(!desired.audioOn);
  }, [publishSettled, desired.audioOn, toggleMute]);

  // An applied effect gives the engine a new output track: publish it (the
  // same swap the overlay does), so peers see the filter and background.
  const effects = useMediaEffectsContextOptional();
  const swapped = useRef<MediaStreamTrack | null>(null);
  const outputTrack = effects?.outputTrack ?? null;
  const [swapRetry, setSwapRetry] = useState(0);
  const publishedVideo = lvs.members.find((m) => m.isSelf)?.streams[0]?.getVideoTracks()[0] ?? null;
  useEffect(() => {
    if (!lvs.isJoined || !outputTrack || swapped.current === outputTrack) return;
    // First output while effects are off: it IS the raw camera that joined —
    // already on the wire. Republishing it would make LVS stop the previous
    // track (the camera the pipeline reads). Later outputs always swap: the
    // self tile shows the new track before the sender does, so "same as the
    // self stream" is no proof it is published.
    if (swapped.current === null && outputTrack === publishedVideo) { swapped.current = outputTrack; return; }
    let cancelled = false;
    void replaceLocalVideoTrack(outputTrack).then((ok) => {
      if (cancelled) return;
      if (ok) { swapped.current = outputTrack; return; }
      // The sender was not ready (camera just enabled, renegotiating): try again shortly.
      setTimeout(() => { if (!cancelled) setSwapRetry((n) => n + 1); }, 500);
    });
    return () => { cancelled = true; };
  }, [outputTrack, publishedVideo, lvs.isJoined, lvs.isCameraEnabled, replaceLocalVideoTrack, swapRetry]);

  // Leaving the call unmounts this: release the channel and clear the report.
  useEffect(() => () => { leave(); onReport(null); }, [leave, onReport]);
  return null;
}

export default DocumentCallMediaSession;
