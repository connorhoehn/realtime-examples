// Direct port of live-video-streaming/ui/src/routes/hangout/HangoutRoom.tsx
// adapted for the gateway:
//   - identity from useIdentityContext (real userId + displayName, not
//     `user-${random}`)
//   - auth via gatewayApi (sibling) which routes through platform-api
//     instead of the SFU admin-bearer
//   - error surface via gateway ToastProvider
//   - return-on-leave navigates back to / (gateway home), not /hangout
//
// Mount at /hangout-direct/:arn. Self-contained — no overlay, no call
// invite signaling. The user joins by URL, exactly as the LVS app does.

import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import {
  CallSettingsDialog,
  CircularIconToggle,
  DeviceSettingsPanel,
  HangoutLayout,
  HangoutPreJoinShell,
  HangoutRoomHeader,
  MediaControlsBar,
  SparklesIcon,
  type HangoutLayoutParticipant,
  type HangoutPhase as ComposeHangoutPhase,
  type PreJoinReadyState,
  type PreJoinRosterEntry,
} from '@connorhoehn/ui-components/video';
import { WrappedMediaEffectsTray } from '@connorhoehn/ui-components/integrations/realtime-modules';
import { Avatar } from '@connorhoehn/ui-components';
import {
  LVSHangoutSessionProvider,
  useLVSHangoutShared,
  type HangoutConnectionState,
  type SessionMember,
} from '@connorhoehn/lvs-react';

import { useIdentityContext } from '../../../contexts/IdentityContext';
import { useMediaEffectsContextOptional } from '../../../contexts/MediaEffectsContext';
import { usePreJoinCamera } from '../../../hooks/usePreJoinCamera';
import { applySpeaker, useDevicePreferences } from '../../../hooks/useDevicePreferences';
import { useToast } from '../../shared/ToastProvider';
import { channelReady, joinHangout, listChannels } from './gatewayApi';

interface SessionTicket {
  stageToken: string;
  participantId: string;
}

function mapPhase(state: HangoutConnectionState): ComposeHangoutPhase {
  switch (state) {
    case 'idle': return 'idle';
    case 'connecting': return 'joining';
    case 'connected': return 'joined';
    case 'reconnecting': return 'reconnecting';
    case 'failed': return 'failed';
    default: return 'idle';
  }
}

function formatElapsed(joinedAtMs: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - joinedAtMs) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function projectToLayoutShape(m: SessionMember): HangoutLayoutParticipant {
  const isLocal = m.isSelf;
  const displayName = isLocal
    ? (m.displayName || 'You')
    : (m.displayName || m.participantId.slice(0, 8));
  const stream = m.streams[0];
  const screen = m.screenStream;
  // SessionMember has no `hasAudio` flag — derive it from the audio
  // SessionTrack's muted state (canonical replacement for the legacy
  // HangoutParticipant.hasAudio).
  const audioTrack = m.tracks.find((t) => t.kind === 'audio');
  const hasAudio = Boolean(audioTrack) && !audioTrack!.muted;
  let videoElement: ReactNode;
  if (stream) {
    videoElement = (
      <video
        autoPlay
        playsInline
        muted={isLocal}
        ref={(el) => { if (el && el.srcObject !== stream) el.srcObject = stream; }}
        className={`w-full h-full object-cover ${isLocal ? 'scale-x-[-1]' : ''}`}
      />
    );
  } else {
    videoElement = (
      <div className="w-full h-full grid place-items-center bg-surface-inverse">
        <Avatar name={displayName} size={64} />
      </div>
    );
  }
  const screenElement: ReactNode | undefined = screen ? (
    <video
      autoPlay
      playsInline
      muted={isLocal}
      ref={(el) => { if (el && el.srcObject !== screen) el.srcObject = screen; }}
      className="w-full h-full object-contain bg-black"
    />
  ) : undefined;
  return {
    id: m.participantId,
    displayName,
    isLocal,
    isMuted: !hasAudio,
    videoElement,
    screenElement,
  };
}

let pendingIntent: { audio: boolean; video: boolean } | null = null;
function setPendingIntent(v: { audio: boolean; video: boolean } | null) { pendingIntent = v; }

