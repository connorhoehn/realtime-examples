// frontend/src/providers/HangoutDomainProvider.tsx
//
// Hangout / calls domain provider — extracted from AppLayout (Wave C3).
//
// Owns every call-domain concern that used to live inline in the AppLayout
// orchestration hub:
//   - The global hangout overlay state (which lobby, ring targets, mode).
//   - The `?joinRoom=<slug>` deep-link → participant session resolution.
//   - The gateway WS → realtime-modules rooms subscription adapter.
//   - The persistent hangout-rooms hook (sidebar HangoutRoomsSection data).
//   - W10 in-call user tracking (call.user-status accumulation).
//   - W14 call Service Worker registration + Web Push subscription.
//
// The app shell reads a deliberately thin bridge (useHangoutDomain):
// open/openHangout for the header buttons, callUser/callUsers +
// inCallUserIds for the sidebar, and the rooms-section wiring. The
// overlay surfaces themselves (<HangoutDomainOverlays/>) are mounted by
// the shell inside its root container so DOM placement (and inherited
// typography) is unchanged from the pre-extraction layout.

import { useCallLogReporter } from '../hooks/useCallLogReporter';
import { reportCallEvent } from '../hooks/useCallLog';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { joinRoom as apiJoinRoom, RoomApiError, useHangoutRooms } from '@connorhoehn/realtime-modules/client/hangout-rooms';
import { useHangoutMachine, type HangoutPhase } from '../hooks/useHangoutMachine';
import {
  NO_ACTIVE_SESSION,
  type ActiveSession,
  type ActiveSessionApi,
  type ActiveSessionPhase,
  type VideoDockTarget,
} from '../contexts/activeSession';
import { DocumentCallController } from '../components/doc-editor/call/DocumentCallController';
import { DocumentCallSessionReportContext } from '../components/doc-editor/call/documentCallContext';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useIdentityContext } from '../contexts/IdentityContext';
import { usePresenceContextOptional } from '../contexts/PresenceContext';
import { useToast } from '@connorhoehn/ui-components/shared';
import { useRoomsSubscription, type UseRoomsSubscriptionResult } from '../hooks/useRoomsSubscription';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { HangoutOverlay } from '../components/hangout/HangoutOverlay';
import { CallEndedNotice, type CallEndedNoticeInfo } from '../components/hangout/CallEndedNotice';
import { IncomingCallToast } from '../components/hangout/IncomingCallToast';
import { useCallForwarding, type CallForwarding } from '../hooks/useCallForwarding';
import { sendVoicemail } from '../hooks/useVoicemail';
import { constraintsFor, readDevicePreferences } from '../hooks/useDevicePreferences';
import { VoicemailRecorder } from '@connorhoehn/ui-components/video';
import type { CallRef } from '../components/hangout/HangoutOverlay';
import { ResumeCallController } from '../components/hangout/ResumeCallController';
import { ActiveCallDiscoveryController } from '../components/hangout/ActiveCallDiscoveryController';
import { applyRosterFrame, dropOwnMembership, type CallRoster } from '../components/hangout/callRoster';
import { joinInProgressAction, grantCallGuests } from '../utils/callAdmission';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// Global hangout overlay — independent of any document, floats over the app
// shell. Tracks both whether it's open AND which lobby it's for + (optionally)
// which user it's targeted at:
//   - The header 📞 Hangout button opens it with lobbyName='global-hangout',
//     targetUserId=null → ambient broadcast hangout.
//   - The per-user 📞 button in the sidebar opens it with
//     lobbyName=`dm:${sorted-ids}`, targetUserId=<that user> → 1:1 ring.
//   - The IncomingCallToast Join button opens it with the invite's lobbyName,
//     targetUserId=null (we're the JOINER, not the caller).
interface HangoutState {
  open: boolean;
  lobbyName: string;
  /** Empty = ambient broadcast; 1-elem = 1:1 ring; N-elem = group call. */
  targetUserIds: string[];
  /** Display names paired with targetUserIds — drives "Calling Alice & Bob…"
   * composition. Empty for ambient/broadcast hangouts. */
  targetDisplayNames: string[];
  /** Audio-only on join (no camera). User can flip camera on mid-call. */
  audioOnly: boolean;
  /** True when this session is opening because the user clicked Join
   *  on an IncomingCallToast. Suppresses the broadcast-invite-on-join
   *  effect so the caller doesn't get re-rung. */
  isJoiner: boolean;
  /** 'dm' = direct/broadcast invite path (default for every existing
   *  call site). 'room' = persistent hangout room — opened from the
   *  sidebar HangoutRoomsSection, which mints a participant session
   *  via REST first and then opens the overlay against that lobby. */
  mode: 'dm' | 'room';
  /** Server-issued participant id from apiJoinRoom (room mode only). */
  participantId: string | null;
  /** The room's recording setting when known before the session exists (room mode). */
  recordingEnabled?: boolean;
  /** Joining someone else's call from its invite: that call's id, so this
   *  session speaks for the same call (see HangoutOverlay `joinCallId`). */
  joinCallId?: string;
}

export type OpenHangout = (
  lobbyName?: string,
  targetUserIds?: string[],
  targetDisplayNames?: string[],
  audioOnly?: boolean,
  isJoiner?: boolean,
  mode?: 'dm' | 'room',
  participantId?: string | null,
  recordingEnabled?: boolean,
  joinCallId?: string,
) => void;

