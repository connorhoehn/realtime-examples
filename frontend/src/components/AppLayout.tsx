// frontend/src/components/AppLayout.tsx
//
// Structured 2-column app layout with header, sidebar, and main content
// sections.
//
// Wave C3 (2026-06-10): slimmed from a 1,700-line orchestration hub into a
// shell. Domain wiring now lives in per-domain providers under
// src/providers/ — pipelines (event stream + runs + triggers + approvals),
// observability (cluster health + alert toasts), hangout/calls (overlay
// state + rooms + in-call tracking), and documents (sidebar list + create).
// The shell reads each domain through a deliberately thin context bridge
// (badge counts, sidebar data, call handlers). Core shared concerns —
// WebSocketContext, IdentityContext, PresenceContext, Theme/Toast — remain
// central in App.tsx; they are the security/connection boundary.

import { useState, useRef, useEffect, useMemo, lazy, Suspense } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router';
import type { GatewayError } from '../types/gateway';
import type { EphemeralReaction } from '../hooks/useReactions';
import type { LogEntry } from './TabbedEventLog';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useIdentityContext } from '../contexts/IdentityContext';
import { usePresenceContext } from '../contexts/PresenceContext';
import { useSharedNotifications } from '../contexts/NotificationsContext';

import { ConnectionPill } from '@connorhoehn/ui-components/shared';
import { ApiDegradedBanner, CallPresenceIndicator } from '@connorhoehn/ui-components';
import { summarizeActiveCall } from './hangout/activeCallSummary';
import { useApiHealth } from '../hooks/useApiHealth';
import { useToast } from './shared/ToastProvider';
import { CollapsibleSidebar } from './CollapsibleSidebar';
import { CollapsedIconStrip } from './CollapsedIconStrip';
import { ReactionsOverlay } from './ReactionsOverlay';
import NewDocumentModal from './doc-editor/NewDocumentModal';
import ShortcutsHelp from './shared/ShortcutsHelp';
import { HangoutRoomsSection } from '@connorhoehn/ui-components/integrations/realtime-modules';
import { ErrorBoundary } from './ErrorBoundary';
import { useTheme } from '../contexts/ThemeContext';
import { AppMenu, type AppView } from './AppMenu';
import { DevToolsPanel } from './DevToolsPanel';
import { SocialNotifications } from './notifications/SocialNotifications';
import { PipelinesDomainProvider, usePipelinesDomain } from '../providers/PipelinesDomainProvider';
import { ObservabilityDomainProvider } from '../providers/ObservabilityDomainProvider';
import { HangoutDomainProvider, HangoutDomainOverlays, useHangoutDomain } from '../providers/HangoutDomainProvider';
import { DocumentsDomainProvider, useDocumentsDomain } from '../providers/DocumentsDomainProvider';

// Lazy-loaded: only DocumentEditorPage needed for docked video persistence
const DocumentEditorPage = lazy(() => import('./doc-editor/DocumentEditorPage'));