export function HangoutRoom() {
  const { arn = '' } = useParams<{ arn: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const identity = useIdentityContext();

  const [channelName, setChannelName] = useState<string>('');
  const [recordingEnabled, setRecordingEnabled] = useState<boolean>(false);
  useEffect(() => {
    if (!arn) return;
    let cancelled = false;
    listChannels()
      .then((list) => {
        if (cancelled) return;
        const ch = list.find((c) => c.arn === arn);
        setChannelName(ch?.name || arn.split('/').pop() || arn);
        setRecordingEnabled(!!ch?.recordingConfiguration?.enabled);
      })
      .catch(() => { /* header falls back to the arn slug */ });
    return () => { cancelled = true; };
  }, [arn]);

  const cam = usePreJoinCamera(true);

  // Camera effects in the green room: route the raw preview video track
  // through the shared engine so the user sees exactly what will be
  // published. attach() is identity while no effect is active — the
  // preview stays the raw gUM stream and no canvas pipeline exists.
  // Recomposes only when the engine's output identity changes
  // (activate/deactivate), which is an intentional preview switch.
  const effects = useMediaEffectsContextOptional();
  const effectsOutputTrack = effects?.outputTrack ?? null;
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    const raw = cam.stream;
    if (!raw) { setPreviewStream(null); return; }
    const video = raw.getVideoTracks()[0];
    if (!effects || !video) { setPreviewStream(raw); return; }
    const out = effects.attach(video);
    setPreviewStream(out === video
      ? raw
      : new MediaStream([out, ...raw.getAudioTracks()]));
  }, [cam.stream, effects, effectsOutputTrack]);

  const [readyState, setReadyState] = useState<PreJoinReadyState>('empty');
  const [readyParticipants, setReadyParticipants] = useState<PreJoinRosterEntry[]>([]);
  const [readyLoading, setReadyLoading] = useState<boolean>(true);
  useEffect(() => {
    if (!arn) return;
    let cancelled = false;
    let timer: number | null = null;
    const poll = async () => {
      try {
        const snap = await channelReady(arn);
        if (cancelled) return;
        const next: PreJoinRosterEntry[] = (snap.participants || []).map((p) => ({
          participantId: p.participantId,
          ready: !!p.ready,
          kinds: p.kinds,
        }));
        setReadyParticipants(next);
        const total = next.length;
        const liveCount = next.filter((p) => p.ready).length;
        if (total === 0) setReadyState('empty');
        else if (liveCount < total) setReadyState('pending');
        else setReadyState('ready');
      } catch { /* transient; keep last state */ }
      finally { if (!cancelled) setReadyLoading(false); }
    };
    void poll();
    timer = window.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [arn]);

  const [ticket, setTicket] = useState<SessionTicket | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const handleJoin = useCallback(async (intent: { audio: boolean; video: boolean }) => {
    if (!arn || ticket) return;
    setJoinError(null);
    try {
      const r = await joinHangout(
        arn,
        {
          userId: identity.userId,
          displayName: identity.displayName,
          role: 'publisher',
        },
        identity.idToken,
      );
      setTicket({ stageToken: r.token, participantId: r.participantId });
      setPendingIntent(intent);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setJoinError(`Couldn't join: ${msg}`);
      toast(`Couldn't join: ${msg}`, { type: 'error' });
    }
  }, [arn, ticket, identity.userId, identity.displayName, identity.idToken, toast]);

  const handleCancel = useCallback(() => navigate('/'), [navigate]);

  if (!ticket) {
    return (
      <HangoutPreJoinShell
        channelName={channelName || arn}
        previewStream={previewStream}
        permission={cam.permission}
        permissionMessage={cam.errorMessage}
        audioEnabled={cam.audioEnabled}
        videoEnabled={cam.videoEnabled}
        onToggleAudio={cam.toggleAudio}
        onToggleVideo={cam.toggleVideo}
        onRetryPermission={cam.retry}
        participants={readyParticipants}
        readyState={readyState}
        readyLoading={readyLoading}
        onJoin={handleJoin}
        onCancel={handleCancel}
        subtitleOverride={joinError ?? undefined}
        effectsSlot={effects ? (
          <WrappedMediaEffectsTray
            controller={effects}
            compact
            data-testid="prejoin-media-effects"
          />
        ) : undefined}
      />
    );
  }

  return (
    <InCall
      arn={arn}
      ticket={ticket}
      channelName={channelName || arn}
      recordingEnabled={recordingEnabled}
      initialIntent={pendingIntent}
      identityUserId={identity.userId}
      identityDisplayName={identity.displayName}
      identityIdToken={identity.idToken}
      onLeave={() => {
        setTicket(null);
        setPendingIntent(null);
        navigate('/');
      }}
    />
  );
}

