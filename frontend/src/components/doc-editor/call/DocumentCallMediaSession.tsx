// frontend/src/components/doc-editor/call/DocumentCallMediaSession.tsx
//
// The document call's media: one LVS session (WHIP/WHEP via
// `LVSHangoutSessionProvider`, SPEC §0 — unchanged transport), mounted by the
// controller beside the app while the call is joined. It renders nothing. It
// reports the session back up as RM's `DocumentCallMediaBinding` (members with
// their streams passed through, speaker, mic/camera/share controls, and who
// may publish), which is what `useDocumentCall` merges into its participants
// and what the dock draws. Telling the user about a revoke or a grant is the
// controller's, from `useDocumentCall`'s own publish state.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LVSHangoutSessionProvider, useLVSHangoutShared, type SessionMember } from '@connorhoehn/lvs-react';
import { useActiveSpeaker } from '@connorhoehn/ui-components/video';
import { tokenAttributes, type DocumentCallMediaBinding } from '@connorhoehn/realtime-modules/client/video';
import { useMediaEffectsContextOptional } from '../../../contexts/MediaEffectsContext';
import { usePublishCallIdentity } from '../../../hooks/useCallIdentity';
import { useStageTokenProvider } from '../../../hooks/useStageTokenProvider';
import { useOptionalIdentity } from '../../../contexts/IdentityContext';
import { getPlatformIdToken } from '../../../api/platformAuth';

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
  /** The call's lobby (platform-api `lobbyName`): token refreshes name it. */
  lobbyName: string | null;
  /** The call's own mic/camera state (RM `self`): the LVS session is made to match it. */
  desired: { audioOn: boolean; cameraOn: boolean };
  onReport: (report: DocumentCallMediaReport | null) => void;
}

export function DocumentCallMediaSession({ stageToken, participantId, userId, sessionId, lobbyName, desired, onReport }: DocumentCallMediaSessionProps) {
  // Stable getAuthToken (hub#1287): the join token, refreshed through
  // platform-api before it expires and after a publish grant.
  const idToken = useOptionalIdentity()?.idToken ?? getPlatformIdToken();
  const { getAuthToken } = useStageTokenProvider({ stageToken, sessionId, lobbyName, participantId, idToken });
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

function withAttributes(value: unknown): { attributes?: Record<string, string> } {
  const attributes = tokenAttributes(value);
  return attributes ? { attributes } : {};
}

function MediaBridge({ onReport, desired }: { onReport: DocumentCallMediaSessionProps['onReport']; desired: DocumentCallMediaSessionProps['desired'] }) {
  const lvs = useLVSHangoutShared();
  const { activeSpeakerId } = useActiveSpeaker({ participants: lvs.members });
  const speakerUserId = lvs.members.find((m) => m.participantId === activeSpeakerId)?.userId ?? null;
  const { toggleMute, setCameraEnabled, startScreenShare, stopScreenShare, replaceLocalVideoTrack, leave } = lvs;
  // Who may publish: lvs-react has already stopped the camera and mic when
  // LVS revoked us, and starts them again only through startPublishing().
  const publishRevoked = lvs.publishRevoked ?? false;
  const publishRevokedReason = lvs.publishRevokedReason ?? null;
  const canPublish = lvs.canPublish ?? !publishRevoked;
  const lvsStartPublishing = lvs.startPublishing;
  const startPublishing = useCallback(
    () => (lvsStartPublishing ? lvsStartPublishing() : Promise.resolve(false)),
    [lvsStartPublishing],
  );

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
        publishRevoked: m.publishRevoked === true,
        // String-valued token attributes only (RM's member shape); none, no field.
        ...withAttributes(m.attributes),
        lvs: m,
      })),
      lvsMembers: lvs.members,
      activeSpeakerUserId: speakerUserId,
      setMicEnabled: (on: boolean) => toggleMute(!on),
      setCameraEnabled,
      startScreenShare: () => startScreenShare(),
      stopScreenShare,
      replaceLocalVideoTrack,
      canPublish,
      publishRevoked,
      publishRevokedReason,
      startPublishing,
      error: lvs.error,
    });
  }, [onReport, lvs.connectionState, lvs.members, lvs.error, speakerUserId, toggleMute, setCameraEnabled, startScreenShare, stopScreenShare, replaceLocalVideoTrack, canPublish, publishRevoked, publishRevokedReason, startPublishing]);

  // ONE owner of the camera track. The join publishes mic and camera (through
  // transformVideoTrack, so the published track is already the effects
  // output). After that, exactly one operation at a time changes what is on
  // the wire: turning the camera on/off to match the call's state, or swapping
  // in a new effects output. Two independent effects used to race each
  // other's unpublish/publish right after join and left a second camera
  // publisher behind.
  const selfPublished = lvs.members.some((m) => m.isSelf && m.streams.length > 0);
  const publishSettled = lvs.isJoined && lvs.connectionState === 'connected' && selfPublished;
  const effects = useMediaEffectsContextOptional();
  const outputTrack = effects?.outputTrack ?? null;
  const publishedVideo = lvs.members.find((m) => m.isSelf)?.streams[0]?.getVideoTracks()[0] ?? null;
  /** The effects output currently on the wire (null until the first one is known). */
  const swapped = useRef<MediaStreamTrack | null>(null);
  const busy = useRef(false);
  const [tick, setTick] = useState(0);
  const again = useCallback((delayMs = 0) => { setTimeout(() => setTick((n) => n + 1), delayMs); }, []);
  useEffect(() => {
    if (!publishSettled || busy.current) return;
    const run = (op: () => Promise<unknown>, retryMs = 0) => {
      busy.current = true;
      void op().catch(() => false).then((ok) => { busy.current = false; again(ok === false ? retryMs : 0); });
    };
    // 1. Camera state follows the call's controls.
    if (lvs.isCameraEnabled !== desired.cameraOn) {
      // Turning it on republishes through transformVideoTrack (the current effects output).
      if (desired.cameraOn) swapped.current = null;
      run(() => Promise.resolve(setCameraEnabled(desired.cameraOn)));
      return;
    }
    if (!desired.cameraOn || !outputTrack) return;
    // 2. The effects output on the wire.
    if (swapped.current === outputTrack) return;
    // The first output after a publish is what transformVideoTrack published: already on the wire.
    if (swapped.current === null && outputTrack === publishedVideo) { swapped.current = outputTrack; return; }
    const next = outputTrack;
    run(async () => {
      const ok = await replaceLocalVideoTrack(next);
      if (ok) swapped.current = next;
      return ok;
    }, 500);
  }, [publishSettled, lvs.isCameraEnabled, desired.cameraOn, outputTrack, publishedVideo, setCameraEnabled, replaceLocalVideoTrack, again, tick]);
  useEffect(() => {
    if (!publishSettled) return;
    toggleMute(!desired.audioOn);
  }, [publishSettled, desired.audioOn, toggleMute]);

  // Leaving the call unmounts this: release the channel and clear the report.
  useEffect(() => () => { leave(); onReport(null); }, [leave, onReport]);
  return null;
}

export default DocumentCallMediaSession;
