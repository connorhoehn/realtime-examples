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

import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  CallWidget,
  ExpandableCallWidget,
  EmbeddedCallPanel,
  CallTileRow,
  CallNoticePill,
  CallInterruptedNotice,
  HangoutLayout,
  MediaControlsBar,
  SparklesIcon,
  UserPlusIcon,
  CallSidePanel,
  CallSidePanelToggles,
  type CallWidgetState,
  type CallWidgetParticipant,
  type CallWidgetMode,
  type HangoutLayoutParticipant,
  CallParticipantStrip,
  PopOutIcon,
  DeviceSettingsPanel,
  type DevicePreferences,
} from '@connorhoehn/ui-components/video';
import { WrappedMediaEffectsPreviewPanel } from '@connorhoehn/ui-components/integrations/realtime-modules';
import { EmptyState, Banner, Button, IconButton } from '@connorhoehn/ui-components/shared';
import { RecordingChip } from '@connorhoehn/ui-components/video';
import { useReactions } from '@connorhoehn/realtime-modules/client';
import { useVideoCall } from '../../hooks/useVideoCall';
import { constraintsFor, readDevicePreferences, useDevicePreferences, applySpeaker } from '../../hooks/useDevicePreferences';
import { useRecordingState } from '../../hooks/useRecordingState';
import { createPortal } from 'react-dom';
import { useHangoutMachine, callWidgetStateForPhase, type HangoutPhase } from '../../hooks/useHangoutMachine';
import {
  useActiveSpeaker,
  RosterPanel,
  useMuteWhileTalking,
  StreamVideo,
  AutoplayGate,
  CallingStatusPill,
  ReconnectingBanner,
  TranscriptOverlay,
  type CaptionLine,
  MuteWhileTalkingToast,
} from '@connorhoehn/ui-components/video';
// LVS session-sharing adoption (2026-06-13): @connorhoehn/lvs-react 0.5.0
// mirrors the realtime-modules video API but adds the session-sharing
// provider/hook pair (LVSHangoutSessionProvider + useLVSHangoutShared) and
// returns the canonical SessionMember[] (`members`) shape directly — with
// `isSelf`, `isOwner`, `tracks: SessionTrack[]`, `streams`, `screenStream`.
// HangoutSession mounts the provider ONCE at its boundary so every consumer
// of the call (grid, roster, spotlight, widget chrome) shares ONE stage-WS
// subscription / one camera stream rather than each opening its own.
import {
  decodeArn,
  LVSHangoutSessionProvider,
  useLVSHangoutShared,
  type SessionMember,
} from '@connorhoehn/lvs-react';
import type { RosterParticipant } from '@connorhoehn/ui-components/video';
import { ChatPanel } from '@connorhoehn/ui-components/social';
import { InviteCandidateList } from '@connorhoehn/ui-components/shared';
import { useToastOptional } from '@connorhoehn/ui-components/shared';
import { ReactionOverlay, ReactionPickerButton } from '@connorhoehn/ui-components/video';
import { useChat as useCallChat } from '../../hooks/useChat';
import { useCallReactions, CALL_REACTION_EMOJIS } from '../../hooks/useCallReactions';
import { useJoinedCallLog } from '../../hooks/useJoinedCallLog';
import { captionWsChannel } from '../../lib/captionChannel';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { grantCallGuests } from '../../utils/callAdmission';
import { useMediaEffectsContextOptional } from '../../contexts/MediaEffectsContext';
import { usePresenceContextOptional } from '../../contexts/PresenceContext';
import type { VideoDockSidePanel } from '../../contexts/activeSession';
import { useHangoutDomainOptional } from '../../providers/HangoutDomainProvider';
import type { GatewayMessage } from '../../types/gateway';
import { ErrorBoundary } from '../ErrorBoundary';
import { isDmLobby } from '@connorhoehn/realtime-modules/call';
import { ContextComposer, type ComposerReply } from '@connorhoehn/ui-components/social/rich-composer';
import { useConversationComposer, type UseConversationComposerOptions } from '../social/useConversationComposer';
import { HangoutShelfDock } from './HangoutShelfDock';
import { useAuthedAttachmentSrc } from '../../hooks/useAuthedAttachmentSrc';
import { useStageTokenProvider } from '../../hooks/useStageTokenProvider';
import type { StageTokenRefusal } from '../../lib/stageTokenProvider';
import { publishDisabledReason, publishRowMenu, usePublishControl } from './usePublishControl';
import { LocalPublishNotice, PublishChangeConfirm } from './CallPublishControls';

/** True when the URL has `?debug=1` — gates the dev panel render. */
function isDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.location.search.includes('debug=1');
  } catch {
    return false;
  }
}

/** Sentinel lobby name used by the broadcast 📞 Hangout header button. */
export const GLOBAL_HANGOUT_ID = 'global-hangout';

// The gateway's join push carries CHAT_JOIN_HISTORY_LIMIT (20) messages, so a
// call thread with anything behind that opens truncated with the rest
// unreachable until asked for. Same two constants MessagesPage and
// DocumentChatPanel use, for the same reason.
const JOIN_HISTORY_LIMIT = 20;
const HISTORY_PAGE = 50;

/**
 * Matches raw UUIDs at the start of a string — used to suppress UUID labels
 * from ever rendering in front of a user (we'd rather show "Connecting…"
 * than leak an opaque identifier into the call grid / avatar).
 */
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Resolve a tile/avatar display name with progressive fallback:
 *   1. The peer-advertised displayName (if it's not a UUID).
 *   2. The SFU-supplied userId (if it's not a UUID).
 *   3. The literal "Connecting…" placeholder (never leak a UUID).
 *
 * This protects against the failure mode where a participant-state
 * broadcast hasn't arrived yet AND the SFU userId is a raw cognitoSub
 * (the local-dev SKIP_AUTH=false case + any prod path where the JWT sub
 * leaks through).
 */
function safeDisplayName(
  state: { displayName?: string } | undefined,
  fallbackUserId: string | null | undefined,
  fallback = 'Connecting…',
): string {
  if (state?.displayName && !UUID_RX.test(state.displayName)) return state.displayName;
  if (fallbackUserId && !UUID_RX.test(fallbackUserId)) return fallbackUserId;
  return fallback;
}

interface HangoutSessionProps {
  audioOnly?: boolean;
  /** When true, this session was opened via the IncomingCallToast Join
   *  click — the user is the CALLEE. Suppresses the joined → broadcast
   *  invite effect so the original caller doesn't get re-rung. */
  isJoiner?: boolean;
  /**
   * This session replaces one that dropped (Rejoin after Lost the call).
   * The call was already answered: no invite goes out again, the shelf
   * never reads "Calling…", and there is no ring timeout — the peer is
   * rejoining too, on their own clock.
   */
  resumed?: boolean;
  /** Session topology:
   *   - 'dm'   (default): 1:1 or group invite-call. Hang-up emits
   *     `call.ended` (which kicks peers listening on lobbyName); the
   *     joined→invite broadcast fires for the caller; targeted-ring
   *     timeout is honored.
   *   - 'room': persistent multi-party room (e.g. `room:<slug>`). NO
   *     invite broadcast, NO `call.ended` on leave (rooms outlive any
   *     individual member — one leave shouldn't tear down everyone
   *     else's session). Inbound `call.ended` matching lobbyName is
   *     IGNORED; only callId-match closes our local overlay. */
  mode?: 'dm' | 'room';
  /**
   * Recording is ON for this call — it will record once under way (a DM
   * waits for the second person). platform-api's decision for the session,
   * or the room's own setting when that is known first. Drives the armed
   * state of the REC chip; the active state comes from LVS via
   * useRecordingState.
   */
  recordingArmed?: boolean;
  stageToken: string;
  participantId: string;
  /** platform-api session id (DDB sort key). Used by useRecordingState as
   *  the fallback one-shot poll key (reconnect-resync). May be null while
   *  the call is still being created. */
  sessionId: string | null;
  /** SFU participant key — what useHangoutEmbed uses for the local stream
   * label. In SKIP_AUTH=true dev this is literally 'dev-user' (platform-api
   * default). Don't use it for call routing — use identityUserId instead. */
  userId: string;
  /** Stable identity from IdentityContext (cognitoSub) — used as `callerId`
   * on outbound invite/ended events so the gateway can route to the right
   * recipients via userContext.userId. */
  identityUserId: string;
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
  onCalleeNoAnswer?: (label: string, call?: CallRef) => void;
  /** A participant left THIS call (they hung up, closed the tab, or
   *  dropped). Parent surfaces "<name> left the call". `reason` is the
   *  gateway's: 'hung-up' | 'unload' | 'peer-disconnected' | 'left'. */
  onPeerLeft?: (info: { userId: string; name: string; reason: string }) => void;
  /** Someone JOINED a call we were already in. Parent surfaces
   *  "<name> joined the call" — the consent receipt for the join flow. */
  onPeerJoined?: (name: string) => void;
  /** The call reached a terminal state for us: the last remote peer is
   *  gone and isn't coming back. Parent renders the explicit
   *  "Call ended" notice that used to be a silent unmount. */
  onCallTerminated?: (info: { name: string; reason: string }) => void;
  /** Fired when a fatal session error occurs inside HangoutSession
   * (camera/mic denied, WHIP failed). Parent surfaces a toast and we
   * auto-end. NOTE: HangoutOverlay-level errors (call create/join via
   * useVideoCall) are surfaced via `error` from useVideoCall directly. */
  onSessionError?: (message: string) => void;
  /**
   * Something the caller should know that is NOT a failure — "joined with
   * audio only", say. Separate from `onSessionError` because that one ends
   * the call.
   */
  onNotice?: (message: string) => void;
  /** Fired when the user clicks Rejoin from the failed-state banner
   * (connectionState === 'failed' — publisher retry budget exhausted).
   * Parent tears down the dead session (endCall releases the LVS
   * participant) and the open→idle→startCall auto-effect mounts a fresh
   * HangoutSession with a new callId. Distinct from `onEnd` (which
   * closes the overlay entirely). */
  onRejoin?: () => void;
  minimized: boolean;
  onToggleMinimize: () => void;
  sendMessage: (msg: Record<string, unknown>) => void;
  /** Inbound message subscription — used to receive participant-state
   *  broadcasts (displayName + screenSharing flag) so remote tiles can
   *  show real names instead of the SFU's opaque msid string and the
   *  spotlight slot can switch when ANY participant starts sharing. */
  onMessage?: (handler: (msg: GatewayMessage) => void) => () => void;
  /**
   * Relays this session's phase to whoever owns app-wide session state.
   *
   * The phase computed in HangoutSessionBody is the AUTHORITATIVE one — it
   * sees connectionState and isJoined from the live session.
   * HangoutDomainProvider can only INFER a phase from the call roster, and
   * that roster is seeded by a discovery query aimed at the global hangout,
   * so for `room:` / `dm:` lobbies it under-reports: media is flowing while
   * the provider still says `connecting`. That is precisely the bug where a
   * document page shows an INACTIVE call button during a live room call.
   *
   * Relayed up rather than re-derived, so there stays exactly one source of
   * truth. Fires on transition only, never on every render.
   */
  onPhaseChange?: (phase: HangoutPhase) => void;
  /** Dock destinations offered by pages, for the widget's "move to…" menu. */
  dockTargets?: { id: string; label: string }[];
  activeDockId?: string | null;
  onDockTo?: (id: string | null) => void;
  /**
   * The element to portal the widget into while docked.
   *
   * A PORTAL, not a re-render in a new place: React reconciles a portal by
   * CONTAINER IDENTITY, so a stable container keeps the same <video> node
   * mounted and the MediaStream attached. Rendering the widget in a
   * different tree position instead would unmount and remount it, which
   * tears the stream down and drops the call.
   *
   * The page therefore creates this element ONCE and only ever re-parents
   * it; see DocumentEditorPage's portal host.
   */
  dockElement?: HTMLElement | null;
  /** How the dock wants the call drawn — see VideoDockTarget.layout. */
  dockLayout?: 'panel' | 'row' | 'shelf';
  /** What the dock calls the call — see VideoDockTarget.title. */
  dockTitle?: string;
  /** Shelf only: the page-hosted side panel — see VideoDockTarget.sidePanel. */
  dockSidePanel?: VideoDockSidePanel;
  /** The widget's free-drag, relayed up so docks can show their ghosts. */
  onDockDragStateChange?: (dragging: boolean) => void;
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

/**
 * Provider boundary for the call's LVS session. Mounts
 * useLVSHangout ONCE (via LVSHangoutSessionProvider) so every consumer
 * inside HangoutSessionBody — grid tiles, roster, spotlight, widget chrome —
 * shares ONE stage-WS subscription + one camera stream rather than each
 * opening its own. Keyed on the identity tuple at the call site so a
 * participant/token change cleanly re-mounts the session.
 */
function HangoutSession(props: HangoutSessionProps) {
  const { audioOnly = false, stageToken, participantId, userId, sessionId, lobbyName } = props;
  // Stable getAuthToken for lvs-react (hub#1287). lvs-react's own fallback is
  // LVSProvider's `() => ''` (App.tsx), and an empty token makes lvs-client's
  // StageDiscovery throw, so every surface passes its own. This one serves
  // the join token, refreshes it through platform-api before it expires, and
  // refreshes on lvs-client's `{ forceRefresh: true }` after a publish grant
  // (the grant only takes effect in a freshly minted token). A refusal it
  // cannot retry (409 role-locked, 403 publish_revoked) comes back as
  // `tokenRefusal` for the body to show.
  const { idToken } = useIdentityContext();
  const { getAuthToken, refusal: tokenRefusal } = useStageTokenProvider({
    stageToken,
    sessionId,
    lobbyName,
    participantId,
    idToken,
  });
  // Camera media effects (filters / background blur / face FX). The shared
  // engine attaches to the raw camera track at publish time; when no effect
  // is active attach() is identity — the publish path is byte-identical to
  // pre-effects behavior (join-smoothness gate depends on that). Optional:
  // the overlay also mounts in trees without the provider (tests), where
  // the transform is a no-op passthrough. On unmount the pipeline is
  // detached so the canvas track never outlives the call.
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
        stageToken,
        userId,
        participantId,
        getAuthToken,
        transformVideoTrack,
        // Audio-only: ~40-50% faster join (no camera permission/init, no
        // video codec negotiation, smaller SDP offer). Users can still
        // toggle camera on mid-call via Wave 6's enableCamera().
        media: constraintsFor(readDevicePreferences(), { video: !audioOnly }),
      }}
    >
      <HangoutSessionBody {...props} tokenRefusal={tokenRefusal} />
    </LVSHangoutSessionProvider>
  );
}

/**
 * The call chat's composer: ui-components' ContextComposer (a conversation,
 * Chat only) with the call channel's transports — uploads on the call
 * channel, @mentions of who is ON the call. Its own component so the
 * transports (the upload session, the directory) exist only while the chat
 * tab shows it, not for the whole call.
 */
function CallChatComposer({ reply, ...options }: UseConversationComposerOptions & { reply: ComposerReply | null }) {
  const composer = useConversationComposer(options);
  return (
    <ContextComposer
      context={{ kind: 'conversation', id: options.channel, title: 'Call chat' }}
      {...composer}
      modes={['chat']}
      modePlaceholders={{ chat: 'Write a message…' }}
      reply={reply}
      data-testid="call-chat-composer-dock"
      composerTestId="call-chat-composer"
    />
  );
}

/** A remote member's name for lists: never a raw id. */
function memberName(m: SessionMember): string {
  return m.displayName || safeDisplayName(undefined, m.userId);
}

type HangoutSessionBodyProps = HangoutSessionProps & {
  /** platform-api refused to renew this participant's stage token (see useStageTokenProvider). */
  tokenRefusal: StageTokenRefusal | null;
};