interface InCallProps {
  arn: string;
  ticket: SessionTicket;
  channelName: string;
  recordingEnabled: boolean;
  initialIntent: { audio: boolean; video: boolean } | null;
  identityUserId: string;
  identityDisplayName: string;
  identityIdToken: string | null;
  onLeave: () => void;
}

/**
 * Provider boundary — mounts the LVS session ONCE so the layout, header,
 * and controls all share one stage-WS subscription + camera stream.
 */
function InCall(props: InCallProps) {
  const { arn, ticket, identityUserId, identityDisplayName, identityIdToken } = props;
  // Stable getAuthToken identity — without useCallback, each render
  // builds a fresh closure which would churn any effect in useLVSHangout
  // that took getAuthToken as a dep (matches the HangoutOverlay pattern
  // hub#1287 settled on).
  const getAuthToken = useCallback(async () => {
    // Mid-call token refresh — re-mint a participant token for the
    // same arn+identity. participantId is stable so subscribers don't
    // see a phantom rejoin.
    const r = await joinHangout(
      arn,
      { userId: identityUserId, displayName: identityDisplayName, role: 'publisher' },
      identityIdToken,
    );
    return r.token;
  }, [arn, identityUserId, identityDisplayName, identityIdToken]);

  // Camera effects: publish through the shared engine (identity when no
  // effect is active). Ref-read so the transform's identity is stable.
  const effectsCtl = useMediaEffectsContextOptional();
  const effectsCtlRef = useRef(effectsCtl);
  useEffect(() => { effectsCtlRef.current = effectsCtl; }, [effectsCtl]);
  const transformVideoTrack = useCallback(
    (track: MediaStreamTrack) => effectsCtlRef.current?.attach(track) ?? track,
    [],
  );
  useEffect(() => () => { effectsCtlRef.current?.detach(); }, []);

  return (
    <LVSHangoutSessionProvider
      opts={{
        stageToken: ticket.stageToken,
        participantId: ticket.participantId,
        userId: identityUserId,
        getAuthToken,
        transformVideoTrack,
      }}
    >
      <InCallBody {...props} />
    </LVSHangoutSessionProvider>
  );
}

