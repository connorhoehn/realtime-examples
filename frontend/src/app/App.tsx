// frontend/src/app/App.tsx
import { useRef, useState, useCallback, useEffect, useMemo, lazy } from 'react';
import { SharedRecordingPage, shareTokenFromPath } from '../pages/SharedRecordingPage';
import { NavTabs } from '@connorhoehn/ui-components';
import { Routes, Route, Navigate, Link, Outlet, useLocation, useParams, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import type { DockVideoContext } from '../components/AppLayout';
import { useAuth } from '../hooks/useAuth';
import { useWebSocket } from '../hooks/useWebSocket';
import { useCursors } from '../hooks/useCursors';
import { useCRDT } from '@connorhoehn/realtime-modules/client';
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
import { useInboxItems } from '../hooks/useInboxItems';
import { DocumentExplorer } from '../components/doc-editor/explorer/DocumentExplorer';
import { LVSProvider } from '@connorhoehn/lvs-react';
import { ToastProvider } from '../components/shared/ToastProvider';
import { ThemeProvider } from '../contexts/ThemeContext';
import { MediaEffectsProvider } from '../contexts/MediaEffectsContext';
import { JudgmentApiProvider } from '@connorhoehn/ui-components/pipelines';
import { judgmentApi } from '../api/judgments';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useDocuments } from '../hooks/useDocuments';
import { useRooms } from '../hooks/useRooms';
import { useConversations } from '../hooks/useConversations';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { useIdentityContext } from '../contexts/IdentityContext';
import type { RoomItem } from '../hooks/useRooms';
import type { LogEntry } from '../components/TabbedEventLog';
import type { ConnectionState, GatewayMessage, GatewayError } from '../types/gateway';
import type { UseAuthReturn } from '../hooks/useAuth';