function HangoutSessionBody({
  isJoiner = false,
  resumed = false,
  audioOnly = false,
  mode = 'dm',
  recordingArmed = false,
  stageToken,
  participantId,
  sessionId,
  identityUserId,
  displayName,
  callId,
  lobbyName,
  targetUserIds,
  targetDisplayNames,
  onEnd,
  onCalleeNoAnswer,
  onPeerLeft,
  onPeerJoined,
  onCallTerminated,
  onSessionError,
  onNotice,
  onRejoin,
  minimized,
  onToggleMinimize,
  sendMessage,
  onMessage,
  onPhaseChange,
  dockTargets,
  activeDockId,
  onDockTo,
  dockElement,
  dockLayout,
  dockTitle,
  dockSidePanel,
  onDockDragStateChange,
  userId: selfUserId,
  tokenRefusal,
}: HangoutSessionBodyProps) {
  const isRoom = mode === 'room';
  const roomSlug = isRoom ? lobbyName.replace(/^room:/, '') : '';
  const isTargeted = targetUserIds.length > 0;
  const ringingLabel = composeRingingLabel(targetDisplayNames);
  // Shared LVS session — read from the LVSHangoutSessionProvider mounted by
  // the HangoutSession boundary above. Every consumer of the call shares
  // this ONE session (one stage-WS subscription, one camera stream).
  const hangoutResult = useLVSHangoutShared();
  // Defensive: useLVSHangout's first-render return can be a partial
  // object before its internal effects schedule. Default each field
  // so destructure-on-undefined never crashes the tree.
  const members: SessionMember[] = hangoutResult?.members ?? [];
  const isJoined = hangoutResult?.isJoined ?? false;
  const isScreenSharing = hangoutResult?.isScreenSharing ?? false;
  const isCameraEnabled = hangoutResult?.isCameraEnabled ?? false;
  const error = hangoutResult?.error ?? null;
  // lvs-react >= 0.7: the call is UP but the camera could not be opened —
  // another app is holding it. Not `error`, which the effect below treats as
  // fatal and ends the call on.
  const videoUnavailable = (hangoutResult as { videoUnavailable?: string | null } | null)
    ?.videoUnavailable ?? null;
  const connectionState = hangoutResult?.connectionState ?? 'idle';
  // lvs-react >= 0.7: the LOCAL publisher's transport quality, polled off the
  // WHIP PeerConnection. `mediaStalled` is true when our own packets have
  // stopped leaving the machine while everything above the media layer still
  // looks fine.
  //
  // This is the signal `isJoined` never was. `isJoined` means SIGNALLING
  // joined — the stage WS is up and WHIP negotiated — and it stays true
  // through a completely dead uplink, which is why `pubPhase` below used to
  // report 'live' regardless. Optional-chained because an older lvs-react
  // build simply doesn't have the field; absent → never stalled, i.e. the
  // previous behaviour.
  const localConnectionQuality = (hangoutResult as { connectionQuality?: string } | null)
    ?.connectionQuality ?? 'unknown';
  const mediaStalled = Boolean(
    (hangoutResult as { mediaStalled?: boolean } | null)?.mediaStalled,
  );
  const toggleMute = hangoutResult?.toggleMute ?? (() => {});
  const toggleCamera = hangoutResult?.toggleCamera ?? (() => {});
  const enableCamera = hangoutResult?.enableCamera ?? (async () => {});
  const setCameraEnabled = hangoutResult?.setCameraEnabled ?? (async () => {});
  const startScreenShare = hangoutResult?.startScreenShare ?? (async () => {});
  const stopScreenShare = hangoutResult?.stopScreenShare ?? (() => {});
  const leave = hangoutResult?.leave ?? (() => {});
  // lvs-react >= 0.5.1. Older builds don't have it; the no-op fallback
  // means the tile simply falls back to the slow SFU-driven eviction.
  const evictMemberByUserId = hangoutResult?.evictMemberByUserId ?? (() => 0);
  // lvs-react >= 0.6.0 — hot-swap the outgoing camera track (media effects).
  const replaceLocalVideoTrack = hangoutResult?.replaceLocalVideoTrack
    ?? (async () => false);
  // lvs-react >= 0.7: LVS revoked our publishing (the host made us view-only).
  // The hook has already stopped the camera and mic; we stay in the call.
  const publishRevoked = hangoutResult?.publishRevoked ?? false;
  const publishRevokedReason = hangoutResult?.publishRevokedReason ?? null;
  const startPublishing = hangoutResult?.startPublishing ?? null;
  // A subscriber token (canPublish false) cannot publish either.
  const publishBlocked = publishRevoked || hangoutResult?.canPublish === false;

  // ── Media-effects mid-call hot-swap ──────────────────────────────────
  // The engine's outputTrack changes identity exactly when effects turn
  // on (raw → canvas) or fully off (canvas → raw). Each identity change
  // maps to ONE sender.replaceTrack — no renegotiation, remote peers just
  // see the frames change. Join-time publishing already goes through
  // transformVideoTrack (HangoutSession above), so on the first fire the
  // published track usually === outputTrack and the swap is a no-op.
  const effectsForSwap = useMediaEffectsContextOptional();
  const lastSwappedTrackRef = useRef<MediaStreamTrack | null>(null);
  useEffect(() => {
    const track = effectsForSwap?.outputTrack ?? null;
    if (!isJoined || !track) return;
    if (lastSwappedTrackRef.current === track) return;
    lastSwappedTrackRef.current = track;
    void replaceLocalVideoTrack(track).then((ok: boolean) => {
      if (!ok) {
        console.warn('[media-effects] replaceLocalVideoTrack failed — remote peers keep the previous camera track');
      }
    });
  }, [effectsForSwap?.outputTrack, isJoined, replaceLocalVideoTrack]);

  // ── In-call chat ─────────────────────────────────────────────────────
  // Every call gets a chat thread on `chat:call:<lobbyName>` — the same
  // gateway chat service as everywhere else, joined only once we're in
  // the call. Long lobby names (multi-party dm: groups) are hashed to
  // stay inside the 100-char channel-name cap. The channel is also where
  // live-caption lines will land, so captions and chat share a surface.
  const callChatChannel = useMemo(() => {
    const plain = `chat:call:${lobbyName}`;
    if (plain.length <= 100) return plain;
    let h = 0;
    for (let i = 0; i < lobbyName.length; i++) h = ((h * 31) + lobbyName.charCodeAt(i)) | 0;
    return `chat:call:${lobbyName.slice(0, 60)}-${Math.abs(h).toString(36)}`;
  }, [lobbyName]);
  // ONE open destination at a time (chat | people | captions | null) —
  // the dock is mutually exclusive by design, like Meet/Zoom/Teams.
  const [activeSidePanelTab, setActiveSidePanelTab] = useState<string | null>(null);

  // ── In-call reactions ────────────────────────────────────────────────
  // Teams-style floating emoji on `call:<lobbyName>` via the gateway
  // reaction service. Same >100-char hash fallback as chat; the REAL
  // lobbyName rides in send metadata so the gateway's durable capture
  // (`call:reaction.recorded` → transcript "X reacted with 👍") always
  // joins against recordings regardless of the wire channel form.
  const reactionChannel = useMemo(() => {
    const plain = `call:${lobbyName}`;
    if (plain.length <= 100) return plain;
    let h = 0;
    for (let i = 0; i < lobbyName.length; i++) h = ((h * 31) + lobbyName.charCodeAt(i)) | 0;
    return `call:${lobbyName.slice(0, 60)}-${Math.abs(h).toString(36)}`;
  }, [lobbyName]);
  const { reactions: callReactions, react: sendCallReaction } = useCallReactions({
    sendMessage,
    onMessage,
    channel: isJoined ? reactionChannel : '',
    lobbyName,
  });

  const chatRegistrar = useCallback(
    (handler: (msg: GatewayMessage) => void) => (onMessage ? onMessage(handler) : () => {}),
    [onMessage],
  );
  // Reactions on the call's chat messages. The library hook reads its socket
  // from GatewaySocketProvider by default and THREW without one, which is why
  // this surface has had no reactions since the first attempt was reverted —
  // the overlay renders in trees (and tests) that have no provider. 0.49.0
  // takes the handles explicitly, and they are right here.
  const { reactions: chatReactions, reactionsFor: callReactionsFor, toggle: toggleCallReaction } = useReactions(
    isJoined ? callChatChannel : '',
    { socket: { send: sendMessage, onMessage: chatRegistrar } },
  );
  const callReactionsForMessage = useCallback(
    (messageId: string) =>
      callReactionsFor(messageId).map((r) => ({
        emoji: r.emoji,
        userId: (r as { userId?: string; clientId?: string }).userId
          ?? (r as { clientId?: string }).clientId
          ?? '',
        displayName: (r as { displayName?: string }).displayName,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [callReactionsFor, chatReactions],
  );
  const handleToggleCallReaction = useCallback(
    (messageId: string, emoji: string) => toggleCallReaction(emoji, { targetId: messageId, userId: identityUserId }),
    [toggleCallReaction, identityUserId],
  );

  const callChat = useCallChat({
    sendMessage,
    onMessage: chatRegistrar,
    // Join only while in the call; '' maps to the adapter's noop sentinel.
    currentChannel: isJoined ? callChatChannel : '',
    // Static: the overlay unmounts with the call; ws reconnects mid-call
    // re-join via the call-resume machinery re-mounting this tree.
    connectionState: 'connected',
    displayName,
  });
  // Attachments dropped in the call thread go over the same authenticated
  // upload route every other chat surface uses — `<img src>` pointed at the
  // gateway's raw URL comes back 403 without this. See
  // `hooks/useAuthedAttachmentSrc.ts`.
  const callChatAttachmentSrc = useAuthedAttachmentSrc();
  /**
   * The message being quoted in the call chat, held here until send — same
   * split MessagesPage and DocumentChatPanel make: reply starts on a
   * MESSAGE, ends in the composer.
   */
  const [callChatReplyTo, setCallChatReplyTo] = useState<{
    messageId: string; author: string; text: string; timestamp?: string;
  } | null>(null);
  const handleCallChatSend = useCallback((content: string, extra?: Record<string, unknown>) => {
    callChat.send(content, callChatReplyTo ? { ...(extra ?? {}), replyTo: callChatReplyTo } : extra);
    setCallChatReplyTo(null);
  }, [callChat, callChatReplyTo]);

  // ── Reaching the rest of the call's chat ─────────────────────────────
  //
  // This was the one chat surface in the app with no history: the join push
  // carries twenty messages, nothing here ever asked for more, and everything
  // older than that was simply gone from the UI. Rejoin a room call that has
  // been running all afternoon and the transcript started twenty lines back
  // with no way to reach what was said before. The adapter has always had
  // `loadHistory` — the panel was never told to offer it.
  //
  // Shaped after DocumentChatPanel rather than MessagesPage: same embedded
  // panel, and, more to the point, same reason its count-based test would
  // lie here (see `callChatAtStart`).
  const [callChatHistoryLimit, setCallChatHistoryLimit] = useState(JOIN_HISTORY_LIMIT);
  const [callChatLoadingMore, setCallChatLoadingMore] = useState(false);
  /**
   * The gateway has handed us the whole thread — there is nothing older.
   *
   * Read from the `chat/history` frame rather than inferred from
   * `messages.length >= limit`, because on THIS surface the count is not a
   * measure of history at all. With captions on, the speaker's own client
   * posts every final caption line into this very channel (`callChat.send`
   * in the captions effect below), so a four-message call thread crosses
   * twenty within a minute of anybody talking and the count-based test would
   * offer "earlier messages" that have never existed. Live arrivals from
   * people on the call do the same thing, more slowly.
   *
   * The honest signal is the frame: the gateway answers a request for N with
   * at most N, so FEWER than we asked for is the start of the thread. It is
   * also the receipt that clears the spinner — a reload that returns exactly
   * what was already on screen does not change `messages.length`, so an
   * effect watching the length would leave the button spinning forever.
   */
  const [callChatAtStart, setCallChatAtStart] = useState(false);
  /** What we last asked the gateway for. A join push carries JOIN_HISTORY_LIMIT. */
  const callChatRequestedRef = useRef(JOIN_HISTORY_LIMIT);

  // Paging is per-THREAD state, and this overlay can be pointed at a
  // different thread without unmounting: `callChatChannel` is derived from
  // `lobbyName`, and the >100-char hashing fallback above means even the
  // hashed form can change under us. `useCallChat` follows by joining the new
  // channel and the gateway pushes its last twenty — so a limit carried over
  // from the previous conversation would describe one nobody is looking at
  // any more, offering or withholding earlier messages on the strength of the
  // OLD thread's depth. It starts again with the thread. `isJoined` is in
  // here because it is half of what the hook is actually joined to.
  useEffect(() => {
    setCallChatHistoryLimit(JOIN_HISTORY_LIMIT);
    setCallChatLoadingMore(false);
    setCallChatAtStart(false);
    callChatRequestedRef.current = JOIN_HISTORY_LIMIT;
  }, [callChatChannel, isJoined]);

  // The pending quote follows the CHANNEL only, not the join. A quote held
  // against a message in the previous thread has nothing left to point at and
  // would ride `metadata.replyTo` into the new one — but a rejoin is the same
  // thread, and dropping somebody's half-written reply because the socket
  // blinked is a worse bug than the one that would fix.
  useEffect(() => { setCallChatReplyTo(null); }, [callChatChannel]);

  // The gateway's answer, watched on the socket this overlay already holds.
  // `useChat` surfaces no history frame — it only replaces the list — so the
  // two facts paging needs (how many came back, and that the request landed
  // at all) can only be read here. Both envelope shapes, matching
  // DocumentChatPanel: the nested one, and the flat one an older gateway
  // still sends.
  useEffect(() => {
    if (!isJoined) return undefined;
    const settleHistory = (count: number) => {
      setCallChatAtStart(count < callChatRequestedRef.current);
      setCallChatLoadingMore(false);
    };
    return chatRegistrar((msg: GatewayMessage) => {
      if (!msg || msg.channel !== callChatChannel) return;
      if (msg.type === 'chat' && msg.action === 'joined') {
        // A re-join cuts the server's view back to the last twenty whatever
        // we had expanded it to — and this tree gets re-joined without being
        // asked: the call-resume machinery re-mounts it after a socket drop.
        // Paging has to follow the server, or an expanded reader would be
        // told they were at the start of a thread that had just been
        // truncated behind them.
        setCallChatHistoryLimit(JOIN_HISTORY_LIMIT);
        setCallChatAtStart(false);
        setCallChatLoadingMore(false);
        callChatRequestedRef.current = JOIN_HISTORY_LIMIT;
        return;
      }
      if ((msg.type === 'chat' && msg.action === 'history') || msg.type === 'chat:history') {
        settleHistory(Array.isArray(msg.messages) ? msg.messages.length : 0);
      }
    });
  }, [chatRegistrar, callChatChannel, isJoined]);

  const handleCallChatLoadMore = useCallback(() => {
    const next = callChatHistoryLimit + HISTORY_PAGE;
    setCallChatHistoryLimit(next);
    setCallChatLoadingMore(true);
    callChatRequestedRef.current = next;
    callChat.loadHistory(next);
  }, [callChatHistoryLimit, callChat]);

  // A full page came back, so there may be more behind it — unless the
  // gateway has already told us we have the whole thread.
  const callChatHasMore = !callChatAtStart && callChat.messages.length >= callChatHistoryLimit;

  // Floating, draggable chat — anchored left of the call widget by
  // default, movable anywhere, position persisted. Chat lives HERE (not
  // in the settings modal): the modal's backdrop blocked the call and
  // its light-styled panel rendered invisible text on the dark surface
  // (operator screenshot, 2026-08-25).

  // ── Live captions ────────────────────────────────────────────────────
  // Toggle → platform-api arms a per-participant LVS audio tap feeding
  // the whisper sidecar; caption lines come back over the gateway WS on
  // `captions:<arn>` (generic subscribe service). The SPEAKER's own
  // client posts each of its final lines into the call chat, so
  // attribution is native and no server-side identity mapping exists.
  const { idToken: captionsIdToken } = useIdentityContext();
  const [captionsOn, setCaptionsOn] = useState(false);
  const [captionLines, setCaptionLines] = useState<CaptionLine[]>([]);
  // Read the live value from the tab handler without making it depend on
  // (and churn with) captionsOn.
  const captionsOnRef = useRef(false);
  useEffect(() => { captionsOnRef.current = captionsOn; }, [captionsOn]);
  const captionArn = useMemo(() => {
    try { return stageToken ? decodeArn(stageToken) : null; } catch { return null; }
  }, [stageToken]);
  // The WS channel is a hashed form of the arn (50-char channel-name cap
  // in the subscribe service) — computed async via webcrypto.
  const [captionChannel, setCaptionChannel] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!captionArn) { setCaptionChannel(null); return undefined; }
    void captionWsChannel(captionArn).then((ch) => { if (!cancelled) setCaptionChannel(ch); });
    return () => { cancelled = true; };
  }, [captionArn]);
  const sentCaptionIdsRef = useRef<Set<string>>(new Set());
  const memberNameByPid = useMemo(() => {
    const m = new Map<string, string>();
    for (const mem of members) {
      if (mem.participantId && mem.displayName) m.set(mem.participantId, mem.displayName);
    }
    return m;
  }, [members]);
  // The speaker id on caption frames is the SFU-side producer key, which
  // is the WIRE participantId (memberId-swapped when the WHIP URL carried
  // ?memberId=). The `participantId` PROP is the API-issued id and can
  // differ — self-detection must use the members list's own self entry.
  const selfWireIds = useMemo(() => {
    const ids = new Set<string>();
    for (const mem of members) {
      if (mem.isSelf) {
        if (mem.participantId) ids.add(mem.participantId);
        if (mem.memberId) ids.add(mem.memberId);
      }
    }
    if (participantId) ids.add(participantId);
    return ids;
  }, [members, participantId]);

  const toggleCaptions = useCallback(() => {
    const next = !captionsOn;
    setCaptionsOn(next);
    if (!next) setCaptionLines([]);
    if (!captionArn || !captionChannel) return;
    sendMessage({
      service: 'subscribe',
      action: next ? 'subscribe' : 'unsubscribe',
      channel: captionChannel,
    });
    const apiBase = (import.meta.env as Record<string, string | undefined>).VITE_PLATFORM_API_URL
      ?? 'http://localhost:13001';
    void fetch(`${apiBase}/api/video/captions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(captionsIdToken ? { Authorization: `Bearer ${captionsIdToken}` } : {}),
      },
      body: JSON.stringify({ channelArn: captionArn, enabled: next }),
    }).catch(() => { /* tap orchestration is best-effort; toggle stays local */ });
  }, [captionsOn, captionArn, captionChannel, sendMessage, captionsIdToken]);

  useEffect(() => {
    if (!captionsOn || !onMessage || !captionChannel) return undefined;
    const chan = captionChannel;
    return onMessage((msg) => {
      const m = msg as { type?: string; channel?: string; data?: Record<string, unknown> };
      if (m?.type !== 'caption' || m.channel !== chan) return;
      const d = m.data ?? {};
      const text = typeof d.text === 'string' ? d.text : '';
      const speakerId = typeof d.participantId === 'string' ? d.participantId : '';
      if (!text || !speakerId) return;
      const id = String(d.id ?? `${speakerId}-${String(d.seq ?? '')}`);
      const line: CaptionLine = {
        id,
        speakerId,
        speakerName: memberNameByPid.get(speakerId),
        text,
        at: typeof d.at === 'string' ? d.at : new Date().toISOString(),
        interim: Boolean(d.interim),
      };
      setCaptionLines((prev) => [...prev.filter((l) => l.id !== id), line].slice(-50));
      // Speaker-side chat injection: only MY lines, only final, only once.
      if (!line.interim && selfWireIds.has(speakerId) && !sentCaptionIdsRef.current.has(id)) {
        sentCaptionIdsRef.current.add(id);
        callChat.send(text);
      }
    });
  }, [captionsOn, onMessage, captionChannel, memberNameByPid, selfWireIds, callChat]);


  // `members` is the canonical SessionMember[] from lvs-react 0.5.0 — read
  // directly. Each member carries memberId, userId, isSelf, isOwner,
  // displayName, tracks: SessionTrack[] (kind + muted), streams, and
  // screenStream. No FE-side participants→members adapter is needed; the
  // server arbitrates cross-tab ownership (member.owner.changed) so the
  // legacy selfSiblingPids / :screen-suffix / call.participant-state
  // sibling-guessing code is gone (see the participant-state section below).

  const [isMuted, setIsMuted] = useState(false);
  // An audio-only call publishes no video track, so starting this at `true`
  // was a straight lie: the camera button read "on", the stage rendered a
  // tile for a camera that was never opened, and the caller stared at a black
  // rectangle with their own name on it. Toggling the button still turns the
  // camera on mid-call — that is how an audio call becomes a video one.
  const [isCameraOn, setIsCameraOn] = useState(!audioOnly);

  // ── Device preferences (Devices tab) ───────────────────────────────────
  // Mic, camera and speaker choice, shared with every other surface that
  // reads/writes `call-device-preferences` (useDevicePreferences.ts).
  // What "apply immediately" means differs per device, because each one
  // is wired to a different part of the call:
  //
  //   - Speaker: `applySpeaker` calls `setSinkId` on every <audio>/<video>
  //     element it finds. There is exactly one call mounted at a time, so
  //     `document` is an honest scope — no separate DOM ref is needed for
  //     the two widget render paths below (expanded vs. docked chrome).
  //
  //   - Camera: reuses the SAME sender-level swap the media-effects
  //     hot-swap above already does (`replaceLocalVideoTrack`) — it just
  //     needs a freshly acquired track for the NEW device instead of the
  //     effects engine's output. The new track is routed through the
  //     effects engine first (`attach`), if one is mounted, so an active
  //     blur/filter survives the device change instead of the hot-swap
  //     effect above silently reverting it on its next render. Only
  //     attempted while actually joined with the camera on: with the
  //     camera off there is no sender to swap, so the preference just
  //     waits for the next enableCamera() or the next call to join with it.
  //
  //   - Microphone: lvs-react's UseLVSHangoutResult has no
  //     replaceLocalAudioTrack — only the video sender has a hot-swap seam
  //     (see live-video-streaming/packages/lvs-react/src/index.d.ts). The
  //     mic is only ever (re)acquired at join or by the dead-track
  //     recovery path inside setCameraEnabled, neither of which this
  //     overlay can invoke mid-call for a device CHANGE (as opposed to a
  //     mute toggle). So a live microphone swap is genuinely not reachable
  //     from here — the preference is saved for the next call, and the
  //     Devices panel says so explicitly rather than implying it worked.
  const { preferences: devicePreferences, setPreferences: setDevicePreferences } = useDevicePreferences();
  const deviceSwapCameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const handleDeviceChange = useCallback((next: DevicePreferences) => {
    const prev = devicePreferences;
    setDevicePreferences(next);

    if (next.speakerId !== prev.speakerId && typeof document !== 'undefined') {
      void applySpeaker(document, next.speakerId);
    }

    if (next.cameraId !== prev.cameraId && next.cameraId && isJoined && isCameraOn
      && typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      void navigator.mediaDevices
        .getUserMedia({ video: { deviceId: { exact: next.cameraId }, width: { ideal: 1280 }, height: { ideal: 720 } } })
        .then(async (stream) => {
          const raw = stream.getVideoTracks()[0];
          if (!raw) return;
          const output = effectsForSwap ? effectsForSwap.attach(raw) : raw;
          const ok = await replaceLocalVideoTrack(output);
          // Close the camera we opened for the PREVIOUS manual swap — the
          // engine's setSource() never stops the source track it replaces
          // ("caller owns it", media-effects engine.d.ts), and
          // replaceLocalVideoTrack only stops the previously PUBLISHED
          // track, which is the processed output (not this raw device
          // stream) whenever effects are active. Nothing to stop on the
          // very first swap of a call: that predecessor is the hook's own
          // join-time track, which it — not this code — owns.
          const prevRaw = deviceSwapCameraTrackRef.current;
          deviceSwapCameraTrackRef.current = raw;
          if (prevRaw && prevRaw !== raw) { try { prevRaw.stop(); } catch { /* already gone */ } }
          if (!ok) {
            console.warn('[devices] replaceLocalVideoTrack failed — camera device change did not reach peers');
          }
        })
        .catch((err) => console.warn('[devices] could not open the chosen camera', err));
    }
  }, [devicePreferences, setDevicePreferences, isJoined, isCameraOn, effectsForSwap, replaceLocalVideoTrack]);
  const [duration, setDuration] = useState(0);

  // Lifecycle guards for `leave()` + late-arriving setState during
  // teardown:
  //   - mountedRef: flipped false in the unmount cleanup BEFORE any
  //     other cleanup runs. Effects (e.g. setInterval, onMessage
  //     handlers) that batch a setState during the unmount tick must
  //     consult this and bail. Without it, React 18+ surfaces an
  //     "Unable to perform a setState on an unmounted component" warning
  //     and — more practically — a setRemoteParticipantState/setSelfSiblingPids
  //     call from an in-flight onMessage handler can land AFTER unmount
  //     and resurrect state on a torn-down hook tree.
  //   - leftRef: idempotency guard for handleEnd. The remote-ended
  //     listener, the targeted-ring timeout, and the user's hang-up
  //     click can all fire concurrently; without this guard each
  //     re-enters handleEnd → leave() → setState chains on a hook
  //     that's already mid-teardown.
  // We declare this BEFORE the other effects so the unmount-flip
  // effect below runs LAST on teardown (effect cleanups fire in
  // reverse mount order — the first-mounted effect's cleanup runs
  // LAST, which means flipping `mountedRef` in the FIRST effect would
  // happen AFTER the later effects already tried their setState
  // cleanups. So we flip it in a tiny dedicated effect declared HERE,
  // ahead of everything else).
  const mountedRef = useRef(true);
  const leftRef = useRef(false);
  // layoutRemotes log signature — gates the [layoutRemotes] render debug log
  // (line ~711) on actual shape change. Without this, the log fires every
  // nowTick (1Hz) cascade + every whepHealthTick bump from cleanupPc /
  // connectionstatechange, which can spam 5+ lines/peer-churn.
  const lastLayoutRemotesSigRef = useRef<string>('');
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // Flip first — other cleanup paths consult this ref.
      mountedRef.current = false;
    };
  }, []);


  // Single-source-of-truth phase for the session. Replaces inline
  // (callState, connectionState, isJoined, error) combinations that
  // previously appeared at ≥7 render-time conditional sites — see
  // hub#1262. Inner machine always sees callState='active' (this
  // component is only rendered when the outer overlay has joined),
  // so phases here are constrained to {connecting, live, reconnecting,
  // failed}.
  const phase = useHangoutMachine({
    callState: 'active',
    connectionState,
    isJoined,
    sessionError: error,
  });

  // Relay the authoritative phase up. Keyed on `phase` alone so it fires on a
  // real transition rather than whenever the parent re-renders and hands us a
  // fresh callback identity — see the prop's doc comment for why the provider
  // cannot work this out for itself.
  useEffect(() => {
    onPhaseChange?.(phase);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);


  // Fatal hangout error → fire onSessionError exactly once per
  // failure transition. Phase-keyed dep ensures the effect runs only
  // when phase enters 'failed' (not on every parent re-render that
  // gives us a new onSessionError reference) — supersedes the
  // sessionErrorReportedRef latch.
  useEffect(() => {
    if (phase !== 'failed' || !error) return;
    onSessionError?.(error);
    onEnd();
    // Intentional: depend only on `phase` + `error`. onSessionError /
    // onEnd are captured at the moment phase flips; re-running on
    // their ref churn caused the original double-fire bug.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, error]);


  // The call joined without a camera — say so, once.
  //
  // A busy webcam used to end the whole call (see acquireLocalMedia in
  // lvs-react); now it joins with audio, which is right but silent. Someone
  // whose picture is simply missing, with no explanation, reasonably concludes
  // the app is broken — so route it through the same channel as a session
  // error, which the provider surfaces as a toast. It is deliberately NOT
  // `onSessionError`'s fatal path: nothing is being torn down here.
  const notedVideoUnavailableRef = useRef<string | null>(null);
  useEffect(() => {
    if (!videoUnavailable || notedVideoUnavailableRef.current === videoUnavailable) return;
    notedVideoUnavailableRef.current = videoUnavailable;
    onNotice?.(videoUnavailable);
  }, [videoUnavailable, onNotice]);

  const { idToken: joinedCallLogToken } = useIdentityContext();
  // A call you walked into leaves no `call` frame for useCallLogReporter to
  // overhear — the invite broadcast below is skipped for rooms and for every
  // joiner — so the session reports its own attendance. Places only; a `dm:`
  // lobby's ring frames already write both rows.
  useJoinedCallLog({
    idToken: joinedCallLogToken,
    userId: identityUserId,
    displayName,
    callId,
    lobbyName,
    audioOnly,
    isJoined,
  });

  // Room mode — register membership with the gateway's RoomService as
  // soon as the session mounts (NOT gated on WHIP/isJoined). Otherwise
  // the room-index occupancy badge stays at 0 until the user's media
  // negotiates, which can take 5-30s on cold clusters. WHIP failures
  // also leave the badge stuck at 0 forever — but the user IS in the
  // room from the gateway's POV, so the occupancy count should reflect
  // that. The leave is sent on the unmount cleanup of THIS effect (so
  // a graceful tab-close emits it before the WS closes) AND on hang-up
  // via the existing user-status:left envelope path.
  useEffect(() => {
    if (!isRoom) return;
    try {
      sendMessage({
        service: 'room',
        action: 'join',
        slug: roomSlug,
        participantId,
        displayName,
      });
    } catch { /* */ }
    return () => {
      try {
        sendMessage({
          service: 'room',
          action: 'leave',
          slug: roomSlug,
        });
      } catch { /* */ }
    };
  }, [isRoom, roomSlug, participantId, displayName, sendMessage]);

  // W10 — broadcast a global "user-in-call" status when this session
  // mounts (after isJoined flips true) + clear it when unmounting.
  // Sidebar / friend-list components listen via the gateway WS and
  // surface an in-call indicator + redirect call-clicks into the
  // user's existing lobby (deterministic dm: naming already makes
  // findOrCreate route both sides to the same channel).
  useEffect(() => {
    if (!isJoined) return;
    try {
      sendMessage({
        service: 'call',
        action: 'user-status',
        callerId: identityUserId,
        userId: identityUserId,
        callId,
        lobbyName,
        inCall: true,
      });
    } catch { /* */ }
    return () => {
      // Best-effort on cleanup — WS may already be closed, that's fine.
      try {
        sendMessage({
          service: 'call',
          action: 'user-status',
          callerId: identityUserId,
          userId: identityUserId,
          callId,
          lobbyName,
          inCall: false,
        });
      } catch { /* */ }
    };
  }, [isJoined, callId, lobbyName, identityUserId, sendMessage]);

  // Announce OUR departure on tab close / nav-away. Without this the
  // remote's tile sits on a frozen last-frame until the SFU's ICE
  // consent timeout (~45s). WebSocket close on beforeunload is racy, but
  // the outbound frame buffers synchronously through the WS
  // implementation so 99% of the time it lands before the socket closes.
  //
  // 2026-08-25 lifecycle fix: this used to emit `call.ended` for every
  // non-room call. `ended` is a CALL-WIDE terminal verb — the gateway
  // relays it verbatim and every peer whose overlay matches by callId
  // OR (for `dm:` lobbies) by lobbyName tears its whole session down.
  // Measured: closing one tab of a 3-person dm call unmounted the other
  // two widgets inside a second. A tab closing is one PARTICIPANT
  // leaving, so say exactly that — `user-status: left`, the same
  // per-user verb room mode has always used. The gateway's own
  // disconnect handler (CallService.handleDisconnect) then decides
  // whether the call continues (>=2 remaining), enters rejoin grace
  // (exactly 1 remaining — the refresh case), or is genuinely over. It
  // gets that decision right; the client was pre-empting it.
  useEffect(() => {
    const handleUnload = () => {
      try {
        sendMessage({
          service: 'call',
          action: 'user-status',
          callId,
          callerId: identityUserId,
          userId: identityUserId,
          lobbyName,
          status: 'left',
          // 'unload' (not 'hung-up') — the peer may be refreshing and
          // coming right back, so survivors show "reconnecting", not a
          // terminal "they left" state.
          reason: 'unload',
        });
      } catch { /* swallow — tab is closing */ }
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
    };
  }, [sendMessage, callId, identityUserId, lobbyName, isRoom]);

  // Broadcast a call invite EXACTLY ONCE per call — at session MOUNT,
  // not on isJoined. Gating on isJoined meant the callee's phone only
  // started ringing after the caller finished getUserMedia + WHIP
  // (3-10s on slow machines) — dead air for the caller, and every
  // invite-flow e2e spec timed out waiting for a toast that was still
  // queued behind the caller's own SFU join. Real telephony rings the
  // callee while the caller connects; findOrCreate lobby semantics make
  // join order irrelevant. If the caller's join then FAILS (camera
  // denied), the overlay's close path broadcasts `ended` for this
  // callId, which drops the callee's toast — ring-then-cancel, the
  // familiar behavior.
  const invitedRef = useRef(false);
  useEffect(() => {
    if (invitedRef.current) return;
    // CRITICAL — joiners must not broadcast a new invite. When the
    // callee clicks Join on the IncomingCallToast, their HangoutSession
    // hits isJoined=true and would otherwise re-broadcast `call.invite`
    // here. Broadcast invites (empty targetUserIds) fan out to every
    // connected user — including the original caller — making the
    // caller see a fresh "Incoming call" notification immediately after
    // their callee accepted. Ping-pong loop. Targeted invites would
    // fan back to the named targets, same problem.
    if (isJoiner) {
      invitedRef.current = true; // mark so we don't keep re-checking
      return;
    }
    // Room mode short-circuit: persistent rooms have no concept of an
    // "invite" — peers walk into the lobby via a shared link/route
    // (e.g. /r/{slug}). Broadcasting `call.invite` here would ring
    // every connected user with an incoming-call toast every time
    // anyone enters the room. Rooms must opt OUT of the targeted-
    // call signaling path entirely.
    if (isRoom) {
      invitedRef.current = true;
      return;
    }
    // Only mark sent AFTER the send completes. The underlying useWebSocket
    // send() silently no-ops when ws.readyState !== OPEN — if we set the
    // ref before sending and the socket happens to be closed at that
    // instant (briefly during reconnect), the invite gets permanently
    // dropped because the effect won't re-attempt. Now we re-run when the
    // socket reopens and the deps change.
    try {
      // Flat field layout — matches every other service (chat/presence/crdt
      // all send fields at top-level). Server's dispatch `{service, action,
      // ...data}` then yields `data = {callId, ...}` directly, which is
      // what CallService.handleCallEvent reads. Wrapping under `data:{}`
      // breaks the unwrap path → "callId and lobbyName are required" error.
      sendMessage({
        service: 'call',
        action: 'invite',
        callId,
        lobbyName,
        callerId: identityUserId,
        callerName: displayName,
        // When non-empty, gateway routes only to those users' tabs.
        // When empty, gateway broadcasts to everyone else (ambient).
        ...(isTargeted ? { targetUserIds } : {}),
      });
      invitedRef.current = true;
    } catch (e) {
      console.warn('[HangoutSession] invite send failed', e);
    }
  }, [callId, identityUserId, displayName, sendMessage, lobbyName, isTargeted, targetUserIds, isJoiner, isRoom]);

  // ----- Participant state sync (display names + screen-share flag) -----
  //
  // Pre-Wave-5 (realtime-modules v0.11.1 path): the SFU's WHEP answer used
  // an opaque `msid` string for remote tracks, so the receiver had no way
  // to display the sharer's real name or know they were screen-sharing —
  // ~140 LOC of `call.participant-state` SEND + LISTEN + selfSiblingPids
  // tracking lived here to close that gap, plus filter same-user-different-
  // tab phantom tiles.
  //
  // Wave-5+ (lvs-react v0.3.0): the SFU emits authoritative member state
  // over stage-WS — `member.displayName`, `member.tracks[].muted`,
  // `member.screenStream` are all server-emitted now. Cross-tab phantom
  // suppression uses the Redis-SETNX-arbitrated `member.isOwner` flag
  // (first tab wins the seat lock; remote tabs of the same user surface
  // with `isOwner: false` and are filtered at the render boundary). All
  // of which means: no FE broadcast, no FE listen, no selfSiblingPids
  // tracking. Net ~140 LOC delete, behavior preserved.

  const localMember = members.find(m => m.isSelf);
  // Server-arbitrated cross-tab dedup (Wave 5+): only show remote tabs
  // that hold the Redis-SETNX seat lock for their (sessionId, memberId)
  // pair. Pre-Wave-5 tokens default `isOwner: true` on all remotes
  // (no `mid` claim ⇒ no dedup ⇒ fail-open), so the legacy realtime-
  // modules path stays functional. Replaces the ~30 LOC selfSiblingPids
  // tracking that lived here before.
  //
  // No `:screen` suffix filter anymore — screen tracks live on the same
  // SessionMember as a SessionTrack with kind='screen', exposed via
  // `member.screenStream`. No ghost-producer filter — lvs-react v0.3.0
  // does `firstSeenAt + subscriberMs > 3s && !knownParticipant`
  // suppression internally.
  //
  // Filter rationale (post-LVS-parity audit, 2026-06-05):
  // - DROPPED `m.isOwner` gate — this was a gateway-invented filter not
  //   present in the LVS reference UI. The owner-changed event timing
  //   plus reconnect-driven clientId churn meant remotes intermittently
  //   showed `isOwner: false` and got silently dropped. The "2-in-call"
  //   counter + media streams arrive independent of owner state.
  // - DROPPED `m.tracks.length > 0` gate — between `participantJoined`
  //   and the first `trackPublished` there's a race window where tracks
  //   is empty. The LVS reference UI renders the participant (avatar
  //   placeholder) and lets RemoteTileSlot's `useTrackStateBump` swap
  //   to video the moment the first track lands.
  const remoteMembers = useMemo(
    () => members.filter(m => !m.isSelf),
    [members],
  );
  // Who may be @mentioned in the call chat: whoever is actually ON the call,
  // not the whole people directory. useConversationComposer's default (no memberIds
  // given) is "everyone" — right for an open room thread, wrong here, where
  // typing an old colleague's name should not read as if they can hear you.
  // See `onMentionNonMember` on the composer below for what picking one does.
  const callMemberIds = useMemo(
    () => new Set<string>([
      ...(identityUserId ? [identityUserId] : []),
      ...remoteMembers.map((m) => m.userId).filter((id): id is string => Boolean(id)),
    ]),
    [identityUserId, remoteMembers],
  );
  // Departure/arrival bookkeeping (2026-08-25 call-lifecycle work).
  // remoteMembersRef lets the gateway `user-status: left` listener read
  // the roster WITHOUT re-subscribing on every roster change (that
  // listener must stay mounted across the whole call).
  const remoteMembersRef = useRef(remoteMembers);
  useEffect(() => { remoteMembersRef.current = remoteMembers; }, [remoteMembers]);
  const lastDepartureRef = useRef<{ name: string; reason: string } | null>(null);
  const sawRemoteRef = useRef(false);
  const seenPeerIdsRef = useRef<Set<string>>(new Set());

  // Flipped true when ANY callee broadcasts call.accepted for our callId.
  // Used to clear the "Calling …" overlay BEFORE LVS media actually arrives
  // (which can take 5-15s once WHEP succeeds — too long to leave the caller
  // staring at the calling state thinking their callee never joined).
  const [calleeAccepted, setCalleeAccepted] = useState(resumed);
  useEffect(() => {
    if (!onMessage) return;
    // Room mode: nobody was rung, so there's no `accepted` event to wait
    // for. The "Calling…" pill is already gated off by isTargeted (rooms
    // pass targetUserIds=[]), but the early return makes the dead-code
    // path explicit for the next reader.
    if (isRoom) return;
    const unregister = onMessage((msg) => {
      if (!mountedRef.current) return;
      const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
      if (m.type !== 'call' || m.action !== 'accepted') return;
      const data = m.data ?? {};
      if (typeof data.callId !== 'string' || data.callId !== callId) return;
      console.info('[HangoutSession] callee accepted — clearing ring state');
      setCalleeAccepted(true);
    });
    return unregister;
  }, [onMessage, callId, isRoom]);

  // Callee-is-BUSY signal (2026-08-25). The callee's client answers a
  // targeted invite that lands while they're already in a call with
  // `user-status: {status:'busy'}`. Before this the caller had nothing:
  // the pill said "Calling Carol…" and kept saying it, whether she was
  // away from her desk or deliberately mid-conversation. It is NOT a
  // decline — she can still Switch — so the ring continues, it just
  // stops lying about what's happening.
  const [calleeBusy, setCalleeBusy] = useState(false);
  useEffect(() => {
    if (!onMessage) return;
    if (isRoom) return;
    const unregister = onMessage((msg) => {
      if (!mountedRef.current) return;
      const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
      if (m.type !== 'call' || m.action !== 'user-status') return;
      const data = m.data ?? {};
      if (data.status !== 'busy') return;
      if (typeof data.callId !== 'string' || data.callId !== callId) return;
      console.info('[HangoutSession] callee is on another call');
      setCalleeBusy(true);
    });
    return unregister;
  }, [onMessage, callId, isRoom]);

  const ringPillLabel = calleeBusy
    ? `${ringingLabel || 'They'} — on another call`
    : (ringingLabel || 'user');

  // The caller's side of a targeted ring before anyone answers (A11): no
  // peer on the stage and no `accepted` for this call yet. The shelf shows
  // the dock's `calling` phase for it, and the call clock waits for the
  // first accept (or arrival), so it reads 00:00 when the call begins
  // rather than counting the ring.
  const isRinging = isTargeted && remoteMembers.length === 0 && !calleeAccepted;
  // Between the callee's `accepted` and their first track reaching the stage
  // (~150–300 ms), the call has two people on it and one tile. Count the
  // accepted callee so the shelf goes "Calling…" → "2 people", never through
  // "1 person". Only before the first arrival: once someone has been seen,
  // the stage is the whole truth (a peer who left is gone from the count).
  const [hasSeenRemote, setHasSeenRemote] = useState(false);
  const awaitingAcceptedPeer = isTargeted && !resumed && calleeAccepted && remoteMembers.length === 0 && !hasSeenRemote;
  useEffect(() => {
    if (!isJoined || isRinging) return;
    const start = Date.now();
    setDuration(0);
    const t = setInterval(() => {
      // setInterval can fire one more time after unmount on slow
      // machines (the timer callback is queued before clearInterval
      // takes effect). Guard the setState.
      if (!mountedRef.current) return;
      setDuration(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(t);
  }, [isJoined, isRinging]);

  // Fast tile eviction (2026-08-24). The SFU is the LAST thing in the
  // system to find out that somebody left. When a peer's process dies
  // (crash, kill, sleep, network drop) their WHIP transport stays alive
  // until ICE consent expires — measured at ~45s against the local SFU —
  // and only then does `participant.left` fan out. Until it does, the
  // departed peer's last decoded frame sits frozen in everyone's grid.
  //
  // The gateway's call service already knows. It sees the socket close
  // and fans out `call.user-status: left` carrying the departed APP user
  // id — measured at +13ms after the process died, against +46,505ms for
  // the SFU's own participant.left. Same fact, 3,500x sooner.
  //
  // What made this hard is that the two sides speak different id
  // namespaces: the gateway says `dev-carol`, the roster is keyed on a
  // memberId UUID (uuidv5 of `${channelArn}#${userId}`). Comparing them
  // directly silently never matches. The SFU now stamps the token's `sub`
  // onto producer.added, lvs-client records it, and evictMemberByUserId
  // does the lookup — no name matching, no id guessing.
  //
  // Deliberately NOT wired to anything else:
  //  - a `:screen` departure never produces this envelope, so stopping a
  //    screen share still can't remove the sharer;
  //  - a camera-off unpublish/republish never produces it either;
  //  - a refreshing peer is genuinely gone for a moment, and comes back
  //    on the next producer.added (the gateway's own rejoin grace keeps
  //    the CALL alive meanwhile — this only drops the TILE).
  useEffect(() => {
    if (!onMessage) return;
    const unregister = onMessage((msg) => {
      if (!mountedRef.current) return;
      const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
      if (m.type !== 'call' || m.action !== 'user-status') return;
      const data = m.data ?? {};
      // Strictly the departure verb. The same action also carries
      // `inCall: true|false` presence pings with no `status` field —
      // those must not evict anyone.
      if (data.status !== 'left') return;
      const departedUserId = typeof data.userId === 'string' ? data.userId : null;
      // The cross-node envelope can arrive with a null userId (the peer's
      // node knew the client id but not the identity). Nothing to match
      // on — let the SFU handle that one.
      if (!departedUserId) return;
      if (departedUserId === identityUserId) return;
      const callIdMatches = typeof data.callId === 'string' && data.callId === callId;
      const lobbyMatches = typeof data.lobbyName === 'string' && data.lobbyName === lobbyName;
      if (!callIdMatches && !lobbyMatches) return;
      // Resolve the human name BEFORE eviction — afterwards the member
      // is gone from the roster and all we'd have is a raw `dev-…` id.
      const departing = remoteMembersRef.current.find(m => m.userId === departedUserId);
      const departedName = departing?.displayName || safeDisplayName(undefined, departedUserId);
      const reason = typeof data.reason === 'string' ? data.reason : 'left';
      const removed = evictMemberByUserId(departedUserId);
      if (removed > 0) {
        console.info('[HangoutOverlay] evicted departed peer on gateway signal', {
          userId: departedUserId, tiles: removed, reason,
        });
      }
      // Departure is a fact the survivors are entitled to hear. Before
      // this the tile just vanished — in a 3-person call you couldn't
      // tell "Bob hung up" from "Bob's video froze". Fired even when
      // `removed === 0` (the frame can beat the SFU's roster).
      lastDepartureRef.current = { name: departedName, reason };
      onPeerLeft?.({ userId: departedUserId, name: departedName, reason });
    });
    return unregister;
  }, [onMessage, callId, lobbyName, identityUserId, evictMemberByUserId, onPeerLeft]);

  // Terminal state for a call whose last peer left (2026-08-25).
  //
  // Before: the survivor of a 1:1 sat in a widget with zero remote
  // tiles, a running timer and "1 in call" — no "Carol left", no "call
  // ended", nothing to click. Measured live: hank held that dead room
  // indefinitely after carol hung up.
  //
  // Only fires once we've actually SEEN a remote (so the caller's
  // pre-answer ringing state is untouched, and so a broadcast lobby you
  // opened alone doesn't instantly "end"), and only for `dm`-mode
  // calls — a persistent room legitimately outlives everyone in it.
  //
  // 'hung-up' is a decision, so we go terminal at once. Any other
  // reason (tab close, refresh, network drop) means the gateway has put
  // the call into its rejoin grace — we stay put and let the peer come
  // back; if they don't, the gateway's synthetic `ended` closes us with
  // reason 'rejoin-grace-expired'.
  useEffect(() => {
    if (isRoom) return;
    if (remoteMembers.length > 0) {
      sawRemoteRef.current = true;
      setHasSeenRemote(true);
      return;
    }
    if (!sawRemoteRef.current) return;
    const departure = lastDepartureRef.current;
    if (departure?.reason !== 'hung-up') return;
    console.info('[HangoutSession] last peer hung up — call over', departure);
    onCallTerminated?.({ name: departure.name, reason: 'hung-up' });
    onEnd();
  }, [isRoom, remoteMembers.length, onCallTerminated, onEnd]);


  // Arrival notice (2026-08-25). Anyone who joins a call you're already
  // in is announced. Previously a third party could walk into a private
  // `dm:` call and the only signal was a new tile appearing — the UX
  // audit's "no ring, no knock, no consent, no notification to anyone
  // already there". The knock flow (HangoutDomainProvider.callUser) now
  // asks permission first for private calls; this is the receipt.
  //
  // Suppressed for the very first roster fill so joining an existing
  // call doesn't fire N toasts about people who were already there.
  const arrivalsArmedRef = useRef(false);
  useEffect(() => {
    if (!isJoined) return;
    const known = seenPeerIdsRef.current;
    const fresh: string[] = [];
    for (const m of remoteMembers) {
      const key = m.userId || m.participantId;
      if (!key || known.has(key)) continue;
      known.add(key);
      fresh.push(m.displayName || safeDisplayName(undefined, m.userId));
    }
    if (!arrivalsArmedRef.current) {
      // First pass after join — treat everyone present as pre-existing.
      arrivalsArmedRef.current = true;
      return;
    }
    for (const name of fresh) onPeerJoined?.(name);
  }, [isJoined, remoteMembers, onPeerJoined]);

  // Targeted-call ringing timeout. For targeted (1:1 or group) calls only,
  // if no callee has joined within 60s, auto-end so the caller's "Calling X…"
  // doesn't hang forever. Ambient/broadcast hangouts have no timeout — the
  // caller can sit alone in the lobby indefinitely.
  // Bumped from 30s to 60s — the worst-case WHEP reconnect ladder
  // (1+2+4+8+16=31s) used to overflow the old timeout, causing legitimate
  // calls to abort right before they would have connected.
  const TARGETED_RING_TIMEOUT_MS = 60_000;
  // 2026-08-25 "rings forever" fix. `calleeAccepted` used to DISABLE the
  // timeout outright, on the theory that an accept means media is on the
  // way. It isn't always: a callee who presses Join on a toast while
  // already in another call emits `accepted` and then never arrives —
  // the exact sequence the UX audit hit, leaving the caller's "Calling…"
  // pill counting past 1:42 with no timeout and no "no answer". An
  // accept now BUYS TIME (a shorter post-accept deadline for media to
  // land) instead of buying immunity.
  const POST_ACCEPT_JOIN_TIMEOUT_MS = 30_000;
  useEffect(() => {
    if (!isTargeted || resumed) return;
    if (!isJoined) return;
    if (remoteMembers.length > 0) return;
    const t = setTimeout(() => {
      console.info('[HangoutSession] targeted call timed out — no answer', { calleeAccepted });
      onCalleeNoAnswer?.(ringingLabel, { callId, lobbyName, targetUserIds });
      onEnd();
    }, calleeAccepted ? POST_ACCEPT_JOIN_TIMEOUT_MS : TARGETED_RING_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [isTargeted, resumed, ringingLabel, isJoined, remoteMembers.length, calleeAccepted, onEnd, onCalleeNoAnswer, callId, lobbyName, targetUserIds]);

  // The detector rebuilds its audio graph (a source + analyser per person)
  // whenever `participants` changes identity, so it gets a list that only
  // changes when a person or a stream does — not on every overlay render
  // (the member list is re-derived on each 1 Hz tick and WHEP health bump).
  const speakerSig = [
    ...(localMember ? [localMember] : []),
    ...remoteMembers,
  ].map((m) => `${m.participantId}=${m.streams.map((st) => st.id).join('+')}`).join('|');
  const speakerMembersRef = useRef({ localMember, remoteMembers });
  speakerMembersRef.current = { localMember, remoteMembers };
  const speakerParticipants = useMemo(() => {
    const { localMember: me, remoteMembers: others } = speakerMembersRef.current;
    return [
      ...(me ? [{ participantId: me.participantId, streams: me.streams }] : []),
      ...others.map(p => ({ participantId: p.participantId, streams: p.streams })),
    ];
  }, [speakerSig]); // eslint-disable-line react-hooks/exhaustive-deps
  const { activeSpeakerId } = useActiveSpeaker({ participants: speakerParticipants });

  // Who may publish: the host's per-row control (People tab) and our own
  // revoked / granted state. See usePublishControl. Declared before the tiles
  // because every surface marks a view-only participant.
  // Optional: the overlay also mounts without a ToastProvider (doc-editor
  // panel, component tests), where skipping the notification is fine.
  const toastCtx = useToastOptional();
  const { idToken: publishControlIdToken } = useIdentityContext();
  const publishControl = usePublishControl({
    sessionId,
    lobbyName,
    selfUserId,
    idToken: publishControlIdToken,
    remoteMembers,
    nameOf: memberName,
    publishRevoked,
    publishRevokedReason,
    startPublishing,
    toast: toastCtx?.toast ?? null,
    onRevoked: () => { setIsMuted(true); setIsCameraOn(false); },
    onPublishingStarted: () => { setIsMuted(false); setIsCameraOn(!audioOnly); },
  });
  // participantId → the host's view of that person (what LVS says, or what
  // the host just set until LVS agrees).
  const publishTargetById = useMemo(
    () => new Map(publishControl.participants.map((t) => [t.id, t])),
    [publishControl.participants],
  );
  const accessOf = useCallback(
    (id: string): { access?: 'view-only' } => (publishTargetById.get(id)?.viewOnly ? { access: 'view-only' } : {}),
    [publishTargetById],
  );
  // Our own mic, camera and share say why they are off while we may not publish.
  const ownPublishReason = publishBlocked
    ? publishDisabledReason({ publishRevoked, canPublish: false })
    : undefined;
  const localAccess: { access?: 'view-only' } = publishBlocked ? { access: 'view-only' } : {};
  // The host's ⋯ on another person's roster row; nobody else gets one.
  const publishRequest = publishControl.request;
  const publishBusy = publishControl.busy;
  const isPublishHost = publishControl.isHost;
  const rosterRowMenu = useCallback(
    (row: RosterParticipant) => (isPublishHost && !row.isLocal
      ? publishRowMenu(publishTargetById.get(row.id), publishRequest, publishBusy)
      : null),
    [isPublishHost, publishTargetById, publishRequest, publishBusy],
  );

  // Build layout participants. ParticipantTile is purely presentational —
  // we pre-render <video> elements with srcObject attached.
  //
  // Camera-off render parity: when the user toggles camera off, the track's
  // `enabled` flips false (which is the right behavior over-the-wire — we
  // stop sending video), but the local <video srcObject={stream}> still
  // shows the last camera frame. Swap in an Avatar placeholder so the
  // local tile reflects the same state remote viewers see.
  const layoutLocal = useMemo<HangoutLayoutParticipant | null>(() => {
    if (!localMember) return null;
    const stream = localMember.streams[0];
    // Direct LVS port: bare <video srcObject> with self-mirror via
    // scale-x-[-1], muted locally to avoid feedback. No autoplay gate
    // needed for the local tile (self-originated stream is allowed).
    // Camera off → pass NO videoElement: ParticipantTile's own avatar
    // fallback renders AND stamps data-track-kind='avatar'. Passing a
    // custom avatar <div> here counted as a videoElement, so the tile
    // kept advertising kind='camera' with the camera off (e2e's
    // camera-toggle assertion + any tooling reading the attr saw a lie).
    const videoElement = isCameraOn && stream
      ? (
        <video
          autoPlay
          playsInline
          muted
          ref={(el) => { if (el && el.srcObject !== stream) el.srcObject = stream; }}
          className="w-full h-full object-cover scale-x-[-1]"
        />
      )
      : undefined;
    return {
      id: localMember.participantId,
      displayName,
      isMuted,
      isLocal: true,
      videoElement,
      ...(publishBlocked ? { access: 'view-only' as const } : {}),
    };
  }, [localMember, displayName, isMuted, isCameraOn, publishBlocked]);

  const layoutRemotes = useMemo<HangoutLayoutParticipant[]>(
    () => {
      // PERMANENT diagnostic — dumps the per-render mapping of remote
      // memberId → displayName + own-tab pid + identity. If a future
      // regression ever re-routes our OWN identity's name onto a remote
      // tile (the historical "Hank Anderson in Carol's slot" bug class),
      // this single log line surfaces it immediately.
      //
      // Also includes the *unfiltered* `members` shape (only id/userId/
      // isSelf/isOwner/tracksByKind) so the "everyone in the room but
      // remotes:[]" failure mode (2026-06-02 two-tab repro: 4 producers
      // wired SFU-side, fan-out skew = 2, both stage-WS subscribed and
      // got replay, yet remoteMembers is empty) is debuggable from a
      // single console line. The filter dropping a remote because
      // `tracks.length === 0` or `isOwner === false` shows up as a
      // member appearing in `members` but missing from `remotes`.
      //
      // Gated on a content-shape signature: realtime-modules' `participants`
      // memo recomputes every nowTick (1Hz) and every whepHealthTick bump
      // from cleanupPc / connectionstatechange, which spammed 5+ identical
      // lines/peer-churn. The signature captures the same dimensions the
      // log payload reports so any meaningful transition still surfaces.
      const sig = JSON.stringify({
        p: participantId,
        u: identityUserId,
        m: members.map(m => [
          m.memberId ?? m.participantId,
          m.userId,
          m.isSelf,
          m.isOwner,
          m.tracks.map(t => `${t.kind}${t.muted ? '!' : ''}`).join(','),
          m.streams.length,
        ]),
        r: remoteMembers.map(m => [m.memberId ?? m.participantId, m.displayName, m.userId]),
      });
      if (sig !== lastLayoutRemotesSigRef.current) {
        lastLayoutRemotesSigRef.current = sig;
        console.debug('[layoutRemotes] render', {
          localPid: participantId,
          localUserId: identityUserId,
          members: members.map(m => ({
            id: m.memberId ?? m.participantId,
            userId: m.userId,
            isSelf: m.isSelf,
            isOwner: m.isOwner,
            trackKinds: m.tracks.map(t => `${t.kind}${t.muted ? '!muted' : ''}`),
            streamCount: m.streams.length,
            streamTracks: m.streams.map(s => ({
              id: s.id,
              tracks: s.getTracks().map(t => ({
                kind: t.kind,
                ready: t.readyState,
                muted: t.muted,
              })),
            })),
          })),
          remotes: remoteMembers.map(m => ({ id: m.memberId ?? m.participantId, displayName: m.displayName, userId: m.userId })),
        });
      }
      return remoteMembers.map(m => {
        const audioTrack = m.tracks.find(t => t.kind === 'audio');
        // Camera-off parity for REMOTE tiles: the sender's PATCH flips
        // track.muted here, but the stream keeps its last frame — without
        // this gate the peer stares at frozen video forever. muted video
        // (or no video track) → no videoElement → ParticipantTile avatar.
        const videoTrack = m.tracks.find(t => t.kind === 'video');
        // Key on serverMuted (producer-state envelopes) — NOT `muted`,
        // which also folds in W3C decoder starvation: a fresh WHEP track
        // reads muted:true until frames flow, so gating on it hides the
        // <video> element and deadlocks playback (element never mounts →
        // frames never start). Only an intentional camera-off drops the
        // tile to avatar.
        const cameraOn = !(videoTrack as (typeof videoTrack & { serverMuted?: boolean }) | undefined)?.serverMuted;
        const stream = m.streams[0];
        const name = m.displayName || safeDisplayName(undefined, m.userId);
        // Remote camera tiles are NOT muted (we want audio to play),
        // which means Chrome/Safari can refuse the initial autoplay
        // when the user joins from a background tab or — most
        // commonly — an incognito window where engagement is zero.
        // The video element shows a permanently black rectangle in
        // that state even though tracks are bound. Wrapping in
        // <AutoplayGate> surfaces a recovery chip the first time
        // autoplay is rejected and runs document.querySelectorAll
        // ('video').play() on click, so every paused tile resumes
        // with a single tap. Bare <video> kept as the fallback for
        // the no-stream case (renders an Avatar placeholder).
        const videoElement = cameraOn && stream
          ? <AutoplayGate stream={stream} className="w-full h-full object-cover" />
          : undefined;
        return {
          id: m.participantId,
          displayName: name,
          isMuted: audioTrack ? audioTrack.muted : true,
          videoElement,
          ...accessOf(m.participantId),
        };
      });
    },
    [remoteMembers, participantId, identityUserId, accessOf],
  );

  // Spotlight video ref for the PiPButton — points at the same element
  // <StreamVideo> renders in the spotlight slot. PiPButton triggers
  // requestPictureInPicture on it. When no spotlight content (no
  // screen-share active), PiP isn't terribly useful but the button
  // gracefully no-ops via getVideoElement returning null.
  //
  // Declared early because spotlightContent (below) reads it; was
  // previously declared further down and hit a TDZ once spotlightContent
  // started resolving without a participant-state envelope (hub#1240).
  const spotlightVideoRef = useRef<HTMLVideoElement | null>(null);

  // Spotlight content:
  //   - Local user sharing → `localMember.screenStream` (precomputed by
  //     lvs-react v0.3.0 — grouped from SessionTrack[kind='screen']).
  //   - Remote user sharing → first remote `SessionMember` whose
  //     `screenStream` is populated. The legacy `${basePid}:screen`
  //     suffix participant-routing convention is gone in v0.3.0; screen
  //     tracks live on the SAME SessionMember as camera/audio.
  const localScreenSharer = localMember?.screenStream ? localMember : null;
  // F5 — multi-sharer: the old `.find()` spotlighted whichever member
  // happened to be first in the array. Track share START times and
  // spotlight the MOST RECENT sharer instead (matches "someone new
  // started presenting" expectations); everyone else's share stays
  // available the moment the current one stops.
  const shareStartRef = useRef<Map<string, number>>(new Map());
  const remoteScreenSharer = useMemo(() => {
    const sharers = remoteMembers.filter(m => Boolean(m.screenStream));
    const starts = shareStartRef.current;
    const live = new Set(sharers.map(m => m.participantId));
    for (const id of [...starts.keys()]) if (!live.has(id)) starts.delete(id);
    let latest: (typeof sharers)[number] | null = null;
    let latestTs = -1;
    for (const m of sharers) {
      let ts = starts.get(m.participantId);
      if (ts == null) { ts = Date.now(); starts.set(m.participantId, ts); }
      if (ts >= latestTs) { latestTs = ts; latest = m; }
    }
    return latest;
  }, [remoteMembers]);
  const remoteScreenStream = remoteScreenSharer?.screenStream ?? null;
  // F5 — attribute the spotlight to the SHARER (the layout otherwise
  // falls back to the active speaker's name, which is usually a
  // different person).
  const spotlightSharerLabel = localScreenSharer
    ? 'You'
    : remoteScreenSharer
      ? (remoteScreenSharer.displayName || safeDisplayName(undefined, remoteScreenSharer.userId))
      : undefined;

  // Local screen-share preview is muted by construction → never blocked
  // by autoplay policy, so bare <StreamVideo> stays. The remote spotlight
  // tile is non-muted (audio routed through it) and IS subject to
  // Chrome/Safari autoplay rejection when the user joins from a
  // background tab; wrap with <AutoplayGate> so the recovery chip can
  // surface and one click resumes playback for every paused <video>
  // on the page (covers grid tiles too via global play() walk).
  const spotlightContent = localScreenSharer?.screenStream
    ? <StreamVideo stream={localScreenSharer.screenStream} muted videoRef={spotlightVideoRef} />
    : remoteScreenStream
      ? <AutoplayGate stream={remoteScreenStream} videoRef={spotlightVideoRef} />
      : undefined;

  // The shelf draws the screen IN the sharer's tile (CallTileRow's contract),
  // not in a spotlight — a 132–176 px tile, so the whole screen is fitted.
  const shelfScreenShare = useMemo(() => {
    if (localScreenSharer?.screenStream && layoutLocal) {
      return {
        participantId: layoutLocal.id,
        element: <StreamVideo stream={localScreenSharer.screenStream} muted className="w-full h-full object-contain" />,
      };
    }
    if (remoteScreenSharer && remoteScreenStream) {
      return {
        participantId: remoteScreenSharer.participantId,
        element: <AutoplayGate stream={remoteScreenStream} className="w-full h-full object-contain" />,
      };
    }
    return null;
  }, [localScreenSharer, layoutLocal, remoteScreenSharer, remoteScreenStream]);

  // One trigger, rendered into whichever chrome is active — the docked
  // widget's `controlsExtras` and the expanded widget's MediaControlsBar
  // `extras`. Same element, same testid, so the affordance does not move
  // when the user expands.
  // Rendered into MediaControlsBar's `extras` slot (its documented
  // extension point for raise-hand / captions / settings-style actions),
  // so the control strip stays a ui-components composite.
  // ── Mid-call invite (2026-08-23) ────────────────────────────────────
  //
  // Starting a call had affordances and joining one had affordances, but
  // there was NO way to pull a third person into a call already running.
  // The signaling already supports it — `call.invite` carrying this
  // call's callId + lobbyName rings the target, and their existing
  // toast/Join path drops them into this same lobby (findOrCreate keys
  // on lobbyName, so they land in our SFU channel). Toasts go through
  // `toastCtx` (declared with the publish control above).
  const presenceCtx = usePresenceContextOptional();
  const presenceUsers = presenceCtx?.presenceUsers ?? [];

  // Candidates = the presence roster minus me. People already on the
  // call are kept but flagged, so the list reads as the full roster
  // rather than mysteriously omitting them.
  //
  // "Already here" comes from the call service's own user-status feed,
  // NOT from the SFU roster: `remoteMembers[].userId` is an SFU
  // participant identity (a UUID) while presence and call routing both
  // key on the app userId (`dev-carol`). Comparing across those two
  // namespaces silently never matches, which showed up as everyone on
  // the call being offered as invitable.
  const inCallUserCalls = useHangoutDomainOptional()?.inCallUserCalls;
  const inviteCandidates = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ userId: string; name: string; alreadyInCall?: boolean }> = [];
    for (const u of presenceUsers) {
      const uid = u.metadata?.userId as string | undefined;
      if (!uid || uid === identityUserId || seen.has(uid)) continue;
      seen.add(uid);
      out.push({
        userId: uid,
        name: (u.metadata?.displayName as string | undefined)
          ?? safeDisplayName(undefined, uid),
        alreadyInCall: inCallUserCalls?.get(uid)?.lobbyName === lobbyName,
      });
    }
    return out;
  }, [presenceUsers, inCallUserCalls, lobbyName, identityUserId]);

  // A private (`dm:`) lobby admits the people its name lists; anyone else we
  // invite is recorded as a guest of this live call FIRST, or their accept
  // opens a session platform-api refuses (404) and no call ever appears for
  // them (utils/callAdmission.ts). The ring waits for the grant.
  const { idToken: inviteIdToken } = useIdentityContext();
  const handleInvite = useCallback(async (userIds: string[]) => {
    if (userIds.length === 0) return;
    if (!(await grantCallGuests(inviteIdToken, lobbyName, userIds))) {
      toastCtx?.toast('Could not add them to this call', { type: 'error' });
      return;
    }
    try {
      sendMessage({
        service: 'call',
        action: 'invite',
        // THIS call — not a new one. The invitee joins our lobby.
        callId,
        lobbyName,
        callerId: identityUserId,
        callerName: displayName,
        targetUserIds: userIds,
      });
      // Confirm the ring went out. Worth the noise: the way this
      // feature failed before was SILENT — the invite was dropped
      // server-side and the caller had a closed dialog and no ring to
      // explain it. A caller who sees "Ringing Bob" and no answer knows
      // to try something else.
      const names = userIds.map((uid) =>
        inviteCandidates.find((c) => c.userId === uid)?.name ?? 'them');
      toastCtx?.toast(
        names.length === 1
          ? `Ringing ${names[0]}…`
          : `Ringing ${names.length} people…`,
        { type: 'info' },
      );
    } catch (e) {
      console.warn('[HangoutSession] mid-call invite failed', e);
      toastCtx?.toast('Could not send the invite', { type: 'error' });
    }
  }, [sendMessage, callId, lobbyName, identityUserId, displayName, inviteCandidates, toastCtx, inviteIdToken]);

  // CallWidget still needs CallWidgetParticipant[] for its own controls
  // logic (mute/camera display, "X in call" count) — strip it down.
  const widgetLocal = useMemo<CallWidgetParticipant>(() => ({
    id: localMember?.participantId ?? participantId,
    displayName,
    videoStream: localMember?.streams[0] ?? null,
    ...(publishBlocked ? { access: 'view-only' as const } : {}),
  }), [localMember, participantId, displayName, publishBlocked]);

  const widgetRemote = useMemo<CallWidgetParticipant[]>(
    () => {
      // Dedup by identity (state.userId) so the CallWidget "X in call"
      // count reflects DISTINCT people, not raw producer count. Without
      // this, a user with two tabs (or a not-yet-culled ghost producer)
      // inflates the count by one per extra producer. Producers without
      // an associated identity broadcast yet fall through unfiltered
      // (using participantId as the dedup key) so we don't accidentally
      // collapse two real strangers who haven't sent state yet.
      const seenIdentities = new Set<string>();
      const out: CallWidgetParticipant[] = [];
      for (const m of remoteMembers) {
        // Dedup by userId (canonical identity) — falls back to memberId
        // then participantId for pre-Wave-5 tokens that didn't carry sub.
        const identityKey = m.userId ?? m.memberId ?? m.participantId;
        if (seenIdentities.has(identityKey)) continue;
        seenIdentities.add(identityKey);
        const audioTrack = m.tracks.find(t => t.kind === 'audio');
        const videoTrack = m.tracks.find(t => t.kind === 'video');
        const cameraOn = Boolean(videoTrack) && !videoTrack!.muted;
        out.push({
          id: m.participantId,
          displayName: m.displayName || safeDisplayName(undefined, m.userId),
          // When peer toggled camera off, null the stream so CallWidget
          // falls through to its own avatar fallback (mirror of the local-
          // tile pattern). Audio-off surfaces as the muted-mic glyph.
          videoStream: cameraOn ? (m.streams[0] ?? null) : null,
          isMuted: audioTrack ? audioTrack.muted : true,
          ...accessOf(m.participantId),
        });
      }
      return out;
    },
    [remoteMembers, accessOf],
  );

  // Granted back but not publishing yet: the mic and camera buttons are the
  // natural place to press, so they start publishing (both, as one WHIP).
  const publishStartPending = publishControl.grantReady;
  const startPublishingFromControls = publishControl.start;

  const handleEnd = useCallback(() => {
    // Idempotency: handleEnd is fan-in from several paths (user click,
    // remote-ended, ring timeout, fatal error). Without leftRef, each
    // concurrent caller re-enters leave() which calls back into useHangoutEmbed
    // and triggers another setState round, racing the unmount.
    if (leftRef.current) return;
    leftRef.current = true;
    try { leave(); } catch (e) { console.warn('[HangoutSession] leave() failed', e); }
    // onEnd flips the outer overlay closed → HangoutSession unmounts.
    // mountedRef will flip false in the unmount cleanup; downstream
    // setState calls in onMessage handlers are guarded above.
    onEnd();
  }, [leave, onEnd]);

  const handleToggleMute = useCallback(() => {
    if (publishBlocked) return;
    if (publishStartPending) { startPublishingFromControls(); return; }
    setIsMuted(m => {
      const next = !m;
      toggleMute(next);
      return next;
    });
  }, [toggleMute, publishBlocked, publishStartPending, startPublishingFromControls]);

  const handleToggleCamera = useCallback(() => {
    // Prefer the recovery-aware `setCameraEnabled` from useLVSHangout
    // (re-acquires via getUserMedia + RTCRtpSender.replaceTrack on the
    // existing sender, so a previously-stopped track still surfaces
    // video). Fall back to the legacy enableCamera/toggleCamera pair
    // only if the hook hasn't been updated yet (defensive).
    if (publishBlocked) return;
    if (publishStartPending) { startPublishingFromControls(); return; }
    const next = !isCameraOn;
    setIsCameraOn(next);
    if (typeof setCameraEnabled === 'function') {
      void setCameraEnabled(next);
      return;
    }
    if (next && !isCameraEnabled) {
      void enableCamera();
      return;
    }
    toggleCamera(next);
  }, [isCameraOn, setCameraEnabled, isCameraEnabled, enableCamera, toggleCamera, publishBlocked, publishStartPending, startPublishingFromControls]);

  // W9 — mute-while-talking nag. Fires when user is muted AND mic
  // detects sustained voice for >1.5s. Auto-dismisses after 3s.
  const localStreamForNag = localMember?.streams[0] ?? null;
  const showMuteNag = useMuteWhileTalking({
    localStream: localStreamForNag,
    isMuted,
  });

  // W9 — roster panel rows. Local first, then remotes with display
  // names + screen-share badge from SessionMember (server-arbitrated).
  const rosterRows = useMemo<RosterParticipant[]>(() => {
    const rows: RosterParticipant[] = [];
    if (localMember) {
      rows.push({
        id: localMember.participantId,
        displayName,
        isLocal: true,
        isMuted,
        isScreenSharing,
        ...(publishBlocked ? { access: 'view-only' as const } : {}),
      });
    }
    for (const m of remoteMembers) {
      rows.push({
        id: m.participantId,
        displayName: m.displayName || safeDisplayName(undefined, m.userId),
        isScreenSharing: Boolean(m.screenStream),
        ...accessOf(m.participantId),
      });
    }
    return rows;
  }, [localMember, displayName, isMuted, isScreenSharing, remoteMembers, publishBlocked, accessOf]);

  // Show roster only when 5+ in call (you + 4 remotes). Below that
  // the grid is self-documenting and the panel just steals canvas.
  const showRoster = rosterRows.length >= 5;

  // Dev panel state — ?debug=1 toggles a bottom-left overlay with the
  // current call's transport details. Cheap to compute; gated at render
  // time so production users never see it.
  const debugEnabled = useMemo(() => isDebugEnabled(), []);
  const channelArn = useMemo(() => decodeArn(stageToken) ?? '', [stageToken]);

  // Live recording state — driven by the stage-WS `recording.state.changed`
  // event (WSG-1, 2026-06-13). StageDiscovery subscribes to the same LVS
  // stage-WS bus the full LvsClient uses, but without opening any WHIP/WHEP
  // PeerConnections or requesting camera access. Recording state arrives
  // server-push; a one-shot poll fires on initial mount and on each reconnect
  // to close any missed-event window (see useRecordingState for details).
  //
  // Enabled only while we hold a session (sessionId populated by useVideoCall
  // after /join succeeds). Paused when the overlay is minimized so the
  // StageDiscovery WS is not kept alive for long-lived background tabs.
  // idToken is pulled from context so HangoutSession doesn't need a new prop.
  const { idToken: recordingIdToken } = useIdentityContext();
  const recordingState = useRecordingState({
    sessionId,
    lobbyName,
    idToken: recordingIdToken,
    stageToken,
    participantId,
    enabled: !minimized && !!sessionId,
  });
  // The one REC chip, in both chromes. ACTIVE only once we are live and
  // somebody else is here — a recording with one leg never composes (the
  // compose job wants >= 2), so a red chip while the callee is still ringing
  // promises a recording that will not exist. ARMED whenever recording is on
  // for the call: the promise itself, shown still and neutral, so the person
  // can see the decision before it starts writing.
  const recordingActive = phase === 'live' && recordingState.isRecording && remoteMembers.length > 0;
  const recordingChip = { armed: recordingArmed || recordingActive, active: recordingActive };
  // Track the latest subscriber transition for the dev panel's "last
  // WHEP outcome" line. We approximate phase by watching:
  //   - error from the hook → 'error: <msg>'
  //   - first real remote arrives → 'subscribed (N peers)'
  //   - isJoined flips true with 0 remotes → 'idle (solo)'
  const [whepLastOutcome, setWhepLastOutcome] = useState<string>('idle');
  useEffect(() => {
    if (error) {
      setWhepLastOutcome(`error: ${error}`);
      return;
    }
    if (!isJoined) {
      setWhepLastOutcome('connecting');
      return;
    }
    if (remoteMembers.length === 0) {
      setWhepLastOutcome('idle (solo)');
    } else {
      setWhepLastOutcome(`subscribed (${remoteMembers.length} peers)`);
    }
  }, [error, isJoined, remoteMembers.length]);

  // Derive pub/sub phases from the visible signals exposed by useLVSHangout.
  //
  // `live` now means live. It used to be `isJoined ? 'live' : 'connecting'`,
  // which reported 'live' whenever signalling had joined — including for a
  // publisher whose media had stopped entirely, since nothing about a dead
  // uplink changes isJoined. lvs-react surfaces the outbound transport's own
  // verdict now, so the word can mean what it says.
  const pubPhase = error
    ? 'error'
    : mediaStalled
      ? 'stalled'
      : isJoined
        ? 'live'
        : 'connecting';
  const subPhase = remoteMembers.length > 0 ? 'subscribed' : 'idle';

  // Screen-share pid: prefer the local pid when we're the sharer, else
  // the remote member who has a screen track.
  const screenSharePid = localScreenSharer
    ? localScreenSharer.participantId
    : (remoteScreenSharer?.participantId ?? null);

  // Remote members summary string — `[Alice (a+v), Bob (a+v+scrn)]`.
  // Driven by SessionTrack[] (kind + muted), not the deleted FE broadcast.
  const remoteSummary = useMemo(() => {
    if (remoteMembers.length === 0) return '[]';
    const parts = remoteMembers.map((m) => {
      const name = m.displayName || safeDisplayName(undefined, m.userId);
      const flags: string[] = [];
      if (m.tracks.some(t => t.kind === 'audio')) flags.push('a');
      if (m.tracks.some(t => t.kind === 'video')) flags.push('v');
      if (m.tracks.some(t => t.kind === 'screen')) flags.push('scrn');
      return `${name} (${flags.join('+') || '—'})`;
    });
    return `[${parts.join(', ')}]`;
  }, [remoteMembers]);

  const handleToggleScreenShare = useCallback(() => {
    if (isScreenSharing) stopScreenShare();
    else if (!publishBlocked) void startScreenShare();
  }, [isScreenSharing, startScreenShare, stopScreenShare, publishBlocked]);

  // Single source of truth — drives every chrome decision below.
  // Was: error ? 'ended' : !isJoined ? 'connecting' : 'active'
  // The phase machine collapses sessionError + connectionState + isJoined
  // into one enum; the helper maps that to the widget's chrome state.
  //
  // 2026-08-25: never hand CallWidget 'ended' while the overlay is open.
  // `phase === 'failed'` maps to 'ended', and CallWidget renders NOTHING
  // in that state — so a terminal transport failure unmounted the entire
  // docked tree INCLUDING the "Call disconnected / Rejoin / Leave"
  // banner built to handle exactly this. The user's widget simply
  // evaporated with no explanation and no way back (the silent-vanish
  // the UX audit saw on the refresh path). Keeping the chrome mounted
  // makes that banner reachable in the real app for the first time; the
  // banner itself is what communicates the failure.
  const widgetState: CallWidgetState =
    phase === 'failed' ? 'active' : callWidgetStateForPhase(phase);

  // Three-mode widget: false → legacy CallWidget (mini-style pill at
  // bottom-right). true → ExpandableCallWidget owning its own
  // mini/docked/fullscreen mode-machine. Swap is one-way per user
  // gesture: the expand button below sets this to true; the
  // ExpandableCallWidget's "mini" button fires onModeChange('mini')
  // which sets this back to false (returns to the legacy pill).
  //
  // The HangoutLayout subtree is the SAME element across both
  // branches; the rt-modules WHEP PCs are not torn down on swap
  // (they live in remoteSubscribersRef, decoupled from the React tree).
  // AutoplayGate/StreamVideo rebind to the same MediaStream objects
  // on remount — brief render flicker, no WebRTC renegotiation.
  const [widgetExpanded, setWidgetExpanded] = useState(false);
  // Docked into a column the tiles must fill it; the floating pill's fixed
  // filmstrip sizes are what clipped the docked call at its right edge.
  const embedded = !!dockElement;
  const onExpandableModeChange = useCallback((m: CallWidgetMode) => {
    if (m === 'mini') setWidgetExpanded(false);
  }, []);
  const onClickExpand = useCallback(() => setWidgetExpanded(true), []);

  // An audio call rendered on a video stage is a black rectangle with a
  // name on it — which is exactly what a caller sees while the other end is
  // still ringing. So the widget starts in audio mode and UPGRADES the
  // moment any camera is actually on, at either end: the stage is then
  // showing something, and the in-call camera button stays the way you turn
  // an audio call into a video one.
  const anyCameraOn = isCameraOn || layoutRemotes.some((r) => !!r.videoElement);
  const widgetMode: 'audio' | 'video' = audioOnly && !anyCameraOn ? 'audio' : 'video';
  // The strip takes the same people the tiles would have — minus the video,
  // which is the whole point.
  const stripParticipants = layoutRemotes.map((r) => ({
    id: r.id,
    displayName: r.displayName,
    isMuted: r.isMuted,
    isSpeaking: r.id === activeSpeakerId,
    ...(r.access ? { access: r.access } : {}),
  }));
  const stripLocal = layoutLocal
    ? { id: layoutLocal.id, displayName: layoutLocal.displayName, isMuted, isSpeaking: false, ...localAccess }
    : undefined;

  // Our own publish state over the stage: revoked (view-only), or granted
  // back with the button that starts publishing. Rendered in BOTH layout
  // trees (innerLayout and the docked widget's layoutComponent).
  const publishNotice = (
    <LocalPublishNotice
      revoked={publishControl.revoked}
      revokedReason={publishControl.revokedReason}
      grantReady={publishControl.grantReady}
      starting={publishControl.starting}
      onStart={publishControl.start}
      refusal={tokenRefusal}
    />
  );

  // Shared inner layout — rendered identically by both CallWidget and
  // ExpandableCallWidget so swapping modes doesn't change the visual
  // composition of the participant tiles.
  const innerLayout = (
    <ErrorBoundary name="HangoutOverlay.layout">
      <div className="relative flex h-full w-full">
        <div className="relative min-w-0 flex-1">
{widgetMode === 'audio' ? (
            // No video anywhere: the people, not empty tiles. Sits in the
            // same slot as HangoutLayout so every overlay below — ringing
            // pill, captions, reactions, banners — keeps working.
            <div className="flex h-full w-full items-center justify-center bg-video-stage">
              <CallParticipantStrip
                participants={stripParticipants}
                localFallback={stripLocal}
                maxVisible={4}
                avatarSize={44}
              />
            </div>
          ) : (
          <HangoutLayout
            participants={layoutRemotes}
            localParticipant={layoutLocal}
            mode="auto"
            activeSpeakerId={activeSpeakerId}
            spotlightContent={spotlightContent}
            spotlightContentLabel={spotlightSharerLabel}
            fillParent={widgetExpanded || embedded}
            pipWidth={widgetExpanded || embedded ? 128 : 96}
            filmstripTileWidth={widgetExpanded || embedded ? 160 : 128}
          />
          )}
          <CallingStatusPill
            show={isRinging}
            label={ringPillLabel}
          />
          {captionsOn && (
            <div
              className="pointer-events-none absolute left-2 right-2 bottom-2 z-20"
              data-cap-count={captionLines.length}
            >
              <TranscriptOverlay lines={captionLines} maxLines={widgetExpanded ? 3 : 2} />
            </div>
          )}
          <ReactionOverlay reactions={callReactions} className="z-30" />
          {publishNotice}
        </div>
      </div>
    </ErrorBoundary>
  );

  // Both call chromes are BLACK. The first cut of this used a generic
  // ghost IconButton, which paints near-black ink (#0f172a) on that
  // surface — the control was present, focusable, clickable, and
  // completely invisible. DOM-level e2e passed it happily.
  //
  // CircularIconToggle is the primitive the other four controls in this
  // chrome are built from, so the add-people button now matches them by
  // construction rather than by hand-tuned colour.

  // ── Call settings dialog (People / camera effects) ───────────────────
  // Both the add-people and effects triggers open ONE centered
  // split-layout dialog (CallSettingsDialog: live self-preview on the
  // left, tabbed People/Effects on the right) — the previous floating
  // tray covered the docked widget's tiles and the invite modal was a
  // separate cramped surface (operator feedback 2026-08-25). The
  // preview renders the PUBLISHED stream (localMember.streams[0]), so
  // what you see is exactly what peers get — filters included.
  // Opening the effects tab pre-warms the MediaPipe models so the first
  // selection doesn't hitch the call.
  // Pre-warm the MediaPipe models when the effects tab opens, so the first
  // selection doesn't hitch the call.
  const openEffects = useCallback(() => {
    effectsForSwap?.warmup?.('all');
  }, [effectsForSwap]);

  // 2026-08-25: this used to be a free-floating window that drifted
  // anywhere on screen, visually unrelated to the call it belongs to
  // (operator: "I want the chat dialogue attached to the video panel").
  // It is now one destination in the widget's docked side panel, which
  // travels with the widget — the Meet/Zoom/Teams arrangement. The
  // widget owns placement; we only say which tab is open.
  const sidePanelTabs = useMemo(
    () => [
      {
        id: 'chat',
        label: 'Chat',
        content: (
          // Same panel as the main thread, and now told WHO IS LOOKING — so
          // your own messages sit right in a bubble and everyone else's sit
          // left, exactly as they do in the conversation. Without
          // currentUserId nothing is ever "mine", so the call chat rendered as
          // a flat left-aligned list where every line repeated the sender's
          // name and avatar.
          //
          // Pinning is deliberately absent: no onTogglePin, so no pin control.
          // A call chat is a scratchpad for the call, not channel state.
          <ChatPanel
            messages={callChat.messages}
            onSend={handleCallChatSend}
            tone="dark"
            currentUserId={identityUserId}
            // The call's chat is a chat: the same typing indicator and the
            // same edit / delete of your own messages as every other surface.
            // It had none of it, so a message typed in a call was the one
            // message in the app you could not take back.
            typingUsers={callChat.typingUsers}
            onTyping={callChat.setTyping}
            onEditMessage={(m, text) => { if (m.id) callChat.editMessage(m.id, text); }}
            onDeleteMessage={(m) => { if (m.id) callChat.deleteMessage(m.id); }}
            reactionsFor={callReactionsForMessage}
            onToggleReaction={handleToggleCallReaction}
            // Attachments render as thumbnails through the same authenticated
            // route every other surface resolves; without this an <img src>
            // pointed at the gateway's raw upload URL comes back 403.
            attachmentSrc={callChatAttachmentSrc}
            // "Load earlier messages", above the first message. ChatPanel
            // snapshots the scroll box before calling this and restores the
            // reader's position once the taller list has painted, so a page
            // of older messages arrives ABOVE where you were reading rather
            // than throwing you to the top of the transcript.
            onLoadMore={handleCallChatLoadMore}
            hasMore={callChatHasMore}
            loadingMore={callChatLoadingMore}
            onReply={(m) => setCallChatReplyTo({
              messageId: m.id ?? '',
              author: m.displayName ?? 'Unknown',
              text: m.content,
              timestamp: m.timestamp,
            })}
            emptyState={(
              <EmptyState
                size="sm"
                title="No messages yet"
                body="Say something to everyone on the call. It stays with the conversation afterwards."
                testId="call-chat-intro"
              />
            )}
            // The rich composer replaces ChatPanel's bare fallback input —
            // `RoomChatThread` in DocumentChatPanel.tsx shows the pattern
            // this copies. Two calls made wiring it here, not just flipping
            // it on:
            //
            //   Attachments: ON. A file dropped in a call is real Teams
            //   behaviour, and — unlike a prop with nowhere to route files —
            //   this composer already has somewhere to put them: uploads go
            //   through `useFileUpload(callChatChannel, …)` inside
            //   useConversationComposer, landing in the same durable chat
            //   channel `callChat` already joins. "Scratchpad" above is
            //   about PINNING (no pin control here), not about whether the
            //   channel is real — it is the same gateway chat service every
            //   other surface uses, so an attachment sent here has exactly
            //   as much of a home as one sent in a room thread.
            //
            //   Mentioning someone NOT on the call: rings them in, via the
            //   same `handleInvite` the People tab's InviteCandidateList
            //   already uses. The room-chat equivalent
            //   (`onMentionNonMember` → "add to chat") doesn't apply here —
            //   `chat:call:<lobbyName>` is an ad-hoc channel with no
            //   membership store to add anyone to (the gateway's
            //   `ChatService.addMembers` needs a channel it durably tracks
            //   members for, which this one isn't). What DOES exist for "get
            //   this person in front of what's being said" mid-call is
            //   ringing them into the call itself, so @-ing someone off-call
            //   does that instead of silently inserting a mention nobody on
            //   the call can act on.
            composer={
              <div data-theme="dark" className="flex flex-col">
                <CallChatComposer
                  channel={callChatChannel}
                  onSend={handleCallChatSend}
                  disabled={!isJoined}
                  memberIds={callMemberIds}
                  onMentionNonMember={(id) => handleInvite([id])}
                  reply={callChatReplyTo ? {
                    author: callChatReplyTo.author,
                    quote: callChatReplyTo.text,
                    messageId: callChatReplyTo.messageId,
                    ...(callChatReplyTo.timestamp ? { timestamp: callChatReplyTo.timestamp } : {}),
                    onDismiss: () => setCallChatReplyTo(null),
                  } : null}
                />
              </div>
            }
          />
        ),
      },
      {
        // ONE people surface. This used to be duplicated: the dock had a
        // People tab AND the settings modal had a People tab, stacked on
        // top of it (operator: "there is two people things now ... just
        // use the one in the side bar").
        id: 'people',
        label: 'People',
        icon: <UserPlusIcon size={16} />,
        content: (
          <div className="flex flex-col gap-3 p-2">
            {/* The host's "Make view only" / "Allow to publish" is each
                other person's row ⋯ (rowMenu); view-only people carry the
                "View only" chip. */}
            <RosterPanel
              tone="dark"
              participants={rosterRows}
              activeSpeakerId={activeSpeakerId}
              rowMenu={rosterRowMenu}
              rowMenuLabel={(row) => `Publishing for ${row.displayName}`}
              // The panel's own width is a fixed side column (w-64); here it
              // sits inside the tab, so it takes the tab's width. At w-64 a
              // "View only" chip left room for "Bob …" and hid "(you)".
              className="w-full"
            />
            {isPublishHost && (
              <PublishChangeConfirm
                pending={publishControl.pending}
                busy={publishBusy}
                onConfirm={publishControl.confirm}
                onCancel={publishControl.cancel}
              />
            )}
            <InviteCandidateList
              candidates={inviteCandidates}
              onInvite={handleInvite}
              resetKey={activeSidePanelTab === 'people'}
              tone="dark"
              data-testid="invite-to-call-dialog"
            />
            {isRoom && roomSlug && (
              <div className="text-xs text-white/60">
                Share link:{' '}
                <span className="select-all font-mono">
                  {`${window.location.origin}/?joinRoom=${roomSlug}`}
                </span>
              </div>
            )}
          </div>
        ),
      },
      // Camera off — an audio call, or a video call with video muted — means
      // every effect in here (filters, background blur, face FX) has no track
      // to attach to, and the panel opens on an empty preview. The tab comes
      // back the moment the camera does.
      ...(effectsForSwap && isCameraOn
        ? [{
            // Effects live in the dock too, for the same reason — and it
            // fixes a real bug: inside the modal the Apply/Cancel footer sat
            // below a 413px preview inside a 460px scroll box, so it was
            // only reachable by a scroll nothing hinted at. The dock column
            // scrolls as one surface, which is also where Teams puts it.
            id: 'effects',
            label: 'Effects',
            icon: <SparklesIcon size={16} />,
            // Keep the historic testid: five e2e specs open effects with it,
            // and the dock would otherwise mint `call-side-panel-open-effects`.
            toggleTestId: 'media-effects-open',
            content: (
              <WrappedMediaEffectsPreviewPanel
                open={activeSidePanelTab === 'effects'}
                controller={effectsForSwap}
                onClose={() => setActiveSidePanelTab(null)}
              />
            ),
          }]
        : []),
      {
        // Unlike Effects (needs a live camera track to preview), Devices
        // is always relevant — the mic and speaker pickers work whether or
        // not the camera is on. So no isCameraOn/effectsForSwap gate here.
        id: 'devices',
        label: 'Devices',
        content: (
          // DeviceSettingsPanel has no `tone` prop (checked
          // ui-components/src/components/video/DeviceSettingsPanel.tsx —
          // unlike ChatPanel/RosterPanel/InviteCandidateList above, it
          // paints from design tokens only). The dark side panel needs
          // `data-theme="dark"` scoping it instead of a tone prop — this
          // is the same attribute-scoped token override VideoCallPanel.tsx
          // already uses, and ui-components/src/styles.css calls it out
          // by name as "the eventual retirement path for per-component
          // tone=\"dark\" hacks", so this isn't a workaround, it's the
          // supported mechanism for a component that hasn't grown a tone
          // prop yet.
          <div data-theme="dark">
            <DeviceSettingsPanel
              data-testid="call-device-settings"
              value={devicePreferences}
              onChange={handleDeviceChange}
              showCamera={!audioOnly}
            >
              <p className="m-0 text-xs text-text-tertiary">
                Speaker changes apply immediately. Camera changes apply as
                soon as your camera is on; microphone changes take effect
                the next time you join a call.
              </p>
            </DeviceSettingsPanel>
          </div>
        ),
      },
      {
        id: 'captions',
        label: 'Captions',
        content: (
          <TranscriptOverlay lines={captionLines} maxLines={12} />
        ),
      },
    ],
    [callChat.messages, callChat.send, callChat.typingUsers, callChat.setTyping, callChat.editMessage, callChat.deleteMessage, identityUserId, rosterRows, activeSpeakerId, captionLines,
     inviteCandidates, handleInvite, isRoom, roomSlug, effectsForSwap, isCameraOn, activeSidePanelTab, devicePreferences, handleDeviceChange, audioOnly,
     handleCallChatSend, callChatAttachmentSrc, callChatReplyTo, callChatChannel, callMemberIds, isJoined,
     handleCallChatLoadMore, callChatHasMore, callChatLoadingMore,
     rosterRowMenu, isPublishHost, publishControl.pending, publishBusy, publishControl.confirm, publishControl.cancel],
  );

  // Opening "Captions" must actually arm the audio tap — otherwise the tab
  // shows a permanently empty transcript. Closing it disarms, so we don't
  // leave per-participant taps running after the user is done reading.
  const handleSidePanelTabChange = useCallback(
    (next: string | null) => {
      setActiveSidePanelTab(next);
      // Opening Effects pre-warms the MediaPipe models so the first
      // selection doesn't hitch the call.
      if (next === 'effects') openEffects();
      const wantCaptions = next === 'captions';
      if (wantCaptions !== captionsOnRef.current) toggleCaptions();
    },
    [toggleCaptions, openEffects],
  );



  // Teams-style reaction trigger. Emoji list is the picker∩service-catalog
  // intersection (see CALL_REACTION_EMOJIS). align="right": the popover
  // opens upward from the control row and the 8-emoji strip is wider than
  // half the docked widget.
  const reactionsTrigger = (
    <ReactionPickerButton
      onReact={sendCallReaction}
      emojis={CALL_REACTION_EMOJIS}
      align="right"
    />
  );

  // The call settings MODAL is gone. Everything it held (Effects,
  // People/invite) is a dock tab now — one surface, and never a modal
  // stacked over the call.

  // ── The widget's single, permanent home ──────────────────────────────────
  //
  // `portalHost` is the ONE container the widget is ever portaled into. It is
  // created once and only ever RE-PARENTED with appendChild, so React's
  // `containerInfo` never changes and the subtree — the <video> nodes, their
  // srcObject bindings, any state the widget chrome owns — survives a dock.
  //
  // This replaces `dockElement ? createPortal(widget, dockElement) : widget`,
  // which claimed the same thing and did not deliver it. Flipping the returned
  // child between a plain React element and a portal changes its `$$typeof`,
  // and React's single-child reconciler cannot reconcile across that: it
  // deletes the fiber and mounts a fresh one. Measured before this change, a
  // dock took the <video> census from `v1:remote v2:local` to `v1:REMOVED
  // v2:REMOVED v3:remote v4:local`, in both directions, on every move. It only
  // looked harmless because RTCPeerConnection and MediaStream are owned by
  // hooks in HangoutSession, ABOVE this boundary, so a replacement <video>
  // picked the same stream straight back up.
  //
  // Two rules keep this invisible to layout and to Playwright:
  //   • NO data-* attributes on the host or the anchor. The `hangout-overlay`
  //     testid stays on CallWidget's own root (see `dataAttrs` below), so
  //     `.first()` keeps resolving to the widget and not to a wrapper.
  //   • `display: contents` on both, so neither generates a box. A previous
  //     wrapper here was a plain <div>, which resolved to a 0×0 layout element
  //     and made Playwright's toBeVisible reject the docked widget (see the
  //     note above `const widget`). Set imperatively on a createElement node —
  //     this is not a JSX inline style, so the no-inline-styles rule is intact.
  const [portalHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('div');
    el.style.display = 'contents';
    return el;
  });

  // Where the host lives when the call is NOT docked: an anchor rendered by
  // React at exactly the tree position the widget used to occupy directly.
  // Not document.body — the widget inherits theme tokens, stacking context and
  // cascade from the app shell that mounts HangoutDomainOverlays, and hoisting
  // it to <body> would silently change all three.
  const [floatAnchor, setFloatAnchor] = useState<HTMLElement | null>(null);

  // Re-parent, never re-create. useLayoutEffect so the move lands in the same
  // commit as the render that requested it — a paint with the video parked in
  // a detached node would show as a flicker.
  useLayoutEffect(() => {
    if (!portalHost) return;
    const parent = dockElement ?? floatAnchor;
    if (!parent || portalHost.parentNode === parent) return;
    parent.appendChild(portalHost);
  }, [portalHost, dockElement, floatAnchor]);

  // The host outlives every re-parent but not this component; without this it
  // would be left behind in whichever dock last held it, as an empty div.
  useEffect(() => () => { portalHost?.parentNode?.removeChild(portalHost); }, [portalHost]);

  // ── The shelf's side panel lives in the page's pane ──────────────────────
  //
  // Docked as the shelf above a conversation's composer, the call's side
  // panel (Chat / People / Effects / Devices / Captions) cannot open beside
  // a stage — there is none — so the page hosts it in its own right-hand
  // pane (`VideoDockTarget.sidePanel`) and keeps which tab is open in its
  // URL. The overlay keeps its own `activeSidePanelTab` in step with the
  // page (captions arming, effects warm-up and the floating widget after a
  // pop-out all read it): whichever side moved last wins.
  const shelfDocked = embedded && dockLayout === 'shelf';
  // Layers fit the tile (B5). The shelf's tiles are 132×74 / 176×88, so
  // every remote camera is asked for the lowest simulcast layer there; any
  // other chrome (floating, panel, row, fullscreen) takes the highest.
  // LVS switches the layer on the live consumer — no re-subscribe, so a
  // dock → pop-out → dock keeps the same consumers (B1). Screen shares are
  // never downscaled (lvs-client). Re-applied on join so a session that
  // docked while it was still connecting starts on the small layer.
  const setPreferredVideoLayers = (hangoutResult as {
    setPreferredVideoLayers?: (l: { spatialLayer?: number } | null) => Promise<number>;
  } | null)?.setPreferredVideoLayers;
  const smallLayersRef = useRef(false);
  useEffect(() => {
    if (!setPreferredVideoLayers) return;
    // A call that never docked keeps the SFU's default (the highest) and
    // sends nothing.
    if (!shelfDocked && !smallLayersRef.current) return;
    smallLayersRef.current = shelfDocked;
    void setPreferredVideoLayers(shelfDocked ? { spatialLayer: 0 } : null);
  }, [setPreferredVideoLayers, shelfDocked, isJoined]);
  // The shelf's own People button and gear already open the People and
  // Devices tabs; repeating them in the toggles drew two gears side by side
  // and pushed the controls over the title at 1280×720. The pane keeps all tabs.
  //
  // The toggles never draw a tab's content, and `sidePanelTabs` is rebuilt
  // whenever any panel body changes (the call chat, the roster), so the
  // toggles get content-free tabs that change only when a toggle would.
  const toggleTabsRef = useRef(sidePanelTabs);
  toggleTabsRef.current = sidePanelTabs;
  const toggleTabsSig = sidePanelTabs
    .map((t) => `${t.id}:${t.label}:${t.toggleTestId ?? ''}`)
    .join('|');
  const shelfToggleTabs = useMemo(
    () => toggleTabsRef.current
      .filter((t) => t.id !== 'people' && t.id !== 'devices')
      .map((t) => ({ ...t, content: null })),
    [toggleTabsSig],
  );
  const shelfSide = shelfDocked ? dockSidePanel ?? null : null;
  const shelfPageTab = shelfSide ? shelfSide.activeTab : null;
  const shelfOnTabChange = shelfSide?.onTabChange;
  const lastShelfPageTabRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!shelfOnTabChange) { lastShelfPageTabRef.current = undefined; return; }
    const firstSync = lastShelfPageTabRef.current === undefined;
    const pageMoved = lastShelfPageTabRef.current !== shelfPageTab;
    lastShelfPageTabRef.current = shelfPageTab;
    if (shelfPageTab === activeSidePanelTab) return;
    if (firstSync) {
      // Docking with a tab already open in the floating widget carries it
      // into the pane rather than closing it.
      if (activeSidePanelTab && shelfPageTab == null) shelfOnTabChange(activeSidePanelTab);
      else handleSidePanelTabChange(shelfPageTab);
      return;
    }
    // The page moved (its pane closed, a document replaced it, Back): follow.
    // Otherwise the overlay moved (a panel closed itself): tell the page.
    if (pageMoved) handleSidePanelTabChange(shelfPageTab);
    else shelfOnTabChange(activeSidePanelTab);
  }, [shelfOnTabChange, shelfPageTab, activeSidePanelTab, handleSidePanelTabChange]);
  // Every tab change the shelf's controls make. Without a page-hosted pane
  // there is nowhere beside the shelf to open one, so the call pops out with
  // that tab open in the floating widget.
  const changeShelfSideTab = useCallback((tab: string | null) => {
    if (shelfOnTabChange) { shelfOnTabChange(tab); return; }
    handleSidePanelTabChange(tab);
    if (tab) onDockTo?.(null);
  }, [shelfOnTabChange, handleSidePanelTabChange, onDockTo]);
  // The shelf is memoised (C4: ≤ 2 renders/s docked idle). Its handlers come
  // from hooks whose identities churn with the call's state, so it gets
  // stable wrappers that always call the latest one, and its extras are
  // rebuilt only when what they show changes.
  const shelfLatest = useRef({ handleToggleMute, handleToggleCamera, handleToggleScreenShare, handleDeviceChange, handleEnd, onDockTo, onRejoin, sendCallReaction });
  shelfLatest.current = { handleToggleMute, handleToggleCamera, handleToggleScreenShare, handleDeviceChange, handleEnd, onDockTo, onRejoin, sendCallReaction };
  const shelfToggleMute = useCallback(() => shelfLatest.current.handleToggleMute(), []);
  const shelfToggleCamera = useCallback(() => shelfLatest.current.handleToggleCamera(), []);
  const shelfToggleScreenShare = useCallback(() => shelfLatest.current.handleToggleScreenShare(), []);
  const shelfDeviceChange = useCallback((next: DevicePreferences) => shelfLatest.current.handleDeviceChange(next), []);
  const shelfLeave = useCallback(() => shelfLatest.current.handleEnd(), []);
  const shelfPopOut = useCallback(() => shelfLatest.current.onDockTo?.(null), []);
  const shelfRejoin = useCallback(() => shelfLatest.current.onRejoin?.(), []);
  const shelfReact = useCallback(
    (...args: Parameters<typeof sendCallReaction>) => shelfLatest.current.sendCallReaction(...args),
    [],
  );
  const shelfRecordingArmed = recordingChip.armed;
  const shelfRecordingActive = recordingChip.active;
  const shelfExtras = useMemo(() => (
    <>
      <ReactionPickerButton
        tone="surface"
        onReact={shelfReact}
        emojis={CALL_REACTION_EMOJIS}
        align="right"
      />
      <RecordingChip armed={shelfRecordingArmed} active={shelfRecordingActive} />
      <CallSidePanelToggles
        tone="surface"
        tabs={shelfToggleTabs}
        activeTab={activeSidePanelTab}
        onTabChange={changeShelfSideTab}
      />
    </>
  ), [shelfReact, shelfRecordingArmed, shelfRecordingActive, shelfToggleTabs, activeSidePanelTab, changeShelfSideTab]);
  const shelfScreenSharer = useMemo(
    () => (remoteScreenSharer
      ? { id: remoteScreenSharer.participantId, name: remoteScreenSharer.displayName || safeDisplayName(undefined, remoteScreenSharer.userId) }
      : null),
    [remoteScreenSharer],
  );
  const shelfEffectsAvailable = sidePanelTabs.some((t) => t.id === 'effects');

  // When expanded, render ExpandableCallWidget — it owns its own chrome
  // (header w/ mode buttons + controls strip + drag/resize handles +
  // Fullscreen API). Bypass the CallWidget chrome entirely.
  // Docked into a page — a document gutter, a chat canvas — the call is a
  // block in a column: full width, height from its stage, no window chrome.
  // Both floating chromes (CallWidget, ExpandableCallWidget) keep a pixel
  // size of their own and were clipped by whatever held them.
  if (embedded) {
    // Through the same portal host as every other chrome — the host is what
    // the dock re-parents, so a tree returned directly here would render at
    // the overlay's own position and leave the slot holding an empty host.
    // The dock asked for a row: the people along the page's edge, the call's
    // controls at the end, and no stage. Same participants, same controls,
    // same portal — only the shape differs, so nothing about the call changes
    // when it moves between a column and the bottom edge.
    const rowControls = (
      <MediaControlsBar
        size="sm"
        audioOn={!isMuted}
        videoOn={isCameraOn}
        screenSharing={isScreenSharing}
        onToggleAudio={handleToggleMute}
        onToggleVideo={handleToggleCamera}
        onToggleScreenShare={handleToggleScreenShare}
        audioDisabled={publishBlocked}
        videoDisabled={publishBlocked}
        screenShareDisabled={publishBlocked}
        audioDisabledReason={ownPublishReason}
        videoDisabledReason={ownPublishReason}
        screenShareDisabledReason={ownPublishReason}
        onLeave={handleEnd}
        extras={
          <>
            {reactionsTrigger}
            <IconButton
              aria-label="Pop the call back out"
              title="Pop the call back out"
              size="sm"
              variant="ghost"
              tone="code"
              icon={<PopOutIcon size={16} />}
              onClick={() => onDockTo?.(null)}
              data-testid="call-row-pop-out"
            />
          </>
        }
      />
    );
    const rowTree = (
      <div
        data-testid="hangout-overlay"
        data-chrome="row"
        data-mode={mode}
        data-call-id={callId}
        data-lobby-name={lobbyName}
        className="contents"
      >
        <CallTileRow
          title={isRoom ? roomSlug : ringingLabel}
          participants={layoutRemotes}
          localParticipant={layoutLocal}
          activeSpeakerId={activeSpeakerId}
          controls={rowControls}
        />
      </div>
    );
    // The shelf (mockup 02): UI `CallDock` pinned above a conversation's
    // composer. Same portal, same participants, same controls — plus the
    // reactions trigger, the REC chip and the side-panel toggles in the dock's
    // extras, so docking here loses no destination the floating widget has.
    const shelfTree = (
      <div
        data-testid="hangout-overlay"
        data-chrome="shelf"
        data-mode={mode}
        data-call-id={callId}
        data-lobby-name={lobbyName}
        className="contents"
      >
        <HangoutShelfDock
          title={dockTitle || (isRoom ? roomSlug : ringingLabel)}
          phase={phase}
          callingTo={isRinging ? (ringingLabel || dockTitle || null) : null}
          participantCount={widgetRemote.length + 1 + (awaitingAcceptedPeer ? 1 : 0)}
          durationSeconds={duration}
          local={layoutLocal}
          remotes={layoutRemotes}
          activeSpeakerId={activeSpeakerId}
          screenSharer={shelfScreenSharer}
          screenShare={shelfScreenShare}
          isMuted={isMuted}
          isCameraOn={isCameraOn}
          isScreenSharing={isScreenSharing}
          onToggleMute={shelfToggleMute}
          onToggleCamera={shelfToggleCamera}
          onToggleScreenShare={shelfToggleScreenShare}
          publishDisabledReason={ownPublishReason}
          devicePreferences={devicePreferences}
          onDeviceChange={shelfDeviceChange}
          sideTab={activeSidePanelTab}
          onSideTabChange={changeShelfSideTab}
          effectsAvailable={shelfEffectsAvailable}
          extras={shelfExtras}
          onPopOut={shelfPopOut}
          onLeave={shelfLeave}
          onRejoin={shelfRejoin}
        />
      </div>
    );
    // The page's right-hand pane, when the shelf has one (see above).
    const shelfSidePanel = shelfSide?.element
      ? createPortal(
        <CallSidePanel
          tabs={sidePanelTabs}
          activeTab={activeSidePanelTab}
          onTabChange={changeShelfSideTab}
          mode="window"
          widthClassName="w-full"
        />,
        shelfSide.element,
      )
      : null;
    const embeddedTree = dockLayout === 'row' ? rowTree : dockLayout === 'shelf' ? shelfTree : (
      <div
        data-testid="hangout-overlay"
        data-chrome="embedded"
        data-mode={mode}
        data-call-id={callId}
        data-lobby-name={lobbyName}
        className="contents"
      >
        <EmbeddedCallPanel
          title={isRoom ? roomSlug : ringingLabel}
          subtitle={`${widgetRemote.length + 1} in call`}
          durationSeconds={duration}
          recording={recordingChip}
          stage={widgetMode === 'audio' ? 'audio' : 'video'}
          onPopOut={() => onDockTo?.(null)}
          controls={
            <MediaControlsBar
              audioOn={!isMuted}
              videoOn={isCameraOn}
              screenSharing={isScreenSharing}
              onToggleAudio={handleToggleMute}
              onToggleVideo={handleToggleCamera}
              onToggleScreenShare={handleToggleScreenShare}
              audioDisabled={publishBlocked}
              videoDisabled={publishBlocked}
              screenShareDisabled={publishBlocked}
              audioDisabledReason={ownPublishReason}
              videoDisabledReason={ownPublishReason}
              screenShareDisabledReason={ownPublishReason}
              onLeave={handleEnd}
              // Same destinations the floating widget's dock gives you (Chat,
              // People, Effects, Devices, Captions) — a docked call used to
              // have none of these reachable short of popping it back out.
              // `sidePanelTabs` / `activeSidePanelTab` are the same state the
              // widget uses below, so popping in or out keeps the same tab.
              extras={
                <>
                  {reactionsTrigger}
                  <CallSidePanelToggles
                    tabs={sidePanelTabs}
                    activeTab={activeSidePanelTab}
                    onTabChange={handleSidePanelTabChange}
                  />
                </>
              }
            />
          }
          // 'window' (CallSidePanel's default) → callSidePanelPlacement
          // resolves 'docked': a right-edge column beside the stage, never
          // covering the tiles. Only 'mini' resolves to the full-bleed
          // overlay, and this panel never renders at mini width.
          aside={
            <CallSidePanel
              tabs={sidePanelTabs}
              activeTab={activeSidePanelTab}
              onTabChange={handleSidePanelTabChange}
              mode="window"
            />
          }
        >
          {innerLayout}
        </EmbeddedCallPanel>
      </div>
    );
    return (
      <>
        <span ref={setFloatAnchor} className="contents" />
        {portalHost ? createPortal(embeddedTree, portalHost) : embeddedTree}
        {shelfSidePanel}
      </>
    );
  }

  if (widgetExpanded) {
    // E2E trap fixed 2026-08-25: the expanded chrome carried NO
    // `hangout-overlay` testid (ExpandableCallWidget accepts no
    // dataAttrs prop, unlike CallWidget), so every page-object method
    // scoped to that selector silently no-op'd here — including
    // hangUp(), whose fail-fast "already closed" branch let specs pass
    // while never clicking anything. The `display: contents` wrapper
    // adds the hook without introducing a layout box (a plain <div>
    // resolved to 0x0 and broke toBeVisible on the docked path, which
    // is why there was no wrapper to begin with).
    return (
      <div
        data-testid="hangout-overlay"
        data-chrome="expanded"
        data-mode={mode}
        data-call-id={callId}
        data-lobby-name={lobbyName}
        className="contents"
      >
      <ExpandableCallWidget
        title={isRoom ? roomSlug : ringingLabel}
        subtitle={`${widgetRemote.length + 1} in call`}
        durationSeconds={duration}
        persistKey={`lvs:widget:${lobbyName}`}
        // Docked into a document's gutter, the widget is a block in a column,
        // not a window over the page. Without this it kept `position: fixed`
        // and its own pixel width — floating above the document it was docked
        // into, and clipped by the column it overflowed.
        inline={!!dockElement}
        defaultMode="docked"
        onModeChange={onExpandableModeChange}
        controls={
          <MediaControlsBar
            audioOn={!isMuted}
            videoOn={isCameraOn}
            screenSharing={isScreenSharing}
            onToggleAudio={handleToggleMute}
            onToggleVideo={handleToggleCamera}
            onToggleScreenShare={handleToggleScreenShare}
            audioDisabled={publishBlocked}
            videoDisabled={publishBlocked}
            screenShareDisabled={publishBlocked}
            audioDisabledReason={ownPublishReason}
            videoDisabledReason={ownPublishReason}
            screenShareDisabledReason={ownPublishReason}
            onLeave={handleEnd}
            // The dock supplies People/Effects/Chat/Captions toggles itself;
            // only reactions is ours, or the expanded chrome shows two of each.
            extras={<>{reactionsTrigger}</>}
          />
        }
        // The dock belongs to the WIDGET, not the control bar — these were
        // on <MediaControlsBar>, which silently ignores unknown props, so
        // the expanded chrome rendered no side panel at all. The frontend's
        // root `tsc --noEmit` is vacuous (tsconfig.json is a solution file
        // with "files": []), so it never surfaced; `tsc -p tsconfig.app.json`
        // is the real check.
        sidePanelTabs={sidePanelTabs}
        activeSidePanelTab={activeSidePanelTab}
        onSidePanelTabChange={handleSidePanelTabChange}
      >
        {innerLayout}
      </ExpandableCallWidget>
      </div>
    );
  }

  // No outer wrapper — CallWidget receives the same data-* attrs via
  // `dataAttrs` below, and an extra wrapping <div> made `.first()` resolve
  // to a 0×0 layout element that Playwright's `toBeVisible` rejected.
  const widget = (
    <CallWidget
      state={widgetState}
      mode={widgetMode}
      dockTargets={dockTargets}
      onDragStateChange={onDockDragStateChange}
      activeDockId={activeDockId ?? null}
      onDockTo={onDockTo}
      participants={widgetRemote}
      localParticipant={widgetLocal}
      duration={duration}
      isMuted={isMuted}
      isCameraOn={isCameraOn}
      isScreenSharing={isScreenSharing}
      onEndCall={handleEnd}
      onToggleMute={handleToggleMute}
      onToggleCamera={handleToggleCamera}
      // While we may not publish the mic and camera (and the minimized
      // pill's mute) are disabled with the reason as their tooltip, rather
      // than silent no-ops.
      audioDisabled={publishBlocked}
      videoDisabled={publishBlocked}
      screenShareDisabled={publishBlocked}
      audioDisabledReason={ownPublishReason}
      videoDisabledReason={ownPublishReason}
      screenShareDisabledReason={ownPublishReason}
      // Docked = 320px: keep mic/cam/people/end + chat/captions (sm).
      // Screen share + effects live in the expanded chrome / settings
      // dialog (shrink-ladder audit: 8 mixed-size controls were 392px
      // into 296px usable).
      // No `onOpenAddParticipant`. It rendered a person-plus button whose ONLY
      // action was `handleSidePanelTabChange('people')` — the exact thing the
      // People side-panel tab already does, and the widget renders those tab
      // toggles into this same control row. So the bar carried two adjacent
      // person icons firing one handler, which reads as a broken duplicate
      // rather than two features. The People tab is the survivor: it also
      // shows the roster, which the button never did.
      controlsExtras={<>{reactionsTrigger}</>}
      sidePanelTabs={sidePanelTabs}
      activeSidePanelTab={activeSidePanelTab}
      onSidePanelTabChange={handleSidePanelTabChange}
      onMinimize={onToggleMinimize}
      minimized={minimized}
      onExpand={onClickExpand}
      position="bottom-right"
      draggable
      // E2E metadata — moved off a wrapping <div> (which `display:
      // contents` makes invisible to Playwright's `toBeVisible`) onto
      // the CallWidget's actual rendered root, so tests can both find
      // the overlay AND assert it's visible.
      dataAttrs={{
        'data-testid': 'hangout-overlay',
        'data-mode': mode,
        'data-call-id': callId,
        'data-lobby-name': lobbyName,
      }}
      // Drop in the multi-person layout. CallWidget keeps the chrome
      // (drag/minimize/controls); HangoutLayout owns the inner geometry.
      // When this is a targeted 1:1 call and the callee hasn't joined yet,
      // overlay a "Calling <name>..." status pill so the caller knows the
      // invite went out and is awaiting acceptance. The ErrorBoundary
      // contains a render-throw inside HangoutLayout / the empty-room
      // EmptyState / the failed-call banner — without it, a thrown render
      // crashes the whole CallWidget chrome too, leaving the user with no
      // way to End Call.
      layoutComponent={
        <ErrorBoundary name="HangoutOverlay.layout">
        <div className="relative flex h-full w-full">
          <div className="relative min-w-0 flex-1">
{widgetMode === 'audio' ? (
              <div className="flex h-full w-full items-center justify-center bg-video-stage">
                <CallParticipantStrip
                  participants={stripParticipants}
                  localFallback={stripLocal}
                  maxVisible={4}
                  avatarSize={44}
                />
              </div>
            ) : (
            <HangoutLayout
              participants={layoutRemotes}
              localParticipant={layoutLocal}
              mode="auto"
              activeSpeakerId={activeSpeakerId}
              spotlightContent={spotlightContent}
              spotlightContentLabel={spotlightSharerLabel}
            />
            )}
            <CallingStatusPill
              show={isRinging}
              label={ringPillLabel}
            />
            {captionsOn && (
              <div
                className="pointer-events-none absolute left-2 right-2 bottom-2 z-20"
                data-cap-count={captionLines.length}
              >
                <TranscriptOverlay lines={captionLines} maxLines={widgetExpanded ? 3 : 2} />
              </div>
            )}
            {/* Same overlay as the expanded tree — HangoutOverlay has TWO
                layout trees (docked layoutComponent vs shared innerLayout)
                and overlay features must be added to BOTH. */}
            <ReactionOverlay reactions={callReactions} className="z-30" />
            {/* An empty room used to get a full-bleed "Waiting for others
                to join" card with the join URL. In the docked widget that
                covered the tiles — text smeared over the user's own
                video, link clipped mid-URL — and it read as a rendering
                bug rather than an affordance. The link now lives in the
                add-people picker (InviteToCallDialog's `shareLink`),
                which is where someone goes when they want more people
                here, and the tiles stay visible. */}
            <MuteWhileTalkingToast show={showMuteNag} />
            <ReconnectingBanner show={phase === 'reconnecting'} />
            {/* Media-stalled banner — the visible end of the chain that
                starts at lvs-client's ConnectionQualityMonitor.

                The failure it covers: our own packets stop leaving the
                machine while the stage WS stays up, WHIP stays negotiated
                and `isJoined` stays true. Nothing above the media layer
                notices, so every affordance kept saying "live" — the worst
                thing this surface can do to someone broadcasting, because
                they carry on talking to an audience that is receiving
                nothing.

                Deliberately NOT folded into the phase machine: 'reconnecting'
                and 'failed' mean the transport is being repaired or is gone,
                and both already own a banner. A stall is a live session whose
                media has quietly stopped, which is a different thing to say
                and a different thing to do about it. Gated on phase 'live'
                so it never stacks on top of those two. */}
            <CallNoticePill
              show={mediaStalled && phase === 'live'}
              tone="warning"
              message="Your media stopped — nobody can see or hear you"
              data-testid="hangout-stalled-banner"
              actions={
                <Button variant="primary" size="sm" onClick={() => onRejoin?.()} data-testid="hangout-stalled-rejoin">
                  Rejoin
                </Button>
              }
            />
            {publishNotice}
            {/* Terminal failure banner — `connectionState === 'failed'` means
                the publisher retry budget is exhausted. Before this banner,
                a permanently-failed call sat in silence with no affordance:
                ReconnectingBanner unmounts as soon as the state leaves
                'reconnecting', and the user stared at a frozen local tile
                with no way to recover. We render a persistent error Banner
                with Rejoin (tear down dead PCs + restart fresh session via
                outer endCall → auto-effect startCall) and Leave (close
                overlay entirely). No autoclose — user-resolved only.
                See hub#1239.

                A card, not a <CallNoticePill>: the pill truncates to one line,
                which is right for "Reconnecting…" and wrong here, because
                choosing between Rejoin and Leave needs the cause and the pill
                would clip it. <CallInterruptedNotice> (uic 2.294.0) is that
                same notice at card scale — it closes handoff #431, which asked
                for this composite and named it <CallFailedBanner>.

                The cause line does NOT name a culprit. All we observe is that
                the peer connection gave up after its retries; whether the fault
                is this machine's network, the SFU, or the far end is not
                something the client can tell, and guessing sends people to
                restart a router that was never the problem. */}
            <CallInterruptedNotice
              show={phase === 'failed'}
              title="Call disconnected"
              description="Connection lost after repeated retries — it could be your network, ours, or the other end. Rejoin to start a fresh connection, or leave the call."
              data-testid="hangout-failed-banner"
              actions={
                <>
                  <Button variant="primary" size="sm" onClick={() => onRejoin?.()} data-testid="hangout-failed-rejoin">Rejoin</Button>
                  {/* Ghost repainted for chrome. `variant="ghost"` resolves to
                      `text-text-primary`, which follows the host theme and lands
                      near-black on the card's theme-invariant dark surface in
                      light mode. White-alpha is the chrome doctrine (see
                      --color-call-chrome in the library's styles.css). */}
                  <Button variant="ghost" size="sm" onClick={() => onEnd()} data-testid="hangout-failed-leave" className="border-white/20 text-white hover:bg-white/10">Leave</Button>
                </>
              }
            />
            {/* REC pill — visible whenever LVS's RecordingManager reports
                an active recording for this channel. State arrives via
                LVS stage-WS `recording.state.changed` push (WSG-1);
                platform-api is polled once on mount/reconnect as a
                missed-event safety net. Top-right corner so it doesn't
                overlap the centered Calling/Reconnecting pills.
                Candidate for upstream extraction to
                @connorhoehn/ui-components/video on the next pill cycle.
                Gated on isJoined (hub#1265): the WS subscription opens
                the instant useVideoCall surfaces sessionId, which can
                land 5-15s before WHIP succeeds. Before the gate the
                pill would paint "REC" while the user's media had not
                even connected — confusing. As of hub#1262, this gate
                now reads `phase` from useHangoutMachine so the single
                canonical "live" state drives every visible affordance. */}
            {/* And gated on somebody else being here (2026-09-05). A
                recording with one leg never composes — the compose job wants
                >= 2 — so a REC badge painted while the callee is still
                ringing promises a recording that will not exist. Waiting for
                the second leg makes the badge mean what it says. */}
            {/* Same chip the embedded panel and the room header use; armed
                shows the decision, active shows the writing. */}
            <RecordingChip
              armed={recordingChip.armed}
              active={recordingChip.active}
              className="pointer-events-none absolute right-2 top-3 z-20 shadow-lg"
              data-testid="hangout-recording-pill"
            />
            {/* W9 — PiP button in the top-right corner. Floats the
                spotlight slot into an OS-level Picture-in-Picture
                window so the call follows the user across tabs.
                Wired directly to the browser PiP API so DOMException
                cases ("Not allowed by permission policy" — fires on
                Firefox + Safari mobile, plus any iframe without
                allow="picture-in-picture") surface a console.warn
                instead of being silently swallowed. */}
            <div className="absolute right-2 top-2 z-10">
              <IconButton
                aria-label="Picture in picture"
                variant="ghost"
                size="sm"
                title="Picture in picture"
                data-testid="hangout-pip-button"
                disabled={
                  typeof document === 'undefined'
                  || !document.pictureInPictureEnabled
                  || !spotlightVideoRef.current
                }
                onClick={async () => {
                  const el = spotlightVideoRef.current;
                  if (!el) return;
                  try {
                    if (document.pictureInPictureElement === el) {
                      await document.exitPictureInPicture();
                      return;
                    }
                    el.disablePictureInPicture = false;
                    await el.requestPictureInPicture();
                  } catch (err) {
                    if (err instanceof DOMException) {
                      console.warn('[HangoutOverlay] PiP blocked:', err.name, err.message);
                    } else {
                      console.warn('[HangoutOverlay] PiP failed:', err);
                    }
                  }
                }}
                icon={
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <rect x="12" y="11" width="8" height="6" rx="1" fill="currentColor" />
                  </svg>
                }
              />
            </div>
            {/* Dev panel — ?debug=1 only. Bottom-left, monospace, semi-
                transparent. Tailwind classes only (CLAUDE.md mandate). */}
            {debugEnabled && (
              <div
                className="absolute bottom-2 left-2 z-20 max-w-[360px] rounded bg-black/70 px-3 py-2 font-mono text-[11px] leading-snug text-[#a7f3d0] shadow-lg pointer-events-none whitespace-pre-wrap break-all"
                role="status"
                aria-label="Hangout debug panel"
              >
                <div>callId: {callId}</div>
                <div>lobby: {lobbyName}</div>
                <div>channelArn: {channelArn || '—'}</div>
                <div>sfuNode: n/a</div>
                <div>pubPhase: {pubPhase} / subPhase: {subPhase}</div>
                <div>outboundQuality: {localConnectionQuality}</div>
                <div>localPid: {participantId}</div>
                <div>screenSharePid: {screenSharePid ?? '—'}</div>
                <div>remotes: {remoteSummary}</div>
                <div>lastWHEP: {whepLastOutcome}</div>
                <div>recording: {recordingState.isRecording ? `on${recordingState.recordingId ? ` (${recordingState.recordingId})` : ''}` : 'off'}</div>
              </div>
            )}
          </div>
          {/* W9 — roster panel, shown at N≥5. Anchored to the right of
              the layout area; collapses naturally when the widget is
              minimized (CallWidget unmounts the layoutComponent). */}
          {showRoster && (
            <RosterPanel
              tone="dark"
              participants={rosterRows}
              activeSpeakerId={activeSpeakerId}
              rowMenu={rosterRowMenu}
              rowMenuLabel={(row) => `Publishing for ${row.displayName}`}
              className="!w-48"
            />
          )}
        </div>
        </ErrorBoundary>
      }
    />
  );

  // ALWAYS a portal, and always into the SAME container — see `portalHost`.
  // Docking moves that container between the float anchor below and the page's
  // dock element; React never sees a container swap, so the widget subtree
  // (and the live <video> nodes in it) is never reconciled away.
  //
  // The anchor is an empty `display: contents` <span> holding the tree
  // position the widget used to render into directly. Rendering it
  // unconditionally is the point: it is what makes the returned child a portal
  // in BOTH docked and floating states, which is the whole fix.
  //
  // Before portalHost exists (SSR / no document) fall back to rendering the
  // widget in place, which is the pre-2026-09 behaviour.
  return (
    <>
      <span ref={setFloatAnchor} className="contents" />
      {portalHost ? createPortal(widget, portalHost) : widget}
    </>
  );
}

