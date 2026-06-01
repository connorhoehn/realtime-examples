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
import { Avatar, Banner, Button, EmptyState, IconButton } from '@connorhoehn/ui-components';
import { useVideoCall } from '../../hooks/useVideoCall';
import { useRecordingState } from '../../hooks/useRecordingState';
import { useHangoutMachine, callWidgetStateForPhase } from '../../hooks/useHangoutMachine';
import {
  useActiveSpeaker,
  RosterPanel,
  useMuteWhileTalking,
  StreamVideo,
  AutoplayGate,
  RemoteTileSlot,
  CallingStatusPill,
  ReconnectingBanner,
  MuteWhileTalkingToast,
} from '@connorhoehn/ui-components/video';
import { decodeArn, useLVSHangout } from '@connorhoehn/realtime-modules/client/video';
import type { RosterParticipant } from '@connorhoehn/ui-components/video';
import { useIdentityContext } from '../../contexts/IdentityContext';
import type { GatewayMessage } from '../../types/gateway';
import { addSiblingPid, removeSiblingPidsForCall } from './selfSiblingPids';
import { parseParticipantState, parseUserStatusLeft } from '../../lib/video/validateParticipantState';
import { ErrorBoundary } from '../ErrorBoundary';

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
  fallbackUserId: string | undefined,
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
  stageToken: string;
  participantId: string;
  /** platform-api session id (DDB sort key). Used by useRecordingState to
   *  poll LVS recording state through the proxy. May be null while the
   *  call is still being created. */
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
  onCalleeNoAnswer?: (label: string) => void;
  /** Fired when a fatal session error occurs inside HangoutSession
   * (camera/mic denied, WHIP failed). Parent surfaces a toast and we
   * auto-end. NOTE: HangoutOverlay-level errors (call create/join via
   * useVideoCall) are surfaced via `error` from useVideoCall directly. */
  onSessionError?: (message: string) => void;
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
  audioOnly = false,
  isJoiner = false,
  mode = 'dm',
  stageToken,
  participantId,
  sessionId,
  userId,
  identityUserId,
  displayName,
  callId,
  lobbyName,
  targetUserIds,
  targetDisplayNames,
  onEnd,
  onCalleeNoAnswer,
  onSessionError,
  onRejoin,
  minimized,
  onToggleMinimize,
  sendMessage,
  onMessage,
}: HangoutSessionProps) {
  const isRoom = mode === 'room';
  const roomSlug = isRoom ? lobbyName.replace(/^room:/, '') : '';
  const isTargeted = targetUserIds.length > 0;
  const ringingLabel = composeRingingLabel(targetDisplayNames);
  const {
    participants,
    isJoined,
    isScreenSharing,
    isCameraEnabled,
    error,
    toggleMute,
    toggleCamera,
    enableCamera,
    disableCamera,
    setCameraEnabled,
    startScreenShare,
    stopScreenShare,
    leave,
    connectionState,
  } = useLVSHangout({
    stageToken,
    userId,
    participantId,
    // Audio-only: ~40-50% faster join (no camera permission/init, no
    // video codec negotiation, smaller SDP offer). Users can still
    // toggle camera on mid-call via Wave 6's enableCamera().
    media: audioOnly ? { audio: true } : undefined,
  });

  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOn, setIsCameraOn] = useState(true);
  const [duration, setDuration] = useState(0);
  const [inviteCopied, setInviteCopied] = useState(false);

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
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // Flip first — other cleanup paths consult this ref.
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isJoined) return;
    const start = Date.now();
    const t = setInterval(() => {
      // setInterval can fire one more time after unmount on slow
      // machines (the timer callback is queued before clearInterval
      // takes effect). Guard the setState.
      if (!mountedRef.current) return;
      setDuration(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(t);
  }, [isJoined]);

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

  // Notify peers via `call.ended` on tab close / nav-away. Without this,
  // the remote's overlay sits with a frozen last-frame until they
  // manually hang up. WebSocket close on beforeunload is racy, but the
  // outbound frame buffers synchronously through the WS implementation
  // so 99% of the time it lands before the socket closes. Best-effort
  // — server-side cleanup (HIGH-6) is the backstop.
  useEffect(() => {
    const handleUnload = () => {
      try {
        if (isRoom) {
          // Room mode: don't emit call.ended (it would kick every other
          // participant matching lobbyName). Instead announce a per-user
          // 'left' so room peers can update their roster without
          // tearing down the session.
          sendMessage({
            service: 'call',
            action: 'user-status',
            callId,
            callerId: identityUserId,
            lobbyName,
            status: 'left',
          });
        } else {
          sendMessage({
            service: 'call',
            action: 'ended',
            callId,
            callerId: identityUserId,
            lobbyName,
            ...(targetUserIds.length > 0 ? { targetUserIds } : {}),
          });
        }
      } catch { /* swallow — tab is closing */ }
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
    };
  }, [sendMessage, callId, identityUserId, lobbyName, targetUserIds, isRoom]);

  // Broadcast a call invite EXACTLY ONCE per call (on first transition to
  // joined). Other connected sessions filter by callerId and surface a
  // CallStartedBanner. Receivers can click Join to enter the same lobby.
  const invitedRef = useRef(false);
  useEffect(() => {
    if (!isJoined || invitedRef.current) return;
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
  }, [isJoined, callId, identityUserId, displayName, sendMessage, lobbyName, isTargeted, targetUserIds, isJoiner, isRoom]);

  // ----- Participant state sync (display names + screen-share flag) -----
  //
  // The SFU's WHEP answer uses an opaque `msid` string (often "default")
  // for remote tracks, so the receiver has no way to display the
  // sharer's real name OR know they're screen-sharing. We close that
  // gap by broadcasting `call.participant-state` over the WS whenever
  // local state changes, and merging remote broadcasts into a map keyed
  // by participantId. Both name + screenSharing flag travel together
  // so we only need one event.
  const [remoteParticipantState, setRemoteParticipantState] = useState<
    Map<string, { displayName: string; screenSharing: boolean; cameraOn: boolean; audioOn: boolean; userId: string }>
  >(new Map());

  // Map of participantIds belonging to OUR OWN identity but on OTHER tabs
  // — populated as those tabs broadcast their participant-state. Value
  // is the sibling tab's callId so we can prune the entry when that tab
  // emits `user-status: inCall=false` (clean-leave) without nuking other
  // still-active sibling tabs of the same identity. Used below to
  // suppress phantom "remote" tiles when the same user has the hangout
  // open in multiple tabs/windows (see receiver effect's filter (1) for
  // the full bug rationale). useLVSHangout's onTrack only filters our
  // OWN tab's pid, so the SFU's other-tab producer streams sneak in as
  // remotes; we drop them here at the render filter.
  //
  // Lifecycle (two removal paths — without these the set was append-only
  // and grew unbounded across sibling rejoins, since each /join mints a
  // fresh pid and the old one was never reaped):
  //   (a) The reset effect below: whenever OUR own `callId` changes (new
  //       HangoutSession instance), drop every entry. Defensive — `callId`
  //       is a stable prop within a session today, but the explicit reset
  //       documents intent and makes the set safe under any future change
  //       that reuses the same HangoutSession across multiple sessions.
  //   (b) The user-status listener below: on `inCall=false` from our
  //       own identity, remove all entries whose stored callId matches —
  //       which is exactly the leaving sibling tab's set of pids.
  const [selfSiblingPids, setSelfSiblingPids] = useState<Map<string, string>>(new Map());
  // (a) Lifecycle reset — see Map docs above.
  useEffect(() => {
    setSelfSiblingPids(new Map());
  }, [callId]);

  // Broadcast our state on join AND whenever isScreenSharing flips AND
  // whenever a new remote arrives (so late-joiners see our real name
  // instead of the SFU msid string — without this, peers who joined
  // AFTER us would render us as a UUID until we happened to toggle a
  // state flag). Refire-safe: every call is idempotent for receivers
  // (they just overwrite the map entry).
  useEffect(() => {
    if (!isJoined) return;
    try {
      console.debug('[participant-state] SEND', { pid: participantId, displayName, screenSharing: isScreenSharing, cameraOn: isCameraOn, audioOn: !isMuted, lobbyName });
      sendMessage({
        service: 'call',
        action: 'participant-state',
        callId,
        callerId: identityUserId,
        lobbyName,
        participantId,
        displayName,
        screenSharing: isScreenSharing,
        cameraOn: isCameraOn,
        audioOn: !isMuted,
      });
    } catch (_) { /* swallow — non-fatal */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- participants.length intentional re-trigger for new-peer rebroadcast
  }, [isJoined, isScreenSharing, isCameraOn, isMuted, callId, identityUserId, lobbyName, participantId, displayName, sendMessage, participants.length]);

  // Listen for state from other participants. Scope by lobbyName since
  // the gateway broadcast may fan out beyond our call.
  //
  // CRITICAL: this listener applies TWO independent self-filters:
  //
  //   (1) `data.callerId === identityUserId` — same-user, different-tab.
  //       Each browser tab opens its own WebSocket (distinct clientId),
  //       so the gateway's `broadcastToAll(envelope, excludeClientId)`
  //       excludes only the SENDING tab — not the user's OTHER tabs of
  //       the same identity. Without this filter, tab2 receives tab1's
  //       participant-state, sees `pid=tab1Pid !== tab2's participantId`
  //       (the pid filter below misses), and stores
  //       `{[tab1Pid]: {displayName: 'Hank Anderson'}}`. Tab2's WHEP
  //       ALSO subscribes to tab1's producer (the SFU exposes ALL room
  //       publishers — useLVSHangout's onTrack only filters tab2's OWN
  //       pid, not tab1's), creating a phantom remote tile labeled with
  //       tab1's name. Result: Hank's tab2 sees a tile labeled
  //       "Hank Anderson" in the slot where Carol should appear, with
  //       his own (other tab's) camera feed or a black frame depending
  //       on encoder state. The pid-only filter can't catch this —
  //       tab1 and tab2 always have DIFFERENT pids (each platform-api
  //       /join mints a fresh SFU participantId). callerId is the
  //       identity-level key, so that's what we must dedup on for the
  //       multi-tab same-identity case (which is the local-dev default
  //       when SKIP_AUTH=true and users open multiple `?as=hank` tabs,
  //       and also occurs in prod for power users with multi-window).
  //
  //   (2) `pid === participantId` — same-tab echo, defence-in-depth.
  //       The gateway already excludes the sender by clientId, so this
  //       should never fire in practice, but it's cheap insurance.
  useEffect(() => {
    if (!onMessage) return;
    const unregister = onMessage((msg) => {
      // Unmount-race guard: an in-flight handler invocation could land
      // after the component has unmounted (the gateway-bus dispatch
      // batches handlers in a microtask; if unmount happens in the same
      // tick, the unregister cleanup has flipped mountedRef false but
      // this handler is already mid-flight).
      if (!mountedRef.current) return;
      if ((msg as unknown as { type?: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action?: string; data?: Record<string, unknown> };
      if (m.action !== 'participant-state') return;
      const parsed = parseParticipantState(m.data);
      if (!parsed) { console.debug('[participant-state] RECV skip — invalid envelope', m.data); return; }
      if (parsed.lobbyName && parsed.lobbyName !== lobbyName) return;
      const pid = parsed.participantId;
      // (1) Same-user-different-tab filter — see header comment.
      const senderUserId = parsed.callerId ?? null;
      if (senderUserId && senderUserId === identityUserId) {
        console.debug('[participant-state] RECV skip — self cross-tab', { senderPid: pid, senderUserId, localPid: participantId, localUserId: identityUserId });
        // Record the sibling-tab pid so the render-time filter below
        // can drop the SFU-routed phantom remote tile that this other
        // tab of ours is publishing into the same lobby. Keyed by pid,
        // valued by the sibling's callId — used by the user-status
        // removal listener below to prune entries when that tab leaves.
        setSelfSiblingPids((prev) => addSiblingPid(prev, pid, parsed.callId ?? ''));
        return;
      }
      // (2) Same-tab echo guard.
      if (pid === participantId) return;
      // Permanent diagnostic — surfaces wrong-name-on-tile class of bugs.
      console.debug('[participant-state] RECV', { senderPid: pid, senderUserId, displayName: parsed.displayName, localPid: participantId, localUserId: identityUserId, screenSharing: parsed.screenSharing, cameraOn: parsed.cameraOn, audioOn: parsed.audioOn });
      setRemoteParticipantState((prev) => {
        const next = new Map(prev);
        next.set(pid, {
          displayName: parsed.displayName ?? pid,
          screenSharing: parsed.screenSharing,
          cameraOn: parsed.cameraOn,
          audioOn: parsed.audioOn,
          userId: senderUserId ?? pid,
        });
        return next;
      });
    });
    return unregister;
  }, [onMessage, lobbyName, participantId, identityUserId]);

  // (b) Sibling-tab leave reaper — see selfSiblingPids docs above. When
  // an `inCall=false` arrives from our own identity, remove every pid
  // associated with that sibling's callId. Without this, a sibling tab
  // closing mid-session leaves its pid in the set until our session
  // ends (at which point the (a) reset effect cleans up). The leak was
  // benign-but-real: each rejoin from the same sibling minted a new pid,
  // so the set could grow indefinitely across long-lived sessions.
  useEffect(() => {
    if (!onMessage) return;
    const unregister = onMessage((msg) => {
      if (!mountedRef.current) return;
      if ((msg as unknown as { type?: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action?: string; data?: Record<string, unknown> };
      if (m.action !== 'user-status') return;
      const left = parseUserStatusLeft(m.data);
      if (!left) return;
      // Only act on our own identity's leaves — other users never
      // populate the set in the first place.
      if (left.callerId !== identityUserId) return;
      setSelfSiblingPids((prev) => removeSiblingPidsForCall(prev, left.callId));
    });
    return unregister;
  }, [onMessage, identityUserId]);

  const localParticipant = participants.find(p => p.isLocal);
  const remoteParticipants = participants.filter(p => !p.isLocal);

  // Identify screen-share producers — convention: pid ends with `:screen`.
  // useLVSHangout's parallel WHEP routes screen tracks onto the BASE pid's
  // `screenStream`, but the main subscriber's WHEP answer ALSO includes
  // `${pid}:screen` as a separate participant entry (the SFU broadcasts all
  // producers). Without filtering, the screen producer renders as a
  // DUPLICATE camera tile in the grid — which is what the user saw as
  // "screen share showed video (not screen) on other tab" before the
  // server-side routing fix landed. Keep them in `screenOnlyParticipants`
  // so we can still find the remote sharer's screen track for the
  // spotlight slot (since HangoutParticipant.screenStream isn't populated
  // for remotes in the current realtime-modules version).
  const screenOnlyParticipants = useMemo(
    () => remoteParticipants.filter(p => p.participantId.endsWith(':screen')),
    [remoteParticipants],
  );

  // Filter "ghost" remotes (no stream attached) — typically the user's own
  // producers re-emitted because the JWT doesn't carry the SFU's
  // whip-<timestamp> participantId. Real remotes always have streams.
  // Also filter screen-share pids so they don't render as duplicate
  // camera tiles in the grid — those land in the spotlight slot instead.
  // Also filter same-identity sibling-tab pids (see selfSiblingPids docs)
  // so the user's own other-tab producer doesn't render as a phantom
  // remote tile labeled with their own name.
  //
  // Ghost-producer filter: a real peer broadcasts participant-state on
  // join (and on every toggle). If we've been subscribed to a pid for
  // >3s but never saw a participant-state envelope, the publisher is
  // almost certainly dead — the SFU is still announcing their producer
  // because ICE consent hasn't timed out yet (8-30s window) but no
  // client is on the other end. Drop the tile instead of staring at
  // a frozen frame until the reaper catches up.
  const realRemoteParticipants = useMemo(
    () => remoteParticipants.filter(p =>
      p.streams.length > 0
      && !p.participantId.endsWith(':screen')
      && !selfSiblingPids.has(p.participantId)
      && !((p.subscriberMs ?? 0) > 3000 && !remoteParticipantState.has(p.participantId))
    ),
    [remoteParticipants, selfSiblingPids, remoteParticipantState],
  );

  // Flipped true when ANY callee broadcasts call.accepted for our callId.
  // Used to clear the "Calling …" overlay BEFORE LVS media actually arrives
  // (which can take 5-15s once WHEP succeeds — too long to leave the caller
  // staring at the calling state thinking their callee never joined).
  const [calleeAccepted, setCalleeAccepted] = useState(false);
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

  // Targeted-call ringing timeout. For targeted (1:1 or group) calls only,
  // if no callee has joined within 60s, auto-end so the caller's "Calling X…"
  // doesn't hang forever. Ambient/broadcast hangouts have no timeout — the
  // caller can sit alone in the lobby indefinitely.
  // Bumped from 30s to 60s — the worst-case WHEP reconnect ladder
  // (1+2+4+8+16=31s) used to overflow the old timeout, causing legitimate
  // calls to abort right before they would have connected.
  const TARGETED_RING_TIMEOUT_MS = 60_000;
  useEffect(() => {
    if (!isTargeted) return;
    if (!isJoined) return;
    if (realRemoteParticipants.length > 0) return;
    if (calleeAccepted) return; // accepted but media still arriving — don't time out
    const t = setTimeout(() => {
      console.info('[HangoutSession] targeted call timed out — no answer');
      onCalleeNoAnswer?.(ringingLabel);
      onEnd();
    }, TARGETED_RING_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [isTargeted, ringingLabel, isJoined, realRemoteParticipants.length, calleeAccepted, onEnd, onCalleeNoAnswer]);

  const { activeSpeakerId } = useActiveSpeaker({
    participants: [
      ...(localParticipant ? [{ participantId: localParticipant.participantId, streams: localParticipant.streams }] : []),
      ...realRemoteParticipants.map(p => ({ participantId: p.participantId, streams: p.streams })),
    ],
  });

  // Build layout participants. ParticipantTile is purely presentational —
  // we pre-render <video> elements with srcObject attached.
  //
  // Camera-off render parity: when the user toggles camera off, the track's
  // `enabled` flips false (which is the right behavior over-the-wire — we
  // stop sending video), but the local <video srcObject={stream}> still
  // shows the last camera frame. Swap in an Avatar placeholder so the
  // local tile reflects the same state remote viewers see.
  const layoutLocal = useMemo<HangoutLayoutParticipant | null>(() => {
    if (!localParticipant) return null;
    const stream = localParticipant.streams[0];
    const videoElement = isCameraOn && stream
      ? <StreamVideo stream={stream} muted />
      : (
        <div className="flex items-center justify-center w-full h-full bg-[var(--color-surface-inset,#0f172a)]">
          <Avatar name={displayName} size={96} />
        </div>
      );
    return {
      id: localParticipant.participantId,
      displayName,
      isMuted,
      isLocal: true,
      videoElement,
    };
  }, [localParticipant, displayName, isMuted, isCameraOn]);

  const layoutRemotes = useMemo<HangoutLayoutParticipant[]>(
    () => {
      // PERMANENT diagnostic — dumps the per-render mapping of remote pid →
      // resolved displayName + own-tab pid + identity. If a future
      // regression ever re-routes our OWN identity's name onto a remote
      // tile (the historical "Hank Anderson in Carol's slot" bug class),
      // this single log line surfaces it immediately. Format kept compact
      // so it doesn't drown other call diagnostics.
      console.debug('[layoutRemotes] render', {
        localPid: participantId,
        localUserId: identityUserId,
        siblingPids: Array.from(selfSiblingPids),
        remoteState: Array.from(remoteParticipantState.entries()).map(([pid, st]) => ({ pid, displayName: st.displayName, userId: st.userId })),
        realRemotePids: realRemoteParticipants.map(p => p.participantId),
      });
      return realRemoteParticipants.map(p => {
        const state = remoteParticipantState.get(p.participantId);
        // Prefer the displayName the peer advertised over the SFU msid
        // string. Falls back to msid (p.userId) if we haven't received a
        // participant-state broadcast from this peer yet — but never
        // render a raw UUID; degrade to "Connecting…" instead.
        const resolvedName = safeDisplayName(state, p.userId);
        // When the peer intentionally toggled camera off, mirror the local-
        // tile pattern: render an Avatar placeholder instead of the (now
        // black/frozen) <video>. Default cameraOn=true so peers without a
        // received participant-state broadcast still render their stream.
        //
        // SECOND fallback: even when `cameraOn=true`, the actual MediaStream
        // video track may be muted (`track.muted=true`), disabled (sender
        // flipped `track.enabled=false`), or `readyState!=='live'` (track
        // ended). In any of those cases Chrome paints the `<video>` element
        // BLACK — which is the bug this slot owns. RemoteTileSlot subscribes
        // to mute/unmute/ended on the video track and renders an Avatar
        // fallback whenever the track isn't paintable, regardless of the
        // peer's broadcast `cameraOn` flag.
        const cameraOn = state?.cameraOn ?? true;
        return {
          id: p.participantId,
          displayName: resolvedName,
          isMuted: state?.audioOn === false,
          videoElement: (
            <RemoteTileSlot
              stream={p.streams[0]}
              displayName={resolvedName}
              cameraOn={cameraOn}
            />
          ),
        };
      });
    },
    [realRemoteParticipants, remoteParticipantState, participantId, identityUserId, selfSiblingPids],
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
  //   - Local user sharing → use the local screenStream MediaStream
  //     captured by useLVSHangout (clean preview, no flip).
  //   - Remote user sharing → prefer the DEDICATED screen producer (pid
  //     `${basePid}:screen`) routed via useLVSHangout's parallel WHEP.
  //     The base camera producer keeps publishing the camera in parallel;
  //     using its streams[0] for spotlight would render CAMERA instead
  //     of SCREEN — that was the bug the user saw before the server
  //     screen-routing fix landed (and would still happen if we ever
  //     fell back to the wrong stream).
  //
  // Remote screen-sharer detection: derive PURELY from transport truth.
  // The SFU broadcasts a `${basePid}:screen` participant the instant a
  // peer starts sharing — that arrives via WHEP. The peer's app-level
  // `call.participant-state` envelope (with `screenSharing:true`) is
  // eventually-consistent over the gateway WS and can lag the WHEP
  // `producer.added` event by multiple seconds, or never arrive at all
  // if the peer's WS reconnects mid-share. Consulting app-signal here
  // produced a class of "spotlight stays on camera tile even though
  // the screen track is already wired" bugs after a reconnect race.
  const localScreenSharer = participants.find(p => p.isLocal && p.screenStream);
  const remoteScreenSharerId = useMemo<string | null>(() => {
    const first = screenOnlyParticipants[0];
    if (!first) return null;
    return first.participantId.endsWith(':screen')
      ? first.participantId.slice(0, -':screen'.length)
      : first.participantId;
  }, [screenOnlyParticipants]);
  // Look up the SCREEN producer (pid + ':screen'), not the base camera
  // producer. Falls back to base camera's streams[0] only when there's no
  // separate screen producer — keeps backward-compat with replaceTrack
  // publishers that swap video sender in-place.
  const remoteScreenProducer = remoteScreenSharerId
    ? screenOnlyParticipants.find(p => p.participantId === `${remoteScreenSharerId}:screen`)
    : null;
  const remoteScreenSharerBase = remoteScreenSharerId
    ? realRemoteParticipants.find(p => p.participantId === remoteScreenSharerId)
    : null;
  const remoteScreenStream = remoteScreenProducer?.streams[0]
    ?? remoteScreenSharerBase?.screenStream
    ?? remoteScreenSharerBase?.streams[0]
    ?? null;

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

  // CallWidget still needs CallWidgetParticipant[] for its own controls
  // logic (mute/camera display, "X in call" count) — strip it down.
  const widgetLocal = useMemo<CallWidgetParticipant>(() => ({
    id: localParticipant?.participantId ?? participantId,
    displayName,
    videoStream: localParticipant?.streams[0] ?? null,
  }), [localParticipant, participantId, displayName]);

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
      for (const p of realRemoteParticipants) {
        const state = remoteParticipantState.get(p.participantId);
        const identityKey = state?.userId ?? p.participantId;
        if (seenIdentities.has(identityKey)) continue;
        seenIdentities.add(identityKey);
        const cameraOn = state?.cameraOn ?? true;
        const audioOn = state?.audioOn ?? true;
        out.push({
          id: p.participantId,
          displayName: safeDisplayName(state, p.userId),
          // When peer toggled camera off, null the stream so CallWidget
          // falls through to its own avatar fallback (mirror of the local-
          // tile pattern). Audio-off surfaces as the muted-mic glyph.
          videoStream: cameraOn ? (p.streams[0] ?? null) : null,
          isMuted: !audioOn,
        });
      }
      return out;
    },
    [realRemoteParticipants, remoteParticipantState],
  );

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
    setIsMuted(m => {
      const next = !m;
      toggleMute(next);
      return next;
    });
  }, [toggleMute]);

  const handleToggleCamera = useCallback(() => {
    // Prefer the recovery-aware `setCameraEnabled` from useLVSHangout
    // (re-acquires via getUserMedia + RTCRtpSender.replaceTrack on the
    // existing sender, so a previously-stopped track still surfaces
    // video). Fall back to the legacy enableCamera/toggleCamera pair
    // only if the hook hasn't been updated yet (defensive).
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
  }, [isCameraOn, setCameraEnabled, isCameraEnabled, enableCamera, toggleCamera]);

  // W9 — mute-while-talking nag. Fires when user is muted AND mic
  // detects sustained voice for >1.5s. Auto-dismisses after 3s.
  const localStreamForNag = localParticipant?.streams[0] ?? null;
  const showMuteNag = useMuteWhileTalking({
    localStream: localStreamForNag,
    isMuted,
  });

  // W9 — roster panel rows. Local first, then remotes with display
  // names + screen-share badge from the participant-state broadcast.
  const rosterRows = useMemo<RosterParticipant[]>(() => {
    const rows: RosterParticipant[] = [];
    if (localParticipant) {
      rows.push({
        id: localParticipant.participantId,
        displayName,
        isLocal: true,
        isMuted,
        isScreenSharing,
      });
    }
    for (const p of realRemoteParticipants) {
      const state = remoteParticipantState.get(p.participantId);
      rows.push({
        id: p.participantId,
        displayName: safeDisplayName(state, p.userId),
        isScreenSharing: state?.screenSharing === true,
      });
    }
    return rows;
  }, [localParticipant, displayName, isMuted, isScreenSharing, realRemoteParticipants, remoteParticipantState]);

  // Show roster only when 5+ in call (you + 4 remotes). Below that
  // the grid is self-documenting and the panel just steals canvas.
  const showRoster = rosterRows.length >= 5;

  // Dev panel state — ?debug=1 toggles a bottom-left overlay with the
  // current call's transport details. Cheap to compute; gated at render
  // time so production users never see it.
  const debugEnabled = useMemo(() => isDebugEnabled(), []);
  const channelArn = useMemo(() => decodeArn(stageToken) ?? '', [stageToken]);

  // Live recording-state poll — drives both the dev panel line and the
  // user-facing REC pill. Enabled only while we hold a session (sessionId
  // populated by useVideoCall after /join succeeds). Paused when the
  // overlay is minimized so a 5s poll doesn't run for every long-lived
  // background tab. idToken is pulled from context so HangoutSession
  // doesn't need a new prop for it.
  const { idToken: recordingIdToken } = useIdentityContext();
  const recordingState = useRecordingState({
    sessionId,
    lobbyName,
    idToken: recordingIdToken,
    enabled: !minimized && !!sessionId,
  });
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
    if (realRemoteParticipants.length === 0) {
      setWhepLastOutcome('idle (solo)');
    } else {
      setWhepLastOutcome(`subscribed (${realRemoteParticipants.length} peers)`);
    }
  }, [error, isJoined, realRemoteParticipants.length]);

  // Derive pub/sub phases from the visible signals exposed by useLVSHangout
  // (the underlying useLVSPublisher/useLVSSubscriber phases are not
  // re-exported through the composite hook today).
  const pubPhase = error ? 'error' : isJoined ? 'live' : 'connecting';
  const subPhase = realRemoteParticipants.length > 0 ? 'subscribed' : 'idle';

  // Screen-share pid: prefer the local pid when we're the sharer, else
  // the remote pid that advertised screenSharing=true via the participant-
  // state broadcast.
  const screenSharePid = localScreenSharer
    ? localScreenSharer.participantId
    : (remoteScreenSharerId ?? null);

  // Remote participants summary string — `[Alice (a+v), Bob (a+v+scrn)]`.
  const remoteSummary = useMemo(() => {
    if (realRemoteParticipants.length === 0) return '[]';
    const parts = realRemoteParticipants.map((p) => {
      const state = remoteParticipantState.get(p.participantId);
      const name = safeDisplayName(state, p.userId);
      const flags: string[] = [];
      if (p.hasAudio) flags.push('a');
      if (p.hasVideo) flags.push('v');
      if (state?.screenSharing) flags.push('scrn');
      return `${name} (${flags.join('+') || '—'})`;
    });
    return `[${parts.join(', ')}]`;
  }, [realRemoteParticipants, remoteParticipantState]);

  const handleToggleScreenShare = useCallback(() => {
    if (isScreenSharing) stopScreenShare();
    else void startScreenShare();
  }, [isScreenSharing, startScreenShare, stopScreenShare]);

  // Single source of truth — drives every chrome decision below.
  // Was: error ? 'ended' : !isJoined ? 'connecting' : 'active'
  // The phase machine collapses sessionError + connectionState + isJoined
  // into one enum; the helper maps that to the widget's chrome state.
  const widgetState: CallWidgetState = callWidgetStateForPhase(phase);

  // No outer wrapper — CallWidget receives the same data-* attrs via
  // `dataAttrs` below, and an extra wrapping <div> made `.first()` resolve
  // to a 0×0 layout element that Playwright's `toBeVisible` rejected.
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
            <HangoutLayout
              participants={layoutRemotes}
              localParticipant={layoutLocal}
              mode="auto"
              activeSpeakerId={activeSpeakerId}
              spotlightContent={spotlightContent}
            />
            <CallingStatusPill
              show={isTargeted && realRemoteParticipants.length === 0 && !calleeAccepted}
              label={ringingLabel || 'user'}
            />
            {/* Room mode — empty-room placeholder. Persistent rooms have
                no inherent "calling" state (nobody is being rung), so
                a solo occupant gets a copy-the-invite-link affordance
                instead of staring at their own tile in silence. Built
                on ui-components <EmptyState>+<Button>; positioning
                wrappers use Tailwind only (no inline styles). */}
            {isRoom && isJoined && realRemoteParticipants.length === 0 && (
              <div
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/40 p-6"
                role="status"
                aria-live="polite"
              >
                <div className="pointer-events-auto w-full max-w-md rounded-lg bg-[var(--color-surface,#1e293b)] p-6 shadow-xl">
                  <EmptyState
                    icon={<span aria-hidden="true" className="text-3xl">👋</span>}
                    title="Waiting for others to join"
                    description={
                      <span className="block">
                        Share this link with anyone you want in the room.
                        <span
                          className="mt-3 block truncate rounded border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-white/80"
                          data-testid="hangout-invite-link"
                          title={`${window.location.origin}/?joinRoom=${roomSlug}`}
                        >
                          {`${window.location.origin}/?joinRoom=${roomSlug}`}
                        </span>
                      </span>
                    }
                    action={
                      <Button
                        variant={inviteCopied ? 'secondary' : 'primary'}
                        size="md"
                        fullWidth
                        data-testid="hangout-invite-copy"
                        aria-live="polite"
                        onClick={async () => {
                          const url = `${window.location.origin}/?joinRoom=${roomSlug}`;
                          try {
                            await navigator.clipboard.writeText(url);
                          } catch {
                            // Older Safari / non-secure context — fall back to
                            // a transient textarea + execCommand so the user
                            // still gets a working copy on first click.
                            const ta = document.createElement('textarea');
                            ta.value = url;
                            ta.style.position = 'fixed';
                            ta.style.opacity = '0';
                            document.body.appendChild(ta);
                            ta.select();
                            try { document.execCommand('copy'); } catch { /* noop */ }
                            document.body.removeChild(ta);
                          }
                          setInviteCopied(true);
                          window.setTimeout(() => setInviteCopied(false), 1500);
                        }}
                      >
                        {inviteCopied ? '✓ Copied!' : 'Copy invite link'}
                      </Button>
                    }
                  />
                </div>
              </div>
            )}
            <MuteWhileTalkingToast show={showMuteNag} />
            <ReconnectingBanner show={phase === 'reconnecting'} />
            {/* Terminal failure banner — `connectionState === 'failed'` means
                the publisher retry budget is exhausted. Before this banner,
                a permanently-failed call sat in silence with no affordance:
                ReconnectingBanner unmounts as soon as the state leaves
                'reconnecting', and the user stared at a frozen local tile
                with no way to recover. We render a persistent error Banner
                with Rejoin (tear down dead PCs + restart fresh session via
                outer endCall → auto-effect startCall) and Leave (close
                overlay entirely). No autoclose — user-resolved only.
                See hub#1239. Companion ui-components <CallFailedBanner>
                composite handed off to ui-components for a later adoption
                pass (handoff #431). */}
            {phase === 'failed' && (
              <div
                data-testid="hangout-failed-banner-wrap"
                className="pointer-events-auto absolute left-1/2 top-3 z-30 w-[min(380px,calc(100vw-2rem))] -translate-x-1/2"
              >
                <Banner
                  variant="error"
                  title="Call disconnected"
                  data-testid="hangout-failed-banner"
                >
                  <div>Connection lost. Rejoin to continue, or leave the call.</div>
                  <div className="mt-3 flex gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => onRejoin?.()}
                      data-testid="hangout-failed-rejoin"
                    >
                      Rejoin
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onEnd()}
                      data-testid="hangout-failed-leave"
                    >
                      Leave
                    </Button>
                  </div>
                </Banner>
              </div>
            )}
            {/* REC pill — visible whenever LVS's RecordingManager reports
                an active recording for this channel. Polls platform-api
                every 5s via useRecordingState; future iteration replaces
                the poll with a WS-pushed recording-state envelope routed
                through CallService (LVS plan W2 #17). Top-right corner
                so it doesn't overlap the centered Calling/Reconnecting
                pills. Candidate for upstream extraction to
                @connorhoehn/ui-components/video on the next pill cycle.
                Gated on isJoined (hub#1265): the poll fires the instant
                useVideoCall surfaces sessionId, which can land 5-15s
                before WHIP succeeds. Before the gate, the pill would
                paint "REC" while the user's media had not even
                connected — confusing for the user and arguably
                misleading. As of hub#1262, this gate now reads `phase`
                from useHangoutMachine so the single canonical "live"
                state drives every visible affordance. */}
            {phase === 'live' && recordingState.isRecording && (
              <div
                data-testid="hangout-recording-pill"
                className="pointer-events-none absolute right-2 top-3 z-20 flex items-center gap-1.5 rounded-full bg-red-600/95 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-white shadow-lg"
                role="status"
                aria-live="polite"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden="true" />
                REC
              </div>
            )}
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
                className="absolute bottom-2 left-2 z-20 max-w-[360px] rounded bg-black/70 px-3 py-2 font-mono text-[11px] leading-snug text-emerald-200 shadow-lg pointer-events-none whitespace-pre-wrap break-all"
                role="status"
                aria-label="Hangout debug panel"
              >
                <div>callId: {callId}</div>
                <div>lobby: {lobbyName}</div>
                <div>channelArn: {channelArn || '—'}</div>
                <div>sfuNode: n/a</div>
                <div>pubPhase: {pubPhase} / subPhase: {subPhase}</div>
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
              participants={rosterRows}
              activeSpeakerId={activeSpeakerId}
              className="!w-48"
            />
          )}
        </div>
        </ErrorBoundary>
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
  /** Called when the in-session media setup fails (camera/mic permission
   * denied, WHIP fatal) so the parent can surface a toast. Without this,
   * the call widget vanishes silently when permission is denied. */
  onSessionError?: (message: string) => void;
  /** When true, opens the call in audio-only mode (no camera). ~40-50%
   * faster join (no camera permission/init, smaller SDP). Users can
   * still toggle camera on mid-call via the in-call camera button. */
  audioOnly?: boolean;
  /** True when the user clicked Join on an IncomingCallToast (callee
   *  accepting). Suppresses the joined-→-broadcast-invite effect so
   *  the original caller doesn't get re-rung. */
  isJoiner?: boolean;
  /** Session topology — see HangoutSessionProps.mode for full semantics.
   *   - 'dm'   (default): targeted/broadcast invite-call flow.
   *   - 'room': persistent multi-party room (no invite broadcast, no
   *     lobby-wide `call.ended` on leave, ignore inbound ended-by-lobby). */
  mode?: 'dm' | 'room';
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
  onSessionError,
  audioOnly = false,
  isJoiner = false,
  mode = 'dm',
}: HangoutOverlayProps) {
  const isTargeted = targetUserIds.length > 0;
  const isRoom = mode === 'room';
  const ringingLabel = composeRingingLabel(targetDisplayNames);
  const { idToken, displayName, userId: identityUserId } = useIdentityContext();
  const [minimized, setMinimized] = useState(false);
  // Stable callId per overlay-open session — used to dedup invite broadcasts
  // and correlate accept/decline events.
  const [callId] = useState(() => `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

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

  useEffect(() => {
    if (open && outerPhase === 'idle' && !failedRef.current) {
      void startCall();
    }
  }, [open, outerPhase, startCall]);

  // User clicked Rejoin from the in-session failed-state banner
  // (hub#1239). Tear down the dead PCs via endCall — the auto-effect
  // above re-fires startCall as soon as outerPhase flips to 'idle',
  // mounting a fresh HangoutSession with a new callId. Clear the latch
  // first so a previous transient backend error doesn't suppress the
  // restart.
  const handleRejoin = useCallback(() => {
    console.info('[HangoutOverlay] user requested rejoin — restarting session');
    failedRef.current = false;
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
  const handleEnd = useCallback((opts?: { broadcast?: boolean }) => {
    const shouldBroadcast = opts?.broadcast !== false;
    void endCall();
    if (shouldBroadcast) {
      try {
        if (isRoom) {
          // Room mode: never emit `call.ended` on hang-up. The lobby is
          // long-lived and other participants must not be kicked when
          // one person leaves. Emit a per-user `user-status: left` so
          // peers can prune their roster.
          sendMessage({
            service: 'call',
            action: 'user-status',
            callId,
            callerId: identityUserId,
            lobbyName,
            status: 'left',
          });
        } else {
          sendMessage({
            service: 'call',
            action: 'ended',
            callId,
            callerId: identityUserId,
            lobbyName,
            ...(isTargeted ? { targetUserIds } : {}),
          });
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
      onCalleeDeclined?.(ringingLabel);
      handleEnd();
    });
    return unregister;
  }, [onMessage, isTargeted, ringingLabel, callId, handleEnd, onCalleeDeclined, isRoom]);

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
      // Room mode: persistent rooms have many members; one peer's
      // `call.ended` for the lobby must NOT kick everyone else. Only
      // honor callId-match (which in room mode would only fire if
      // somehow our own callId is echoed — practically a no-op since
      // each tab generates its own callId). The lobbyName-match path
      // is the legacy DM signaling; gate it off for rooms.
      if (isRoom) {
        if (!callIdMatches) return;
      } else if (!callIdMatches && !lobbyMatches) {
        return;
      }
      console.info('[HangoutOverlay] remote ended call — closing overlay');
      // CRITICAL: pass broadcast:false. Re-broadcasting would cause
      // every peer to receive the ended event and fire handleEnd again,
      // which would re-broadcast — infinite ping-pong (1308× per the
      // crash report). The inbound event has already reached all peers.
      handleEnd({ broadcast: false });
    });
    return unregister;
  }, [onMessage, callId, lobbyName, handleEnd, identityUserId, isRoom]);

  if (!open) return null;

  if (callState === 'active' && stageToken && participantId && identityUserId) {
    return (
      <HangoutSession
        audioOnly={audioOnly}
        isJoiner={isJoiner}
        mode={mode}
        stageToken={stageToken}
        participantId={participantId}
        sessionId={sessionId}
        userId={sfuUserId}
        identityUserId={identityUserId}
        displayName={displayName}
        callId={callId}
        lobbyName={lobbyName}
        targetUserIds={targetUserIds}
        targetDisplayNames={targetDisplayNames}
        onEnd={handleEnd}
        onCalleeNoAnswer={onCalleeNoAnswer}
        onSessionError={onSessionError}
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
