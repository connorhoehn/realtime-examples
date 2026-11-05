import { WorkGraphWorkspaceProvider } from '../work-graph/workspace';
import { workGraphCacheIdentity } from '../work-graph/cacheIdentity';
// frontend/src/app/App.tsx
import { useRef, useState, useCallback, useContext, useEffect, useMemo, lazy, Suspense } from 'react';
import { shareTokenFromPath } from '../pages/sharePath';
import {
  Stack,
  Breadcrumbs,
  Button,
  LoadingState,
  ErrorState,
  ToastProvider,
  useToast,
} from '@connorhoehn/ui-components/shared';
import { Routes, Route, Navigate, useLocation, useParams, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import type { DockVideoContext } from '../components/AppLayout';
import { useAuth } from '../hooks/useAuth';
import { useWebSocket } from '../hooks/useWebSocket';
import { useCursors } from '../hooks/useCursors';
import { useCRDT } from '@connorhoehn/realtime-modules/client';
import { parseDocument } from 'distributed-core/applications/document';
import { useReactions } from '../hooks/useReactions';
import { useActivityBus } from '../hooks/useActivityBus';
import { useCellDiscovery } from '../hooks/useCellDiscovery';
import { getGatewayConfig } from '../config/gateway';
import { LoginForm } from '../components/LoginForm';
import { SignupForm } from '../components/SignupForm';
import { AppLayout } from '../components/AppLayout';
import { WebSocketProvider } from '../contexts/WebSocketContext';
import { IdentityProvider } from '../contexts/IdentityContext';
import { PresenceBridge } from '../contexts/PresenceContext';
import { ChatBridge } from '../contexts/ChatContext';
import { GatewayBridgeProvider } from '../contexts/GatewayBridgeContext';
import { NotificationsProvider } from '../contexts/NotificationsContext';
import { useDocumentsDomain } from '../providers/DocumentsDomainProvider';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { useStickyEditOffer } from '../components/doc-editor/presentationDocument';
import { useDeckRecordings, useDeckRowSummaries } from '../components/doc-editor/deckApi';
import { presentationOpenPath, presentationSourceCandidates, useCreatePresentation } from '../components/doc-editor/useCreatePresentation';
import { carryDevIdentity, useCarryDevIdentity, useNavigateWithIdentity } from '../utils/devIdentityLink';
import { useInboxItems } from '../hooks/useInboxItems';
import { useRooms } from '../hooks/useRooms';
import { DocumentExplorer } from '../components/doc-editor/explorer/DocumentExplorer';
import { EditorShellBindingContext, WORKBENCH_PANEL_ID, WorkbenchStoreContext, useDocumentEditorShellBinding } from '../components/doc-editor/editorShellBinding';
import { useDocumentAsideOptional } from '../components/doc-editor/explorer/documentAside';
import { LVSProvider } from '@connorhoehn/lvs-react';
import { ThemeProvider } from '../contexts/ThemeContext';
import { MediaEffectsProvider } from '../contexts/MediaEffectsContext';
import { JudgmentApiProvider } from '@connorhoehn/ui-components/pipelines';
import { judgmentApi } from '../api/judgments';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useDocuments } from '../hooks/useDocuments';
import type { LogEntry } from '../components/TabbedEventLog';
import type { ConnectionState, GatewayMessage, GatewayError } from '../types/gateway';
import type { UseAuthReturn } from '../hooks/useAuth';

// The field renderer registry (`../renderers`) is not imported here: it pulls the
// ui-components root barrel (its scalar and reader renderers are root-only), and an
// eager import put that whole barrel in the entry chunk. Every module that reads the
// registry imports the barrel itself, so it loads with the lazy route that needs it,
// and the barrel registers the user-defined field types once the base types exist.
import { MediaCatalogPage } from '../pages/MediaCatalogPage';

// Dev-only: expose a pipeline demo data seeder on `window.__pipelineDemo` so
// developers can populate sample pipelines + run history from the browser
// console without leaving the app. Stripped from production builds via the
// `import.meta.env.DEV` gate (Vite sets this to `false` for `npm run build`).
if (import.meta.env.DEV) {
  void import('../components/pipelines/persistence/seedDemoData').then((mod) => {
    type DemoApi = {
      seed: typeof mod.seedDemoData;
      clear: typeof mod.clearDemoData;
    };
    (window as unknown as { __pipelineDemo?: DemoApi }).__pipelineDemo = {
      seed: mod.seedDemoData,
      clear: mod.clearDemoData,
    };
    // eslint-disable-next-line no-console
    console.info(
      '[pipelineDemo] window.__pipelineDemo.seed() / .clear() available',
    );
  });
}