/** Enough of a call to act on after it is over — leave a voicemail, call back. */
export interface CallRef { callId: string; lobbyName: string; targetUserIds: string[] }

export interface HangoutOverlayProps {
  open: boolean;
  onClose: () => void;
  /**
   * Bump to end the session from outside the overlay.
   *
   * `onClose` is not that: it sets `open: false`, which hides the overlay and
   * leaves the call running — the LVS channel keeps publishing and the room
   * stays watchable. Ending is `endCall()`, and until now the only control
   * bound to it lived inside this overlay, so a broadcaster who started from
   * the room's "Go live" button had to find the call chrome to stop.
   *
   * A counter rather than a callback because the parent is asking for an
   * action, not passing state, and a monotonic bump is unambiguous when the
   * same request can be made twice.
   */
  endSignal?: number;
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
  onCalleeNoAnswer?: (label: string, call?: CallRef) => void;
  /** Called when a callee explicitly declines the invite. Parent typically
   * surfaces a "<label> declined" toast. */
  /** `detail` is set when the callee's client declined on a forwarding rule, not by hand. */
  onCalleeDeclined?: (label: string, detail?: { reason?: 'dnd' | 'forward'; forwardTo?: string; call?: CallRef }) => void;
  /** Called when the in-session media setup fails (camera/mic permission
   * denied, WHIP fatal) so the parent can surface a toast. Without this,
   * the call widget vanishes silently when permission is denied. */
  onSessionError?: (message: string) => void;
  /**
   * A non-fatal notice worth telling the person — "joined with audio only",
   * say. Separate from `onSessionError`, which reports the failure that ends
   * a call.
   */
  onNotice?: (message: string) => void;
  /** When true, opens the call in audio-only mode (no camera). ~40-50%
   * faster join (no camera permission/init, smaller SDP). Users can
   * still toggle camera on mid-call via the in-call camera button. */
  audioOnly?: boolean;
  /** True when the user clicked Join on an IncomingCallToast (callee
   *  accepting). Suppresses the joined-→-broadcast-invite effect so
   *  the original caller doesn't get re-rung. */
  isJoiner?: boolean;
  /** Joining a call from its invite: that call's id. The session then speaks
   *  for the SAME call — `user-status`, the self-targeted `ended` on leave —
   *  so the gateway removes this client from it. A callee that minted its own
   *  id instead never left the caller's call on the gateway: a group call
   *  outlived everyone and its conversation card stayed "Live · Join". */
  joinCallId?: string;
  /** Session topology — see HangoutSessionProps.mode for full semantics.
   *   - 'dm'   (default): targeted/broadcast invite-call flow.
   *   - 'room': persistent multi-party room (no invite broadcast, no
   *     lobby-wide `call.ended` on leave, ignore inbound ended-by-lobby). */
  mode?: 'dm' | 'room';
  /**
   * The room's own recording setting, when the caller knows it before the
   * session exists (apiJoinRoom returns it). Otherwise the armed state comes
   * from the decision platform-api returns when the session is created.
   */
  recordingEnabled?: boolean;
  /** Relays the live session phase up — see HangoutSessionProps.onPhaseChange. */
  onPhaseChange?: (phase: HangoutPhase) => void;
  /** Dock wiring — see HangoutSessionProps for why dockElement is a portal. */
  dockTargets?: { id: string; label: string }[];
  activeDockId?: string | null;
  onDockTo?: (id: string | null) => void;
  dockElement?: HTMLElement | null;
  /** How the dock wants the call drawn — see VideoDockTarget.layout. */
  dockLayout?: 'panel' | 'row' | 'shelf';
  /** What the dock calls the call — see VideoDockTarget.title. */
  dockTitle?: string;
  /** Shelf only: the page-hosted side panel — see VideoDockTarget.sidePanel. */
  dockSidePanel?: VideoDockSidePanel;
  /** The widget's free-drag, relayed up so docks can show their ghosts. */
  onDockDragStateChange?: (dragging: boolean) => void;
  /** A participant left the call we're in (see HangoutSessionProps). */
  onPeerLeft?: (info: { userId: string; name: string; reason: string }) => void;
  /** Someone joined a call we were already in. */
  onPeerJoined?: (name: string) => void;
  /** The call ended for us — parent renders the explicit terminal notice. */
  onCallTerminated?: (info: { name: string; reason: string }) => void;
  /** Monotonic "leave the call now, properly" signal. Bumping it runs the
   *  same teardown the hang-up button does (peers are told, the gateway
   *  drops us from the roster) — as opposed to `open: false`, which just
   *  unmounts the widget and leaves everyone else believing we're still
   *  there. The busy toast's "Switch to this call" needs this: you can't
   *  honestly take a second call without leaving the first. */
  leaveSignal?: number;
}

