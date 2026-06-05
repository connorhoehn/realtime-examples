// frontend/src/components/AppLayout.tsx
//
// Structured 2-column app layout with header, sidebar, and main content sections.
// Pure presentational component — no hook calls, all data flows in via props.
// Replaces the monolithic vertical stack in GatewayDemo.

import { useState, useRef, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router';
import type { GatewayError, GatewayMessage } from '../types/gateway';
import type { EphemeralReaction } from '../hooks/useReactions';
import type { LogEntry } from './TabbedEventLog';
import { useRooms } from '../hooks/useRooms';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useIdentityContext } from '../contexts/IdentityContext';
import { usePresenceContext } from '../contexts/PresenceContext';

import { ConnectionPill } from '@connorhoehn/ui-components/shared';
import { ApiDegradedBanner } from '@connorhoehn/ui-components';
import { useApiHealth } from '../hooks/useApiHealth';
import { useToast } from './shared/ToastProvider';
import { CollapsibleSidebar } from './CollapsibleSidebar';
import { CollapsedIconStrip } from './CollapsedIconStrip';
import { ReactionsOverlay } from './ReactionsOverlay';
import { ErrorDisplay } from './ErrorDisplay';
import { ErrorPanel } from './ErrorPanel';
import { TabbedEventLog } from './TabbedEventLog';
import NewDocumentModal from './doc-editor/NewDocumentModal';
import ShortcutsHelp from './shared/ShortcutsHelp';
import { HangoutOverlay } from './hangout/HangoutOverlay';
import { IncomingCallToast } from './hangout/IncomingCallToast';
import { ResumeCallDialog } from '@connorhoehn/ui-components';
import { useActiveCallResume } from '../hooks/useActiveCallResume';
import { HangoutRoomsSection } from '@connorhoehn/ui-components/integrations/realtime-modules';
import { joinRoom as apiJoinRoom, RoomApiError, useHangoutRooms } from '@connorhoehn/realtime-modules/client/hangout-rooms';
import { useRoomsSubscription } from '../hooks/useRoomsSubscription';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { useDocuments } from '../hooks/useDocuments';
import { ErrorBoundary } from './ErrorBoundary';
import { EventStreamProvider, useEventStreamContext } from './pipelines/context/EventStreamContext';
import { PipelineRunsProvider } from './pipelines/context/PipelineRunsContext';
import { useDocumentTriggers } from './pipelines/hooks/useDocumentTriggers';
import { useWebhookTriggers } from './pipelines/hooks/useWebhookTriggers';
import { usePendingApprovals } from './pipelines/hooks/usePendingApprovals';
import { usePipelineActivityRelay } from './pipelines/hooks/usePipelineActivityRelay';
import { useWebSocketPipelineEvents } from './pipelines/context/WebSocketEventAdapter';
import { type PipelineIndexEntry } from './pipelines/persistence/pipelineStorage';
import { listPipelines } from './pipelines/persistence/pipelineStorageRemote';
import { ObservabilityProvider } from './observability/context/ObservabilityContext';
import { useAlertToasts } from './observability/hooks/useAlertToasts';
import { useTheme } from '../contexts/ThemeContext';

// Lazy-loaded: only DocumentEditorPage needed for docked video persistence
const DocumentEditorPage = lazy(() => import('./doc-editor/DocumentEditorPage'));