function InCallBody({
  channelName,
  recordingEnabled,
  initialIntent,
  onLeave,
}: InCallProps) {
  const hangout = useLVSHangoutShared();

  // ── Camera effects: mid-call hot-swap + tray toggle ─────────────────
  // Same contract as HangoutOverlay: each outputTrack identity change
  // (effects on ↔ off) is one sender.replaceTrack, no renegotiation.
  const effects = useMediaEffectsContextOptional();
  const [effectsOpen, setEffectsOpen] = useState(false);
  const { preferences: devicePrefs, setPreferences: setDevicePrefs } = useDevicePreferences();
  // Output routing is per media element and elements come and go with the
  // roster, so re-apply whenever either side changes.
  const roomRootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    void applySpeaker(roomRootRef.current ?? document, devicePrefs.speakerId);
  }, [devicePrefs.speakerId, hangout.members]);
  const lastSwappedTrackRef = useRef<MediaStreamTrack | null>(null);
  useEffect(() => {
    const track = effects?.outputTrack ?? null;
    if (!hangout.isJoined || !track) return;
    if (lastSwappedTrackRef.current === track) return;
    lastSwappedTrackRef.current = track;
    void hangout.replaceLocalVideoTrack?.(track);
  }, [effects?.outputTrack, hangout.isJoined, hangout]);

  const [intentApplied, setIntentApplied] = useState(false);
  useEffect(() => {
    if (intentApplied) return;
    if (!hangout.isJoined) return;
    if (initialIntent && initialIntent.audio === false) hangout.toggleMute(true);
    if (initialIntent && initialIntent.video === false) hangout.toggleCamera(true);
    setIntentApplied(true);
  }, [hangout, initialIntent, intentApplied]);

  const [audioOn, setAudioOn] = useState<boolean>(initialIntent?.audio ?? true);
  const handleToggleAudio = useCallback(() => {
    const next = !audioOn;
    hangout.toggleMute(!next);
    setAudioOn(next);
  }, [audioOn, hangout]);
  const handleToggleVideo = useCallback(() => {
    hangout.toggleCamera(hangout.isCameraEnabled);
  }, [hangout]);
  const handleToggleScreenShare = useCallback(() => {
    if (hangout.isScreenSharing) hangout.stopScreenShare();
    else void hangout.startScreenShare();
  }, [hangout]);
  const handleLeave = useCallback(() => {
    hangout.leave();
    onLeave();
  }, [hangout, onLeave]);

  const [joinedAt, setJoinedAt] = useState<number | null>(null);
  const [, forceTick] = useState(0);
  useEffect(() => {
    if (hangout.connectionState === 'connected' && joinedAt === null) {
      setJoinedAt(Date.now());
    }
  }, [hangout.connectionState, joinedAt]);
  useEffect(() => {
    if (joinedAt === null) return;
    const id = window.setInterval(() => forceTick((n) => (n + 1) % 1_000_000), 1000);
    return () => window.clearInterval(id);
  }, [joinedAt]);
  const elapsedLabel = joinedAt !== null ? formatElapsed(joinedAt, Date.now()) : undefined;

  const tiles = useMemo<HangoutLayoutParticipant[]>(
    () => hangout.members.map(projectToLayoutShape),
    [hangout.members],
  );

  const remoteCount = useMemo(
    () => hangout.members.filter((m) => !m.isSelf).length,
    [hangout.members],
  );

  return (
    <div ref={roomRootRef} className="flex flex-col h-full min-h-0 bg-surface-panel text-text-primary">
      <HangoutRoomHeader
        channelName={channelName}
        subtitle={remoteCount === 0
          ? 'Waiting for others to join…'
          : remoteCount === 1
            ? '1 other in the call'
            : `${remoteCount} others in the call`}
        recording={recordingEnabled
          ? { armed: true, active: hangout.isJoined }
          : undefined}
        elapsedLabel={elapsedLabel}
        phase={mapPhase(hangout.connectionState)}
      />

      <div className="relative flex-1 min-h-0 p-4">
        <HangoutLayout
          participants={tiles}
          localParticipant={null}
          className="h-full"
        />
        {hangout.error && (
          <div className="absolute left-0 right-0 top-2 mx-auto w-fit max-w-2xl rounded-lg px-4 py-2 text-sm text-white shadow"
            style={{ background: 'rgba(220, 38, 38, 0.95)' }}>
            {hangout.error}
          </div>
        )}
        {!hangout.error && hangout.connectionState === 'reconnecting' && (
          <div className="absolute left-0 right-0 top-2 mx-auto w-fit rounded-full px-4 py-1.5 text-xs font-medium shadow"
            style={{ background: 'rgba(245, 158, 11, 0.9)', color: '#451a03' }}>
            <span className="mr-2 inline-block h-2 w-2 animate-pulse rounded-full align-middle"
              style={{ background: '#b45309' }} />
            Reconnecting…
          </div>
        )}
        {!hangout.error && hangout.connectionState === 'failed' && (
          <div className="absolute left-0 right-0 top-2 mx-auto w-fit max-w-2xl rounded-lg px-4 py-2 text-sm text-white shadow"
            style={{ background: 'rgba(220, 38, 38, 0.95)' }}>
            Connection failed — leave and rejoin from the lobby.
          </div>
        )}
      </div>

      {/* Centered split-layout settings dialog — live preview of the
          PUBLISHED stream + the effects tray with real estate (the old
          floating tray covered the tiles). Opening pre-warms MediaPipe
          so the first selection doesn't hitch. */}
      <CallSettingsDialog
        open={effectsOpen}
        onClose={() => setEffectsOpen(false)}
        previewStream={
          hangout.members.find((m) => m.isSelf)?.streams[0] ?? null
        }
        initialTab={effects ? 'effects' : 'devices'}
        devicesContent={
          <DeviceSettingsPanel
            value={devicePrefs}
            onChange={setDevicePrefs}
            showCamera={hangout.isCameraEnabled}
            data-testid="call-device-settings"
          />
        }
        effectsContent={effects ? <WrappedMediaEffectsTray controller={effects} /> : undefined}
        title={`Call settings — ${channelName}`}
      />
      <MediaControlsBar
        audioOn={audioOn}
        videoOn={hangout.isCameraEnabled}
        screenSharing={hangout.isScreenSharing}
        onToggleAudio={handleToggleAudio}
        onToggleVideo={handleToggleVideo}
        onToggleScreenShare={handleToggleScreenShare}
        onLeave={handleLeave}
        extras={
          <CircularIconToggle
            on={effectsOpen}
            offTone="neutral"
            size="md"
            aria-label="Call settings"
            title="Call settings — devices and camera effects"
            iconOn={<SparklesIcon size={18} />}
            iconOff={<SparklesIcon size={18} />}
            data-testid="media-effects-open"
            onClick={() => {
              if (!effectsOpen) effects?.warmup?.('all');
              setEffectsOpen((v) => !v);
            }}
          />
        }
      />
    </div>
  );
}

export default HangoutRoom;