// Register custom (user-defined) field types from localStorage into the renderer registry.
// Must run after the built-in renderer barrel so base types are already registered.
import '../renderers';
import { registerCustomFieldTypes } from '../hooks/useCustomFieldTypes';
import { MediaCatalogPage } from '../pages/MediaCatalogPage';
registerCustomFieldTypes();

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
const PanelsView = lazy(() => import('../components/PanelsView'));
const SocialTabContent = lazy(() => import('@connorhoehn/ui-components/social').then(m => ({ default: m.SocialTabContent })));
const BigBrotherPanel = lazy(() => import('../components/BigBrotherPanel').then(m => ({ default: m.BigBrotherPanel })));
const DocumentEditorPage = lazy(() => import('../components/doc-editor/DocumentEditorPage'));
const DocumentListPage = lazy(() => import('../components/doc-editor/DocumentListPage'));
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
  if (shareToken) return <SharedRecordingPage shareToken={shareToken} />;

  // Loading: session restore in progress
  if (auth.status === 'loading') {
    return (
      <div style={{ fontFamily: 'monospace', padding: '2rem', color: '#6b7280' }}>
        Restoring session...
      </div>
    );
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
      <div style={{ fontFamily: 'monospace', padding: '2rem', color: '#dc2626' }}>
        <h2>Setup Required</h2>
        <pre style={{ background: '#fef2f2', padding: '1rem', borderRadius: '4px' }}>
          {err instanceof Error ? err.message : String(err)}
        </pre>
        <p>Copy <code>frontend/.env.example</code> to <code>frontend/.env</code> and fill in your values.</p>
      </div>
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
    return (
      <div style={{ fontFamily: 'monospace', padding: '2rem', color: '#6b7280' }}>
        Connecting to your cell...
      </div>
    );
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
              <Route path="/social/rooms" element={
                <ErrorBoundary name="SocialPanels">
                  <SocialRoute
                    userId={clientId ?? 'anonymous'}
                    displayName={displayName}
                    userEmail={auth.email}
                    connectionState={connectionState}
                    idToken={auth.idToken}
                    activityEvents={activityBus.events}
                    onMessage={onMessage}
                    sendMessage={loggedSendMessage}
                    onSwitchChannel={switchChannel}
                  />
                </ErrorBoundary>
              } />
              <Route path="/dashboard" element={
                <BigBrotherPanel
                  rooms={[]}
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
                  displayName={displayName}
                  activityEvents={activityBus.events}
                />
              }>
                <Route path="/documents" element={
                  <DocumentListRoute
                    sendMessage={loggedSendMessage}
                    onMessage={onMessage}
                    connectionState={connectionState}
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
                <Route path="/documents/:documentId" element={
                  <ErrorBoundary name="DocumentEditor">
                    <DocumentEditorRoute
                      ws={wsReturn}
                      userId={clientId ?? 'anonymous'}
                      displayName={displayName}
                      onMessage={onMessage}
                      activityPublish={activityBus.publish}
                      activityEvents={activityBus.events}
                    />
                  </ErrorBoundary>
                } />
              </Route>
              {/* "Manage types" is ONE entry in the documents nav; the two
                  admin pages sit under it as a second-level strip. Types are
                  upkeep in this system, not the front door — see docNavItems. */}
              <Route element={<TypesAdminRoute />}>
                <Route path="/document-types" element={
                  <ErrorBoundary name="DocumentTypes">
                    <DocumentTypesRoute idToken={auth.idToken} />
                  </ErrorBoundary>
                } />
                <Route path="/field-types" element={
                  <ErrorBoundary name="FieldTypes">
                    <FieldTypesPage />
                  </ErrorBoundary>
                } />
              </Route>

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

function SocialRoute(props: {
  userId: string;
  displayName: string;
  userEmail: string | null;
  connectionState: string;
  idToken: string | null;
  activityEvents: import('../hooks/useActivityBus').ActivityEvent[];
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  sendMessage: (msg: Record<string, unknown>) => void;
  onSwitchChannel: (channel: string) => void;
}) {
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  // `?dm=<userId>` — how the shell sidebar opens a conversation with someone.
  // The sidebar lives outside this route and cannot reach room state, so the
  // person travels in the URL. It also makes a DM linkable, which a click
  // handler alone never is.
  const [searchParams, setSearchParams] = useSearchParams();
  const dmWith = searchParams.get('dm');
  const {
    rooms,
    createRoom,
    createDM,
    createGroupRoom,
    loading: roomsLoading,
    error: roomsError,
    retry: roomsRetry,
  } = useRooms({
    idToken: props.idToken!,
    onMessage: props.onMessage,
  });

  // DM threads come from the GATEWAY's conversations index, not from
  // `GET /api/rooms` — that endpoint is platform-api's HANGOUT (video) room
  // registry, which is why this panel reported "No conversations yet" while
  // real DMs and their history existed. MessagesPage has always read the right
  // source; this panel was reading the wrong one.
  //
  // Merged rather than swapped: a hangout room is still a conversation (it has
  // a chat channel), it is simply not the whole list.
  const { conversations: dmThreads } = useConversations(props.idToken ?? null);
  const people = usePeopleDirectory({ includeSelf: true });
  // The AUTH SUBJECT, not props.userId — that is the per-connection clientId
  // (see `userId={clientId}` at the route), so comparing peers against it never
  // matched and every DM row was labelled with the viewer's own name.
  const selfUserId = useIdentityContext().userId;

  const allRooms = useMemo<RoomItem[]>(() => {
    const byChannel = new Map(rooms.map((r) => [r.channelId, r]));
    for (const c of dmThreads) {
      if (byChannel.has(c.channel)) continue;
      const peerId = c.peers.find((p) => p !== selfUserId) ?? c.peers[0];
      const peer = people.find((p) => p.userId === peerId);
      byChannel.set(c.channel, {
        roomId: c.channel,
        channelId: c.channel,
        // Falls back to the id: a DM row with no label is unusable, and an id
        // at least says who it is.
        name: peer?.displayName ?? peerId ?? 'Direct message',
        type: 'dm',
        ownerId: props.userId,
        dmPeerUserId: peerId,
        createdAt: c.lastMessageAt,
      } as RoomItem);
    }
    return [...byChannel.values()];
  }, [rooms, dmThreads, people, selfUserId, props.userId]);

  const handleRoomSelect = useCallback((room: RoomItem) => {
    setActiveRoomId(room.roomId);
    props.onSwitchChannel(room.channelId);
    props.sendMessage({ service: 'social', action: 'subscribe', channelId: room.channelId });
  }, [props.onSwitchChannel, props.sendMessage]);

  // Open the DM named by `?dm=<userId>`.
  //
  // Clicking a person in the shell sidebar used to call navigate('/social/chat')
  // — the page the user was already on — so the click did nothing observable.
  // The sidebar cannot reach room state (it lives outside this route), so the
  // person travels in the URL instead, which also makes a DM linkable.
  //
  // The param is cleared once handled: leaving it would re-open that DM on
  // every later render, so a user who navigated away could not stay away.
  const openedDmRef = useRef<string | null>(null);
  useEffect(() => {
    if (!dmWith || openedDmRef.current === dmWith) return;
    const existing = rooms.find(
      (r) => r.type === 'dm' && r.dmPeerUserId === dmWith,
    );
    openedDmRef.current = dmWith;
    const clear = () => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('dm');
        return next;
      }, { replace: true });
    };
    if (existing) {
      handleRoomSelect(existing);
      clear();
      return;
    }
    // No thread yet — create one. This is the "message this person" path, and
    // it has to work from a cold start or the sidebar only functions for
    // people you have already spoken to.
    void createDM(dmWith).then(clear).catch(() => clear());
  }, [dmWith, rooms, createDM, handleRoomSelect, setSearchParams]);

  return (
    <SocialTabContent
      userId={props.userId}
      displayName={props.displayName}
      userEmail={props.userEmail ?? ''}
      connectionState={props.connectionState}
      idToken={props.idToken}
      rooms={allRooms}
      createRoom={createRoom}
      createDM={createDM}
      createGroupRoom={createGroupRoom}
      roomsLoading={roomsLoading}
      roomsError={roomsError}
      onRoomsRetry={roomsRetry}
      handleRoomSelect={handleRoomSelect}
      activeRoomId={activeRoomId}
      activityEvents={props.activityEvents}
      onMessage={props.onMessage}
    />
  );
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
    />
  );
}