// Lazy-loaded views
// Loaded on demand: the share page carries the recording player and the deck
// editor the rich composer; neither belongs in the entry chunk.
const SharedRecordingPage = lazy(() => import('../pages/SharedRecordingPage'));
const PresentationDocumentPage = lazy(() => import('../components/doc-editor/PresentationDocumentPage'));
const PanelsView = lazy(() => import('../components/PanelsView'));
const BigBrotherPanel = lazy(() => import('../components/BigBrotherPanel').then(m => ({ default: m.BigBrotherPanel })));
const DocumentEditorPage = lazy(() => import('../components/doc-editor/DocumentEditorPage'));
const DocumentListPage = lazy(() => import('../components/doc-editor/DocumentListPage'));
const AllDocumentsComposer = lazy(() => import('../components/doc-editor/useAllDocumentsComposer'));
const InboxPage = lazy(() => import('../components/inbox/InboxPage'));
// De-forked 2026-09-07: the app carried its own copy of this page only
// because ui-components/doc-types was not a build entry and had no import
// path. It is one now (uic 2.184.0), and the library's version is the
// better one -- design tokens instead of inline hex, forms/ composites
// instead of raw <input>.
const DocumentTypesPage = lazy(() => import('@connorhoehn/ui-components/doc-types').then(m => ({ default: m.DocumentTypesPage })));
const FieldTypesPage = lazy(() => import('../components/field-types/FieldTypesPage'));
const PipelinesPage = lazy(() => import('../components/pipelines/PipelinesPage'));
const PipelineEditorPage = lazy(() => import('../components/pipelines/PipelineEditorPage'));
const PipelineRunReplayPage = lazy(() => import('../components/pipelines/PipelineRunReplayPage'));
const PipelineRunComparePage = lazy(() => import('../components/pipelines/PipelineRunComparePage'));
const PipelineRunDiffPage = lazy(() => import('../components/pipelines/PipelineRunDiff'));
const PipelineRunsPage = lazy(() => import('../components/pipelines/PipelineRunsPage'));
const PipelineStatsPage = lazy(() => import('../components/pipelines/PipelineStatsPage'));
const PendingApprovalsPage = lazy(() => import('../components/pipelines/PendingApprovalsPage'));
const AllRunsPage = lazy(() => import('../components/pipelines/AllRunsPage'));
const DLQInspector = lazy(() => import('../components/pipelines/DLQInspector'));
const PipelineMetrics = lazy(() => import('../components/pipelines/PipelineMetrics'));
const ChatDemoPage = lazy(() => import('../pages/ChatDemoPage').then(m => ({ default: m.ChatDemoPage })));
const CapabilityDemoPage = lazy(() => import('../pages/CapabilityDemoPage').then(m => ({ default: m.CapabilityDemoPage })));
const CollabDocDemoPage = lazy(() => import('../pages/CollabDocDemoPage').then(m => ({ default: m.CollabDocDemoPage })));
const DiagramBoardPage = lazy(() => import('../pages/DiagramBoardPage').then(m => ({ default: m.DiagramBoardPage })));
const PipelineDemoPage = lazy(() => import('../pages/PipelineDemoPage').then(m => ({ default: m.PipelineDemoPage })));
const HangoutDemoPage = lazy(() => import('../pages/HangoutDemoPage').then(m => ({ default: m.HangoutDemoPage })));
const LvsPortHangoutRoom = lazy(() => import('../components/hangout/lvs-port/HangoutRoom').then(m => ({ default: m.HangoutRoom })));
const RecordingsPage = lazy(() => import('../pages/RecordingsPage').then(m => ({ default: m.RecordingsPage })));
const CallsPage = lazy(() => import('../pages/CallsPage').then(m => ({ default: m.CallsPage })));
const ContactsPage = lazy(() => import('../pages/ContactsPage').then(m => ({ default: m.ContactsPage })));
const MessagesPage = lazy(() => import('../pages/MessagesPage').then(m => ({ default: m.MessagesPage })));
const WorkGraphFullPage = lazy(() => import('../work-graph/WorkGraphFullPage').then(m => ({ default: m.WorkGraphFullPage })));
const ComputeCapabilitySessionPage = lazy(() => import('../work-graph/ComputeCapabilitySessionPage').then(m => ({ default: m.ComputeCapabilitySessionPage })));
const SocialPanel = lazy(() => import('../components/SocialPanel').then(m => ({ default: m.SocialPanel })));
const RoomsPage = lazy(() => import('../pages/RoomsPage').then(m => ({ default: m.RoomsPage })));
const RoomAdminPage = lazy(() => import('../pages/RoomAdminPage').then(m => ({ default: m.RoomAdminPage })));

// ---------------------------------------------------------------------------
// Identity helper
// ---------------------------------------------------------------------------

/**
 * Decodes the Cognito ID token to extract a human-readable display name.
 * Falls back to the email prefix, then 'anonymous' if nothing is available.
 */
function decodeDisplayName(idToken: string | null, email: string | null): string {
  if (idToken) {
    try {
      const payload = JSON.parse(atob(idToken.split('.')[1])) as Record<string, unknown>;
      if (typeof payload.given_name === 'string' && payload.given_name) {
        const last = typeof payload.family_name === 'string' ? ` ${payload.family_name}` : '';
        return `${payload.given_name}${last}`;
      }
    } catch { /* ignore decode errors */ }
  }
  if (email) return email.split('@')[0];
  return 'anonymous';
}

/**
 * Decodes the Cognito ID token's `picture` claim for a profile avatar URL.
 * Returns undefined when not present — Avatar falls back to initials.
 */
function decodeAvatarUrl(idToken: string | null): string | undefined {
  if (!idToken) return undefined;
  try {
    const payload = JSON.parse(atob(idToken.split('.')[1])) as Record<string, unknown>;
    return typeof payload.picture === 'string' && payload.picture ? payload.picture : undefined;
  } catch {
    return undefined;
  }
}

export function App() {
  const auth = useAuth();
  const [showSignup, setShowSignup] = useState(false);

  // A share link is PUBLIC, and it has to be answered before anything else.
  //
  // Every branch below this one — the loading screen, the login form, the
  // whole router — assumes a signed-in user. That is right for the rest of
  // the app and wrong for exactly this URL: platform-api serves
  // `/api/recordings/share/:token/playback` without authentication on
  // purpose, because a share link exists to reach someone who was not in the
  // call and may not have an account. Rendering the login form at them makes
  // the unauthenticated endpoint unreachable by the only people it is for.
  //
  // Checked against `location.pathname` rather than a <Route>, because
  // <Routes> is mounted several branches further down and this decision has
  // to happen above all of them.
  const shareToken = shareTokenFromPath(window.location.pathname);
  if (shareToken) {
    return (
      <Suspense fallback={<LoadingState label="Loading recording..." testId="app-loading-shared-recording" />}>
        <SharedRecordingPage shareToken={shareToken} />
      </Suspense>
    );
  }

  // Loading: session restore in progress
  if (auth.status === 'loading') {
    return <LoadingState label="Restoring session..." testId="app-restoring-session" />;
  }

  // Unauthenticated: show login or signup form
  if (auth.status === 'unauthenticated') {
    return showSignup ? (
      <SignupForm
        status={auth.status}
        error={auth.error}
        onSignUp={auth.signUp}
        onSwitchToLogin={() => setShowSignup(false)}
      />
    ) : (
      <LoginForm
        status={auth.status}
        error={auth.error}
        onSignIn={auth.signIn}
        onSwitchToSignup={() => setShowSignup(true)}
      />
    );
  }

  // Authenticated: load gateway config and render demo
  let config;
  try {
    config = getGatewayConfig();
  } catch (err) {
    return (
      <ErrorState
        title="Setup Required"
        description={
          <>
            <pre className="whitespace-pre-wrap rounded bg-[var(--color-danger-bg,#fef2f2)] p-4 text-left">
              {err instanceof Error ? err.message : String(err)}
            </pre>
            <p>Copy <code>frontend/.env.example</code> to <code>frontend/.env</code> and fill in your values.</p>
          </>
        }
        testId="app-setup-required"
      />
    );
  }

  // Override cognitoToken with the live idToken from Cognito auth.
  // auth.idToken is guaranteed non-null here (status === 'authenticated').
  const authenticatedConfig = { ...config, cognitoToken: auth.idToken! };

  // Cell phase-2 GATE #1: resolve the owning cell BEFORE connecting. When
  // VITE_CELL_RESOLVER_URL is set, <CellResolvedGatewayDemo> asks the
  // cell-router which cell owns this user's org and connects directly to it;
  // when unset, it is a transparent pass-through (static VITE_WS_URL).
  return <CellResolvedGatewayDemo config={authenticatedConfig} auth={auth} />;
}