// Outlet context — lets routed pages read/mutate the docked-video state without
// prop drilling through React Router.
export interface DockVideoContext {
  dockedVideoDocId: string | null;
  setDockedVideoDocId: (id: string | null) => void;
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
 * Mounts the per-domain providers around the shell. Pipelines outermost
 * (mirrors the pre-C3 EventStream→Runs→Observability nesting); hangout and
 * documents have no cross-domain ordering constraints. All four are global
 * mounts because each one feeds the persistent shell (sidebar sections,
 * sub-nav badges, header call buttons, app-wide alert toasts) and/or must
 * react to events regardless of the active route (document/webhook
 * triggers, incoming calls).
 */
export function AppLayout(props: AppLayoutProps) {
  return (
    <PipelinesDomainProvider
      activityEvents={props.activityEvents}
      activityPublish={props.activityPublish}
    >
      <ObservabilityDomainProvider>
        <HangoutDomainProvider>
          <DocumentsDomainProvider>
            <AppLayoutInner {...props} />
          </DocumentsDomainProvider>
        </HangoutDomainProvider>
      </ObservabilityDomainProvider>
    </PipelinesDomainProvider>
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
  const { connectionState, ws, clientId, sessionToken, onMessage } = useWebSocketContext();
  const { userId, displayName, userEmail, onSignOut } = useIdentityContext();
  const { presenceUsers, currentClientId } = usePresenceContext();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const apiHealth = useApiHealth();
  const { toast } = useToast();
  const isDark = theme === 'dark';

  // Domain bridges — thin context reads from the per-domain providers.
  const { pendingApprovalsCount, pipelineIndex } = usePipelinesDomain();
  const { documents, createDocument } = useDocumentsDomain();
  const {
    hangoutOpen,
    openHangout,
    inCallUserIds,
    inCallUserCalls,
    hangoutRooms,
    subscribeRoomsIndex,
    roomParticipantId,
    joinHangoutRoom,
    callUser,
    callUsers,
  } = useHangoutDomain();

  // Header call chip — see summarizeActiveCall for the selection rules.
  const activeCall = useMemo(() => {
    const nameByUserId = new Map<string, string>();
    for (const u of presenceUsers) {
      const uid = u.metadata?.userId as string | undefined;
      if (uid) nameByUserId.set(uid, (u.metadata?.displayName as string | undefined) ?? uid);
    }
    return summarizeActiveCall(inCallUserCalls, nameByUserId);
  }, [inCallUserCalls, presenceUsers]);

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
  const activeView: AppView =
    location.pathname.startsWith('/pipelines') ? 'pipelines' :
    location.pathname.startsWith('/ingest') ? 'ingest' :
    location.pathname.startsWith('/observability') ? 'observability' :
    location.pathname.startsWith('/recordings') ? 'recordings' :
    location.pathname.startsWith('/messages') ? 'messages' :
    location.pathname.startsWith('/documents') ? 'doc-editor' :
    location.pathname.startsWith('/social') ? 'social' :
    location.pathname.startsWith('/dashboard') ? 'dashboard' :
    location.pathname.startsWith('/document-types') ? 'doc-types' :
    location.pathname.startsWith('/field-types') ? 'field-types' : 'panels';

  // Unread DM count for the Messages tab badge. Gateway pushes
  // `notification:new` frames (type 'chat') on every DM message whose
  // recipient isn't the sender. Read via the SHARED store: with a private
  // useNotifications() here, MessagesPage's mark-as-read landed in a
  // different list and this badge just kept counting.
  const { notifications: chatNotifications } = useSharedNotifications();
  const unreadChatCount = useMemo(
    () => chatNotifications.filter((n) => !n.read && (n.type as string) === 'chat').length,
    [chatNotifications],
  );

  const [showDevTools, setShowDevTools] = useState(false);
  const [showNewDocModal, setShowNewDocModal] = useState(false);
  // Global keyboard shortcut help overlay, toggled by `?`.
  const [showShortcuts, setShowShortcuts] = useState(false);
  // Video call docked to sidebar — persists across document navigation
  const [dockedVideoDocId, setDockedVideoDocId] = useState<string | null>(null);

  // Collapsible left sidebar — collapsed state shows a 56px icon strip,
  // not a fully-hidden surface (the previous behavior left the main content
  // edge-to-edge with only an overlay hamburger as the entry point).
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const SIDEBAR_COLLAPSED_WIDTH = 56;
  const SIDEBAR_OPEN_WIDTH = 260;
  const SIDEBAR_WIDTH = sidebarOpen ? SIDEBAR_OPEN_WIDTH : SIDEBAR_COLLAPSED_WIDTH;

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

  return (
    <div
      style={{
        position: 'relative',
        minHeight: '100vh',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        background: 'var(--color-surface-panel)',
        color: 'var(--color-text-primary)',
        transition: 'background 200ms ease, color 200ms ease',
      }}
    >
      {/* Reactions overlay — fixed-position, sits above everything */}
      <ReactionsOverlay reactions={activeReactions} />

      {/* Notification banner — fixed-position top-right (UXIN-04).
          Self-contained controller; see components/notifications/. */}
      <SocialNotifications />

      {/* Header bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0.75rem 1.5rem',
          background: 'var(--color-surface)',
          borderBottom: `1px solid var(--color-border)`,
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
            color: 'var(--color-text-primary)',
            flexShrink: 0,
          }}
        >
          WebSocket Gateway
        </span>

        {/* Center: connection status + active channel */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flex: 1, justifyContent: 'center' }}>
          <ConnectionPill
            state={connectionState}
            data-testid={connectionState === 'connected' ? 'connected-indicator' : 'connection-status'}
          />
          <span style={{
            fontSize: '0.875rem',
            color: 'var(--color-neutral)',
            fontFamily: 'monospace',
            background: 'var(--color-surface-hover)',
            border: '1px solid var(--color-border)',
            borderRadius: 6,
            padding: '0.25rem 0.625rem',
          }}>
            {currentChannel}
          </span>
        </div>

        {/* Right: user email + sign out + hamburger menu */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexShrink: 0 }}>
          {userEmail && (
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
              {userEmail}
            </span>
          )}
          {activeCall && !hangoutOpen ? (
            <CallPresenceIndicator
              participants={activeCall.participants}
              count={activeCall.count}
              label={activeCall.lobbyName}
              onClick={() => openHangout(activeCall.lobbyName, [], [], false, true /* isJoiner */)}
            />
          ) : null}
          <button
            onClick={() => openHangout()}
            disabled={hangoutOpen}
            title={hangoutOpen ? 'Hangout in progress' : 'Start hangout'}
            aria-label={hangoutOpen ? 'Hangout in progress' : 'Start hangout'}
            data-testid="start-hangout-button"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: hangoutOpen ? ('var(--color-primary-bg)') : 'transparent',
              border: `1px solid var(--color-border-emphasis)`,
              borderRadius: 6,
              padding: '0.25rem 0.625rem',
              cursor: hangoutOpen ? 'not-allowed' : 'pointer',
              fontSize: '0.8125rem',
              fontWeight: 500,
              color: hangoutOpen
                ? ('var(--color-primary-fg)')
                : ('var(--color-text-secondary)'),
              opacity: hangoutOpen ? 0.85 : 1,
              fontFamily: 'inherit',
            }}
          >
            <span style={{ fontSize: 14, lineHeight: 1 }}>📞</span>
            <span>{hangoutOpen ? 'In Hangout' : 'Hangout'}</span>
          </button>
          <button
            onClick={() => openHangout('global-hangout', [], [], true /* audioOnly */)}
            disabled={hangoutOpen}
            title={hangoutOpen ? 'Hangout in progress' : 'Start audio call (camera off)'}
            aria-label={hangoutOpen ? 'Hangout in progress' : 'Start audio call'}
            data-testid="start-audio-button"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: 'transparent',
              border: `1px solid var(--color-border-emphasis)`,
              borderRadius: 6,
              padding: '0.25rem 0.625rem',
              cursor: hangoutOpen ? 'not-allowed' : 'pointer',
              fontSize: '0.8125rem',
              fontWeight: 500,
              color: 'var(--color-text-secondary)',
              opacity: hangoutOpen ? 0.5 : 1,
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
              border: `1px solid var(--color-border-emphasis)`,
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
              border: `1px solid var(--color-border-emphasis)`,
              borderRadius: 6,
              padding: '0.25rem 0.75rem',
              cursor: 'pointer',
              fontSize: '0.875rem',
              color: 'var(--color-text-secondary)',
            }}
          >
            Sign Out
          </button>
          {/* Hamburger — app-level menu */}
          <AppMenu
            activeView={activeView}
            showDevTools={showDevTools}
            onToggleDevTools={() => setShowDevTools(v => !v)}
          />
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
            borderRight: `1px solid var(--color-border)`,
            background: 'var(--color-surface)',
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
                  registry via the realtime-modules client hook (now owned by
                  HangoutDomainProvider). Placed ABOVE Channels so room
                  presence stays visible on first load without scrolling past
                  per-channel rosters. The composite renders its own header;
                  nothing leaks through this slot. */}
              <HangoutRoomsSection
                rooms={hangoutRooms}
                occupancyAdapter={subscribeRoomsIndex}
                participantId={roomParticipantId}
                onJoinRoom={joinHangoutRoom}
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
              onCallUser={callUser}
              onCallUsers={callUsers}
              inCallUserIds={inCallUserIds}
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
            background: 'var(--color-surface-panel)',
            position: 'relative',
            zIndex: 1,
            transition: 'background 200ms ease',
          }}
        >

          {/* Primary tab bar — sits flush against the 53px header. */}
          {(() => {
            const inContent = activeView === 'doc-editor' || activeView === 'doc-types' || activeView === 'field-types';
            return (
              <div style={{ position: 'sticky', top: 53, background: 'var(--color-surface-panel)', zIndex: 33, padding: '0 2rem', transition: 'background 200ms ease' }}>
                {/* Main tabs */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 4px', borderBottom: `1px solid var(--color-border)` }}>
                  {([
                    ['/previews', 'panels', 'Previews'],
                    ['/social', 'social', 'Social'],
                    ['/documents', 'doc-editor', 'Documents'],
                    ['/pipelines', 'pipelines', 'Pipelines'],
                    ['/ingest', 'ingest', 'Ingest'],
                    ['/messages', 'messages', 'Messages'],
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
                          background: isActive ? ('var(--color-primary-bg)') : 'transparent',
                          color: isActive ? ('var(--color-primary-fg)') : ('var(--color-neutral)'),
                          fontWeight: isActive ? 600 : 500,
                          fontSize: '0.875rem',
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                          transition: 'background 120ms ease, color 120ms ease',
                        }}
                        onMouseEnter={e => {
                          if (!isActive) (e.currentTarget as HTMLElement).style.background = 'var(--color-surface-hover)';
                        }}
                        onMouseLeave={e => {
                          if (!isActive) (e.currentTarget as HTMLElement).style.background = 'transparent';
                        }}
                      >
                        {label}
                        {view === 'messages' && unreadChatCount > 0 && (
                          <span
                            data-testid="messages-unread-badge"
                            style={{
                              marginLeft: 6, padding: '1px 6px', borderRadius: 9999,
                              background: 'var(--color-danger)', color: '#fff',
                              fontSize: 10, fontWeight: 700, verticalAlign: 'middle',
                            }}
                          >
                            {unreadChatCount > 99 ? '99+' : unreadChatCount}
                          </span>
                        )}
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
                        background: 'var(--color-primary)', color: '#ffffff',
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
                    borderBottom: '1px solid var(--color-border)',
                    background: 'var(--color-surface-panel)',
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
                            background: isActive ? 'var(--color-primary-bg)' : 'transparent',
                            color: isActive ? 'var(--color-primary-fg)' : 'var(--color-neutral)',
                            fontWeight: isActive ? 600 : 500,
                            fontSize: '0.8125rem',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            transition: 'background 120ms ease, color 120ms ease',
                          }}
                          onMouseEnter={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = 'var(--color-surface-hover)';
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
                    borderBottom: '1px solid var(--color-border)',
                    background: 'var(--color-surface-panel)',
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
                            background: isActive ? 'var(--color-primary-bg)' : 'transparent',
                            color: isActive ? 'var(--color-primary-fg)' : 'var(--color-neutral)',
                            fontWeight: isActive ? 600 : 500,
                            fontSize: '0.8125rem',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            transition: 'background 120ms ease, color 120ms ease',
                          }}
                          onMouseEnter={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = 'var(--color-surface-hover)';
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
                    borderBottom: '1px solid var(--color-border)',
                    background: 'var(--color-surface-panel)',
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
                            background: isActive ? 'var(--color-primary-bg)' : 'transparent',
                            color: isActive ? 'var(--color-primary-fg)' : 'var(--color-neutral)',
                            fontWeight: isActive ? 600 : 500,
                            fontSize: '0.8125rem',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            transition: 'background 120ms ease, color 120ms ease',
                          }}
                          onMouseEnter={e => {
                            if (!isActive) (e.currentTarget as HTMLElement).style.background = 'var(--color-surface-hover)';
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
                    borderBottom: '1px solid var(--color-border)',
                    background: 'var(--color-surface-panel)',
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
                            borderBottom: isActive ? '2px solid var(--color-primary)' : '2px solid transparent',
                            background: 'none',
                            color: isActive ? 'var(--color-text-primary)' : 'var(--color-neutral)',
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
        <DevToolsPanel
          onClose={() => setShowDevTools(false)}
          lastError={lastError}
          errors={errors}
          logEntries={logEntries}
          clientId={clientId}
          sessionToken={sessionToken}
        />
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

      {/* Hangout overlay + incoming-call toast + resume-call dialog —
          state and handlers live in HangoutDomainProvider; mounted here so
          DOM placement matches the pre-C3 layout. */}
      <HangoutDomainOverlays />
    </div>
  );
}