function DocumentListRoute(props: {
  sendMessage: (msg: Record<string, unknown>) => void;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  connectionState: ConnectionState;
}) {
  const navigate = useNavigate();
  const { documents, presence: docPresence, createDocument, deleteDocument } = useDocuments({
    sendMessage: props.sendMessage,
    onMessage: props.onMessage,
    connectionState: props.connectionState,
  });

  return (
    <DocumentListPage
      documents={documents}
      presence={docPresence}
      hideHeader
      onOpenDocument={(id: string) => {
        const doc = documents.find(d => d.id === id);
        const typeParam = doc?.type ? `?type=${encodeURIComponent(doc.type)}` : '';
        navigate(`/documents/${id}${typeParam}`);
      }}
      onCreateDocument={createDocument}
      onDeleteDocument={deleteDocument}
      onJumpToUser={(docId: string) => navigate(`/documents/${docId}`)}
    />
  );
}

/**
 * `/document-types`.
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
/** The second-level strip under "Manage types": document types, data types. */
function TypesAdminRoute() {
  const location = useLocation();
  const chrome = useOutletContext<unknown>();
  return (
    <>
      <NavTabs
        variant="pill"
        aria-label="Type administration"
        activeHref={location.pathname}
        items={[
          { label: 'Document types', to: '/document-types' },
          { label: 'Data types', to: '/field-types' },
        ]}
        renderLink={(item, props) => (
          <Link to={item.to} {...(props as object)}>{item.label}</Link>
        )}
      />
      <Outlet context={chrome} />
    </>
  );
}

function DocumentTypesRoute({ idToken }: { idToken: string | null }) {
  const { createDocument } = useDocumentsDomain();
  return (
    <DocumentTypesPage
      idToken={idToken}
      onCreateDocument={(type) => {
        createDocument({
          title: type.name,
          type: type.name,
          icon: type.icon,
          documentTypeId: type.id,
          // A type's fields are materialised into sections, which is the
          // sectioned shape — the same choice NewDocumentModal makes for a
          // cookbook.
          shape: 'sections',
        });
      }}
    />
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
  userId: string;
  displayName: string;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  activityPublish: (eventType: string, detail: Record<string, unknown>) => void;
  activityEvents: import('../hooks/useActivityBus').ActivityEvent[];
}) {
  const { documentId } = useParams<{ documentId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { dockedVideoDocId, setDockedVideoDocId } = useOutletContext<DockVideoContext>();

  const documentType = searchParams.get('type') ?? undefined;

  if (!documentId) return <Navigate to="/documents" replace />;

  return (
    <div style={{ flex: 1, minHeight: 0 }}>
      <DocumentEditorPage
        documentId={documentId}
        documentType={documentType}
        ws={props.ws}
        userId={props.userId}
        displayName={props.displayName}
        onMessage={props.onMessage}
        activityPublish={props.activityPublish}
        activityEvents={props.activityEvents}
        onBack={() => navigate('/documents')}
        isVideoDocked={dockedVideoDocId === documentId}
        onDockVideo={() => setDockedVideoDocId(documentId)}
        onUndockVideo={() => setDockedVideoDocId(null)}
      />
    </div>
  );
}