/**
 * Resolves the owning cell's WebSocket url via the cell-router (using the
 * existing socket-provider `url` channel — config.wsUrl), then renders the
 * gateway with that resolved url. Shows a brief connecting state while the
 * router answers. Back-compat: with no resolver configured this resolves
 * synchronously to the static url and renders <GatewayDemo> immediately.
 */
function CellResolvedGatewayDemo({
  config,
  auth,
}: {
  config: ReturnType<typeof getGatewayConfig>;
  auth: UseAuthReturn;
}) {
  const discovery = useCellDiscovery({
    cellResolverUrl: config.cellResolverUrl,
    staticWsUrl: config.wsUrl,
    idToken: auth.idToken,
  });

  if (discovery.status === 'resolving') {
    return <LoadingState label="Connecting to your cell..." testId="app-connecting-cell" />;
  }

  // Hand the resolved cell url to the socket layer via the EXISTING wsUrl
  // channel (useWebSocket reads config.wsUrl → library `url` prop).
  const resolvedConfig = { ...config, wsUrl: discovery.wsUrl };
  return <GatewayDemo config={resolvedConfig} auth={auth} />;
}

function GatewayDemo({
  config,
  auth,
}: {
  config: ReturnType<typeof getGatewayConfig>;
  auth: UseAuthReturn;
}) {
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [errors, setErrors] = useState<GatewayError[]>([]);

  // Derive a human-readable display name from the Cognito ID token.
  // config.cognitoToken is auth.idToken (guaranteed non-null for authenticated users).
  const displayName = decodeDisplayName(config.cognitoToken ?? null, auth.email);
  const avatarUrl = decodeAvatarUrl(config.cognitoToken ?? null);

  // Feature hook message handler registry.
  // Each feature hook registers/unregisters its own handler via the onMessage
  // prop passed below. All registered handlers are called for every incoming
  // message, then the raw message is appended to the dev log.
  const featureHandlers = useRef<Array<(msg: GatewayMessage) => void>>([]);

  const wsReturn = useWebSocket({
    config,
    onMessage: (msg) => {
      featureHandlers.current.forEach((h) => {
        try { h(msg); } catch (err) { console.error('[message-bus] Handler error:', err); }
      });

      // Log received message to EventLog
      const entry: LogEntry = {
        id: `${Date.now()}-${Math.random()}`,
        direction: 'received',
        message: msg,
        timestamp: new Date().toISOString(),
      };
      setLogEntries((prev) => [...prev, entry].slice(-200));

      // Accumulate errors from error messages
      if (msg.type === 'error' && msg.error) {
        const err = msg.error as GatewayError;
        setErrors((prev) => [err, ...prev]);
      }
    },
  });

  const {
    connectionState,
    lastError,
    currentChannel,
    clientId,
    sessionToken,
    switchChannel,
    sendMessage,
    disconnect,
    reconnect,
  } = wsReturn;

  // Track lastError from useWebSocket in the errors state.
  // Use a state variable (not a ref) to detect changes during render, avoiding
  // both react-hooks/set-state-in-effect and react-hooks/refs violations.
  const [prevLastError, setPrevLastError] = useState<GatewayError | null>(null);
  if (lastError && lastError !== prevLastError) {
    setPrevLastError(lastError);
    setErrors((prev) => [lastError, ...prev]);
  }

  // Logged send wrapper: logs outbound messages to EventLog before forwarding
  const loggedSendMessage = useCallback((msg: Record<string, unknown>) => {
    sendMessage(msg);
    const entry: LogEntry = {
      id: `${Date.now()}-${Math.random()}`,
      direction: 'sent',
      message: msg,
      timestamp: new Date().toISOString(),
    };
    setLogEntries((prev) => [...prev, entry].slice(-200));
  }, [sendMessage]);

  // Stable onMessage registrar passed to feature hooks.
  // Push handler on register; filter it out on unregister.
  const onMessage = useCallback((handler: (msg: GatewayMessage) => void) => {
    featureHandlers.current.push(handler);
    return () => {
      featureHandlers.current = featureHandlers.current.filter((h) => h !== handler);
    };
  }, []);

  // Rooms for the /dashboard BigBrotherPanel — same GET /api/rooms hydrate
  // SocialNotifications and the document-share picker already use. Not
  // `hangoutRooms` (AppLayout/useHangoutDomain): that's a different shape
  // from realtime-modules' useHangoutRooms, while BigBrotherPanel's `rooms`
  // prop is typed as `RoomItem[]` from this hook.
  const { rooms: dashboardRooms } = useRooms({ idToken: auth.idToken, onMessage });

  // AUTH-09: When cognitoToken changes (silent refresh), reconnect so the
  // gateway receives the updated JWT. prevTokenRef skips the initial mount.
  const prevTokenRef = useRef(config.cognitoToken);
  useEffect(() => {
    if (prevTokenRef.current !== config.cognitoToken && connectionState === 'connected') {
      prevTokenRef.current = config.cognitoToken;
      reconnect();
    } else {
      prevTokenRef.current = config.cognitoToken;
    }
  }, [config.cognitoToken, connectionState, reconnect]);

  // Cognito sub from the JWT. Included in presence metadata so other clients
  // can target this user with a direct call invite (sidebar 📞 button → gateway
  // call-service's targetUserId path).
  const cognitoSub = useMemo<string | null>(() => {
    if (!auth.idToken) return null;
    try {
      const payload = JSON.parse(
        atob(auth.idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
      ) as Record<string, unknown>;
      return typeof payload.sub === 'string' ? payload.sub : null;
    } catch { return null; }
  }, [auth.idToken]);

  // Presence now rides the library usePresence via <PresenceBridge> mounted
  // inside <GatewayBridgeProvider> below (the library hook needs GatewayContext;
  // App's prop-drilled connection is bridged onto it). Call sites read presence
  // from usePresenceContext(); the options carry the gateway-specific extras
  // (heartbeat, REST snapshot, optimistic self-seed, typing) the adapter layers.
  const presenceOptions = useMemo(
    () => ({
      sendMessage: loggedSendMessage,
      onMessage,
      currentChannel,
      connectionState,
      displayName,
      userId: cognitoSub,
      // Seed self into the roster so #general doesn't appear empty on first
      // connect (server's snapshot reply races our `set`).
      clientId,
      idToken: auth.idToken,
      // Published into presence metadata so rosters/pickers render real
      // avatars (previously only the chat options carried this).
      avatarUrl,
    }),
    [loggedSendMessage, onMessage, currentChannel, connectionState, displayName, cognitoSub, clientId, auth.idToken, avatarUrl],
  );

  const {
    cursors,
    localCursor,
    activeMode,
    sendFreeformUpdate,
    sendTableUpdate,
    sendTextUpdate,
    sendCanvasUpdate,
    switchMode,
  } = useCursors({
    sendMessage: loggedSendMessage,
    onMessage,
    currentChannel,
    connectionState,
    clientId,
    displayName,
  });

  const { content, applyLocalEdit, hasConflict, dismissConflict } = useCRDT({
    sendMessage: loggedSendMessage,
    onMessage,
    currentChannel,
    connectionState,
  });

  // Chat now rides the library useChat via <ChatBridge> mounted inside
  // <GatewayBridgeProvider> below; call sites read it from useChatContext().
  const chatOptions = useMemo(
    () => ({
      sendMessage: loggedSendMessage,
      onMessage,
      currentChannel,
      connectionState,
      displayName,
      avatarUrl,
    }),
    [loggedSendMessage, onMessage, currentChannel, connectionState, displayName, avatarUrl],
  );

  const { activeReactions, react } = useReactions({
    sendMessage: loggedSendMessage,
    onMessage,
    currentChannel,
    connectionState,
  });

  const activityBus = useActivityBus({
    sendMessage: loggedSendMessage,
    onMessage,
    connectionState,
    userId: clientId ?? 'anonymous',
    displayName,
  });

  // Shared props for AppLayout (the layout route)
  const layoutProps = {
    currentChannel,
    onSwitchChannel: switchChannel,
    onDisconnect: disconnect,
    onReconnect: reconnect,
    activeReactions,
    logEntries,
    errors,
    lastError,
    activityEvents: activityBus.events,
    activityPublish: activityBus.publish,
    activityIsLive: activityBus.isLive,
  };

  return (
    <WebSocketProvider value={{
      connectionState,
      sendMessage: loggedSendMessage,
      onMessage,
      ws: wsReturn,
      clientId,
      sessionToken,
    }}>
      <IdentityProvider value={{
        // userId MUST be the stable identity (cognitoSub) — same value the
        // gateway derives from the JWT sub and that presence broadcasts in
        // `metadata.userId`. NEVER fall back to clientId (per-WS UUID) here:
        // that produces mixed-format dm: lobby names like
        // `dm:<uuid>:dev-frank` because the caller's "me" is a UUID but the
        // target read from presence is a stable cognitoSub. Both must be in
        // the same identifier namespace for findOrCreate dedup to match.
        userId: cognitoSub ?? 'anonymous',
        displayName,
        userEmail: auth.email,
        idToken: auth.idToken,
        onSignOut: auth.signOut,
      }}>
        <GatewayBridgeProvider
          sendMessage={loggedSendMessage}
          onMessage={onMessage}
          ws={wsReturn}
          // The REST origin is derived from the socket URL, so a cell-resolved
          // connection asks the cell it is actually on.
          wsUrl={config.wsUrl}
          idToken={auth.idToken}
        >
        <PresenceBridge options={presenceOptions}>
        <ChatBridge options={chatOptions}>
        {/* One notification store for the whole app. Two independent
            useNotifications() instances (nav badge + DM list) could not see
            each other's mark-as-read — see NotificationsContext. */}
        <NotificationsProvider>
          {/*
            LVSProvider configures @connorhoehn/lvs-react's WHIP/WHEP hooks.
            useLVSHangout (consumed by HangoutOverlay/HangoutDemoPage/VideoCallPanel)
            internally overrides getAuthToken with the platform-api participant JWT
            it receives via stageToken. The empty default here is a sentinel for
            unauthenticated subscribers of public channels (if any).
          */}
          <LVSProvider
            baseUrl={import.meta.env.VITE_VIDEO_ENDPOINT || 'http://localhost:3901'}
            getAuthToken={() => ''}
          >
          {/* One camera-effects engine for every call surface (green room
              preview, in-call tray, publish path) — see MediaEffectsContext. */}
          <MediaEffectsProvider>
          <ThemeProvider>
          <ToastProvider>
          <JudgmentApiProvider value={judgmentApi}>
          <WorkGraphWorkspaceProvider key={workGraphCacheIdentity(cognitoSub ?? 'anonymous', auth.idToken)}>
          <Routes>
            <Route element={<AppLayout {...layoutProps} />}>
              <Route path="/previews" element={
                <ErrorBoundary name="PanelsView">
                  <PanelsView
                    connectionState={connectionState}
                    onReact={react}
                    cursors={cursors}
                    localCursor={localCursor}
                    activeMode={activeMode}
                    onModeChange={switchMode}
                    onFreeformMove={sendFreeformUpdate}
                    onTableClick={sendTableUpdate}
                    onTextChange={sendTextUpdate}
                    onCanvasMove={sendCanvasUpdate}
                    crdtContent={content}
                    applyLocalEdit={applyLocalEdit}
                    hasConflict={hasConflict}
                    onDismissConflict={dismissConflict}
                    idToken={auth.idToken}
                    sendMessage={loggedSendMessage}
                    onMessage={onMessage}
                  />
                </ErrorBoundary>
              } />
              {/* The conversation surface. Channels, DMs and past calls are
                  one section because they are one thing to the server: a room
                  carries `type: 'standalone' | 'group' | 'dm'`, and the old
                  split into /social + /messages + /recordings was three UIs
                  over that single primitive.

                  The bare /social lands on Channels rather than rendering
                  anything of its own — a section root that shows a fourth
                  variant of the same list is just another thing to keep in
                  sync. */}
              <Route path="/social" element={<Navigate to="/social/chat" replace />} />
              {/* Channels and DMs were two destinations above ONE merged list,
                  so the tabs contradicted the sidebar they sat on top of. They
                  are one route now; both old paths redirect. */}
              <Route path="/social/channels" element={<Navigate to="/social/chat" replace />} />
              <Route path="/social/dms" element={<Navigate to="/social/chat" replace />} />
              {/* The chat surface is MessagesPage — the one built on the CHAT
                  transport (useChat + the conversations index), which is what
                  actually carries DMs, history, mentions and attachments.

                  SocialTabContent used to serve this route and looked broken
                  for a structural reason: its ChatRoom renders `usePosts`, the
                  social FEED api. Different store, different data, no chat
                  history — so the panel showed "No messages yet" over threads
                  that were full. Two chat surfaces, one of them wired to the
                  wrong backend, is the duplication that made this page feel
                  weird; it is resolved by having one.

                  SocialTabContent remains for the rooms/posts surface it was
                  actually written for. */}
              <Route path="/social/chat" element={
                <ErrorBoundary name="Messages">
                  <MessagesPage />
                </ErrorBoundary>
              } />
              <Route path="/social/work-graph/compute/:personId/:requestKey/:sessionId" element={
                <ErrorBoundary name="ComputeSession">
                  <ComputeCapabilitySessionPage />
                </ErrorBoundary>
              } />
              <Route path="/social/work-graph/:personId" element={
                <ErrorBoundary name="WorkGraph">
                  <WorkGraphFullPage />
                </ErrorBoundary>
              } />
              {/* The open conversation is in the path, so a chat is a place you
                  can link to and come back to — not state a click left behind. */}
              <Route path="/social/chat/dm/:peers" element={
                <ErrorBoundary name="Messages">
                  <MessagesPage />
                </ErrorBoundary>
              } />
              <Route path="/social/chat/c/*" element={
                <ErrorBoundary name="Messages">
                  <MessagesPage />
                </ErrorBoundary>
              } />
              {/* Older links carried the raw channel id; still honoured. */}
              <Route path="/social/chat/:conversation" element={
                <ErrorBoundary name="Messages">
                  <MessagesPage />
                </ErrorBoundary>
              } />
              <Route path="/social/rooms" element={<Navigate to="/social/chat" replace />} />
              <Route path="/dashboard" element={
                <BigBrotherPanel
                  rooms={dashboardRooms}
                  activityEvents={activityBus.events}
                  activityIsLive={activityBus.isLive}
                />
              } />
              {/* Every document route lives inside the explorer frame — the
                  rail (tree + counted Views) stays put while the pane shows
                  the list, the inbox or an editor. See DocumentExplorer. */}
              <Route element={
                <DocumentExplorerRoute
                  idToken={auth.idToken}
                  userId={clientId ?? 'anonymous'}
                  personId={cognitoSub ?? 'anonymous'}
                  displayName={displayName}
                  activityEvents={activityBus.events}
                />
              }>
                <Route path="/documents" element={
                  <DocumentListRoute
                    sendMessage={loggedSendMessage}
                    onMessage={onMessage}
                    connectionState={connectionState}
                    userId={cognitoSub ?? 'anonymous'}
                    idToken={auth.idToken}
                  />
                } />
                {/* Declared before `/documents/:documentId` for readability only
                    — the router ranks a static segment above a dynamic one
                    regardless of order, so `inbox` can never be read as a
                    document id. */}
                <Route path="/documents/inbox" element={
                  <ErrorBoundary name="Inbox">
                    <InboxRoute
                      idToken={auth.idToken}
                      userId={clientId ?? 'anonymous'}
                      displayName={displayName}
                      activityEvents={activityBus.events}
                      sendMessage={loggedSendMessage}
                      onMessage={onMessage}
                      connectionState={connectionState}
                    />
                  </ErrorBoundary>
                } />
                <Route path="/documents/templates" element={
                  <ErrorBoundary name="Templates"><DocumentTypesRoute idToken={auth.idToken} /></ErrorBoundary>
                } />
                <Route path="/documents/data-types" element={
                  <ErrorBoundary name="Data types"><DocumentSettingsFrame title="Data types"><FieldTypesPage /></DocumentSettingsFrame></ErrorBoundary>
                } />
                <Route path="/documents/:documentId" element={
                  <ErrorBoundary name="DocumentEditor">
                    <DocumentEditorRoute
                      ws={wsReturn}
                      userId={clientId ?? 'anonymous'}
                      personId={cognitoSub ?? 'anonymous'}
                      displayName={displayName}
                      idToken={auth.idToken}
                      onMessage={onMessage}
                      activityPublish={activityBus.publish}
                      activityEvents={activityBus.events}
                    />
                  </ErrorBoundary>
                } />
              </Route>
              <Route path="/document-types" element={<Navigate to="/documents/templates" replace />} />
              <Route path="/field-types" element={<Navigate to="/documents/data-types" replace />} />

              <Route path="/pipelines" element={
                <ErrorBoundary name="Pipelines">
                  <PipelinesPage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/approvals" element={
                <ErrorBoundary name="PendingApprovals">
                  <PendingApprovalsPage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/runs" element={
                <ErrorBoundary name="AllRuns">
                  <AllRunsPage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/dlq" element={
                <ErrorBoundary name="DLQInspector">
                  <DLQInspector />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/metrics" element={
                <ErrorBoundary name="PipelineMetrics">
                  <PipelineMetrics />
                </ErrorBoundary>
              } />
              {/* The media catalog: what the drive walker has catalogued, one frame per burst. */}
              <Route path="/media" element={
                <ErrorBoundary name="MediaCatalog">
                  <MediaCatalogPage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/:pipelineId" element={
                <ErrorBoundary name="PipelineEditor">
                  <PipelineEditorPage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/:pipelineId/runs" element={
                <ErrorBoundary name="PipelineRunsList">
                  <PipelineRunsPage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/:pipelineId/stats" element={
                <ErrorBoundary name="PipelineStats">
                  <PipelineStatsPage />
                </ErrorBoundary>
              } />
              {/*
                Static `compare` segment must come BEFORE the dynamic `:runId`
                so it isn't shadowed by the catch-all run replay route.
              */}
              <Route path="/pipelines/:pipelineId/runs/compare/:runIdA/:runIdB" element={
                <ErrorBoundary name="PipelineRunCompare">
                  <PipelineRunComparePage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/:pipelineId/compare" element={
                <ErrorBoundary name="PipelineRunDiff">
                  <PipelineRunDiffPage />
                </ErrorBoundary>
              } />
              <Route path="/pipelines/:pipelineId/runs/:runId" element={
                <ErrorBoundary name="PipelineReplay">
                  <PipelineRunReplayPage />
                </ErrorBoundary>
              } />
              <Route path="/chat-demo" element={
                <ErrorBoundary name="ChatDemo">
                  <ChatDemoPage />
                </ErrorBoundary>
              } />
              <Route path="/capability-demo" element={
                <ErrorBoundary name="CapabilityDemo">
                  <CapabilityDemoPage />
                </ErrorBoundary>
              } />
              <Route path="/collab-demo" element={
                <ErrorBoundary name="CollabDocDemo">
                  <CollabDocDemoPage />
                </ErrorBoundary>
              } />
              {/* Collaborative diagramming. `doc:<id>` is the CRDT channel so
                  the board inherits snapshots, presence and authz; the call
                  lobby is `diagram:<id>` so recordings and transcripts key
                  back to the same board. */}
              <Route path="/diagram" element={
                <ErrorBoundary name="DiagramBoard">
                  <DiagramBoardPage />
                </ErrorBoundary>
              } />
              <Route path="/diagram/:diagramId" element={
                <ErrorBoundary name="DiagramBoard">
                  <DiagramBoardPage />
                </ErrorBoundary>
              } />
              <Route path="/pipeline-demo" element={
                <ErrorBoundary name="PipelineDemo">
                  <PipelineDemoPage />
                </ErrorBoundary>
              } />
              <Route path="/hangout-demo" element={
                <ErrorBoundary name="HangoutDemo">
                  <HangoutDemoPage />
                </ErrorBoundary>
              } />
              {/* Direct port of the LVS reference hangout UI — same
                  HangoutPreJoinShell + InCall pattern as
                  live-video-streaming/ui/src/routes/hangout/HangoutRoom.tsx,
                  adapted for gateway identity + auth. Bypasses the
                  call-invite overlay so you can join by URL. */}
              <Route path="/hangout-direct/:arn" element={
                <ErrorBoundary name="LvsPortHangoutRoom">
                  <LvsPortHangoutRoom />
                </ErrorBoundary>
              } />
              <Route path="/rooms" element={
                <ErrorBoundary name="Rooms">
                  <RoomsPage />
                </ErrorBoundary>
              } />
              <Route path="/rooms/:slug/admin" element={
                <ErrorBoundary name="RoomAdmin">
                  <RoomAdminPage />
                </ErrorBoundary>
              } />
              {/* The standalone DM inbox. Still routable for anyone who wants
                  the DM-only view, but no longer a top-level destination — the
                  merged conversation list covers it. */}
              <Route path="/social/inbox" element={
                <ErrorBoundary name="Messages">
                  <MessagesPage />
                </ErrorBoundary>
              } />
              {/* Who you are and who you are connected to.

                  The social section had a conversation surface and a recording
                  archive and no answer to "whose account is this" — the
                  profile card and the follow graph existed, live-wired to
                  platform-api's /api/profiles and /api/social/*, and had no
                  mount since /social/rooms was rebuilt around SocialRoute.
                  It is not a variant of either neighbour: Chat is the message
                  list and Recordings is the archive, and neither shows a bio,
                  a visibility setting, or a follower. */}
              <Route path="/social/profile" element={
                <ErrorBoundary name="SocialProfile">
                  <SocialPanel idToken={auth.idToken} onMessage={onMessage} />
                </ErrorBoundary>
              } />
              <Route path="/social/contacts" element={
                <ErrorBoundary name="Contacts">
                  <ContactsPage />
                </ErrorBoundary>
              } />
              <Route path="/social/calls" element={
                <ErrorBoundary name="Calls">
                  <CallsPage />
                </ErrorBoundary>
              } />
              <Route path="/social/recordings" element={
                <ErrorBoundary name="Recordings">
                  <RecordingsPage />
                </ErrorBoundary>
              } />
              <Route path="/social/recordings/:recordingId" element={
                <ErrorBoundary name="Recordings">
                  <RecordingsPage />
                </ErrorBoundary>
              } />
              {/* The pre-consolidation URLs. Kept as redirects rather than
                  deleted: they are in bookmarks, in links people have already
                  shared, and in the hamburger menu — and a dead link is a
                  worse outcome than a permanent three-line map. */}
              <Route path="/messages" element={<Navigate to="/social/chat" replace />} />
              <Route path="/recordings" element={<Navigate to="/social/recordings" replace />} />
              <Route path="/recordings/:recordingId" element={<LegacyRecordingRedirect />} />

              <Route index element={<Navigate to="/previews" replace />} />
              <Route path="*" element={<Navigate to="/previews" replace />} />
            </Route>
          </Routes>
          </WorkGraphWorkspaceProvider>
          </JudgmentApiProvider>
          </ToastProvider>
          </ThemeProvider>
          </MediaEffectsProvider>
          </LVSProvider>
        </NotificationsProvider>
        </ChatBridge>
        </PresenceBridge>
        </GatewayBridgeProvider>
      </IdentityProvider>
    </WebSocketProvider>
  );
}

// ---------------------------------------------------------------------------
// Route wrapper components — read URL params and provide view-specific props
// ---------------------------------------------------------------------------

/** Carries :recordingId across the /recordings → /social/recordings move. */
function LegacyRecordingRedirect() {
  const { recordingId } = useParams();
  return <Navigate to={`/social/recordings/${recordingId}`} replace />;
}


/**
 * The frame around every document route.
 *
 * Documents and presence come from the domain provider `AppLayout` already
 * mounts, so the rail needs no socket props of its own. The inbox counts are
 * the same query the inbox page runs (`useInboxItems`), so the badge on the
 * rail and the lanes on the page can never disagree.
 */
function DocumentExplorerRoute(props: {
  idToken: string | null;
  userId: string;
  /** The stable identity (`cognitoSub`) — what `createdBy` holds. */
  personId: string;
  displayName: string;
  activityEvents: import('../hooks/useActivityBus').ActivityEvent[];
}) {
  const { documents, presence } = useDocumentsDomain();
  const documentTitles = useMemo(
    () => Object.fromEntries(documents.map((d) => [d.id, d.title])) as Record<string, string>,
    [documents],
  );
  const inbox = useInboxItems({
    idToken: props.idToken,
    userId: props.userId,
    displayName: props.displayName,
    activityEvents: props.activityEvents,
    documentTitles,
  });
  return (
    <DocumentExplorer
      documents={documents}
      presence={presence}
      counts={{ inbox: inbox.counts.total, notices: inbox.counts.decisions + inbox.counts.mentions }}
      activityEvents={props.activityEvents}
      idToken={props.idToken}
      personId={props.personId}
    />
  );
}

function DocumentListRoute(props: {
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  connectionState: ConnectionState;
  userId: string;
  idToken: string | null;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const workbenchStore = useContext(WorkbenchStoreContext);
  const documentAside = useDocumentAsideOptional();
  // The PROVIDER's instance, not a private `useDocuments` of this route's own.
  //
  // `useDocuments` matches the server's `documentCreated` echo to the create
  // it sent by title, per instance, and only the instance that sent it runs
  // `onCreatedHere` — which is where the provider navigates to the new
  // document. A private instance here queued the title where nobody was
  // listening, so "New → Page" on this list made the document and left you on
  // the list looking at it (the same modal from the explorer rail, wired to
  // the provider via AppLayout, opened it). One instance, one echo, one open.
  const { documents, presence: docPresence, createDocument, deleteDocument, updateDocumentMeta } = useDocumentsDomain();

  // "New document → Presentation" from the documents list: the same three
  // starting points the app-wide modal offers, drafted from the same real
  // material.
  const deckRecordings = useDeckRecordings(props.idToken);
  // The presentation rows on this page, so each can say `v2 · 7 slides`.
  const deckIds = useMemo(
    () => documents.filter((doc) => doc.type === 'presentation').map((doc) => doc.id),
    [documents],
  );
  const deckSummaries = useDeckRowSummaries(deckIds, props.idToken);
  const searchDocumentSources = useCallback(
    (query: string) => {
      const needle = query.trim().toLowerCase();
      return documents
        .filter((doc) => doc.type !== 'presentation' && (!needle || doc.title.toLowerCase().includes(needle)))
        .slice(0, 8)
        .map((doc) => ({ id: doc.id, title: doc.title || 'Untitled', kind: 'document' as const }));
    },
    [documents],
  );
  const createPresentation = useCreatePresentation({
    idToken: props.idToken,
    personId: props.userId,
    createDocument,
    onOpen: (doc) => navigate(presentationOpenPath(doc.id, location.search)),
    notify: (message, tone) => toast(message, { type: tone === 'error' ? 'error' : 'info' }),
  });

  // The "+" chip's search in the composer: every kind of document by title.
  const searchPromptDocuments = useCallback((query: string) => {
    const needle = query.trim().toLowerCase();
    return documents
      .filter((doc) => !needle || (doc.title || '').toLowerCase().includes(needle))
      .slice(0, 12)
      .map((doc) => ({ id: doc.id, title: doc.title || 'Untitled', kind: doc.type === 'presentation' ? 'presentation' : doc.type === 'diagram' ? 'diagram' : 'page' }));
  }, [documents]);

  // "Upload": a Markdown or text file becomes a page with that body — parsed
  // into the same DocModel the transform flow seeds (`createDocument`'s
  // `seedModel`), so headings, lists and tables survive. One page per file;
  // the last one opens.
  const uploadFiles = useCallback((files: File[]) => {
    const readable = files.filter((f) => /\.(md|markdown|txt)$/i.test(f.name) || f.type.startsWith('text/'));
    const skipped = files.length - readable.length;
    if (skipped) toast(`${skipped} file${skipped === 1 ? '' : 's'} skipped — Upload takes Markdown or plain text.`, { type: 'error' });
    readable.forEach((file, i) => {
      void file.text().then((text) => {
        const title = file.name.replace(/\.(md|markdown|txt)$/i, '').trim() || 'Untitled';
        const last = i === readable.length - 1;
        createDocument({
          title, type: 'page', shape: 'page', seedModel: parseDocument(text), open: false,
          ...(last ? { onCreated: (doc: { id: string }) => navigate(carryDevIdentity(`/documents/${doc.id}?type=page`, location.search)) } : {}),
        });
      }, () => toast(`Could not read ${file.name}.`, { type: 'error' }));
    });
  }, [createDocument, toast, navigate, location.search]);
  // The search re-reads when the live list changes (a create, rename or delete).
  const searchRefreshKey = useMemo(
    () => `${documents.length}:${documents.reduce((max, d) => (d.updatedAt > max ? d.updatedAt : max), '')}:${documents.reduce((n, d) => n + (d.title?.length ?? 0), 0)}`,
    [documents],
  );

  // The list scrolls; the composer is pinned at the bottom of the column
  // with nothing below or over it (PLAN WS-K, lane L3).
  return (
    <Stack gap="none" className="h-full min-h-0 min-w-0" data-testid="alldocs-column">
    <Stack gap="none" className="min-h-0 min-w-0 flex-1 overflow-auto">
    <DocumentListPage
      onCreateFromFixture={(request) => { void createPresentation(request); }}
      onSearchDocumentSources={searchDocumentSources}
      deckRecordings={deckRecordings}
      deckSummaries={deckSummaries}
      documents={documents}
      presence={docPresence}
      onOpenDocument={(id: string) => {
        const doc = documents.find(d => d.id === id);
        const typeParam = doc?.type ? `?type=${encodeURIComponent(doc.type)}` : '';
        navigate(carryDevIdentity(`/documents/${id}${typeParam}`, location.search));
      }}
      onOpenHistory={(id: string) => {
        const doc = documents.find(d => d.id === id);
        // The shell's Versions tab; `history=1` keeps the page editor's drawer
        // opening until that editor renders the tab (WS2).
        const q = new URLSearchParams({ ...(doc?.type ? { type: doc.type } : {}), tab: 'versions', ...(doc?.type === 'presentation' ? {} : { history: '1' }) });
        navigate(carryDevIdentity(`/documents/${id}?${q.toString()}`, location.search));
      }}
      onRenameDocument={(id: string, title: string) => updateDocumentMeta(id, { title })}
      canRenameDocument={(doc) => doc.type !== 'presentation' || doc.createdBy === props.userId}
      onMoveDocument={(id: string, type: string) => updateDocumentMeta(id, { type, parentId: null })}
      onViewDetails={(id: string) => {
        workbenchStore?.setTab('details');
        documentAside?.open(WORKBENCH_PANEL_ID);
        const doc = documents.find(d => d.id === id);
        const typeParam = doc?.type ? `?type=${encodeURIComponent(doc.type)}` : '';
        navigate(carryDevIdentity(`/documents/${id}${typeParam}`, location.search));
      }}
      onCreateDocument={createDocument}
      onDeleteDocument={deleteDocument}
      onJumpToUser={(docId: string) => navigate(carryDevIdentity(`/documents/${docId}`, location.search))}
      onUploadFiles={uploadFiles}
      searchRefreshKey={searchRefreshKey}
    />
    </Stack>
    <AllDocumentsComposer
      className="shrink-0 bg-surface pt-2 [--dock-inset:1.25rem]"
      idToken={props.idToken}
      searchDocuments={searchPromptDocuments}
      createDocument={createDocument}
      onOpenDocument={(doc) => navigate(presentationOpenPath(doc.id, location.search))}
    />
    </Stack>
  );
}

/** Settings share the explorer rail and use one compact breadcrumb. */
function DocumentSettingsFrame({ title, children }: { title: string; children: React.ReactNode }) {
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  return (
    <Stack gap="none" className="h-full min-h-0 min-w-0">
      <Stack gap="none" className="border-b border-border px-5 py-3">
        <Breadcrumbs items={[
          { label: 'All documents', href: withIdentity('/documents'), onClick: (event) => { event.preventDefault(); navigate(withIdentity('/documents')); } },
          { label: title },
        ]} />
      </Stack>
      <Stack gap="none" className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</Stack>
    </Stack>
  );
}

/**
 * `/documents/templates`.
 *
 * The one thing this wrapper adds is the ability to USE a type. The page lists
 * the types you have installed and, until now, could only edit or delete them
 * — so adding "Bug Report" here meant leaving for the documents list and
 * searching for it again to write one. `createDocument` lives in the documents
 * domain, which a lazily-imported library page cannot reach on its own.
 *
 * The title is the type's name rather than "Untitled": the editor resolves a
 * template by type NAME, and a document called after its type is what every
 * other creation path produces.
 */
function DocumentTypesRoute({ idToken }: { idToken: string | null }) {
  const { createDocument } = useDocumentsDomain();
  const navigate = useNavigateWithIdentity();
  return (
    <DocumentSettingsFrame title="Templates">
      <DocumentTypesPage
        layout="workspace"
        processingAction={<Button variant="secondary" size="sm" onClick={() => navigate('/pipelines')}>Processing pipelines</Button>}
        idToken={idToken}
        onCreateDocument={(type) => {
          createDocument({
            title: type.name,
            type: type.name,
            icon: type.icon,
            documentTypeId: type.id,
            // A page: the type's fields are laid out as field macros on the
            // page body. The sectioned shape is deprecated (see
            // docs/design/documents-editor-handoff/DEPRECATION-sectioned-documents.md).
            shape: 'page',
          });
        }}
      />
    </DocumentSettingsFrame>
  );
}

/**
 * `/documents/inbox`.
 *
 * The one thing this wrapper adds is TITLES. Neither cross-document query the
 * inbox runs carries a document title — a review request knows only its
 * `documentId`, and an assigned item only its partition key — and there is no
 * HTTP document endpoint to resolve them with: the document list is a CRDT
 * WebSocket action. So the list is subscribed here and passed down as a
 * lookup. A title that has not arrived is not a reason to hide a row; the page
 * says "a document" until it has one.
 */
function InboxRoute(props: {
  idToken: string | null;
  userId: string;
  displayName: string;
  activityEvents: import('../hooks/useActivityBus').ActivityEvent[];
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  connectionState: ConnectionState;
}) {
  const { documents } = useDocuments({
    sendMessage: props.sendMessage,
    onMessage: props.onMessage,
    connectionState: props.connectionState,
  });

  const documentTitles = useMemo(() => {
    const titles: Record<string, string> = {};
    for (const doc of documents) titles[doc.id] = doc.title;
    return titles;
  }, [documents]);

  return (
    <InboxPage
      idToken={props.idToken}
      userId={props.userId}
      displayName={props.displayName}
      activityEvents={props.activityEvents}
      documentTitles={documentTitles}
    />
  );
}

function DocumentEditorRoute(props: {
  ws: ReturnType<typeof useWebSocket>;
  /** The per-connection id the CRDT's awareness is keyed by. Not a person. */
  userId: string;
  /** The stable identity (`cognitoSub`), which is what `createdBy` holds. */
  personId: string;
  displayName: string;
  idToken: string | null;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  activityPublish: (eventType: string, detail: Record<string, unknown>) => void;
  activityEvents: import('../hooks/useActivityBus').ActivityEvent[];
}) {
  const { documentId } = useParams<{ documentId: string }>();
  const { documents } = useDocumentsDomain();
  const { idToken } = props;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  const { dockedVideoDocId, setDockedVideoDocId } = useOutletContext<DockVideoContext>();

  const documentType = searchParams.get('type') ?? documents.find((d) => d.id === documentId)?.type;

  // Whether the deck's Save is offered at all.
  //
  // `POST /api/documents/:id/revisions` is behind the document policy and
  // re-decides this on every call, so this is about the OFFER, not the
  // authority: the app knows a document is the viewer's own when the documents
  // domain — the same list the explorer renders — says they created it. A deck
  // reached through a work-graph share is not in that list, and its reader
  // gets the reading surface rather than an editor whose Save would 403.
  //
  // Held while the list is reloading (it empties on every gateway reconnect):
  // see `nextEditOffer`.
  const listedDocument = documents.find((d) => d.id === documentId);
  const canEditPresentation = useStickyEditOffer(
    documentId,
    listedDocument ? listedDocument.createdBy === props.personId : undefined,
  );

  // Who a reader without access is told to ask (the documents list is
  // org-wide; the deck's revisions answer only its readers).
  const people = usePeopleDirectory({ includeSelf: true });
  const deckOwnerId = listedDocument?.createdBy;
  const deckOwnerName = deckOwnerId ? (people.find((p) => p.userId === deckOwnerId)?.displayName ?? null) : null;

  // The deck editor's source picker IS the Documents explorer's search, PLUS
  // this viewer's own recordings — the same `GET /api/recordings` list the
  // "New document → Presentation" modal already offers via `useDeckRecordings`.
  // Before this, the picker only ever searched `documents`, so a citation
  // could name a document but never the meeting a deck was actually built
  // from — the recording existed and the transcript pane could show it, but
  // this search never asked the recordings endpoint at all.
  const deckRecordings = useDeckRecordings(idToken, true, props.personId);
  const searchPresentationSources = useCallback(
    (query: string) => presentationSourceCandidates(documents, deckRecordings, query, documentId),
    [documents, deckRecordings, documentId],
  );

  // What both editors put on the library `EditorShell`: crumbs, title and
  // rename, kind, who is here, the `?tab=` the URL names, and the calls that
  // reach the workbench beside them. See editorShellBinding.ts.
  const shellBinding = useDocumentEditorShellBinding(documentId, documentType, props.personId);

  if (!documentId) return <Navigate to="/documents" replace />;

  // A presentation is a `DeckSpec`, not a CRDT document: there is nothing to
  // type into it, and the editor's cursor, presence and suggestion machinery
  // are all claims about collaboration that cannot happen here. It gets the
  // deck surfaces instead — the slide editor for whoever owns it, the reading
  // view for everyone else.
  if (documentType === 'presentation') {
    return (
      <EditorShellBindingContext.Provider value={shellBinding}>
      <div className="flex min-h-0 flex-1 flex-col">
        <Suspense fallback={<LoadingState label="Loading presentation..." />}>
        <PresentationDocumentPage
          documentId={documentId}
          idToken={idToken}
          canEdit={canEditPresentation}
          ownerName={deckOwnerName}
          onSearchSources={searchPresentationSources}
          className="min-h-0 flex-1"
        />
        </Suspense>
      </div>
      </EditorShellBindingContext.Provider>
    );
  }

  return (
    <EditorShellBindingContext.Provider value={shellBinding}>
    <div className="flex min-h-0 flex-1 flex-col">
      <DocumentEditorPage
        documentId={documentId}
        documentType={documentType}
        ws={props.ws}
        userId={props.userId}
        displayName={props.displayName}
        onMessage={props.onMessage}
        activityPublish={props.activityPublish}
        activityEvents={props.activityEvents}
        onBack={() => navigate(withIdentity('/documents'))}
        isVideoDocked={dockedVideoDocId === documentId}
        onDockVideo={() => setDockedVideoDocId(documentId)}
        onUndockVideo={() => setDockedVideoDocId(null)}
      />
    </div>
    </EditorShellBindingContext.Provider>
  );
}