// Outlet context — lets routed pages read/mutate the docked-video state without
// prop drilling through React Router.
export interface DockVideoContext {
  dockedVideoDocId: string | null;
  setDockedVideoDocId: (id: string | null) => void;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Notification {
  id: string;
  message: string;
  type: 'follow' | 'member_joined' | 'post_created' | 'mention' | 'assignment';
  timestamp: number;
  /** For mention notifications: section ID to jump to */
  sectionId?: string;
}

// ---------------------------------------------------------------------------
// NotificationBanner internal component (UXIN-04)
// ---------------------------------------------------------------------------

function NotificationBanner({ notifications, onDismiss, onClick }: {
  notifications: Notification[];
  onDismiss: (id: string) => void;
  onClick?: (notification: Notification) => void;
}) {
  if (notifications.length === 0) return null;

  const isClickable = (n: Notification) => (n.type === 'mention' || n.type === 'assignment') && !!n.sectionId;

  return (
    <div style={{
      position: 'fixed',
      top: 64,
      right: 16,
      width: 320,
      zIndex: 1000,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    }}>
      {notifications.map(n => (
        <div key={n.id} style={{
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderLeft: `3px solid ${n.type === 'mention' ? '#3b82f6' : '#646cff'}`,
          borderRadius: 8,
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          boxShadow: '0 4px 12px rgba(0,0,0,0.12)',
          animation: 'slideInRight 0.3s ease-out',
        }}>
          <span
            role={isClickable(n) ? 'button' : undefined}
            tabIndex={isClickable(n) ? 0 : undefined}
            onClick={isClickable(n) ? () => onClick?.(n) : undefined}
            onKeyDown={isClickable(n) ? (e) => { if (e.key === 'Enter') onClick?.(n); } : undefined}
            style={{
              fontSize: 14,
              color: '#374151',
              fontWeight: 400,
              cursor: isClickable(n) ? 'pointer' : 'default',
              textDecoration: isClickable(n) ? 'underline' : 'none',
              textDecorationColor: '#94a3b8',
            }}
          >
            {n.message}
          </span>
          <button
            onClick={() => onDismiss(n.id)}
            aria-label="Dismiss notification"
            style={{
              fontSize: 16,
              color: '#94a3b8',
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              padding: '0 0 0 12px',
              lineHeight: 1,
            }}
          >
            x
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface AppLayoutProps {
  // Channel routing
  currentChannel: string;
  onSwitchChannel: (channel: string) => void;
  onDisconnect: () => void;
  onReconnect: () => void;

  // Reactions overlay
  activeReactions: EphemeralReaction[];

  // Dev tools
  logEntries: LogEntry[];
  errors: GatewayError[];
  lastError: GatewayError | null;

  // Activity bus
  activityEvents: import('../hooks/useActivityBus').ActivityEvent[];
  activityPublish: (eventType: string, detail: Record<string, unknown>) => void;
  activityIsLive: boolean;
}


// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Wraps the layout body in the pipelines event-stream + runs providers so
 * the cross-pipeline approvals page and the document-trigger hook can
 * share a single runs store for the whole app. Events are sourced from the
 * gateway WS bridge — there is no other producer.
 */
export function AppLayout(props: AppLayoutProps) {
  return (
    <EventStreamProvider>
      <PipelineRunsProvider>
        <ObservabilityProvider>
          <AppLayoutInner {...props} />
        </ObservabilityProvider>
      </PipelineRunsProvider>
    </EventStreamProvider>
  );
}

function AppLayoutInner({
  currentChannel,
  onDisconnect,
  onReconnect,
  activeReactions,
  logEntries,
  errors,
  lastError,
  activityEvents,
  activityPublish,
}: AppLayoutProps) {
  // Pull shared state from contexts
  const { connectionState, sendMessage, onMessage, ws, clientId, sessionToken } = useWebSocketContext();
  const { userId, displayName, userEmail, idToken, onSignOut } = useIdentityContext();
  const { presenceUsers, currentClientId } = usePresenceContext();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const apiHealth = useApiHealth();
  const { toast } = useToast();
  const isDark = theme === 'dark';

  // Surface a single, consolidated toast when the WebSocket retry budget is
  // exhausted. The hook silences per-attempt console noise and emits exactly
  // one terminal lastError with code RECONNECT_EXHAUSTED.
  const lastErrorCodeRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastError?.code === 'RECONNECT_EXHAUSTED' && lastErrorCodeRef.current !== 'RECONNECT_EXHAUSTED') {
      toast(lastError.message, {
        type: 'error',
        actionLabel: 'Reconnect',
        onAction: () => onReconnect(),
      });
    }
    lastErrorCodeRef.current = lastError?.code ?? null;
  }, [lastError, toast, onReconnect]);

  // Derive active view from URL path
  const activeView: 'panels' | 'social' | 'dashboard' | 'doc-editor' | 'doc-types' | 'field-types' | 'pipelines' | 'ingest' | 'observability' | 'recordings' =
    location.pathname.startsWith('/pipelines') ? 'pipelines' :
    location.pathname.startsWith('/ingest') ? 'ingest' :
    location.pathname.startsWith('/observability') ? 'observability' :
    location.pathname.startsWith('/recordings') ? 'recordings' :
    location.pathname.startsWith('/documents') ? 'doc-editor' :
    location.pathname.startsWith('/social') ? 'social' :
    location.pathname.startsWith('/dashboard') ? 'dashboard' :
    location.pathname.startsWith('/document-types') ? 'doc-types' :
    location.pathname.startsWith('/field-types') ? 'field-types' : 'panels';

  const [activeRoomId] = useState<string | null>(null);
  const [showDevTools, setShowDevTools] = useState(false);
  const [showAppMenu, setShowAppMenu] = useState(false);
  const [showNewDocModal, setShowNewDocModal] = useState(false);
  // Global keyboard shortcut help overlay, toggled by `?`.
  const [showShortcuts, setShowShortcuts] = useState(false);
  // Video call docked to sidebar — persists across document navigation
  const [dockedVideoDocId, setDockedVideoDocId] = useState<string | null>(null);
  // Global hangout overlay — independent of any document, floats over the app shell.
  // Tracks both whether it's open AND which lobby it's for + (optionally) which user
  // it's targeted at:
  //   - The header 📞 Hangout button opens it with lobbyName='global-hangout',
  //     targetUserId=null → ambient broadcast hangout.
  //   - The per-user 📞 button in the sidebar opens it with
  //     lobbyName=`dm:${sorted-ids}`, targetUserId=<that user> → 1:1 ring.
  //   - The IncomingCallToast Join button opens it with the invite's lobbyName,
  //     targetUserId=null (we're the JOINER, not the caller).
  const [hangout, setHangout] = useState<{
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
  }>({ open: false, lobbyName: 'global-hangout', targetUserIds: [], targetDisplayNames: [], audioOnly: false, isJoiner: false, mode: 'dm', participantId: null });

  const openHangout = (
    lobbyName = 'global-hangout',
    targetUserIds: string[] = [],
    targetDisplayNames: string[] = [],
    audioOnly = false,
    isJoiner = false,
    mode: 'dm' | 'room' = 'dm',
    participantId: string | null = null,
  ) => setHangout({ open: true, lobbyName, targetUserIds, targetDisplayNames, audioOnly, isJoiner, mode, participantId });
  // Stable so HangoutOverlay's error/auto-close useEffect doesn't re-fire
  // on every parent re-render (B2 — hub#968).
  const closeHangout = useCallback(
    () => setHangout(prev => ({ ...prev, open: false })),
    [],
  );

  // /rooms → "Join" deep-link: when the URL carries `?joinRoom=<slug>`,
  // resolve a participant session and open the hangout overlay. The
  // RoomsPage navigates here via `/?joinRoom=<slug>` so the user lands
  // back in the main app shell. joinedSlugRef guards against re-entry
  // on re-renders / token refreshes.
  const joinedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    if (!idToken) return;
    const params = new URLSearchParams(window.location.search);
    const slug = params.get('joinRoom');
    if (!slug || joinedSlugRef.current === slug) return;
    joinedSlugRef.current = slug;
    // Clear the param so a refresh doesn't re-trigger the join.
    history.replaceState(null, '', '/');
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
        console.warn('[hangout-rooms] joinRoom (deep-link) failed', err);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idToken]);

  // Collapsible left sidebar — collapsed state shows a 56px icon strip,
  // not a fully-hidden surface (the previous behavior left the main content
  // edge-to-edge with only an overlay hamburger as the entry point).
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const SIDEBAR_COLLAPSED_WIDTH = 56;
  const SIDEBAR_OPEN_WIDTH = 260;
  const SIDEBAR_WIDTH = sidebarOpen ? SIDEBAR_OPEN_WIDTH : SIDEBAR_COLLAPSED_WIDTH;

  const { rooms } = useRooms({ idToken: idToken!, onMessage });

  // Gateway WS → realtime-modules adapter. One subscribe-index on mount;
  // returned callbacks drive useHangoutRooms (room.created/updated/
  // archived) and useRoomOccupancy (per-row live counts) without
  // adding new context layers.
  const roomsSubscription = useRoomsSubscription();

  // Persistent hangout rooms (sidebar-driven, distinct from chat-room
  // `useRooms` above). Hook returns { rooms, isLoading, error, refetch,
  // createRoom, archiveRoom, joinRoom } — passed wholesale to the
  // <HangoutRoomsSection> composite as the `rooms` prop. `ws` wires
  // gateway-pushed lifecycle events into the local list.
  const hangoutRoomsHook = useHangoutRooms({
    baseUrl: PLATFORM_API_URL,
    getAuthToken: () => idToken ?? '',
    ws: roomsSubscription.subscribeRoomEvents,
  });

  const { documents, createDocument } = useDocuments({
    sendMessage,
    onMessage,
    connectionState,
  });

  // Pipeline index — read from localStorage on mount.
  const [pipelineIndex, setPipelineIndex] = useState<PipelineIndexEntry[]>([]);
  useEffect(() => {
    void listPipelines().then(setPipelineIndex);
  }, []);

  // Wire the activity bus to pipeline triggers (PIPELINES_PLAN.md §5.1).
  // Fires once per new doc.finalize / doc.comment / doc.add_item event
  // against any published pipeline whose triggerBinding matches.
  useDocumentTriggers(activityEvents);

  // Webhook variant — listens for `pipeline.webhook.triggered` events on the
  // EventStream and fires runs whose triggerBinding matches by webhookPath.
  useWebhookTriggers();

  // WebSocket pipeline source — the only event producer. Subscribes to
  // 'pipeline:all' on the gateway and forwards decoded envelopes to
  // EventStreamContext. Mounted here (rather than in GatewayDemo) because
  // this is the first component inside both <WebSocketProvider> and
  // <EventStreamProvider>, and it covers all routes (editor + observability
  // + approvals).
  const { dispatchEnvelope } = useEventStreamContext();
  useWebSocketPipelineEvents({
    channel: 'pipeline:all',
    onEvent: (env) => dispatchEnvelope(env),
    enabled: true,
  });

  // Cross-pipeline pending-approvals count — badged in the sub-nav.
  const pendingApprovals = usePendingApprovals();
  const pendingApprovalsCount = pendingApprovals.length;

  // Mirror pipeline run-lifecycle events onto the activity bus so they show
  // up in BigBrotherPanel / ActivityFeed / ActivityPanel alongside doc.* and
  // social.* entries. No-op when the event source is the gateway (the bridge
  // publishes directly in that mode — see usePipelineActivityRelay).
  usePipelineActivityRelay(activityPublish);

  // Surface cluster-health alerts from the observability dashboard as toasts.
  // Requires <ObservabilityProvider> (hoisted above AppLayoutInner) and
  // <ToastProvider> (mounted in App.tsx).
  useAlertToasts();

  // Notification state (UXIN-04)
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const activeRoomIdRef = useRef(activeRoomId);
  useEffect(() => { activeRoomIdRef.current = activeRoomId; }, [activeRoomId]);

  // Keep a ref to rooms so the notification handler can resolve names without restacking
  const roomsRef = useRef(rooms);
  useEffect(() => { roomsRef.current = rooms; }, [rooms]);

  // Stable onMessage ref for notification subscription
  const onMessageRef = useRef(onMessage);
  useEffect(() => { onMessageRef.current = onMessage; }, [onMessage]);

  // W10 — track which userIds are currently in a call. HangoutSession
  // broadcasts call.user-status when joining/leaving; we accumulate
  // here and pass down to the sidebar as a Set so user rows can show
  // an in-call indicator + click-to-join the existing lobby.
  const [inCallUserIds, setInCallUserIds] = useState<Map<string, { lobbyName: string; callId: string }>>(new Map());
  // W10 — stable Set memo for the sidebar's has() lookups; hoists the
  // useMemo out of the JSX prop site (hooks must be top-level).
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
  }, [idToken]);
  useEffect(() => {
    if (!onMessage) return;
    const unregister = onMessage((msg) => {
      if ((msg as unknown as { type?: string }).type !== 'call') return;
      const m = msg as unknown as { type: string; action?: string; data?: Record<string, unknown> };
      if (m.action !== 'user-status') return;
      const data = m.data ?? {};
      const targetUserId = typeof data.userId === 'string' ? data.userId : null;
      if (!targetUserId) return;
      setInCallUserIds((prev) => {
        const next = new Map(prev);
        if (data.inCall === true) {
          next.set(targetUserId, {
            lobbyName: typeof data.lobbyName === 'string' ? data.lobbyName : '',
            callId: typeof data.callId === 'string' ? data.callId : '',
          });
        } else {
          next.delete(targetUserId);
        }
        return next;
      });
    });
    return unregister;
  }, [onMessage]);

  // Refs for notification handler (avoids stale closure in [] deps effect)
  const displayNameRef = useRef(displayName);
  useEffect(() => { displayNameRef.current = displayName; }, [displayName]);
  const userIdRef = useRef(userId);
  useEffect(() => { userIdRef.current = userId; }, [userId]);

  // Subscribe to social events + mention notifications
  useEffect(() => {
    const unregister = onMessageRef.current((msg) => {
      let message: string | null = null;
      let type: Notification['type'] | null = null;
      let sectionId: string | undefined;

      if (msg.type === 'social:member_joined') {
        const payload = msg.payload as { userId?: string; roomId?: string } | undefined;
        const roomName = roomsRef.current.find(r => r.roomId === payload?.roomId)?.name ?? 'a room';
        const who = payload?.userId?.slice(0, 8) ?? 'Someone';
        message = `${who} joined ${roomName}`;
        type = 'member_joined';
      } else if (msg.type === 'social:post') {
        const payload = msg.payload as { roomId?: string } | undefined;
        if (payload?.roomId === activeRoomIdRef.current) {
          const roomName = roomsRef.current.find(r => r.roomId === payload.roomId)?.name ?? 'this room';
          message = `New post in ${roomName}`;
          type = 'post_created';
        }
      } else if (msg.type === 'activity:event') {
        const payload = msg.payload as {
          eventType?: string;
          detail?: {
            mentionedNames?: string[];
            sectionId?: string;
            sectionTitle?: string;
            authorName?: string;
          };
          userId?: string;
        } | undefined;

        if (
          payload?.eventType === 'doc.mention' &&
          payload.userId !== userIdRef.current &&
          Array.isArray(payload.detail?.mentionedNames) &&
          payload.detail!.mentionedNames.some(
            name => name.toLowerCase() === displayNameRef.current.toLowerCase()
          )
        ) {
          const author = payload.detail!.authorName ?? 'Someone';
          const section = payload.detail!.sectionTitle ?? 'a section';
          message = `${author} mentioned you in ${section}`;
          type = 'mention';
          sectionId = payload.detail!.sectionId;
        }
      }

      // Handle item assignment notifications
      if (!message && msg.type === 'social:post') {
        const payload = msg.payload as Record<string, unknown> | undefined;
        if (payload) {
          const postType = payload.type as string | undefined;
          if (postType === 'section:item:created' || postType === 'section:item:updated') {
            const item = payload.item as { assignee?: string } | undefined;
            const updates = payload.updates as { assignee?: string } | undefined;
            const assignee = item?.assignee ?? updates?.assignee;

            if (assignee && assignee === userIdRef.current) {
              message = 'You were assigned an action item';
              type = 'assignment';
              sectionId = payload.sectionId as string | undefined;
            }
          }
        }
      }

      if (message && type) {
        const id = `${Date.now()}-${Math.random()}`;
        setNotifications(prev => {
          const next = [{ id, message: message!, type: type!, timestamp: Date.now(), ...(sectionId ? { sectionId } : {}) }, ...prev];
          return next.slice(0, 5);
        });
      }
    });
    return unregister;
  }, []);

  // Auto-dismiss notifications after 4 seconds
  useEffect(() => {
    if (notifications.length === 0) return;
    const oldest = notifications[notifications.length - 1];
    const age = Date.now() - oldest.timestamp;
    const delay = Math.max(0, 4000 - age);
    const timer = setTimeout(() => {
      setNotifications(prev => prev.slice(0, -1));
    }, delay);
    return () => clearTimeout(timer);
  }, [notifications]);

  const dismissNotification = useCallback((id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
  }, []);

  // Global `?` → open shortcuts help. Skip when focus is in an input /
  // textarea / contenteditable so it doesn't swallow literal `?` typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?') return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (target.isContentEditable) return;
      }
      e.preventDefault();
      setShowShortcuts(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleNotificationClick = useCallback((notification: Notification) => {
    if (notification.sectionId) {
      navigate('/documents');
      dismissNotification(notification.id);
      // Allow the doc editor view to mount before scrolling
      setTimeout(() => {
        document.getElementById(`section-${notification.sectionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 300);
    }
  }, [dismissNotification]);

  return (
    <div
      style={{
        position: 'relative',
        minHeight: '100vh',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        background: isDark ? '#0f172a' : '#f8fafc',
        color: isDark ? '#e2e8f0' : undefined,
        transition: 'background 200ms ease, color 200ms ease',
      }}
    >
      {/* Reactions overlay — fixed-position, sits above everything */}
      <ReactionsOverlay reactions={activeReactions} />

      {/* Notification banner — fixed-position top-right (UXIN-04) */}
      <NotificationBanner notifications={notifications} onDismiss={dismissNotification} onClick={handleNotificationClick} />

      {/* Header bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0.75rem 1.5rem',
          background: isDark ? '#1e293b' : '#ffffff',
          borderBottom: `1px solid ${isDark ? '#334155' : '#e2e8f0'}`,
          gap: '1rem',
          position: 'sticky',
          top: 0,
          zIndex: 50,
          transition: 'background 200ms ease, border-color 200ms ease',
        }}
      >
        {/* Left: app title */}
        <span
          style={{
            fontSize: '1rem',
            fontWeight: 600,
            color: isDark ? '#f1f5f9' : '#0f172a',
            flexShrink: 0,
          }}
        >
          WebSocket Gateway
        </span>

        {/* Center: connection status + active room/channel */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flex: 1, justifyContent: 'center' }}>
          <ConnectionPill
            state={connectionState}
            data-testid={connectionState === 'connected' ? 'connected-indicator' : 'connection-status'}
          />
          <span style={{
            fontSize: '0.875rem',
            color: '#64748b',
            fontFamily: 'monospace',
            background: '#f1f5f9',
            border: '1px solid #e2e8f0',
            borderRadius: 6,
            padding: '0.25rem 0.625rem',
          }}>
            {rooms.find(r => r.roomId === activeRoomId)?.name ?? currentChannel}
          </span>
        </div>

        {/* Right: user email + sign out + hamburger menu */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexShrink: 0 }}>
          {userEmail && (
            <span style={{ fontSize: '0.875rem', color: '#64748b' }}>
              {userEmail}
            </span>
          )}
          <button
            onClick={() => openHangout()}
            disabled={hangout.open}
            title={hangout.open ? 'Hangout in progress' : 'Start hangout'}
            aria-label={hangout.open ? 'Hangout in progress' : 'Start hangout'}
            data-testid="start-hangout-button"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: hangout.open ? (isDark ? '#312e81' : '#e0e7ff') : 'transparent',
              border: `1px solid ${isDark ? '#475569' : '#e2e8f0'}`,
              borderRadius: 6,
              padding: '0.25rem 0.625rem',
              cursor: hangout.open ? 'not-allowed' : 'pointer',
              fontSize: '0.8125rem',
              fontWeight: 500,
              color: hangout.open
                ? (isDark ? '#c7d2fe' : '#1e1b4b')
                : (isDark ? '#cbd5e1' : '#374151'),
              opacity: hangout.open ? 0.85 : 1,
              fontFamily: 'inherit',
            }}
          >
            <span style={{ fontSize: 14, lineHeight: 1 }}>📞</span>
            <span>{hangout.open ? 'In Hangout' : 'Hangout'}</span>
          </button>
          <button
            onClick={() => openHangout('global-hangout', [], [], true /* audioOnly */)}
            disabled={hangout.open}
            title={hangout.open ? 'Hangout in progress' : 'Start audio call (camera off)'}
            aria-label={hangout.open ? 'Hangout in progress' : 'Start audio call'}
            data-testid="start-audio-button"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: 'transparent',
              border: `1px solid ${isDark ? '#475569' : '#e2e8f0'}`,
              borderRadius: 6,
              padding: '0.25rem 0.625rem',
              cursor: hangout.open ? 'not-allowed' : 'pointer',
              fontSize: '0.8125rem',
              fontWeight: 500,
              color: isDark ? '#cbd5e1' : '#374151',
              opacity: hangout.open ? 0.5 : 1,
              fontFamily: 'inherit',
            }}
          >
            <span style={{ fontSize: 14, lineHeight: 1 }}>🎙️</span>
            <span>Audio</span>
          </button>
          <button
            onClick={toggleTheme}
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle dark mode"
            style={{
              background: 'none',
              border: `1px solid ${isDark ? '#475569' : '#e2e8f0'}`,
              borderRadius: 6,
              padding: '0.25rem 0.5rem',
              cursor: 'pointer',
              fontSize: '1rem',
              color: isDark ? '#fbbf24' : '#64748b',
              lineHeight: 1,
            }}
          >
            {isDark ? '☀' : '☽'}
          </button>
          <button
            onClick={onSignOut}
            style={{
              background: 'none',
              border: `1px solid ${isDark ? '#475569' : '#e2e8f0'}`,
              borderRadius: 6,
              padding: '0.25rem 0.75rem',
              cursor: 'pointer',
              fontSize: '0.875rem',
              color: isDark ? '#cbd5e1' : '#374151',
            }}
          >
            Sign Out
          </button>
          {/* Hamburger — app-level menu */}
          <div style={{ position: 'relative' }}>
            <button
              onClick={() => setShowAppMenu(v => !v)}
              style={{
                background: showAppMenu ? '#f1f5f9' : 'none',
                border: '1px solid #e2e8f0',
                borderRadius: 6,
                padding: '0.25rem 0.5rem',
                cursor: 'pointer',
                fontSize: '1rem',
                color: '#64748b',
                lineHeight: 1,
              }}
              title="Menu"
              aria-label="Open app menu"
            >
              ☰
            </button>
            {showAppMenu && (
              <div style={{
                position: 'absolute', top: 'calc(100% + 6px)', right: 0,
                background: '#fff', border: '1px solid #e2e8f0',
                borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.1)',
                zIndex: 100, minWidth: 180, overflow: 'hidden',
              }}>
                <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Content
                </div>
                <button
                  onClick={() => { navigate('/document-types'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: activeView === 'doc-types' ? '#f1f5f9' : 'transparent',
                    color: activeView === 'doc-types' ? '#0f172a' : '#374151',
                    fontWeight: activeView === 'doc-types' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'doc-types' ? '#f1f5f9' : 'transparent'; }}
                >
                  📋 Document Types
                </button>
                <button
                  onClick={() => { navigate('/field-types'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: activeView === 'field-types' ? '#f1f5f9' : 'transparent',
                    color: activeView === 'field-types' ? '#0f172a' : '#374151',
                    fontWeight: activeView === 'field-types' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'field-types' ? '#f1f5f9' : 'transparent'; }}
                >
                  🧩 Data Types
                </button>
                <div style={{ borderTop: '1px solid #f1f5f9', margin: '4px 0' }} />
                <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Automation
                </div>
                <button
                  onClick={() => { navigate('/pipelines'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: activeView === 'pipelines' ? '#f1f5f9' : 'transparent',
                    color: activeView === 'pipelines' ? '#0f172a' : '#374151',
                    fontWeight: activeView === 'pipelines' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'pipelines' ? '#f1f5f9' : 'transparent'; }}
                >
                  🔀 Pipelines
                </button>
                <button
                  onClick={() => { navigate('/observability'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: activeView === 'observability' ? '#f1f5f9' : 'transparent',
                    color: activeView === 'observability' ? '#0f172a' : '#374151',
                    fontWeight: activeView === 'observability' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'observability' ? '#f1f5f9' : 'transparent'; }}
                >
                  📡 Observability
                </button>
                <div style={{ borderTop: '1px solid #f1f5f9', margin: '4px 0' }} />
                <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Analytics
                </div>
                <button
                  onClick={() => { navigate('/dashboard'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: activeView === 'dashboard' ? '#f1f5f9' : 'transparent',
                    color: activeView === 'dashboard' ? '#0f172a' : '#374151',
                    fontWeight: activeView === 'dashboard' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = activeView === 'dashboard' ? '#f1f5f9' : 'transparent'; }}
                >
                  📊 Live Activity
                </button>
                <div style={{ borderTop: '1px solid #f1f5f9', margin: '4px 0' }} />
                <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Developer
                </div>
                <button
                  onClick={() => { setShowDevTools(v => !v); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: showDevTools ? '#f1f5f9' : 'transparent',
                    color: showDevTools ? '#0f172a' : '#374151',
                    fontWeight: showDevTools ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = showDevTools ? '#f1f5f9' : 'transparent'; }}
                >
                  🔧 Dev Tools
                </button>
                <button
                  onClick={() => { navigate('/chat-demo'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: location.pathname === '/chat-demo' ? '#f1f5f9' : 'transparent',
                    color: location.pathname === '/chat-demo' ? '#0f172a' : '#374151',
                    fontWeight: location.pathname === '/chat-demo' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/chat-demo' ? '#f1f5f9' : 'transparent'; }}
                >
                  💬 Chat Demo
                </button>
                <button
                  onClick={() => { navigate('/capability-demo'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: location.pathname === '/capability-demo' ? '#f1f5f9' : 'transparent',
                    color: location.pathname === '/capability-demo' ? '#0f172a' : '#374151',
                    fontWeight: location.pathname === '/capability-demo' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/capability-demo' ? '#f1f5f9' : 'transparent'; }}
                >
                  🧩 Capability Demo
                </button>
                <button
                  onClick={() => { navigate('/collab-demo'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: location.pathname === '/collab-demo' ? '#f1f5f9' : 'transparent',
                    color: location.pathname === '/collab-demo' ? '#0f172a' : '#374151',
                    fontWeight: location.pathname === '/collab-demo' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/collab-demo' ? '#f1f5f9' : 'transparent'; }}
                >
                  📝 Collab Doc Demo
                </button>
                <button
                  onClick={() => { navigate('/pipeline-demo'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: location.pathname === '/pipeline-demo' ? '#f1f5f9' : 'transparent',
                    color: location.pathname === '/pipeline-demo' ? '#0f172a' : '#374151',
                    fontWeight: location.pathname === '/pipeline-demo' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/pipeline-demo' ? '#f1f5f9' : 'transparent'; }}
                >
                  🔁 Pipeline Demo
                </button>
                <button
                  onClick={() => { navigate('/hangout-demo'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: location.pathname === '/hangout-demo' ? '#f1f5f9' : 'transparent',
                    color: location.pathname === '/hangout-demo' ? '#0f172a' : '#374151',
                    fontWeight: location.pathname === '/hangout-demo' ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname === '/hangout-demo' ? '#f1f5f9' : 'transparent'; }}
                >
                  📹 Hangout Demo
                </button>
                <button
                  onClick={() => { navigate('/recordings'); setShowAppMenu(false); }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 14px', fontSize: 14, border: 'none',
                    background: location.pathname.startsWith('/recordings') ? '#f1f5f9' : 'transparent',
                    color: location.pathname.startsWith('/recordings') ? '#0f172a' : '#374151',
                    fontWeight: location.pathname.startsWith('/recordings') ? 600 : 400,
                    cursor: 'pointer', fontFamily: 'inherit',
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = '#f8fafc'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = location.pathname.startsWith('/recordings') ? '#f1f5f9' : 'transparent'; }}
                >
                  🎞️ Past Calls
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Body — sidebar + main */}
      <div style={{ display: 'flex', minHeight: 'calc(100vh - 53px)' }}>

        {/* Sidebar — full when open; 56px icon strip when collapsed.
            Always visible, full-height, persistent. Replaces the previous
            display:none + overlay hamburger pattern.
            role="navigation" + aria-label expose this column to a11y +
            the e2e suite (so RoomsSidebar's `nav, [role="navigation"]`
            query lands on the outer sidebar, not the inner CollapsibleSidebar
            <nav>). */}
        <div
          role="navigation"
          aria-label="App sidebar"
          data-testid="app-sidebar"
          style={{
            width: SIDEBAR_WIDTH,
            flexShrink: 0,
            padding: sidebarOpen ? '1rem' : '0.5rem 0',
            borderRight: `1px solid ${isDark ? '#334155' : '#e2e8f0'}`,
            background: isDark ? '#1e293b' : '#ffffff',
            display: 'flex',
            flexDirection: 'column',
            position: 'fixed',
            top: 53,
            left: 0,
            bottom: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            zIndex: 40,
            boxSizing: 'border-box',
            transition: 'width 0.18s ease, padding 0.18s ease, background 200ms ease',
          }}
        >
          {sidebarOpen ? (
            <>
              {/* Persistent hangout rooms — sourced from platform-api room
                  registry via the realtime-modules client hook. Placed ABOVE
                  Channels so room presence stays visible on first load
                  without scrolling past per-channel rosters. The composite
                  renders its own header; nothing leaks through this slot. */}
              <HangoutRoomsSection
                rooms={hangoutRoomsHook}
                occupancyAdapter={roomsSubscription.subscribeRoomsIndex}
                participantId={
                  hangout.open && hangout.mode === 'room' ? hangout.participantId ?? undefined : undefined
                }
                onJoinRoom={async (room) => {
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
                }}
              />
              <CollapsibleSidebar
              connectionState={connectionState}
              onDisconnect={onDisconnect}
              onReconnect={onReconnect}
              onCollapse={() => setSidebarOpen(false)}
              presenceUsers={presenceUsers}
              currentClientId={currentClientId ?? ''}
              currentChannel={currentChannel}
              activityEvents={activityEvents}
              userId={userId}
              documents={documents}
              onOpenDocument={(id: string) => {
                navigate(`/documents/${id}`);
              }}
              pipelines={pipelineIndex}
              onOpenPipeline={(id: string) => navigate(`/pipelines/${id}`)}
              onSeeAllPipelines={() => navigate('/pipelines')}
              videoSlot={dockedVideoDocId ? <div id="sidebar-video-slot" /> : undefined}
              onCallUser={(targetUserId, targetName) => {
                // Both ends compute the same deterministic lobby name so
                // findOrCreate puts them in the same SFU channel.
                const me = userId;
                if (!me) return;
                // W10 — if the target is already in a call, jump into
                // THEIR lobby instead of computing a fresh dm: one.
                // Lets you "join Alice's call in progress" with one
                // click. In this case we're the JOINER (not initiating
                // a fresh ring), so set isJoiner=true to suppress the
                // broadcast-invite-on-join effect — without it, every
                // tab of the target user (including the one already in
                // the call) gets a fresh "Incoming call" toast and the
                // in-call tab rings for a call it's already in.
                const inCall = inCallUserIds.get(targetUserId);
                if (inCall) {
                  openHangout(inCall.lobbyName, [], [], false, true /* isJoiner */);
                  return;
                }
                const lobbyName = `dm:${[me, targetUserId].sort().join(':')}`;
                openHangout(lobbyName, [targetUserId], [targetName]);
              }}
              onCallUsers={(targets) => {
                // Group call from the multi-select pill. Deterministic lobby
                // name so every callee's findOrCreate hits the same channel.
                const me = userId;
                if (!me || targets.length === 0) return;
                const ids = targets.map(t => t.userId);
                const lobbyName = `dm:${[me, ...ids].sort().join(':')}`;
                openHangout(lobbyName, ids, targets.map(t => t.displayName));
              }}
              inCallUserIds={inCallUserIdSet}
            />
            </>
          ) : (
            <CollapsedIconStrip
              connectionState={connectionState}
              onExpand={() => setSidebarOpen(true)}
              onPipelines={() => navigate('/pipelines')}
              onObservability={() => navigate('/observability')}
              onDocuments={() => navigate('/documents')}
            />
          )}
        </div>

        {/* Main content — offset by fixed sidebar width */}
        <div
          style={{
            marginLeft: SIDEBAR_WIDTH,
            width: `calc(100% - ${SIDEBAR_WIDTH}px)`,
            padding: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 0,
            minHeight: 0,
            background: isDark ? '#0f172a' : '#f8fafc',
            position: 'relative',
            zIndex: 1,
            transition: 'background 200ms ease',
          }}
        >

          {/* Primary tab bar — sits flush against the 53px header. */}
          {(() => {
            const inContent = activeView === 'doc-editor' || activeView === 'doc-types' || activeView === 'field-types';
            return (
              <div style={{ position: 'sticky', top: 53, background: isDark ? '#0f172a' : '#f8fafc', zIndex: 33, padding: '0 2rem', transition: 'background 200ms ease' }}>
                {/* Main tabs */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 4px', borderBottom: `1px solid ${isDark ? '#334155' : '#e2e8f0'}` }}>
                  {([
                    ['/previews', 'panels', 'Previews'],
                    ['/social', 'social', 'Social'],
                    ['/documents', 'doc-editor', 'Documents'],
                    ['/pipelines', 'pipelines', 'Pipelines'],
                    ['/ingest', 'ingest', 'Ingest'],
                    ['/recordings', 'recordings', 'Recordings'],
                    ['/observability', 'observability', 'Observability'],
                  ] as const).map(([path, view, label]) => {
                    const isActive = view === 'doc-editor' ? inContent : activeView === view;
                    return (
                      <button
                        key={view}
                        onClick={() => navigate(path)}
                        style={{
                          padding: '6px 14px',
                          border: 'none',
                          borderRadius: 6,
                          background: isActive ? (isDark ? '#312e81' : '#e0e7ff') : 'transparent',
                          color: isActive ? (isDark ? '#c7d2fe' : '#1e1b4b') : (isDark ? '#94a3b8' : '#64748b'),
                          fontWeight: isActive ? 600 : 500,
                          fontSize: '0.875rem',
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                          transition: 'background 120ms ease, color 120ms ease',
                        }}
                        onMouseEnter={e => {
                          if (!isActive) (e.currentTarget as HTMLElement).style.background = isDark ? '#1e293b' : '#f1f5f9';
                        }}
                        onMouseLeave={e => {
                          if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent';
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                  {/* New Document button */}
                  {activeView === 'doc-editor' && location.pathname === '/documents' && (
                    <button
                      data-testid="new-document-btn"
                      onClick={() => setShowNewDocModal(true)}
                      style={{
                        marginLeft: 'auto',
                        display: 'flex', alignItems: 'center', gap: 4,
                        padding: '5px 12px', fontSize: 13, fontWeight: 600,
                        border: 'none', borderRadius: 6,
                        background: '#3b82f6', color: '#ffffff',
                        cursor: 'pointer', fontFamily: 'inherit',
                      }}
                    >
                      + New Document
                    </button>
                  )}
                </div>

                {/* Sub-nav — visible when in Documents section */}
                {inContent && (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 4,
                    padding: '6px 4px',
                    borderBottom: '1px solid #e2e8f0',
                    background: '#f8fafc',
                  }}>
                    {([
                      ['/documents',      'doc-editor',  'Documents'],
                      ['/document-types', 'doc-types',   'Document Types'],
                      ['/field-types',    'field-types', 'Data Types'],
                    ] as const).map(([path, view, label]) => {
                      const isActive = activeView === view;
                      return (
                        <button
                          key={view}
                          onClick={() => navigate(path)}
                          style={{
                            padding: '5px 12px',
                            border: 'none',
                            borderRadius: 6,
                            background: isActive ? '#e0e7ff' : 'transparent',
                            color: isActive ? '#1e1b4b' : '#64748b',
                            fontWeight: isActive ? 600 : 500,
                            fontSize: '0.8125rem',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            transition: 'background 120ms ease, color 120ms ease',
                          }}
                          onMouseEnter={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = '#f1f5f9';
                          }}
                          onMouseLeave={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent';
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Pipelines sub-nav */}
                {activeView === 'pipelines' && (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 4,
                    padding: '6px 4px',
                    borderBottom: '1px solid #e2e8f0',
                    background: '#f8fafc',
                  }}>
                    {([
                      ['/pipelines',           'All pipelines',     (p: string) => p === '/pipelines' || (p.startsWith('/pipelines/') && p !== '/pipelines/approvals' && p !== '/pipelines/runs')],
                      ['/pipelines/approvals', 'Pending approvals', (p: string) => p === '/pipelines/approvals'],
                      ['/pipelines/runs',      'Runs',              (p: string) => p === '/pipelines/runs'],
                    ] as const).map(([path, label, isActiveFn]) => {
                      const isActive = isActiveFn(location.pathname);
                      const showBadge = path === '/pipelines/approvals' && pendingApprovalsCount > 0;
                      return (
                        <button
                          key={path}
                          onClick={() => navigate(path)}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 6,
                            padding: '5px 12px',
                            border: 'none',
                            borderRadius: 6,
                            background: isActive ? '#e0e7ff' : 'transparent',
                            color: isActive ? '#1e1b4b' : '#64748b',
                            fontWeight: isActive ? 600 : 500,
                            fontSize: '0.8125rem',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            transition: 'background 120ms ease, color 120ms ease',
                          }}
                          onMouseEnter={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = '#f1f5f9';
                          }}
                          onMouseLeave={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent';
                          }}
                        >
                          <span>{label}</span>
                          {showBadge && (
                            <span
                              data-testid="pending-approvals-badge"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                minWidth: 18,
                                height: 18,
                                padding: '0 6px',
                                borderRadius: 9,
                                fontSize: 11,
                                fontWeight: 700,
                                background: '#f59e0b',
                                color: '#fff',
                                lineHeight: 1,
                              }}
                            >
                              {pendingApprovalsCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Ingest sub-nav */}
                {activeView === 'ingest' && (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 4,
                    padding: '6px 4px',
                    borderBottom: '1px solid #e2e8f0',
                    background: '#f8fafc',
                  }}>
                    {([
                      ['/ingest',                'Dashboard',    (p: string) => p === '/ingest'],
                      ['/ingest/sources',        'Sources',      (p: string) => p.startsWith('/ingest/sources')],
                      ['/ingest/items',          'Items',        (p: string) => p === '/ingest/items'],
                      ['/ingest/mapping/review', 'Needs review', (p: string) => p === '/ingest/mapping/review'],
                      ['/ingest/monitor',        'Sync Monitor', (p: string) => p === '/ingest/monitor'],
                      ['/ingest/conflicts',      'Conflicts',    (p: string) => p === '/ingest/conflicts'],
                      ['/ingest/dlq',            'DLQ',          (p: string) => p === '/ingest/dlq'],
                      ['/ingest/doctype-proposals', 'Proposals',  (p: string) => p === '/ingest/doctype-proposals'],
                      ['/ingest/audit',          'Audit',        (p: string) => p === '/ingest/audit'],
                    ] as const).map(([path, label, isActiveFn]) => {
                      const isActive = isActiveFn(location.pathname);
                      return (
                        <button
                          key={path}
                          onClick={() => navigate(path)}
                          style={{
                            display: 'flex', alignItems: 'center', gap: 6,
                            padding: '5px 12px',
                            border: 'none',
                            borderRadius: 6,
                            background: isActive ? '#e0e7ff' : 'transparent',
                            color: isActive ? '#1e1b4b' : '#64748b',
                            fontWeight: isActive ? 600 : 500,
                            fontSize: '0.8125rem',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            transition: 'background 120ms ease, color 120ms ease',
                          }}
                          onMouseEnter={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = '#f1f5f9';
                          }}
                          onMouseLeave={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent';
                          }}
                        >
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Observability sub-nav */}
                {activeView === 'observability' && (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 2,
                    padding: '0 4px',
                    borderBottom: '1px solid #e2e8f0',
                    background: '#f8fafc',
                  }}>
                    {([
                      ['/observability',         'Dashboard', (p: string) => p === '/observability'],
                      ['/observability/nodes',   'Nodes',     (p: string) => p === '/observability/nodes'],
                      ['/observability/events',  'Events',    (p: string) => p === '/observability/events'],
                      ['/observability/metrics', 'Metrics',   (p: string) => p === '/observability/metrics'],
                    ] as const).map(([path, label, isActiveFn]) => {
                      const isActive = isActiveFn(location.pathname);
                      return (
                        <button
                          key={path}
                          onClick={() => navigate(path)}
                          style={{
                            padding: '6px 12px',
                            border: 'none',
                            borderBottom: isActive ? '2px solid #646cff' : '2px solid transparent',
                            background: 'none',
                            color: isActive ? '#0f172a' : '#64748b',
                            fontWeight: isActive ? 600 : 400,
                            fontSize: '0.8125rem',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Route content — rendered by React Router. Wrapped in a
              padded container so the tab bar above stays flush to the
              header but the page content below has breathing room. */}
          <div style={{ padding: '1rem 2rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem', flex: 1, minHeight: 0 }}>
            <ApiDegradedBanner health={apiHealth} />
            <ErrorBoundary name="RouteContent">
              <Suspense fallback={<div>Loading...</div>}>
                <Outlet context={{ dockedVideoDocId, setDockedVideoDocId } satisfies DockVideoContext} />
              </Suspense>
            </ErrorBoundary>
          </div>

          {/* Docked-video document — stays mounted across navigation to preserve IVS connection.
              Only rendered when user is NOT on the docked doc's route; otherwise the primary
              Outlet owns that doc's mount (avoids double-mount / conflicting portals). */}
          {dockedVideoDocId && location.pathname !== `/documents/${dockedVideoDocId}` && (
            <ErrorBoundary name="DockedVideoEditor">
              <Suspense fallback={<div>Loading...</div>}>
              <div style={{ display: 'none' }}>
                <DocumentEditorPage
                  documentId={dockedVideoDocId}
                  ws={ws}
                  userId={userId}
                  displayName={displayName}
                  onMessage={onMessage}
                  activityPublish={activityPublish}
                  activityEvents={activityEvents}
                  onBack={() => navigate('/documents')}
                  isVideoDocked
                  onDockVideo={() => setDockedVideoDocId(dockedVideoDocId)}
                  onUndockVideo={() => setDockedVideoDocId(null)}
                />
              </div>
              </Suspense>
            </ErrorBoundary>
          )}

        </div>
      </div>

      {/* Dev Tools slide-out panel */}
      {showDevTools && (
        <div style={{
          position: 'fixed',
          top: 53,
          right: 0,
          bottom: 0,
          width: 480,
          background: '#ffffff',
          borderLeft: '1px solid #e2e8f0',
          boxShadow: '-4px 0 12px rgba(0,0,0,0.08)',
          zIndex: 900,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0.75rem 1rem',
            borderBottom: '1px solid #e2e8f0',
          }}>
            <span style={{ fontSize: '0.875rem', fontWeight: 600, color: '#0f172a' }}>
              Dev Tools
            </span>
            <button
              onClick={() => setShowDevTools(false)}
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontSize: '1.25rem',
                color: '#94a3b8',
                lineHeight: 1,
                padding: '0 4px',
              }}
            >
              x
            </button>
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: '1rem' }}>
            <ErrorDisplay error={lastError} />
            <ErrorPanel errors={errors} />
            <TabbedEventLog entries={logEntries} />
            <div
              style={{
                fontSize: '0.75rem',
                color: '#94a3b8',
                fontFamily: 'monospace',
                marginTop: '0.5rem',
              }}
            >
              clientId: {clientId ?? '—'} | sessionToken: {sessionToken ? sessionToken.slice(0, 8) + '…' : '—'}
            </div>
          </div>
        </div>
      )}

      {/* New document modal — triggered from toolbar button */}
      <NewDocumentModal
        open={showNewDocModal}
        onClose={() => setShowNewDocModal(false)}
        onCreate={(meta) => {
          createDocument(meta);
          setShowNewDocModal(false);
        }}
      />

      {/* Global keyboard shortcut help overlay — opened by pressing `?` */}
      <ShortcutsHelp
        open={showShortcuts}
        onClose={() => setShowShortcuts(false)}
      />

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
        sendMessage={sendMessage}
        onMessage={onMessage}
        lobbyName={hangout.lobbyName}
        targetUserIds={hangout.targetUserIds}
        targetDisplayNames={hangout.targetDisplayNames}
        audioOnly={hangout.audioOnly}
        isJoiner={hangout.isJoiner}
        onCalleeNoAnswer={(label) => toast(`${label || 'They'} didn't answer`, { type: 'info' })}
        onCalleeDeclined={(label) => toast(`${label || 'They'} declined`, { type: 'info' })}
        onSessionError={(msg) => {
          // Friendlier wording for the common case.
          const friendly = msg.includes('getUserMedia')
            ? 'Camera or microphone access denied. Check browser permissions.'
            : msg;
          toast(friendly, { type: 'error' });
        }}
        {...({ mode: hangout.mode } as { mode?: 'dm' | 'room' })}
      />

      {/* Incoming-call banner — listens for `service:'call'` invites. Click
          Join opens HangoutOverlay against the invite's lobby (findOrCreate
          drops the joiner into the SAME SFU channel as the caller). */}
      <IncomingCallToast
        onMessage={onMessage}
        sendMessage={sendMessage}
        localUserId={userId}
        onJoin={(lobbyName) => openHangout(lobbyName, [] /* we're joining, not calling */, [], false, true /* isJoiner */)}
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
        openHangout={openHangout}
        hangoutOpen={hangout.open}
      />
    </div>
  );
}

/**
 * Self-contained controller for the resume dialog — keeps the hook +
 * dialog binding in one place so the AppLayout body stays readable.
 * The controller doesn't render anything when there's no resumable call,
 * so it's safe to mount unconditionally.
 */
function ResumeCallController({
  idToken,
  userId,
  onMessage,
  openHangout,
  hangoutOpen,
}: {
  idToken: string | null;
  userId: string | null;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  openHangout: (
    lobbyName?: string,
    targetUserIds?: string[],
    targetDisplayNames?: string[],
    audioOnly?: boolean,
    isJoiner?: boolean,
  ) => void;
  hangoutOpen: boolean;
}) {
  const { activeCall, durationMs, dismiss } = useActiveCallResume({
    idToken,
    localUserId: userId,
    onMessage,
  });

  // Resolve a friendly caller label using the same UUID-suppression rule
  // HangoutOverlay applies elsewhere — never leak a raw cognitoSub into
  // the dialog body. Inlined here (vs lifting to ui-components) because
  // the UUID heuristic is gateway-FE specific; the dialog itself accepts
  // already-resolved names.
  const callerLabel = safeResumeName(activeCall?.callerName, activeCall?.callerId);

  // Build participant list — index-paired userIds + names from the API.
  // Filter out any names that look like raw UUIDs (defensive — the
  // gateway should already have done this; this is belt-and-suspenders).
  const participants = activeCall
    ? activeCall.participantUserIds.map((uid, i) => {
        const rawName = activeCall.participantNames?.[i] ?? uid;
        return {
          userId: uid,
          name: safeResumeName(rawName, uid),
        };
      })
    : [];

  // Suppress the dialog while the hangout overlay is already open (e.g.
  // the user accepted via toast before the fetch settled).
  const shouldShow = !!activeCall && !hangoutOpen;

  return (
    <ResumeCallDialog
      open={shouldShow}
      onClose={dismiss}
      onReconnect={() => {
        if (!activeCall) return;
        // Reuse the existing IncomingCallToast Join path — same shape
        // openHangout(lobbyName, [], [], false, isJoiner=true) so we
        // land in the SAME SFU channel as the surviving peer.
        openHangout(activeCall.lobbyName, [], [], false, true);
        dismiss();
      }}
      callerName={callerLabel}
      lobbyName={activeCall?.lobbyName ?? ''}
      elapsedMs={durationMs}
      participants={participants}
    />
  );
}

/**
 * Mirror of HangoutOverlay.safeDisplayName, scoped to resume-dialog
 * use. Suppresses raw UUIDs in favor of a "Someone" fallback so the
 * dialog body never reads "You were in a call with 7f3e2a1b-...".
 */
const _RESUME_UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
function safeResumeName(name: string | null | undefined, fallbackId: string | null | undefined): string {
  if (name && !_RESUME_UUID_RX.test(name)) return name;
  if (fallbackId && !_RESUME_UUID_RX.test(fallbackId)) return fallbackId;
  return 'Someone';
}
