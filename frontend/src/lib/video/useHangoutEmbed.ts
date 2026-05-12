/**
 * useHangoutEmbed — embeddable version of useHangout.
 *
 * Takes a raw IVS Stage token (obtained externally) and manages only the
 * Stage SDK lifecycle: camera/mic acquisition, participant tracking, mute/camera toggle.
 * No HTTP calls, no auth — the token is provided by the consumer.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { Stage, SubscribeType, StageEvents, LocalStageStream } from '@local-ivs/web-broadcast';
import type { HangoutParticipant } from '@connorhoehn/ui-components/video';

// Pull the `arn` claim out of a participant JWT without verifying the signature
// (the SFU verifies it on connect). Used to build channel-prefixed endpoints
// for WHIP/WHEP/`/ws` — the @local-ivs shim treats `endpoint` as a literal
// prefix, so the caller is responsible for embedding the channel ARN.
function decodeArnFromToken(token: string): string | null {
  try {
    const payload = token.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const claims = JSON.parse(json) as { arn?: string };
    return claims.arn ?? null;
  } catch {
    return null;
  }
}

export interface UseHangoutEmbedOptions {
  /** IVS RealTime Stage participant token (from CreateParticipantToken API). */
  stageToken: string;
  /** Current user's identifier (displayed in participant list). */
  userId: string;
  /** Participant ID returned by the join API. */
  participantId: string;
}

export interface UseHangoutEmbedReturn {
  /** Ref to attach to a <video> element for local camera preview. */
  localVideoRef: React.RefObject<HTMLVideoElement | null>;
  /** All participants (including local user). */
  participants: HangoutParticipant[];
  /** True once the Stage has been successfully joined. */
  isJoined: boolean;
  /** Error message if join or media acquisition failed. */
  error: string | null;
  /** Whether the local user is sharing their screen. */
  isScreenSharing: boolean;
  /** Toggle audio mute. */
  toggleMute: (muted: boolean) => void;
  /** Toggle camera on/off. */
  toggleCamera: (enabled: boolean) => void;
  /** Start sharing screen. */
  startScreenShare: () => Promise<void>;
  /** Stop sharing screen. */
  stopScreenShare: () => void;
  /** Leave the stage and clean up. */
  leave: () => void;
}