export interface HangoutDomainValue {
  /** Whether the global hangout overlay is currently open. */
  hangoutOpen: boolean;
  openHangout: OpenHangout;
  /** W10 — userIds currently in a call (drives sidebar in-call indicators). */
  inCallUserIds: Set<string>;
  /** Same population, but keeping WHICH call each person is on. The
   *  mid-call invite picker needs the lobby to tell "already on THIS
   *  call" (render disabled) from "busy on another one" — the SFU-side
   *  participant ids on the call roster are a different namespace from
   *  the presence/call-routing userIds, so they can't be compared. */
  inCallUserCalls: Map<string, { lobbyName: string; callId: string }>;
  /** Persistent hangout rooms hook result — passed wholesale to the
   * <HangoutRoomsSection> composite as the `rooms` prop. */
  hangoutRooms: ReturnType<typeof useHangoutRooms>;
  /** Per-row live occupancy adapter for <HangoutRoomsSection>. */
  subscribeRoomsIndex: UseRoomsSubscriptionResult['subscribeRoomsIndex'];
  /** Participant id to highlight in the rooms section while in a room call. */
  roomParticipantId: string | undefined;
  /** Sidebar HangoutRoomsSection "Join" handler. */
  joinHangoutRoom: (room: { slug?: string }) => Promise<void>;
  /** Sidebar per-user 📞 handler (1:1 ring or join-in-progress).
   *  `audioOnly` is the toolbar Call picker's Video/Audio choice; it only
   *  applies to a FRESH ring. Joining or knocking into a call already in
   *  progress inherits that call's settings, because they are not ours to
   *  redefine. */
  callUser: (targetUserId: string, targetName: string, audioOnly?: boolean) => void;
  /**
   * Join a call already in progress on `lobbyName` that you are not on — the
   * DM header's "Join the call". Verifies the call is live, then walks in
   * (you are named in the lobby, or it is open), knocks (someone else's
   * private call — someone inside admits you), or, when the in-call marker
   * was stale, runs `ringFresh` (ring the conversation's people). See
   * utils/callAdmission.ts.
   */
  joinCallInProgress: (
    lobbyName: string,
    opts: { ownerId: string; ownerName: string; audioOnly?: boolean; ringFresh: () => void },
  ) => void;
  /** Sidebar multi-select group-call handler. */
  callUsers: (
    targets: Array<{ userId: string; displayName: string }>,
    audioOnly?: boolean,
  ) => void;
  /**
   * Enter a room's hangout by slug.
   *
   * A room call is not a ring: nobody is invited, you join a place. That
   * needs a platform-api round-trip for a participantId, which is why this
   * is a domain function rather than something a page can assemble from
   * openHangout alone.
   */
  joinRoomBySlug: (slug: string) => void;
  /**
   * End the current call, for real.
   *
   * Distinct from closing the overlay, which only hides it and leaves the
   * call running — the LVS channel keeps publishing and the room stays
   * watchable. Until this existed, the only control bound to a real teardown
   * lived inside the call chrome, so someone who started a broadcast from a
   * room's "Go live" button had nowhere to stop it from.
   *
   * Safe to call when there is no session: the overlay ignores the signal.
   */
  endSession: () => void;
  /** "What session am I in, right now?" — see contexts/activeSession.ts.
   *  Pure derivation over the state above; pages read it instead of
   *  keeping their own call booleans. */
  activeSession: ActiveSession;
  /** Surfaces that have offered to host the call video. The widget needs
   *  the elements to portal into and the labels for its "move to…" menu,
   *  so the list is published alongside the id. */
  dockTargets: VideoDockTarget[];
  registerDockTarget: (target: VideoDockTarget) => () => void;
  activeDockId: string | null;
  dockTo: (id: string | null) => void;
  /** The widget's free-drag, as reported by the overlay; docks show their ghosts while true. */
  dockDragging: boolean;
  setDockDragging: (dragging: boolean) => void;
  /** Where this person's calls go (profile `callForwarding`); applied by
   *  the incoming-call toast, edited from the Calls page. */
  callForwarding: CallForwarding;
  setCallForwarding: (next: CallForwarding) => Promise<void>;
}

const HangoutDomainContext = createContext<HangoutDomainValue | null>(null);

export function useHangoutDomain(): HangoutDomainValue {
  const ctx = useContext(HangoutDomainContext);
  if (!ctx) throw new Error('useHangoutDomain must be used within <HangoutDomainProvider>');
  return ctx;
}

/** Non-throwing variant. HangoutOverlay is also mounted outside this
 *  provider (the doc-editor's VideoCallPanel, component tests), where
 *  domain knowledge like "who else is in a call" is a nice-to-have
 *  rather than a mount requirement. */
export function useHangoutDomainOptional(): HangoutDomainValue | null {
  return useContext(HangoutDomainContext);
}

// Session context — the narrow slice pages read. Separate from the bridge
// above because a page that only wants "am I in a call?" must not re-render
// every time the rooms list refetches or someone else's in-call dot flips.
const ActiveSessionContext = createContext<ActiveSessionApi | null>(null);

// Outside the provider a page still renders — the doc editor mounts in
// component tests and in the standalone VideoCallPanel path — and the honest
// answer there is "no session", not a crash. Frozen module constant so the
// no-provider case never churns consumers either.
const NO_ACTIVE_SESSION_API: ActiveSessionApi = {
  session: NO_ACTIVE_SESSION,
  registerDockTarget: () => () => { /* nothing owns the video here */ },
  activeDockId: null,
  dockTo: () => { /* nothing owns the video here */ },
  dockDragging: false,
};

export function useActiveSession(): ActiveSessionApi {
  return useContext(ActiveSessionContext) ?? NO_ACTIVE_SESSION_API;
}

// The hangout machine is the one place the app decides what a call's phase
// is; ActiveSessionPhase is that answer re-spelled for pages. 'reconnecting'
// maps to 'active' for the same reason callWidgetStateForPhase does it:
// media already flowed, the transport is retrying, and a page that offered
// "Call" again would have the user hang up their own live call.
function activeSessionPhaseFor(phase: HangoutPhase): ActiveSessionPhase {
  switch (phase) {
    case 'idle': return 'idle';
    case 'creating': return 'creating';
    case 'joining': return 'joining';
    case 'connecting': return 'connecting';
    case 'live':
    case 'reconnecting': return 'active';
    case 'failed': return 'ended';
  }
}