/**
 * Renders nothing when `open` is false. When opened, kicks off a hangout
 * session (broadcast or targeted) and surfaces it as a floating CallWidget
 * that stays visible across route changes (mounted at the AppLayout level).
 */
export function HangoutOverlay({
  open,
  onClose,
  endSignal,
  sendMessage,
  onMessage,
  lobbyName = GLOBAL_HANGOUT_ID,
  targetUserIds = [],
  targetDisplayNames = [],
  onCalleeNoAnswer,
  onCalleeDeclined,
  onSessionError,
  onNotice,
  onPeerLeft,
  onPeerJoined,
  onCallTerminated,
  leaveSignal = 0,
  audioOnly = false,
  isJoiner = false,
  joinCallId,
  mode = 'dm',
  recordingEnabled,
  onPhaseChange,
  dockTargets,
  activeDockId,
  onDockTo,
  dockElement,
  dockLayout,
  dockTitle,
  dockSidePanel,
  onDockDragStateChange,
}: HangoutOverlayProps) {
  const isTargeted = targetUserIds.length > 0;
  const isRoom = mode === 'room';
  const ringingLabel = composeRingingLabel(targetDisplayNames);
  const { idToken, displayName, userId: identityUserId } = useIdentityContext();
  const [minimized, setMinimized] = useState(false);
  // Stable callId per overlay-open session — used to dedup invite broadcasts
  // and correlate accept/decline events.
  const [mintedCallId] = useState(() => `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  // A callee joining from an invite speaks for the caller's call.
  const callId = joinCallId || mintedCallId;

  // Wall-clock when THIS overlay instance mounted. Drives the stale-
  // ended grace period in the `ended` listener below: a `call.ended`
  // for a lobby that fires <2s after mount is almost certainly the
  // dying broadcast of a previously-torn-down call in the same DM
  // pair, NOT a real end signal for the call we just started.
  // Audit wave on hangout lifecycle (2026-06-05) flagged this race.
  const mountedAtMsRef = useRef<number>(Date.now());

  const {
    callState,
    stageToken,
    participantId,
    sessionId,
    // useVideoCall returns the userId from platform-api's join response,
    // which in SKIP_AUTH=true dev is literally the string 'dev-user' (not
    // the JWT sub). Use it as the SFU participant key only — for call
    // routing we need identityUserId (cognitoSub) so callerId aligns with
    // what the gateway's userContext.userId and presence broadcast use.
    userId: sfuUserId,
    recordingDecision,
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

  // Outer-scope phase — only sees REST lifecycle (callState); transport
  // state lives inside HangoutSession and drives its own machine.
  // Phases here are constrained to {idle, creating, joining, connecting,
  // failed} since connectionState/isJoined aren't visible.
  const outerPhase = useHangoutMachine({ callState });

  // User-intent latch — NOT a phase duplicate. The phase machine knows
  // "we are failed"; this ref tracks the orthogonal concern "we already
  // showed the user a failure and don't want to silently auto-retry
  // when callState flips back to idle via the 8s onClose path." Cleared
  // by Rejoin (explicit user intent) and on overlay close.
  const failedRef = useRef(false);

  // Recording-profile selection for the next call.
  //
  // Wave 3 / ADR-002 — the recording shape is identified by
  // `recordingProfile` (one of 'hangout' | 'broadcast' | 'dm' | 'none').
  // localStorage 'lvs:transcribe' = '1' opts into the 'hangout' profile
  // (composePerPeer + transcribe). Absent → no profile is sent and
  // platform-api falls through to its legacy default (recording on,
  // transcription off, single-stream — synthesized as 'broadcast' by
  // the registry's back-compat path).
  //
  // The localStorage key is preserved for one release window so existing
  // opt-ins don't silently lose transcription. ADR-002 deletes it once
  // a room-settings UI carries the profile per hangout. Reading at
  // startCall time (not at mount) so a toggle flipped between calls
  // applies to the next call without a full overlay remount.
  useEffect(() => {
    if (open && outerPhase === 'idle' && !failedRef.current) {
      const wantTranscribe =
        typeof window !== 'undefined' &&
        window.localStorage?.getItem('lvs:transcribe') === '1';
      void startCall(wantTranscribe ? { recordingProfile: 'hangout' } : {});
    }
  }, [open, outerPhase, startCall]);

  // Reopening onto a STALE failed machine (2026-08-21): when a call
  // failed and the overlay closed, callState kept the terminal 'failed'
  // phase — reopening never returned to 'idle', the auto-start effect
  // above never re-fired, and every subsequent Hangout click logged
  // "call failed" without a single network request until a full page
  // reload. failedRef distinguishes this from a failure that happens
  // WHILE open (where the 8s banner owns the window): the ref is reset
  // on close, so open + phase 'failed' + ref false ⇒ stale machine —
  // apply the same endCall reset the Rejoin button uses.
  useEffect(() => {
    if (open && outerPhase === 'failed' && !failedRef.current) {
      console.info('[HangoutOverlay] reopened onto a stale failed call — resetting');
      void endCall();
    }
  }, [open, outerPhase, endCall]);

  // Someone outside the overlay asked to end the call — the room's "Go live"
  // control, which is where the broadcaster started and therefore where they
  // look to stop. Skips the first render so mounting with a non-zero signal
  // (a remount mid-session) does not immediately hang up.
  const endSignalSeen = useRef<number | undefined>(endSignal);
  useEffect(() => {
    if (endSignal === undefined || endSignal === endSignalSeen.current) return;
    endSignalSeen.current = endSignal;
    console.info('[HangoutOverlay] external end requested — tearing down');
    void endCall();
    onClose();
  }, [endSignal, endCall, onClose]);

  // User clicked Rejoin from the in-session failed-state banner
  // (hub#1239). Tear down the dead PCs via endCall — the auto-effect
  // above re-fires startCall as soon as outerPhase flips to 'idle',
  // mounting a fresh HangoutSession with a new callId. Clear the latch
  // first so a previous transient backend error doesn't suppress the
  // restart.
  const [rejoined, setRejoined] = useState(false);
  useEffect(() => { if (!open) setRejoined(false); }, [open]);
  const handleRejoin = useCallback(() => {
    console.info('[HangoutOverlay] user requested rejoin — restarting session');
    failedRef.current = false;
    // The next session continues this call: it must not ring anyone again.
    setRejoined(true);
    void endCall();
  }, [endCall]);

  // Room mode — register membership with the gateway's RoomService as
  // soon as the overlay opens (NOT gated on WHIP/callState). The room-
  // index occupancy badge updates on this signal; without it, the
  // badge stays at 0 until media negotiates (5-30s on cold clusters,
  // forever on failed WHIP). We send `service:'room', action:'join'`
  // which RoomService.handleAction maps to handleMemberJoined.
  useEffect(() => {
    if (!open || !isRoom) return;
    const slug = lobbyName.replace(/^room:/, '');
    if (!slug) return;
    try {
      sendMessage({
        service: 'room',
        action: 'join',
        slug,
        // Best-effort identity hints; the gateway lifts userId from
        // the connected client's userContext when these are absent.
        userId: identityUserId,
        displayName,
      });
    } catch { /* */ }
    return () => {
      try {
        sendMessage({ service: 'room', action: 'leave', slug });
      } catch { /* */ }
    };
  }, [open, isRoom, lobbyName, identityUserId, displayName, sendMessage]);

  // Failure transition — fire console.error + arm the auto-close timer
  // exactly once per transition into 'failed'. Phase-keyed dep means
  // parent re-renders that churn onClose / error don't re-fire the
  // effect (which was the original loggedErrorRef + duplicate-log bug).
  // Keeps the error Banner visible for 8s so users can read the
  // explanation before the overlay closes.
  useEffect(() => {
    if (!open) {
      failedRef.current = false;
      return;
    }
    if (outerPhase === 'failed') {
      failedRef.current = true;
      console.error('[HangoutOverlay] call failed:', error);
      const t = setTimeout(() => onClose(), 8000);
      return () => clearTimeout(t);
    }
    // Intentional: `error` and `onClose` are read inside but not in deps.
    // Tracking them re-fires this effect on every parent re-render and
    // re-arms the 8s timer mid-failure, masking the user's dismissal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, outerPhase]);

  // Friendly message for the most common failure shapes. The raw
  // `Video API error: 500` etc. is unreadable; map known patterns to
  // plain-language guidance. Unknown errors fall through to the raw
  // string so we never swallow useful detail.
  const friendlyError: string | null = useMemo(() => {
    if (outerPhase !== 'failed') return null;
    const raw = error || '';
    if (/api error: 5\d\d/i.test(raw)) {
      return 'Video service is unavailable right now. The call could not be started — please try again in a moment.';
    }
    if (/api error: 4\d\d/i.test(raw) || /unauthor/i.test(raw)) {
      return 'You do not have permission to start this call, or your session has expired. Try signing out and back in.';
    }
    if (/network|fetch failed|timeout/i.test(raw)) {
      return 'Network problem reaching the video service. Check your connection and try again.';
    }
    return raw || 'Could not start the call.';
  }, [outerPhase, error]);

  // `opts.broadcast` defaults to true (local user clicked hang-up →
  // tell the room). When the remote-ended listener calls handleEnd,
  // it passes { broadcast: false } so we DON'T re-broadcast — the
  // inbound ended event ALREADY reached all our peers via the gateway
  // fan-out. Re-broadcasting causes a ping-pong loop: Hank→Alice→Hank→…
  // (the self-echo guard only catches same-user echoes, not cross-user).
  //
  // 2026-08-25 lifecycle fix — hang-up is a LEAVE, not an END.
  //
  // The old non-room branch emitted `call.ended`, which the gateway
  // relays untouched to every peer. Peers treat an inbound `ended` as
  // "this call is over" and tear their whole session down: measured on
  // a 3-person `dm:` call, Bob pressing hang-up unmounted Hank's AND
  // Carol's widgets in the same second (console: "[HangoutOverlay]
  // remote ended call — closing overlay" on both). One person leaving
  // must never be able to end everyone else's conversation.
  //
  // Three frames now, each with one job:
  //  1. `user-status: left` — the peer-facing fact. Survivors prune the
  //     tile (that listener already existed) and get told who left. No
  //     targetUserIds: peers filter on callId/lobbyName themselves, and
  //     the joiner side of a call doesn't know the full target list.
  //  2. `ended` targeted at OURSELF — the gateway's `ended` handler is
  //     already participant-grain (it deletes only the sending client
  //     from participantClientIds and cancels the rejoin grace), and
  //     self-targeting keeps the FAN-OUT off the peers while preserving
  //     that cleanup. Our own other tabs get it, which is correct.
  //  3. `cancelled` to the ring targets, when we were the caller — the
  //     callee's toast listens for `ended`/`cancelled` to stop ringing,
  //     and (2) no longer reaches them. `cancelled` is the right verb
  //     for "stop ringing, I gave up" anyway. A callee who already
  //     joined ignores it (no queued invite with that callId, and the
  //     overlay only reacts to `ended`/`declined`).
  const handleEnd = useCallback((opts?: { broadcast?: boolean }) => {
    const shouldBroadcast = opts?.broadcast !== false;
    void endCall();
    if (shouldBroadcast) {
      try {
        sendMessage({
          service: 'call',
          action: 'user-status',
          callId,
          callerId: identityUserId,
          userId: identityUserId,
          lobbyName,
          status: 'left',
          reason: 'hung-up',
        });
        if (!isRoom) {
          sendMessage({
            service: 'call',
            action: 'ended',
            callId,
            callerId: identityUserId,
            lobbyName,
            targetUserIds: [identityUserId],
          });
          if (isTargeted) {
            sendMessage({
              service: 'call',
              action: 'cancelled',
              callId,
              callerId: identityUserId,
              lobbyName,
              targetUserIds,
            });
          }
        }
      } catch (_) { /* */ }
    }
    onClose();
    setMinimized(false);
  }, [endCall, onClose, sendMessage, callId, identityUserId, lobbyName, isTargeted, targetUserIds, isRoom]);

  // Listen for decline events routed back from any callee. When this overlay
  // is the original caller (targeted) and the matching callId is declined,
  // close immediately instead of waiting for the 30s timeout. For group
  // calls, a single decline still closes the call — keeps the UX simple;
  // refine later if "partial accept" semantics are wanted.
  useEffect(() => {
    if (!onMessage) return;
    if (!isTargeted) return;
    // Room mode: declines don't apply (nobody was rung). Skip the
    // listener entirely so a stray decline event can't accidentally
    // tear down the room. The listener body would already no-op via
    // the callId mismatch, but the early return makes intent explicit.
    if (isRoom) return;
    const unregister = onMessage((msg) => {
      if ((msg as unknown as { type?: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action?: string; data?: Record<string, unknown> };
      if (m.action !== 'declined') return;
      const data = m.data ?? {};
      if (typeof data.callId !== 'string' || data.callId !== callId) return;
      console.info('[HangoutOverlay] callee declined — closing overlay');
      const reason = data.reason === 'dnd' || data.reason === 'forward' ? data.reason : undefined;
      const forwardTo = typeof data.forwardTo === 'string' ? data.forwardTo : undefined;
      onCalleeDeclined?.(ringingLabel, { ...(reason ? { reason, forwardTo } : {}), call: { callId, lobbyName, targetUserIds } });
      // broadcast:false — the gateway already fanned the `declined`
      // frame out. Re-broadcasting `ended` in response triggers a
      // duplicate end frame round-trip (caller emits ended → callee
      // listener may re-handleEnd → ended again). Audit wave on
      // hangout lifecycle 2026-06-05 flagged this as one of two end-
      // event duplication sources.
      handleEnd({ broadcast: false });
    });
    return unregister;
  }, [onMessage, isTargeted, ringingLabel, callId, lobbyName, targetUserIds, handleEnd, onCalleeDeclined, isRoom]);

  // Listen for ended events routed back from the remote peer. WHEP doesn't
  // signal peer-departure (mediasoup just stops sending RTP, and the
  // browser doesn't fire `ended` on the remote track), so the inbound
  // tile would otherwise sit as a frozen last-frame until the local user
  // hangs up too. Match by callId OR by lobbyName so the close fires
  // regardless of which side originated the call.
  //
  // Self-echo guard: handleEnd() itself sends a `call.ended` envelope
  // (HangoutOverlay:444-460). On broadcast hangouts (targetUserIds=[]),
  // the gateway fans-out to every connected session — including this
  // user's OTHER tabs. Without filtering, this listener would re-fire
  // handleEnd → re-broadcast → loop. Skip envelopes where the carried
  // callerId matches our own identityUserId.
  useEffect(() => {
    if (!onMessage) return;
    const unregister = onMessage((msg) => {
      if ((msg as unknown as { type?: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action?: string; data?: Record<string, unknown> };
      if (m.action !== 'ended') return;
      const data = m.data ?? {};
      // Self-echo: skip our own ended events that round-tripped via
      // gateway broadcast (multi-tab same identity).
      if (typeof data.callerId === 'string' && data.callerId === identityUserId) return;
      // Caller side: callId matches. Callee side (didn't originate this
      // overlay's callId): lobbyName matches and we're in that lobby.
      const callIdMatches = typeof data.callId === 'string' && data.callId === callId;
      const lobbyMatches = typeof data.lobbyName === 'string' && data.lobbyName === lobbyName;
      // Multi-party lobbies (rooms AND the shared global hangout): one
      // peer's `call.ended` must NOT kick everyone else. Only honor
      // callId-match. The lobbyName-match path is strictly the 2-party
      // DM signaling (`dm:<a>:<b>` lobbies) where "the call ended" is
      // unambiguous. Before this gate, ANY user (or e2e run) hanging up
      // in 'global-hangout' broadcast an ended that closed every other
      // participant's overlay — observed live 2026-08-21: carol/hank
      // e2e hang-ups repeatedly ended frank's unrelated call.
      //
      // 2026-08-25 — belt-and-braces on top of the hang-up fix. Peers no
      // longer receive a client-originated `ended` at all (hang-up sends
      // `user-status: left` + a self-targeted `ended`), so the ONLY
      // `ended` frames that should reach us are the gateway's own
      // synthetic ones. Those always carry a `reason`
      // ('peer-disconnected' / 'rejoin-grace-expired'); a client
      // hang-up frame never does. Require it on the lobby-match path so
      // a stale tab running the old build — or any future regression
      // that re-broadcasts `ended` — can't tear down a live call it
      // isn't even a callId-participant of.
      const isDm = isDmLobby(lobbyName);
      const isServerSynthetic = typeof data.reason === 'string' && data.reason.length > 0;
      if (isRoom || !isDm) {
        if (!callIdMatches) return;
      } else if (!callIdMatches && !(lobbyMatches && isServerSynthetic)) {
        return;
      }
      // Stale-ended grace period: if this overlay just mounted (<2s
      // ago) and the ended frame matches by lobby ONLY (not by callId),
      // treat it as a dying broadcast from a previously-torn-down call
      // in the same DM pair — ignore. After 2s any lobby-match end is
      // legitimate. The grace period intentionally doesn't apply when
      // callId matches: a real same-callId end is always honored.
      if (!callIdMatches && lobbyMatches) {
        const sinceMountMs = Date.now() - mountedAtMsRef.current;
        if (sinceMountMs < 2000) {
          console.info('[HangoutOverlay] ignoring stale lobby-matched ended (grace period)', {
            sinceMountMs,
            staleCallId: data.callId,
            ourCallId: callId,
          });
          return;
        }
      }
      console.info('[HangoutOverlay] remote ended call — closing overlay');
      // Explicit terminal state (2026-08-25). The overlay used to just
      // vanish here — the UX audit's "the page just returns to normal,
      // no 'Carol left', no 'Call ended'". The parent now renders a
      // dismissible notice so the call has a visible ending.
      onCallTerminated?.({
        name: '',
        reason: typeof data.reason === 'string' ? data.reason : 'ended',
      });
      // CRITICAL: pass broadcast:false. Re-broadcasting would cause
      // every peer to receive the ended event and fire handleEnd again,
      // which would re-broadcast — infinite ping-pong (1308× per the
      // crash report). The inbound event has already reached all peers.
      handleEnd({ broadcast: false });
    });
    return unregister;
  }, [onMessage, callId, lobbyName, handleEnd, identityUserId, isRoom, onCallTerminated]);

  // Imperative leave (see `leaveSignal` on the props). Skips the initial
  // 0 so a fresh mount doesn't immediately end itself.
  const lastLeaveSignalRef = useRef(leaveSignal);
  useEffect(() => {
    if (leaveSignal === lastLeaveSignalRef.current) return;
    lastLeaveSignalRef.current = leaveSignal;
    if (!open) return;
    console.info('[HangoutOverlay] leaveSignal — leaving current call');
    handleEnd();
  }, [leaveSignal, open, handleEnd]);


  if (!open) return null;

  if (callState === 'active' && stageToken && participantId && identityUserId) {
    return (
      <HangoutSession
        audioOnly={audioOnly}
        isJoiner={isJoiner || rejoined}
        resumed={rejoined}
        onPhaseChange={onPhaseChange}
        dockTargets={dockTargets}
        activeDockId={activeDockId}
        onDockTo={onDockTo}
        dockElement={dockElement}
        dockLayout={dockLayout}
        dockTitle={dockTitle}
        dockSidePanel={dockSidePanel}
        onDockDragStateChange={onDockDragStateChange}
        mode={mode}
        recordingArmed={recordingEnabled ?? recordingDecision?.enabled ?? false}
        stageToken={stageToken}
        participantId={participantId}
        sessionId={sessionId}
        userId={sfuUserId ?? ''}
        identityUserId={identityUserId}
        displayName={displayName}
        callId={callId}
        lobbyName={lobbyName}
        targetUserIds={targetUserIds}
        targetDisplayNames={targetDisplayNames}
        onEnd={handleEnd}
        onCalleeNoAnswer={onCalleeNoAnswer}
        onPeerLeft={onPeerLeft}
        onPeerJoined={onPeerJoined}
        onCallTerminated={onCallTerminated}
        onSessionError={onSessionError}
        onNotice={onNotice}
        onRejoin={handleRejoin}
        minimized={minimized}
        onToggleMinimize={() => setMinimized(m => !m)}
        sendMessage={sendMessage}
        onMessage={onMessage}
      />
    );
  }

  // Was: callState==='error' ? 'ended' : (creating|joining) ? 'connecting' : 'idle'.
  // The phase machine produces the same widget state via the canonical helper.
  const widgetState: CallWidgetState = callWidgetStateForPhase(outerPhase);

  if (widgetState === 'idle') return null;

  // While creating/joining a targeted call, surface "Calling <label>..." in
  // the widget chrome via callerName so Frank sees feedback before Carol's
  // tab even fires its accept event.
  const pendingCallerName = isTargeted && ringingLabel
    ? `Calling ${ringingLabel}…`
    : (error ?? undefined);

  return (
    <>
      {friendlyError ? (
        <div
          data-testid="hangout-error-banner-wrap"
          className="fixed bottom-4 right-4 z-[1000] w-[360px] max-w-[calc(100vw-2rem)]"
        >
          <Banner
            variant="error"
            title="Call failed"
            onDismiss={() => onClose()}
            data-testid="hangout-error-banner"
          >
            {friendlyError}
          </Banner>
        </div>
      ) : null}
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
        dataAttrs={{
          'data-testid': 'hangout-overlay',
          'data-state': 'pending',
          // Surface mode + lobby + callId on the pending widget too so
          // e2e tests can assert the overlay opened for the right lobby
          // BEFORE WHEP negotiation completes (otherwise tests timeout
          // waiting for 'active' state on cold cluster runs).
          'data-mode': mode,
          'data-lobby-name': lobbyName,
          'data-call-id': callId,
        }}
      />
    </>
  );
}

export default HangoutOverlay;