export function useHangoutEmbed({
  stageToken,
  userId,
  participantId,
}: UseHangoutEmbedOptions): UseHangoutEmbedReturn {
  const [participants, setParticipants] = useState<HangoutParticipant[]>([]);
  const [isJoined, setIsJoined] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const localStageStreamsRef = useRef<LocalStageStream[]>([]);
  const stageRef = useRef<Stage | null>(null);

  useEffect(() => {
    if (!stageToken) return;

    let mounted = true;

    const joinStage = async () => {
      setError(null);
      try {
        // Acquire camera + microphone
        const localStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: true,
        });

        if (!mounted) {
          localStream.getTracks().forEach(t => t.stop());
          return;
        }

        localStreamRef.current = localStream;

        // Wrap tracks as LocalStageStream for IVS SDK
        const stageStreams = localStream.getTracks().map(
          (track) => new LocalStageStream(track),
        );
        localStageStreamsRef.current = stageStreams;

        // Attach local preview
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = localStream;
        }

        // Helper: is this event from the local user? The shim's `p.isLocal`
        // can be wrong because the @local-ivs participant token doesn't carry
        // the WHIP-assigned participantId as a JWT claim, so the shim's
        // local-id detection falls back to `sub`/`arn` and never matches the
        // `whip-<timestamp>` ID the SFU emits in producer/participant events.
        // We know the SFU-assigned participantId from platform-api's join
        // response, so explicit filter:
        const isLocalEvent = (p: any) =>
          p?.isLocal === true
          || p?.id === participantId
          || p?.participantId === participantId;

        // Stage strategy: publish everything, subscribe to everyone except
        // ourselves (subscribing to your own WHIP-published stream is a
        // 409 Conflict on the SFU).
        const strategy: { stageStreamsToPublish: () => any[]; shouldPublishParticipant: () => boolean; shouldSubscribeToParticipant: (p: any) => any } = {
          stageStreamsToPublish: (): any[] => localStageStreamsRef.current,
          shouldPublishParticipant: () => true,
          shouldSubscribeToParticipant: (p) => isLocalEvent(p) ? SubscribeType.NONE : SubscribeType.AUDIO_VIDEO,
        };

        const stage = new Stage(stageToken, strategy);
        // Seed the shim's local participantId from platform-api's /join
        // response — without this the shim falls back to JWT sub/arn (which
        // doesn't match the SFU's WHIP-assigned ID), breaking isLocal
        // detection. The shim now uses _localParticipant.id when WHIPing
        // (`?participantId=X` query param), so both sides agree.
        (stage as any)._localParticipant.id = participantId;
        stageRef.current = stage;

        // Participant published (remote media available). Dedupe by id so a
        // double-event (the shim plus the SFU's own replay on subscribe) only
        // produces one row.
        stage.on(StageEvents.STAGE_PARTICIPANT_PUBLISHED, (p: any) => {
          if (!mounted || isLocalEvent(p)) return;
          setParticipants((prev) => {
            if (prev.some(x => x.participantId === p.id)) return prev;
            return [
              ...prev,
              {
                participantId: p.id,
                userId: p.attributes?.userId || p.id,
                isLocal: false,
                streams: [],
                isSpeaking: false,
              },
            ];
          });
        });

        // Participant left
        stage.on(StageEvents.STAGE_PARTICIPANT_LEFT, (p: any) => {
          if (!mounted) return;
          setParticipants((prev) => prev.filter((x) => x.participantId !== p.id));
        });

        // Participant streams added — separate screen share from camera/mic.
        // @local-ivs emits MediaStream objects (not LocalStageStream wrappers).
        stage.on(StageEvents.STAGE_PARTICIPANT_STREAMS_ADDED, (p: any, streams: any[]) => {
          if (!mounted || isLocalEvent(p)) return;
          const screenTracks: MediaStreamTrack[] = [];
          const cameraTracks: MediaStreamTrack[] = [];
          for (const s of streams) {
            // @local-ivs passes MediaStream instances; extract tracks from each
            const tracks: MediaStreamTrack[] = s.getTracks ? s.getTracks() : [];
            for (const track of tracks) {
              if (track.contentHint === 'detail' || track.label?.toLowerCase().includes('screen')) {
                screenTracks.push(track);
              } else {
                cameraTracks.push(track);
              }
            }
          }
          const cameraStream = cameraTracks.length > 0 ? new MediaStream(cameraTracks) : undefined;
          const screenStream = screenTracks.length > 0 ? new MediaStream(screenTracks) : undefined;
          setParticipants((prev) =>
            prev.map((x) => {
              if (x.participantId !== p.id) return x;
              return {
                ...x,
                streams: cameraStream ? [cameraStream] : x.streams,
                screenStream: screenStream || x.screenStream,
              };
            }),
          );
        });

        // The shim's per-channel endpoints (WHIP, WHEP, /ws) are all built as
        // `<endpoint>/<suffix>`, so `endpoint` must already include the channel
        // path. Decode the participant JWT to pull the ARN claim and assemble
        // <VIDEO_ENDPOINT>/api/channels/<arn>.
        const arn = decodeArnFromToken(stageToken);
        if (!arn) throw new Error('stageToken missing arn claim');
        const base = import.meta.env.VITE_VIDEO_ENDPOINT;
        if (!base) throw new Error('VITE_VIDEO_ENDPOINT is not set');
        const endpoint = `${base.replace(/\/$/, '')}/api/channels/${encodeURIComponent(arn)}`;
        await stage.join({ endpoint });

        if (!mounted) {
          stage.leave();
          return;
        }

        // Add local participant first
        setParticipants((prev) => [
          {
            participantId,
            userId,
            isLocal: true,
            streams: [localStream],
            isSpeaking: false,
          },
          ...prev,
        ]);

        setIsJoined(true);
      } catch (err: any) {
        if (mounted) {
          setError(err.message);
          console.error('[useHangoutEmbed] Failed to join stage:', err);
        }
      }
    };

    joinStage();

    return () => {
      mounted = false;
      if (stageRef.current) {
        stageRef.current.leave();
        stageRef.current = null;
      }
      localStageStreamsRef.current = [];
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => track.stop());
        localStreamRef.current = null;
      }
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((track) => track.stop());
        screenStreamRef.current = null;
      }
      setParticipants([]);
      setIsJoined(false);
      setIsScreenSharing(false);
    };
  }, [stageToken, userId, participantId]);

  const toggleMute = useCallback((muted: boolean) => {
    if (!localStreamRef.current) return;
    const audioTrack = localStreamRef.current.getAudioTracks()[0];
    if (audioTrack) audioTrack.enabled = !muted;
    localStageStreamsRef.current.forEach((lss: any) => {
      if (lss.getMediaStreamTrack().kind === 'audio') lss.setMuted(muted);
    });
  }, []);

  // IVS Stage SDK limits each participant to 1 video + 1 audio track.
  // Screen sharing SWAPS the published video track (camera → screen).
  // The camera stream stays in participants[].streams for local PiP display.

  const stopScreenShare = useCallback(() => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    // Restore camera video track as the published video
    if (localStreamRef.current) {
      const cameraVideoTrack = localStreamRef.current.getVideoTracks()[0];
      if (cameraVideoTrack) {
        const cameraStageStream = new LocalStageStream(cameraVideoTrack);
        // Replace: keep audio, swap video back to camera
        localStageStreamsRef.current = [
          ...localStageStreamsRef.current.filter((lss: any) => lss.getMediaStreamTrack().kind === 'audio'),
          cameraStageStream,
        ];
      }
    }
    stageRef.current?.refreshStrategy();
    setParticipants((prev) => prev.map((p) => p.isLocal ? { ...p, screenStream: undefined } : p));
    setIsScreenSharing(false);
  }, []);

  const startScreenShare = useCallback(async () => {
    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: { cursor: 'always' } as any,
        audio: false,
      });
      screenStreamRef.current = screenStream;
      const videoTrack = screenStream.getVideoTracks()[0];
      videoTrack.contentHint = 'detail';
      const screenStageStream = new LocalStageStream(videoTrack);

      // SWAP: replace camera video with screen video (keep audio)
      localStageStreamsRef.current = [
        ...localStageStreamsRef.current.filter((lss: any) => lss.getMediaStreamTrack().kind === 'audio'),
        screenStageStream,
      ];
      stageRef.current?.refreshStrategy();

      // Camera stays in streams[] for PiP, screen goes in screenStream
      setParticipants((prev) => prev.map((p) => p.isLocal ? { ...p, screenStream } : p));
      setIsScreenSharing(true);

      videoTrack.addEventListener('ended', () => { stopScreenShare(); });
    } catch (err: any) {
      if (err.name === 'AbortError' || err.name === 'NotAllowedError') return;
      console.error('[useHangoutEmbed] Screen share failed:', err);
    }
  }, [stopScreenShare]);

  const toggleCamera = useCallback((enabled: boolean) => {
    if (!localStreamRef.current) return;
    const videoTrack = localStreamRef.current.getVideoTracks()[0];
    if (videoTrack) videoTrack.enabled = enabled;
    localStageStreamsRef.current.forEach((lss: any) => {
      if (lss.getMediaStreamTrack().kind === 'video') lss.setMuted(!enabled);
    });
  }, []);

  const leave = useCallback(() => {
    if (stageRef.current) {
      stageRef.current.leave();
      stageRef.current = null;
    }
    localStageStreamsRef.current = [];
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((track) => track.stop());
      screenStreamRef.current = null;
    }
    setParticipants([]);
    setIsJoined(false);
    setIsScreenSharing(false);
  }, []);

  return { localVideoRef, participants, isJoined, isScreenSharing, error, toggleMute, toggleCamera, startScreenShare, stopScreenShare, leave };
}