// Internal context — full state for <HangoutDomainOverlays/>. Kept separate
// so the shell-facing bridge stays minimal.
interface HangoutInternalValue {
  hangout: HangoutState;
  closeHangout: () => void;
  openHangout: OpenHangout;
  /**
   * Bumped when something outside the call chrome asks to END the session.
   * Travels through this internal context for the same reason the phase
   * setter does: the overlay renders in a sibling component.
   */
  endSignal: number;
  /**
   * The overlay reports its own phase here. It renders in a sibling
   * component, so the setter travels through this internal context rather
   * than the public value — no consumer outside the overlay should be able
   * to assert what phase the call is in.
   */
  reportSessionPhase: (phase: HangoutPhase) => void;
}
const HangoutInternalContext = createContext<HangoutInternalValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function HangoutDomainProvider({ children }: { children: ReactNode }) {
  const { onMessage, sendMessage } = useWebSocketContext();
  const { userId, idToken, displayName: myDisplayName } = useIdentityContext();
  // Every call frame this client sees goes to the call log — see the hook for
  // why one listener here is enough and how a MISSED call is derived.
  useCallLogReporter({ onMessage, idToken, userId });
  const { forwarding: callForwarding, setForwarding: setCallForwarding } = useCallForwarding(idToken, userId, myDisplayName);
  const { toast } = useToast();

  const [hangout, setHangout] = useState<HangoutState>({
    open: false,
    lobbyName: 'global-hangout',
    targetUserIds: [],
    targetDisplayNames: [],
    audioOnly: false,
    isJoiner: false,
    mode: 'dm',
    participantId: null,
  });

  const openHangout = useCallback<OpenHangout>((
    lobbyName = 'global-hangout',
    targetUserIds = [],
    targetDisplayNames = [],
    audioOnly = false,
    isJoiner = false,
    mode = 'dm',
    participantId = null,
    recordingEnabled,
    joinCallId,
  ) => setHangout({ open: true, lobbyName, targetUserIds, targetDisplayNames, audioOnly, isJoiner, mode, participantId, recordingEnabled, joinCallId }), []);

  // Stable so HangoutOverlay's error/auto-close useEffect doesn't re-fire
  // on every parent re-render (B2 — hub#968).
  const closeHangout = useCallback(
    () => setHangout(prev => ({ ...prev, open: false })),
    [],
  );

  // A monotonic request counter, not a state flag: the parent is asking for an
  // action, and the same request can legitimately be made twice. The overlay
  // watches it and runs its own endCall(), which is the only thing that
  // actually releases the LVS channel — closeHangout above does not.
  const [endSignal, setEndSignal] = useState(0);
  const endSession = useCallback(() => setEndSignal((n) => n + 1), []);

  // /rooms → "Join" deep-link: when the URL carries `?joinRoom=<slug>`,
  // resolve a participant session and open the hangout overlay. The
  // RoomsPage navigates here via `/?joinRoom=<slug>` so the user lands
  // back in the main app shell. joinedSlugRef guards against re-entry
  // on re-renders / token refreshes.
  /**
   * Join a room by slug and open its hangout.
   *
   * Extracted from the `?joinRoom=` deep-link effect so it is reachable from
   * anywhere a room can be entered — the deep link, and the conversation
   * surface for a `room:` conversation, which could previously SEE a room's
   * past calls and had no way to start another.
   *
   * The platform-api round-trip is the part that cannot be skipped: a room
   * call needs a participantId, which is what distinguishes joining a room
   * from ringing a person.
   */
  const joinRoomBySlug = useCallback(
    (slug: string, source: 'deep-link' | 'conversation' = 'conversation') => {
      if (!idToken || !slug) return;
      void apiJoinRoom(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken },
        slug,
      )
        .then((result) => {
          // NOTE: result.token + result.sessionId are intentionally dropped.
          // HangoutOverlay re-mints via useVideoCall.startCall against the
          // same lobby — LVS keys by lobbyName so we converge on the same
          // channel. Threading the token through would skip a round-trip
          // but requires extending useVideoCall to accept pre-minted
          // creds — separate follow-up.
          openHangout(
            `room:${slug}`,
            [],
            [],
            result.room.settings.audioOnly,
            true /* isJoiner — no invite ring for room joins */,
            'room',
            result.participantId,
            // The room's own decision, known before the session exists, so
            // the REC chip can show "armed" from the first frame.
            result.room.settings.recordingEnabled === true,
          );
        })
        .catch((err) => {
          // Surface the failure. Prior to 2026-06-05 this was a silent
          // console.warn, which left users on a share URL pasted to a
          // never-created room with no feedback at all — the hangout
          // overlay just never opened. The 404 / 410 cases are by far
          // the most common (room slug doesn't exist, room archived),
          // so we split them out with actionable copy.
          if (err instanceof RoomApiError) {
            if (err.status === 404) {
              toast(
                `That room link isn't valid anymore — the host may not have created it yet, or the room has been deleted.`,
                { type: 'error', durationMs: 8000 },
              );
            } else if (err.status === 410) {
              toast(`That room has been archived — ask the host to create a new one.`, {
                type: 'error',
                durationMs: 8000,
              });
            } else if (err.status === 401 || err.status === 403) {
              toast(`You don't have access to that room.`, { type: 'error', durationMs: 6000 });
            } else {
              toast(`Couldn't join the room (HTTP ${err.status}). Try again in a moment.`, {
                type: 'error',
                durationMs: 6000,
              });
            }
          } else {
            toast(`Couldn't reach the room service. Check your network and try again.`, {
              type: 'error',
              durationMs: 6000,
            });
          }
          console.warn(`[hangout-rooms] joinRoom (${source}) failed`, err);
        });
    },
    [idToken, openHangout, toast],
  );

  const joinedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    if (!idToken) return;
    const params = new URLSearchParams(window.location.search);
    const slug = params.get('joinRoom');
    if (!slug || joinedSlugRef.current === slug) return;
    joinedSlugRef.current = slug;
    // Clear the param so a refresh doesn't re-trigger the join.
    history.replaceState(null, '', '/');
    joinRoomBySlug(slug, 'deep-link');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idToken]);

  // Gateway WS → realtime-modules adapter. One subscribe-index on mount;
  // returned callbacks drive useHangoutRooms (room.created/updated/
  // archived) and useRoomOccupancy (per-row live counts) without
  // adding new context layers.
  const roomsSubscription = useRoomsSubscription();

  // Persistent hangout rooms (sidebar-driven, distinct from chat-room
  // `useRooms`). Hook returns { rooms, isLoading, error, refetch,
  // createRoom, archiveRoom, joinRoom } — passed wholesale to the
  // <HangoutRoomsSection> composite as the `rooms` prop. `ws` wires
  // gateway-pushed lifecycle events into the local list.
  const hangoutRoomsRaw = useHangoutRooms({
    baseUrl: PLATFORM_API_URL,
    getAuthToken: () => idToken ?? '',
    ws: roomsSubscription.subscribeRoomEvents,
  });

  // UX audit 2026-08-24 (finding 4) — a newly-created room was invisible
  // to every OTHER user's sidebar until reload: platform-api's REST
  // create has no push channel to the gateway. Close the loop from the
  // creating client: after the REST mutation succeeds, relay the
  // lifecycle event over WS (`room.announce`) so the gateway fans a
  // `room.created`/`room.archived` frame to all rooms:index subscribers
  // (useHangoutRooms merges it into their lists live). Announcement
  // only — REST stays the source of truth.
  const hangoutRooms = useMemo<typeof hangoutRoomsRaw>(() => ({
    ...hangoutRoomsRaw,
    createRoom: async (input) => {
      const room = await hangoutRoomsRaw.createRoom(input);
      try {
        sendMessage({ service: 'room', action: 'announce', event: 'created', slug: room.slug, room });
      } catch { /* best-effort relay */ }
      return room;
    },
    archiveRoom: async (slug: string) => {
      await hangoutRoomsRaw.archiveRoom(slug);
      try {
        sendMessage({ service: 'room', action: 'announce', event: 'archived', slug });
      } catch { /* best-effort relay */ }
    },
  }), [hangoutRoomsRaw, sendMessage]);

  // W10 — track which userIds are currently in a call. HangoutSession
  // broadcasts call.user-status when joining/leaving; we accumulate
  // here and pass down to the sidebar as a Set so user rows can show
  // an in-call indicator + click-to-join the existing lobby.
  const [inCallUserIds, setInCallUserIds] = useState<CallRoster>(new Map());
  // W10 — stable Set memo for the sidebar's has() lookups.
  const inCallUserIdSet = useMemo(() => new Set(inCallUserIds.keys()), [inCallUserIds]);

  // W14 — register the call Service Worker on mount + subscribe to
  // Web Push when an idToken is available. No-op when SW isn't
  // supported (older Safari) or VITE_WEB_PUSH_VAPID_PUBLIC_KEY is
  // unset. The SW handles two paths: push notification for incoming
  // calls (shows native banner even when tab is inactive) and
  // tab-close end-session keepalive.
  useEffect(() => {
    if (!idToken) return;
    let cancelled = false;
    void import('../lib/call-sw').then(({ initCallSw }) => initCallSw())
      .then((handle) => {
        if (cancelled || !handle.active) return;
        // Listen for SW message → user clicked "Join" on a push
        // notification. Open the hangout against the embedded callId.
        const onSwMessage = (ev: MessageEvent) => {
          if (ev.data?.type === 'call-join' && ev.data.callId) {
            // Re-use existing openHangout (broadcast lobby — receiver
            // will join via callId match in the IncomingCallToast path).
            // For now this is a soft routing — open the global hangout.
            // A future iteration could include lobbyName in the push
            // payload and call openHangout(lobbyName, ...) directly.
            openHangout();
          }
        };
        if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
          navigator.serviceWorker.addEventListener('message', onSwMessage);
        }
        void handle.subscribePush(idToken);
      })
      .catch((e) => console.warn('[call-sw] init failed', e));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idToken]);

  useEffect(() => {
    if (!onMessage) return;
    // `user-status` + the `active-call` seed (a tab that opened after a call
    // started heard no user-status). See callRoster.ts.
    const unregister = onMessage((msg) => {
      setInCallUserIds((prev) => applyRosterFrame(prev, msg as unknown as Parameters<typeof applyRosterFrame>[1]));
    });
    return unregister;
  }, [onMessage]);

  // Sidebar HangoutRoomsSection "Join" handler.
  const joinHangoutRoom = useCallback(async (room: { slug?: string }) => {
    // Defensive: the realtime-modules hook has emitted
    // malformed rooms in the wild (slug undefined → 404 at
    // /api/rooms/undefined/join). Refuse early with a toast
    // rather than firing a doomed request.
    if (!room?.slug) {
      toast('Cannot join room: missing slug', { type: 'error' });
      return;
    }
    try {
      const result = await apiJoinRoom(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => idToken ?? '' },
        room.slug,
      );
      openHangout(
        `room:${room.slug}`,
        [],
        [],
        result.room.settings.audioOnly,
        true /* isJoiner — no invite ring for room joins */,
        'room',
        result.participantId,
      );
    } catch (err) {
      console.warn('[hangout-rooms] joinRoom failed', err);
      toast(
        err instanceof Error ? err.message : 'Failed to join room',
        { type: 'error' },
      );
    }
  }, [idToken, openHangout, toast]);

  // UX audit 2026-08-24 (finding 3 root cause) — verify a lobby really
  // has a live call before treating "target is in a call" as truth.
  // The inCallUserIds map accumulates from `user-status` frames whose
  // `inCall:false` counterpart is LOST when the peer crashes, and from
  // `active-call` seeding that can carry ghost calls. A stale entry
  // silently hijacked presence-list calls into the join-in-progress
  // path (targetUserIds=[] → no CallingStatusPill, no ring, no decline
  // possible — the caller sat in an empty lobby with zero feedback).
  // One `status` round-trip settles it; timeout counts as NOT live so
  // the fallback is always the visible targeted-ring path.
  const verifyLobbyActive = useCallback((lobbyName: string): Promise<boolean> => {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (v: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { unregister(); } catch { /* */ }
        resolve(v);
      };
      const unregister = onMessage((msg) => {
        const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
        if (m.type !== 'call' || m.action !== 'active-call') return;
        if (m.data?.lobbyName !== lobbyName) return;
        finish(m.data?.active === true);
      });
      const timer = setTimeout(() => finish(false), 1500);
      try {
        sendMessage({ service: 'call', action: 'status', lobbyName });
      } catch {
        finish(false);
      }
    });
  }, [onMessage, sendMessage]);

  // ── Knock-to-join (2026-08-25 consent model) ───────────────────────
  //
  // The UX audit: clicking 📞 on someone already in a call dropped you
  // straight into their private `dm:` conversation in ~2s — no ring, no
  // knock, no consent, and nobody in the call was told. That is the one
  // behaviour no mainstream product allows, so the shape here follows
  // the conventional one:
  //
  //   • `room:` and the shared `global-hangout` lobby are OPEN. They are
  //     advertised, anyone may walk in, and everyone inside gets a
  //     "<name> joined the call" receipt. No knock — a knock on an open
  //     door is friction for its own sake.
  //   • a `dm:` lobby is PRIVATE. If you are not one of its named
  //     parties you must ASK, and somebody inside must let you in
  //     (Meet/Teams "ask to join" — deliberately not Zoom's waiting room
  //     with a host role, which we have no concept of).
  //   • a `dm:` lobby you ARE a party to is yours; walk back in.
  //
  // A knock rides the existing `invite` verb with `knock: true` (the
  // gateway's action vocabulary is closed and lives in a published
  // library — adding a verb would be a two-repo release for no
  // behavioural gain). Admission is an `invite` with `admit: true`.
  const knockRef = useRef<{ callId: string; lobbyName: string; name: string } | null>(null);

  const knock = useCallback((lobbyName: string, fallbackTargetId: string, ownerName: string) => {
    const me = userId;
    if (!me) return;
    const callId = `knock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // Ask everyone we know to be in that lobby, not just the person
    // whose row was clicked — any participant can let you in, and the
    // clicked user may be the one who is away from their keyboard.
    const occupants: string[] = [];
    for (const [uid, call] of inCallUserIds) {
      if (call.lobbyName === lobbyName && uid !== me) occupants.push(uid);
    }
    knockRef.current = { callId, lobbyName, name: ownerName };
    try {
      sendMessage({
        service: 'call',
        action: 'invite',
        callId,
        callerId: me,
        callerName: myDisplayName || 'Someone',
        lobbyName,
        targetUserIds: occupants.length > 0 ? occupants : [fallbackTargetId],
        knock: true,
      });
    } catch { /* fire-and-forget */ }
    toast(`Asked to join ${ownerName}'s call — waiting to be let in`, {
      type: 'info',
      durationMs: 6000,
    });
  }, [userId, inCallUserIds, sendMessage, toast, myDisplayName]);

  // Join someone else's call in progress — the ONE path every "Join" on a
  // call you are not yet on takes (the DM header, the sidebar 📞, the Call
  // picker). utils/callAdmission.ts has the rule: verify the marker with a
  // `status` round-trip; stale → heal it and ring (`ringFresh`); live and you
  // are named in the lobby (or it is open) → walk in; live and private to
  // others → knock. We are the JOINER when walking in (isJoiner=true), so
  // the broadcast-invite-on-join effect stays off — without it every tab of
  // the people already in the call would ring for a call they are on.
  const joinCallInProgress = useCallback((
    lobbyName: string,
    opts: { ownerId: string; ownerName: string; audioOnly?: boolean; ringFresh: () => void },
  ) => {
    const me = userId;
    if (!me) return;
    void verifyLobbyActive(lobbyName).then((live) => {
      const action = joinInProgressAction(lobbyName, me, live);
      if (action === 'knock') {
        knock(lobbyName, opts.ownerId, opts.ownerName);
        return;
      }
      if (action === 'walk-in') {
        openHangout(lobbyName, [], [], opts.audioOnly ?? false, true /* isJoiner */);
        return;
      }
      console.info('[HangoutDomain] stale in-call entry for', lobbyName, '— ringing instead');
      // Heal the map so the header and the sidebar dot stop lying too.
      setInCallUserIds((prev) => {
        const next = new Map(prev);
        for (const [uid, call] of prev) {
          if (call.lobbyName === lobbyName) next.delete(uid);
        }
        return next;
      });
      opts.ringFresh();
    });
  }, [userId, verifyLobbyActive, knock, openHangout]);

  const callUser = useCallback((targetUserId: string, targetName: string, audioOnly = false) => {
    // Both ends compute the same deterministic lobby name so
    // findOrCreate puts them in the same SFU channel.
    const me = userId;
    if (!me) return;
    const ringFresh = () => {
      const lobbyName = `dm:${[me, targetUserId].sort().join(':')}`;
      openHangout(lobbyName, [targetUserId], [targetName], audioOnly);
    };
    // W10 — the target is already in a call: join THEIR lobby (or knock,
    // or ring when the marker is stale) instead of computing a fresh dm:.
    // Joining inherits that call's settings, so audioOnly stays off.
    const inCall = inCallUserIds.get(targetUserId);
    if (inCall && inCall.lobbyName) {
      joinCallInProgress(inCall.lobbyName, { ownerId: targetUserId, ownerName: targetName, ringFresh });
      return;
    }
    ringFresh();
  }, [userId, inCallUserIds, openHangout, joinCallInProgress]);

  // A knock we sent was refused. Without this the requester waits
  // forever on a "waiting to be let in" toast that never resolves.
  useEffect(() => {
    const unregister = onMessage((msg) => {
      const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
      if (m.type !== 'call' || m.action !== 'declined') return;
      const pending = knockRef.current;
      if (!pending || m.data?.callId !== pending.callId) return;
      knockRef.current = null;
      toast(`${pending.name} declined your request to join`, { type: 'info' });
    });
    return unregister;
  }, [onMessage, toast]);

  const callUsers = useCallback((
    targets: Array<{ userId: string; displayName: string }>,
    audioOnly = false,
  ) => {
    // Group call from the multi-select pill. Deterministic lobby
    // name so every callee's findOrCreate hits the same channel.
    const me = userId;
    if (!me || targets.length === 0) return;
    const ids = targets.map(t => t.userId);
    const lobbyName = `dm:${[me, ...ids].sort().join(':')}`;
    openHangout(lobbyName, ids, targets.map(t => t.displayName), audioOnly);
  }, [userId, openHangout]);

  const roomParticipantId =
    hangout.open && hangout.mode === 'room' ? hangout.participantId ?? undefined : undefined;

  // ── Active session (selector) ──────────────────────────────────────
  //
  // Everything below reads the state this provider already owns. Nothing
  // here is stored, because a stored copy of "am I in a call" is a second
  // answer to a question that already has one, and the stale copy is the
  // one the user sees.
  //
  // Two facts feed it:
  //   • `hangout.open` — a session is in flight in this tab.
  //   • the roster in `inCallUserIds` — the gateway's account of who is on
  //     which lobby.
  //
  // Note the gateway fans `user-status` out with the SENDER EXCLUDED, so
  // our own id reaches the roster only via `active-call` seeding. That
  // makes the roster a conservative witness for our own join: it can lag
  // behind 'live', never lead it. We take that trade deliberately —
  // under-claiming shows a Call control as "connecting" for a beat, while
  // over-claiming invites the click that drops a call mid-negotiation.

  const sessionLobby = hangout.open ? hangout.lobbyName : null;

  // Our own entry on the roster (an `active-call` answered while we were on
  // the call lists us) is never removed by the gateway: our `user-status`
  // leave is not echoed back to us. So our session leaving a lobby removes
  // it here — otherwise a hung-up call stays LIVE in the rail and the header
  // chip for good (A15).
  const prevSessionLobbyRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevSessionLobbyRef.current;
    prevSessionLobbyRef.current = sessionLobby;
    if (!prev || prev === sessionLobby) return;
    setInCallUserIds((roster) => dropOwnMembership(roster, userId, prev));
  }, [sessionLobby, userId]);

  // One pass over the roster: who else is here, which call this is, and
  // whether the gateway has confirmed US on it.
  const { peerCount, rosterCallId, selfOnRoster } = useMemo(() => {
    let peers = 0;
    let callId: string | null = null;
    let self = false;
    if (sessionLobby) {
      for (const [uid, call] of inCallUserIds) {
        if (call.lobbyName !== sessionLobby) continue;
        if (!callId && call.callId) callId = call.callId;
        if (uid === userId) self = true;
        else peers += 1;
      }
    }
    return { peerCount: peers, rosterCallId: callId, selfOnRoster: self };
  }, [sessionLobby, inCallUserIds, userId]);

  // Reuse the machine rather than re-deriving a phase: it is the single
  // place that decides what a call's phase is, and a second derivation
  // would drift from it. This provider sees the REST lifecycle only as
  // "open / not open" and the media lifecycle only through the roster —
  // so the phases it can honestly produce are idle, connecting and live.
  const derivedPhase = useHangoutMachine({
    callState: hangout.open ? 'active' : 'idle',
    isJoined: selfOnRoster,
  });

  // The overlay relays its own phase, and that one WINS.
  //
  // The roster-derived phase above under-reports for `room:` / `dm:` lobbies:
  // `selfOnRoster` only becomes true via active-call seeding aimed at the
  // global hangout, so a live room call can sit at `connecting` forever. A
  // page reading that renders an INACTIVE call button during a live call —
  // the exact complaint this work started from. The overlay sees
  // connectionState and isJoined directly, so it is authoritative whenever it
  // has spoken.
  //
  // Cleared when the overlay closes so a stale `active` cannot outlive the
  // call and leave every page claiming a session that ended.
  const [relayedPhase, setRelayedPhase] = useState<HangoutPhase | null>(null);
  useEffect(() => {
    if (!hangout.open) setRelayedPhase(null);
  }, [hangout.open]);
  const hangoutPhase = hangout.open ? (relayedPhase ?? derivedPhase) : derivedPhase;

  // Room membership is minted by the server (`participantId` from
  // apiJoinRoom) and deliberately OUTLIVES the widget: closing the call
  // window does not resign you from the room, and "in the room, not on
  // the call" is precisely the state a page should render as "Join".
  const roomSlug =
    hangout.mode === 'room' && hangout.participantId && hangout.lobbyName.startsWith('room:')
      ? hangout.lobbyName.slice('room:'.length)
      : null;
  const roomName = useMemo(
    () => (roomSlug ? hangoutRooms.rooms.find((r) => r.slug === roomSlug)?.name ?? null : null),
    [roomSlug, hangoutRooms.rooms],
  );

  // A document call (DocumentCallController) runs without the overlay: its
  // media sits in the document's dock. It reports itself here so every
  // `useActiveSession()` reader sees it, and the overlay's own session wins
  // whenever one is in flight — one call per browser.
  const [documentCallSession, setDocumentCallSession] = useState<ActiveSession | null>(null);
  // The lobby of the document call this browser reads (joined, ringing, or
  // just discovered). The header's call chip is about overlay calls; a
  // document call has its own head action (`Call · N` / `Join · N`) and dock,
  // so its roster is kept out of `inCallUserCalls` (the chip's source).
  // `inCallUserIds` — the sidebar's in-call dots — still counts them.
  const [documentCallLobby, setDocumentCallLobby] = useState<string | null>(null);
  const chipCalls = useMemo(() => {
    if (!documentCallLobby) return inCallUserIds;
    const next = new Map(inCallUserIds);
    for (const [uid, call] of inCallUserIds) if (call.lobbyName === documentCallLobby) next.delete(uid);
    return next;
  }, [inCallUserIds, documentCallLobby]);
  const reportDocumentCall = useMemo(() => ({ session: setDocumentCallSession, lobby: setDocumentCallLobby }), []);

  const activeSession = useMemo<ActiveSession>(() => {
    const phase = activeSessionPhaseFor(hangoutPhase);
    if (phase === 'idle' && documentCallSession) return documentCallSession;
    const inCall = phase === 'active';
    return {
      inCall,
      phase,
      lobbyName: sessionLobby,
      roomSlug,
      roomName,
      callId: sessionLobby ? rosterCallId : null,
      // The roster never contains us (sender-excluded fan-out), so add
      // ourselves whenever a session is in flight — otherwise a 1:1 call
      // reads as "1 in call" to the only two people in it.
      participantCount: sessionLobby ? peerCount + 1 : 0,
      inRoomNotOnCall: roomSlug !== null && !inCall,
      dropped: hangout.open && hangoutPhase === 'failed',
    };
  }, [hangoutPhase, hangout.open, sessionLobby, roomSlug, roomName, rosterCallId, peerCount, documentCallSession]);

  // ── Video dock registry ────────────────────────────────────────────
  //
  // A page OFFERS a surface; it does not take the video. Keyed by id so a
  // remount (StrictMode, a route that re-renders its gutter) replaces the
  // stale element instead of leaving a detached node in the list.
  const [dockTargets, setDockTargets] = useState<Map<string, VideoDockTarget>>(() => new Map());
  const [activeDockId, setActiveDockId] = useState<string | null>(null);

  const registerDockTarget = useCallback((target: VideoDockTarget) => {
    setDockTargets((prev) => {
      const next = new Map(prev);
      next.set(target.id, target);
      return next;
    });
    return () => {
      setDockTargets((prev) => {
        // Only the registration this cleanup belongs to: a page that
        // re-registers the same id with new fields (the shelf's side-panel
        // tab) has already replaced it, and must not lose it here.
        if (prev.get(target.id) !== target) return prev;
        const next = new Map(prev);
        next.delete(target.id);
        return next;
      });
    };
  }, []);
  // The page that was hosting the video is gone. Falling back to floating is
  // the only safe answer — keeping the id would portal the widget into a node
  // that is no longer in the document. Checked after the registry settles,
  // not in the unregister itself: a re-registration (same id, new fields)
  // runs its cleanup and its setup in one commit, and undocking in between
  // would swap the chrome out and back — remounting every <video> in it.
  // Only a target that WAS registered and is now gone undocks — a dockTo()
  // that lands a commit before its target registers keeps waiting, as before.
  const prevDockTargetsRef = useRef(dockTargets);
  useEffect(() => {
    const prev = prevDockTargetsRef.current;
    prevDockTargetsRef.current = dockTargets;
    if (activeDockId !== null && prev.has(activeDockId) && !dockTargets.has(activeDockId)) setActiveDockId(null);
  }, [activeDockId, dockTargets]);

  // DEV-only read-out of the registry for e2e audits (C5: no dock-target leak
  // across conversation switches). Production bundles never carry it.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __hangoutDockDebug?: unknown }).__hangoutDockDebug = {
      dockTargets: Array.from(dockTargets.values()).map((t) => ({ id: t.id, layout: t.layout ?? 'panel', title: t.title ?? null })),
      activeDockId,
    };
  }, [dockTargets, activeDockId]);

  const dockTo = useCallback((id: string | null) => setActiveDockId(id), []);
  // The widget reports its free-drag; docks read it to show their ghosts.
  const [dockDragging, setDockDragging] = useState(false);

  const dockTargetList = useMemo(() => Array.from(dockTargets.values()), [dockTargets]);

  const sessionApi = useMemo<ActiveSessionApi>(
    () => ({ session: activeSession, registerDockTarget, activeDockId, dockTo, dockDragging }),
    [activeSession, registerDockTarget, activeDockId, dockTo, dockDragging],
  );

  const bridge = useMemo<HangoutDomainValue>(() => ({
    hangoutOpen: hangout.open,
    openHangout,
    inCallUserIds: inCallUserIdSet,
    inCallUserCalls: chipCalls,
    hangoutRooms,
    subscribeRoomsIndex: roomsSubscription.subscribeRoomsIndex,
    roomParticipantId,
    joinHangoutRoom,
    callUser,
    callUsers,
    joinCallInProgress,
    joinRoomBySlug,
    endSession,
    activeSession,
    dockTargets: dockTargetList,
    registerDockTarget,
    activeDockId,
    dockTo,
    dockDragging,
    setDockDragging,
    callForwarding,
    setCallForwarding,
  }), [
    hangout.open,
    openHangout,
    inCallUserIdSet,
    inCallUserIds,
    chipCalls,
    hangoutRooms,
    roomsSubscription.subscribeRoomsIndex,
    roomParticipantId,
    joinHangoutRoom,
    callUser,
    callUsers,
    joinCallInProgress,
    joinRoomBySlug,
    endSession,
    activeSession,
    dockTargetList,
    registerDockTarget,
    activeDockId,
    dockTo,
    dockDragging,
    callForwarding,
    setCallForwarding,
  ]);

  const internal = useMemo<HangoutInternalValue>(
    () => ({ hangout, closeHangout, openHangout, endSignal, reportSessionPhase: setRelayedPhase }),
    [hangout, closeHangout, openHangout, endSignal],
  );

  return (
    <HangoutDomainContext.Provider value={bridge}>
      <ActiveSessionContext.Provider value={sessionApi}>
        <HangoutInternalContext.Provider value={internal}>
          <DocumentCallSessionReportContext.Provider value={reportDocumentCall}>
            <DocumentCallController inOtherCall={hangout.open}>
              {children}
            </DocumentCallController>
          </DocumentCallSessionReportContext.Provider>
        </HangoutInternalContext.Provider>
      </ActiveSessionContext.Provider>
    </HangoutDomainContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Overlay surfaces — mounted by the shell inside its root container
// ---------------------------------------------------------------------------

/**
 * The hangout overlay + incoming-call toast + resume-call dialog. Mounted
 * by AppLayout inside its root container (same DOM placement as before the
 * Wave C3 extraction) — all three are fixed-position surfaces that float
 * over the app shell and survive route changes.
 */
export function HangoutDomainOverlays() {
  const internal = useContext(HangoutInternalContext);
  if (!internal) throw new Error('HangoutDomainOverlays must be used within <HangoutDomainProvider>');
  const { hangout, closeHangout, openHangout, endSignal, reportSessionPhase } = internal;
  // The dock registry lives on the public bridge (pages register into it);
  // the overlay is its only consumer, since it owns the widget.
  const { dockTargets, activeDockId, dockTo, setDockDragging, callForwarding, callUser } = useHangoutDomain();
  // Who a voicemail is for, once a 1:1 ring went unanswered. Group rings get
  // no offer — a message to three people is a chat post, not a voicemail.
  const [voicemailFor, setVoicemailFor] = useState<{ toUserId: string; name: string; call: CallRef } | null>(null);
  const offerVoicemail = (label: string, call: CallRef | undefined) =>
    call && call.targetUserIds.length === 1
      ? { actionLabel: 'Leave voicemail', onAction: () => setVoicemailFor({ toUserId: call.targetUserIds[0]!, name: label, call }) }
      : {};
  const activeDock = dockTargets.find((t) => t.id === activeDockId);
  const dockElement = activeDock?.element ?? null;
  const dockLayout = activeDock?.layout ?? 'panel';
  const dockTitle = activeDock?.title;
  const dockSidePanel = activeDock?.sidePanel;
  const { sendMessage, onMessage, connectionState } = useWebSocketContext();
  const { userId, idToken, displayName: myDisplayName } = useIdentityContext();
  const { toast } = useToast();
  // UX audit 2026-08-24 (finding 2) — presence metadata is the app's
  // displayName source of truth. Both the resume dialog and the
  // discovery banner receive this resolver so raw ids (`dev-carol`,
  // UUIDs) never render as chips or face-pile initials.
  const presenceCtx = usePresenceContextOptional();
  const presenceUsers = presenceCtx?.presenceUsers;
  const resolveDisplayName = useMemo(() => {
    const byUserId = new Map<string, string>();
    for (const u of presenceUsers ?? []) {
      const uid = u.metadata?.userId as string | undefined;
      const name = u.metadata?.displayName as string | undefined;
      if (uid && name) byUserId.set(uid, name);
    }
    return (uid: string): string | null => byUserId.get(uid) ?? null;
  }, [presenceUsers]);

  // ── Media intent of a ring we RECEIVED ────────────────────────────
  //
  // The Video/Audio choice in the call picker used to be a purely LOCAL
  // decision: it muted the CALLER's own camera and never reached the wire,
  // so the callee was rung with no idea what they had been invited to,
  // answered with their camera publishing, and both docks read "Video
  // Call". The choice now travels as `audioOnly` on the `call.invite`
  // payload. Nothing server-side changes: CallInvite is a free-form
  // pass-through (`[k: string]: unknown`) and CallService relays the
  // invite payload verbatim as `data: payload` — the same seam `knock`
  // and `admit` already ride.
  //
  // Remembered per LOBBY, not per callId, because lobbyName is the only
  // key the join path has (IncomingCallToast hands one back when the user
  // clicks Join). The most recent ring for a lobby wins, which is also the
  // correct rule — ring Bob on audio, ring him again on video, and the
  // second invite defines the second call. That is why there is nothing to
  // expire here: any entry a join could read was just overwritten by the
  // ring that produced that join.
  const inviteAudioOnlyByLobby = useRef<Map<string, boolean>>(new Map());
  const audioOnlyForLobby = useCallback(
    (lobbyName: string) => inviteAudioOnlyByLobby.current.get(lobbyName) === true,
    [],
  );
  useEffect(() => {
    if (!onMessage) return;
    return onMessage((msg) => {
      const m = msg as unknown as { type?: string; action?: string; data?: Record<string, unknown> };
      if (m.type !== 'call' || m.action !== 'invite') return;
      const lobbyName = typeof m.data?.lobbyName === 'string' ? m.data.lobbyName : '';
      // An invite with no `audioOnly` field — an older client, a knock, a
      // room walk-in — records `false`, i.e. the historical behaviour.
      if (lobbyName) inviteAudioOnlyByLobby.current.set(lobbyName, m.data?.audioOnly === true);
    });
  }, [onMessage]);

  // ── Call lifecycle feedback (2026-08-25) ───────────────────────────
  // A call now ends visibly. `endedNotice` outlives the overlay (which
  // has unmounted by then), and departures/arrivals get a toast so a
  // tile appearing or vanishing is never the only signal.
  const [endedNotice, setEndedNotice] = useState<CallEndedNoticeInfo | null>(null);
  const dismissEndedNotice = useCallback(() => setEndedNotice(null), []);

  // "Leave the call I'm in, properly" — bumped by the busy toast's
  // Switch. See HangoutOverlayProps.leaveSignal.
  const [leaveSignal, setLeaveSignal] = useState(0);
  const switchToCall = useCallback((lobbyName: string) => {
    setLeaveSignal((n) => n + 1);
    // Let the leave frames flush and the LVS session release before the
    // next one starts negotiating; two live sessions in one tab fight
    // over the camera.
    setTimeout(() => openHangout(lobbyName, [], [], false, true /* isJoiner */), 600);
  }, [openHangout]);

  return (
    <>
      <CallEndedNotice notice={endedNotice} onDismiss={dismissEndedNotice} />

      {/* Free-floating hangout widget — survives route changes because it's
          mounted at the AppLayout level. lobbyName + targetUserId vary per
          trigger: header button = global broadcast; sidebar 📞 = direct DM;
          banner Join = whichever lobby the inviter is in. */}
      {/* `mode` is threaded through to switch DM ringing semantics off for
          persistent room sessions — the other agent owns the HangoutOverlay
          changes. We forward it via an extra-props spread so the consumer
          contract is in place even if the outer HangoutOverlayProps hasn't
          yet been extended (the inner HangoutSession already accepts it). */}
      <HangoutOverlay
        open={hangout.open}
        onClose={closeHangout}
        endSignal={endSignal}
        onPhaseChange={reportSessionPhase}
        dockTargets={dockTargets.map((t) => ({ id: t.id, label: t.label }))}
        activeDockId={activeDockId}
        onDockTo={dockTo}
        dockElement={dockElement}
        dockLayout={dockLayout}
        dockTitle={dockTitle}
        dockSidePanel={dockSidePanel}
        onDockDragStateChange={setDockDragging}
        sendMessage={sendMessage}
        onMessage={onMessage}
        lobbyName={hangout.lobbyName}
        targetUserIds={hangout.targetUserIds}
        targetDisplayNames={hangout.targetDisplayNames}
        audioOnly={hangout.audioOnly}
        isJoiner={hangout.isJoiner}
        joinCallId={hangout.joinCallId}
        onCalleeNoAnswer={(label, call) => {
          // A targeted invite is routed to its targets, so the caller's own
          // tab never sees the frame its call-log clock would key off — this
          // is the caller's only witness that the ring produced no call.
          // Without the report the row stays `ringing` for good.
          if (call && idToken && userId) {
            void reportCallEvent(idToken, {
              callId: call.callId,
              action: 'missed',
              callerId: userId,
              targetUserIds: call.targetUserIds,
              lobbyName: call.lobbyName,
              at: new Date().toISOString(),
            });
          }
          toast(`${label || 'They'} didn't answer`, { type: 'info', durationMs: 10000, ...offerVoicemail(label || 'them', call) });
        }}
        onCalleeDeclined={(label, detail) => {
          const who = label || 'They';
          if (detail?.reason === 'dnd') {
            toast(`${who} is not taking calls right now (do not disturb)`, { type: 'info', durationMs: 10000, ...offerVoicemail(who, detail.call) });
          } else if (detail?.reason === 'forward' && detail.forwardTo) {
            const to = detail.forwardTo;
            const toName = resolveDisplayName(to) ?? to;
            toast(`${who} forwards calls to ${toName}`, {
              type: 'info',
              durationMs: 8000,
              actionLabel: `Call ${toName}`,
              onAction: () => callUser(to, toName),
            });
          } else {
            toast(`${who} declined`, { type: 'info', durationMs: 10000, ...offerVoicemail(who, detail?.call) });
          }
        }}
        leaveSignal={leaveSignal}
        onPeerLeft={({ name, reason }) => {
          // 'hung-up' is a decision; anything else may be a refresh, and
          // the gateway holds the call open through its rejoin grace —
          // so say "disconnected", not "left".
          toast(
            reason === 'hung-up'
              ? `${name} left the call`
              : `${name} disconnected`,
            { type: 'info' },
          );
        }}
        onPeerJoined={(name) => toast(`${name} joined the call`, { type: 'info' })}
        onCallTerminated={({ name, reason }) =>
          setEndedNotice({ name, reason, key: Date.now() })
        }
        // Not a failure — the call is up, just without a picture. A person
        // whose camera is silently missing concludes the app is broken.
        onNotice={(msg) => toast(msg, { type: 'info' })}
        onSessionError={(msg) => {
          // Friendlier wording for the common case.
          const friendly = msg.includes('getUserMedia')
            ? 'Camera or microphone access denied. Check browser permissions.'
            : msg;
          toast(friendly, { type: 'error' });
        }}
        {...({ mode: hangout.mode } as { mode?: 'dm' | 'room' })}
        recordingEnabled={hangout.recordingEnabled}
      />

      <VoicemailRecorder
        open={!!voicemailFor}
        onClose={() => setVoicemailFor(null)}
        recipientName={voicemailFor?.name ?? ''}
        getStream={() => navigator.mediaDevices.getUserMedia(constraintsFor(readDevicePreferences(), { video: false }))}
        onSend={async (blob, durationMs, mimeType) => {
          if (!idToken || !voicemailFor) throw new Error('Not signed in.');
          await sendVoicemail(idToken, {
            toUserId: voicemailFor.toUserId, callId: voicemailFor.call.callId, lobbyName: voicemailFor.call.lobbyName,
            durationMs, blob, mimeType, ...(myDisplayName ? { fromName: myDisplayName } : {}),
          });
          toast(`Voicemail sent to ${voicemailFor.name}`, { type: 'success' });
        }}
      />

      {/* Incoming-call banner — listens for `service:'call'` invites. Click
          Join opens HangoutOverlay against the invite's lobby (findOrCreate
          drops the joiner into the SAME SFU channel as the caller). */}
      <IncomingCallToast
        onMessage={onMessage}
        sendMessage={sendMessage}
        localUserId={userId}
        localDisplayName={myDisplayName}
        // Join with the media the CALLER asked for, not with video by
        // default. Answering an audio call used to start the callee's
        // camera, which is the one thing an audio call is chosen to avoid.
        onJoin={(lobbyName, callId) => openHangout(lobbyName, [] /* we're joining, not calling */, [], audioOnlyForLobby(lobbyName), true /* isJoiner */, 'dm', null, undefined, callId)}
        inCall={hangout.open}
        forwarding={callForwarding}
        onSwitch={switchToCall}
        admitGuest={async (lobbyName, knockerId) => {
          const ok = await grantCallGuests(idToken, lobbyName, [knockerId]);
          if (!ok) toast('Could not let them in — try Admit again', { type: 'error' });
          return ok;
        }}
        onAdmitted={(lobbyName) => {
          toast('You were let in', { type: 'success' });
          openHangout(lobbyName, [], [], audioOnlyForLobby(lobbyName), true /* isJoiner */);
        }}
        onMissed={(callerName) =>
          toast(`Missed call from ${callerName}`, { type: 'info', durationMs: 8000 })
        }
      />

      {/* Resume-call-on-refresh dialog. Hook fetches GET /api/calls/active on
          mount; when the gateway reports an in-flight call session the user
          was part of (typical case: page refresh / tab crash mid-call) we
          surface this prompt offering a one-click rejoin via the existing
          openHangout flow. Self-dismisses if the user accepts via the
          normal IncomingCallToast path. */}
      <ResumeCallController
        idToken={idToken}
        userId={userId}
        onMessage={onMessage}
        sendMessage={sendMessage}
        openHangout={openHangout}
        hangoutOpen={hangout.open}
        currentLobbyName={hangout.open ? hangout.lobbyName : null}
        resolveDisplayName={resolveDisplayName}
      />

      {/* F3 — active-call discovery for non-participants. On connect,
          asks CallService whether the shared lobby has a call running
          and offers a one-click join via ActiveCallBanner. Covers the
          journey the toast (live ring) and resume dialog (was a
          participant) can't: the user arrived after the call started. */}
      <ActiveCallDiscoveryController
        connectionState={connectionState}
        sendMessage={sendMessage}
        onMessage={onMessage}
        localUserId={userId}
        openHangout={openHangout}
        hangoutOpen={hangout.open}
        resolveDisplayName={resolveDisplayName}
      />
    </>
  );
}
