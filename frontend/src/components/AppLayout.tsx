// frontend/src/components/AppLayout.tsx
//
// Structured 2-column app layout with header, sidebar, and main content
// sections.
//
// Wave C3 (2026-06-10): slimmed from a 1,700-line orchestration hub into a
// shell. Domain wiring now lives in per-domain providers under
// src/providers/ — pipelines (event stream + runs + triggers + approvals),
// hangout/calls (overlay state + rooms + in-call tracking), and documents
// (sidebar list + create).
// The shell reads each domain through a deliberately thin context bridge
// (badge counts, sidebar data, call handlers). Core shared concerns —
// WebSocketContext, IdentityContext, PresenceContext, Theme/Toast — remain
// central in App.tsx; they are the security/connection boundary.

import { useState, useRef, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import { Outlet, useNavigate, useLocation, useOutletContext } from 'react-router';
import type { GatewayError } from '../types/gateway';
import type { EphemeralReaction } from '../hooks/useReactions';
import type { LogEntry } from './TabbedEventLog';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import { useIdentityContext } from '../contexts/IdentityContext';
import { useMissedCallCount } from '../hooks/useCallLog';
import { useConversations } from '../hooks/useConversations';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { usePresenceContext } from '../contexts/PresenceContext';
import { useSharedNotifications } from '../contexts/NotificationsContext';

import { ConnectionPill } from '@connorhoehn/ui-components/shared';
import { ApiDegradedBanner, CallPresenceIndicator, NavTabs, Button, IconButton } from '@connorhoehn/ui-components';
import { summarizeActiveCall } from './hangout/activeCallSummary';
import { useApiHealth } from '../hooks/useApiHealth';
import { useToast } from './shared/ToastProvider';
import { CollapsibleSidebar } from './CollapsibleSidebar';
import { CollapsedIconStrip } from './CollapsedIconStrip';
import { ReactionsOverlay } from './ReactionsOverlay';
import { NewDocumentModal } from '@connorhoehn/ui-components/doc-editor';
import ShortcutsHelp from './shared/ShortcutsHelp';
import { HangoutRoomsSection } from '@connorhoehn/ui-components/integrations/realtime-modules';
import { ErrorBoundary } from './ErrorBoundary';
import { useTheme } from '../contexts/ThemeContext';
import { AppMenu, type AppView } from './AppMenu';
import { CallToolbarControls } from './call/CallToolbarControls';
import { DevToolsPanel } from './DevToolsPanel';
import { SocialNotifications } from './notifications/SocialNotifications';
import { PipelinesDomainProvider, usePipelinesDomain } from '../providers/PipelinesDomainProvider';
import { channelForLobby } from '@connorhoehn/realtime-modules/call';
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

/**
 * The chrome a routed page is allowed to ask the shell for.
 *
 * ## Why a page gets to move the shell at all
 *
 * Almost no page should. This exists for the one shape that genuinely cannot
 * work inside the standard frame: an INFINITE CANVAS. A document has a width
 * it wants (816px of paper) and a list has rows; a diagram has neither, and
 * every pixel the shell keeps is a pixel of drawing surface the user does not
 * get. 260px of channel list plus 32px of page padding on each side is a
 * quarter of a 1280px screen.
 *
 * Extends `DockVideoContext` rather than replacing it — `useOutletContext` has
 * one slot, and the docked-video fields already occupy it. Adding keys is
 * backwards compatible; every existing consumer keeps destructuring what it
 * always did.
 *
 * `useFullBleedRoute` is the intended way to use this. Reach for the raw
 * context only if you need one half without the other.
 */
export interface AppChromeContext extends DockVideoContext {
  sidebarOpen: boolean;
  /**
   * Collapse or expand the left sidebar.
   *
   * Collapsing does NOT hide it — the 56px `CollapsedIconStrip` stays on
   * screen with its expand control, which is what makes a page-driven collapse
   * something the user can undo without leaving the page.
   */
  setSidebarOpen: (open: boolean) => void;
  fullBleed: boolean;
  /** Drops the route container's 2rem side padding and its 1rem stack gap. */
  setFullBleed: (on: boolean) => void;
  /**
   * The signed-in person's activity stream — the same events the sidebar's
   * Activity section and the documents pages' "Recent activity" rail read.
   * On the outlet context so a routed page (the chat's Activity view) can
   * show them without a second subscription or a second REST hydrate.
   */
  activityEvents: readonly import('../hooks/useActivityBus').ActivityEvent[];
  /**
   * Open the "new document" dialog. The dialog and the domain call behind it
   * live in the shell; the control that opens it lives wherever "new" belongs
   * on the page — the documents rail's header, beside its title — not in a
   * band of chrome above the frame.
   */
  openNewDocument: () => void;
}

/**
 * Claim the whole frame for a route: collapse the sidebar and drop the route
 * container's padding, then put both back on the way out.
 *
 * ## Why it restores
 *
 * A page that collapses the shell and leaves it collapsed has redecorated the
 * app on the user's behalf. They came for one diagram; every other page is now
 * missing its channel list and they have to work out which control brings it
 * back. Restoring on unmount keeps the change scoped to the page that wanted it.
 *
 * ## Why it restores the PREVIOUS value, not `true`
 *
 * Someone who had already collapsed the sidebar themselves should still find it
 * collapsed afterwards. Forcing it open would be the same failure in the other
 * direction.
 *
 * The user can still expand it while here — the `CollapsedIconStrip` keeps its
 * expand control — and that is deliberate: a page-driven layout change the user
 * cannot undo without navigating away is a trap, not a feature.
 */
export function useFullBleedRoute(enabled: boolean = true): AppChromeContext {
  const chrome = useOutletContext<AppChromeContext>();
  const { setSidebarOpen, setFullBleed } = chrome;
  // Captured once, in a ref: reading `sidebarOpen` in the cleanup would close
  // over whatever it was on the last render — including a value this hook
  // itself set — so the restore would put back the collapsed state, not the
  // state the user arrived with.
  const restoreSidebarTo = useRef(chrome.sidebarOpen);
  // Same for the padding. Claims NEST: the document explorer claims the frame
  // for every document route, and a diagram opened inside it claims it again.
  // Restoring to `false` here — rather than to what it was — meant leaving the
  // diagram for the inbox put the shell's 2rem padding back around a rail the
  // explorer had asked to be flush, and opening the diagram again took it
  // away. The padding jumped with every hop between the two, for no reason a
  // reader could see.
  const restoreFullBleedTo = useRef(chrome.fullBleed);

  useEffect(() => {
    // `enabled` rather than a conditional call: a page decides whether it wants
    // the frame from its own data (a diagram document does, an ordinary page in
    // the same component does not), and hooks cannot be called conditionally.
    if (!enabled) return;
    setSidebarOpen(false);
    setFullBleed(true);
    const restore = restoreSidebarTo.current;
    const restoreBleed = restoreFullBleedTo.current;
    return () => {
      setSidebarOpen(restore);
      setFullBleed(restoreBleed);
    };
    // Setters only: re-running this when `sidebarOpen` changes would fight the
    // user every time they expanded it from the icon strip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, setSidebarOpen, setFullBleed]);

  return chrome;
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface AppLayoutProps {
  // Channel routing
  currentChannel: string;
  onSwitchChannel: (channel: string) => void;
  /** No longer rendered — the header offers only the way back (Reconnect). Kept so callers need not change. */
  onDisconnect?: () => void;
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
 * (mirrors the pre-C3 EventStream→Runs nesting); hangout and documents have
 * no cross-domain ordering constraints. All three are global mounts because
 * each one feeds the persistent shell (sidebar sections, sub-nav badges,
 * header call buttons) and/or must react to events regardless of the active
 * route (document/webhook triggers, incoming calls).
 */
export function AppLayout(props: AppLayoutProps) {
  return (
    <PipelinesDomainProvider
      activityEvents={props.activityEvents}
      activityPublish={props.activityPublish}
    >
      <HangoutDomainProvider>
        <DocumentsDomainProvider>
          <AppLayoutInner {...props} />
        </DocumentsDomainProvider>
      </HangoutDomainProvider>
    </PipelinesDomainProvider>
  );
}

/** Where the collapsed/open choice is remembered between loads. */
const SIDEBAR_STORAGE_KEY = 'gw:shell:sidebar';

function AppLayoutInner({
  currentChannel,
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
  const { userId, displayName, userEmail, onSignOut, idToken } = useIdentityContext();

  // The sidebar's conversation list, from the DM index rather than from who
  // happens to be online.
  //
  // It used to be built from presence, so it was a different list on every
  // load — the people you actually talk to appeared and disappeared with
  // their connection, and someone you have never messaged outranked someone
  // you message daily. Membership is durable; presence only decorates it.
  const { conversations: dmConversations } = useConversations(idToken);
  // Names for people who are NOT online. Presence alone left an offline peer
  // rendered as "dev-dave" — the same id-where-a-person-belongs leak as
  // "pinned by dev-bob".
  const people = usePeopleDirectory();
  const peopleNames = useMemo(
    () => new Map(people.map((p) => [p.userId, p.displayName])),
    [people],
  );
  const { presenceUsers } = usePresenceContext();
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

  // Which conversations have a call in them right now.
  //
  // The client already knows — it tracks every live call it can see, keyed by
  // participant — and nothing was turning that into something a reader could
  // see in the list. `channelForLobby` is the same mapping the gateway uses to
  // post a call's record into its conversation, so a live badge and the card
  // that follows it land on the same row.
  const liveChannels = useMemo(() => {
    const out = new Set<string>();
    for (const call of inCallUserCalls.values()) {
      const channel = channelForLobby(call.lobbyName);
      if (channel) out.add(channel);
    }
    return out;
  }, [inCallUserCalls]);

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

  // Derive active view from URL path.
  //
  // The /social/* arms come FIRST and are ordered longest-prefix-first: with
  // `/social` tested before `/social/dms`, every conversation route collapsed
  // onto 'social' and the sub-nav lit the wrong tab.
  //
  // The bare /messages and /recordings arms are the pre-consolidation URLs.
  // They redirect, but this runs on the render before the redirect commits,
  // and an unmatched path there would flash 'panels' — the Previews tab —
  // on the way to Social.
  const activeView: AppView =
    location.pathname.startsWith('/pipelines') ? 'pipelines' :
    location.pathname.startsWith('/media') ? 'media' :
    location.pathname.startsWith('/social/recordings') ? 'recordings' :
    location.pathname.startsWith('/social/inbox') ? 'messages' :
    location.pathname.startsWith('/social') ? 'social' :
    location.pathname.startsWith('/recordings') ? 'recordings' :
    location.pathname.startsWith('/messages') ? 'messages' :
    location.pathname.startsWith('/documents') ? 'doc-editor' :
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

  // ---- Primary navigation, rendered in the header ------------------------
  //
  // `NavTabs` is link-based, so it needs hrefs and a renderer that routes
  // through react-router rather than doing a full page load.
  const unreadBadge =
    unreadChatCount > 0 ? (unreadChatCount > 99 ? '99+' : String(unreadChatCount)) : undefined;

  // Missed calls nobody has looked at. The Teams bubble: it sits on the Social
  // tab (you may be anywhere in the app) and on the Calls tab (so you know
  // which sub-page to open), and clears when the Calls page is opened.
  const { missed: missedCalls } = useMissedCallCount(idToken);
  const missedBadge = missedCalls > 0 ? (missedCalls > 99 ? '99+' : String(missedCalls)) : undefined;
  const socialBadge =
    unreadChatCount + missedCalls > 0
      ? (unreadChatCount + missedCalls > 99 ? '99+' : String(unreadChatCount + missedCalls))
      : undefined;

  const mainNavItems = useMemo(
    () => [
      { label: 'Previews', to: '/previews' },
      {
        label: 'Social',
        to: '/social/chat',
        // Messages lives UNDER Social now, so its unread count has to climb to
        // the parent. A badge that only appears once you are already inside the
        // section cannot tell you to go there — a DM would sit unseen behind a
        // tab that looked idle. Missed calls climb the same way.
        badge: socialBadge,
      },
      { label: 'Documents', to: '/documents' },
      { label: 'Pipelines', to: '/pipelines' },
      { label: 'Media', to: '/media' },
    ],
    [socialBadge],
  );

  // Sections whose members are separate top-level routes. NavTabs' own prefix
  // match cannot cover these: `/messages` is not under `/social`, and the URLs
  // deliberately stay flat so existing links and bookmarks keep working.
  const SECTION_OF: Record<string, string> = {
    'doc-editor': '/documents',
    'doc-types': '/documents',
    'field-types': '/documents',
    // These must equal the tab's own `to`, not just its section prefix:
    // NavTabs compares activeHref against the item href, and '/social' never
    // matched a tab pointing at '/social/channels'.
    social: '/social/chat',
    messages: '/social/chat',
    recordings: '/social/chat',
  };
  const mainNavActiveHref = SECTION_OF[activeView] ?? location.pathname;

  const socialNavItems = useMemo(
    () => [
      // "Rooms", not "Social": repeating the section name on its own first tab
      // teaches the reader nothing, and this page IS the room list.
      // One destination, because the list underneath already holds channels
      // and DMs together. Two tabs over one merged list told the reader they
      // were looking at half of something.
      { label: 'Chat', to: '/social/chat', badge: unreadBadge },
      { label: 'Calls', to: '/social/calls', badge: missedBadge },
      { label: 'Contacts', to: '/social/contacts' },
      { label: 'Recordings', to: '/social/recordings' },
      // A route with no tab is dead to a user even though the import graph
      // says it is alive — which is exactly the gap `check:orphans` warns it
      // cannot see. Adding the route without this line would have moved
      // SocialPanel from "unreachable and flagged" to "unreachable and
      // unflagged", which is worse.
      { label: 'Profile', to: '/social/profile' },
    ],
    [unreadBadge, missedBadge],
  );

  const docNavItems = useMemo(
    () => [
      { label: 'Documents', to: '/documents' },
      // Work waiting on you across every document — assigned items, and agent
      // callouts that need a human decision. Deliberately without a count:
      // useInboxItems needs a token, an identity, the live activity stream and
      // the document-title map, and mounting a second copy here just to number
      // a badge would double the polling InboxPage already does. A badge is
      // worth adding once there is one shared count source; a badge computed
      // from a second, differently-scoped query would be a number that
      // disagrees with the page it points at.
      { label: 'Inbox', to: '/documents/inbox' },
      // ONE trailing entry for the type admin, not two first-class tabs. The
      // document system's premise is that a type is a shape a light model
      // moves content between — kick-start from a known type, transform into
      // another — so authoring types field-by-field is upkeep, not the front
      // door. Data types live one click inside it.
      { label: 'Manage types', to: '/document-types' },
    ],
    [],
  );

  const pipelineNavItems = useMemo(
    () => [
      { label: 'All pipelines', to: '/pipelines' },
      {
        label: 'Pending approvals',
        to: '/pipelines/approvals',
        badge: pendingApprovalsCount > 0 ? String(pendingApprovalsCount) : undefined,
      },
      { label: 'Runs', to: '/pipelines/runs' },
    ],
    [pendingApprovalsCount],
  );

  // `/pipelines/:id` is a pipeline DETAIL page, which belongs under "All
  // pipelines" — but a prefix match would also light up Approvals and Runs,
  // since both are `/pipelines/...` too. Collapse anything that is not one of
  // those two onto the list tab.
  const pipelineNavActiveHref =
    location.pathname === '/pipelines/approvals' || location.pathname === '/pipelines/runs'
      ? location.pathname
      : '/pipelines';

  const renderNavLink = useCallback(
    (item: { to: string }, props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
      <a
        {...props}
        href={item.to}
        onClick={(e) => {
          // Let modified clicks through, so "open in new tab" still works.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          navigate(item.to);
        }}
      >
        {props.children}
      </a>
    ),
    [navigate],
  );

  const [showDevTools, setShowDevTools] = useState(false);
  const [showNewDocModal, setShowNewDocModal] = useState(false);
  const openNewDocument = useCallback(() => setShowNewDocModal(true), []);
  // Global keyboard shortcut help overlay, toggled by `?`.
  const [showShortcuts, setShowShortcuts] = useState(false);
  // Video call docked to sidebar — persists across document navigation
  const [dockedVideoDocId, setDockedVideoDocId] = useState<string | null>(null);

  // Collapsible left sidebar — collapsed state shows a 56px icon strip,
  // not a fully-hidden surface (the previous behavior left the main content
  // edge-to-edge with only an overlay hamburger as the entry point).
  //
  // Persisted, because a preference the app forgets is not a preference. The
  // control already existed and worked — it just reset to open on every
  // reload and every full-bleed route, so collapsing the sidebar was
  // something you did again and again and it never stayed done.
  //
  // Reads are guarded: localStorage throws outright in some contexts (a
  // private window with site data blocked, a screenshot/thumbnail renderer),
  // and the shell must still mount there. An unreadable preference is simply
  // the default.
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) !== 'collapsed';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarOpen ? 'open' : 'collapsed');
    } catch {
      // Nothing to do: the sidebar still works, it just will not be
      // remembered. Failing the render over a storage quota would be worse.
    }
  }, [sidebarOpen]);
  /**
   * A route has asked for the whole frame (see `AppChromeContext`).
   *
   * Owned HERE rather than by the page, because the padding it removes belongs
   * to the shell — a page cannot un-pad a container it does not render.
   */
  const [fullBleed, setFullBleed] = useState(false);
  // Where the global nav's first tab starts: the brand box (24px inset +
  // 156px of "WebSocket Gateway") plus the header's 16px gap. Window-anchored,
  // so it is the same at every sidebar width. The section band below uses it
  // as a floor so it can never out-dent the row it belongs under.
  const GLOBAL_NAV_LEFT = 196;
  const SIDEBAR_COLLAPSED_WIDTH = 56;
  const SIDEBAR_OPEN_WIDTH = 260;
  const SIDEBAR_WIDTH = sidebarOpen ? SIDEBAR_OPEN_WIDTH : SIDEBAR_COLLAPSED_WIDTH;
  const HEADER_H = 53;
  // The band's TOTAL height, border included — measured, not derived. The tabs
  // are `h-9` and the 1px rule sits inside that box, so the whole band is 36px
  // and not 37; assuming otherwise leaves a 1px seam between the band and the
  // sidebar hanging below it, which is the exact class of drift the header
  // contract test exists to catch. Mirrors `--app-subnav-h: 36px` in
  // index.css, which the document header's sticky offset reads.
  const SUBNAV_H = 36;

  /**
   * The section band's descriptor, or null on a route that has no section.
   *
   * Hoisted out of the JSX because three separate things now need to know
   * whether a band is on screen: the band itself, the sidebar's `top`, and the
   * body row's minimum height.
   */
  const sectionNav = (() => {
    // Not `doc-editor`: every documents route renders inside the explorer,
    // whose rail is titled and already lists the places the band named
    // (all documents, the inbox, the type admin). A band above a rail is the
    // same list twice, and at the global nav's inset it hung ~140px right of
    // the rail it duplicated. The type-admin pages have no rail, so the band
    // is still how they name their section.
    const inContent = activeView === 'doc-types' || activeView === 'field-types';
    const inSocial = activeView === 'social' || activeView === 'messages' || activeView === 'recordings';
    if (inContent) return { label: 'Documents', items: docNavItems, activeHref: location.pathname };
    if (inSocial) return { label: 'Social', items: socialNavItems, activeHref: location.pathname };
    if (activeView === 'pipelines') return { label: 'Pipelines', items: pipelineNavItems, activeHref: pipelineNavActiveHref };
    return null;
  })();
  const chromeH = HEADER_H + (sectionNav ? SUBNAV_H : 0);

  /**
   * The chat page lists conversations itself, so the shell must not.
   *
   * `/social/chat` renders its own rail — DMs first, unread badges, recency
   * order, roving focus — and the shell was drawing a second, poorer copy of
   * the same threads 260px to its left, plus a third list of the same rooms
   * above it. Three lists of one thing, in three orders, under two naming
   * conventions ("Rail Probe" in the shell, `rail-probe` in the rail), so a
   * reader cannot tell whether those are the same room.
   *
   * Scoped to the chat route and not to `activeView === 'social'`: Recordings
   * is also social and has no rail of its own, so the shell's lists are the
   * only way to change conversation from there and must stay.
   */
  const pageOwnsConversationList = location.pathname.startsWith('/social/chat');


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

      {/* Header bar.

          Height is FIXED at 53px, not derived from whatever the tallest
          control happens to be. Four separate places already hard-code 53 as
          the header height — the fixed sidebar's `top`, this column's
          `minHeight`, the sub-nav's sticky `top`, and doc-editor's
          `sticky top-[53px]` — and the bar had drifted to 57px (12px padding +
          a 32px nav item + 12px + a 1px rule). Everything anchored to 53 was
          therefore 4px too high: the page carried a permanent 4px scroll, and
          the moment it scrolled, the section sub-nav and the document header
          slid under this bar (z-index 33/34 against 50) and lost their top
          4px. That is what "the nav is not aligned" looks like on screen.

          Pinning the height instead of the padding means a taller control in
          this row can never silently re-break the four anchors again. */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: 53,
          padding: '0 1.5rem',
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

        {/* Center: primary navigation.
            Lives in the header rather than in a strip below it because this
            page already stacks a sub-nav, a breadcrumb and a document toolbar
            underneath — four horizontal bands before any content. The tabs are
            the one band that is the same everywhere, so they belong in the
            chrome that is also the same everywhere. */}
        <NavTabs
          items={mainNavItems}
          activeHref={mainNavActiveHref}
          aria-label="Primary"
          // Left-aligned beside the brand, NOT centred.
          //
          // `flex-1 justify-center` centred the tabs inside whatever space was
          // left over, which is not the middle of anything: the brand is 156px
          // and the status + account cluster is ~690px, so the tabs sat 276px
          // left of the window centre and read as misaligned. True centring
          // does not fit either — at 1728px a centred layout leaves ~660px a
          // side for a right cluster that needs ~690, so it would clip the
          // account controls.
          //
          // So they sit where a nav that cannot be centred belongs: next to
          // the wordmark.
          //
          // NOT on the same left edge as the section sub-nav below — that was
          // the old claim here and it was never true. Measured: this nav
          // starts at x=196 (header padding + wordmark + gap) and the sub-nav
          // at x=292 (sidebar + content padding), 96px apart. They cannot be
          // made to agree either, because collapsing the sidebar moves the
          // sub-nav to x=88 while this one stays put — chasing the alignment
          // would make a global nav jump 200px when a sidebar toggles.
          //
          // A shared left edge is therefore off the table, and everything
          // ELSE has to carry the relationship instead. `pill` is what does
          // it. Both variants now render the same item box (h-9 / px-3 /
          // gap-1), so the two rows keep one vertical rhythm and one
          // label-to-label step; the variants differ only in how ACTIVE is
          // marked, and that difference is the hierarchy — a filled brand
          // tint here, a 2px hairline in the section strip below.
          //
          // `pill` also drops the strip rule this nav has no use for: the
          // active tab's 2px underline used to float 12px above the header's
          // own bottom border with nothing under it.
          variant="pill"
          className="shrink-0"
          renderLink={renderNavLink}
        />

        {/* Right of the tabs: status, sized down to a glance.
            It reports a condition that is almost always "fine", so it should
            not compete with the navigation for the eye — `text-xs` cascades
            into the pill's label, which sets no size of its own. */}
        {/* `ml-auto` is what pushes the whole right-hand cluster to the edge
            now that the nav no longer expands to fill the row. */}
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <ConnectionPill
            state={connectionState}
            className="text-xs"
            data-testid={connectionState === 'connected' ? 'connected-indicator' : 'connection-status'}
            // Only the way BACK. "Disconnect" was a developer's lever from the
            // days this was a socket demo — nobody reading a document wants to
            // drop the socket, and the link sat beside "Connected" on every
            // page as if it were part of the status. The channel chip that
            // followed it ("general") went for the same reason: a page's
            // conversations are its own now, and a single global channel name
            // in the header described nothing the reader could see. Mid-flight
            // states get no action: the socket is already changing its mind.
            action={
              connectionState === 'disconnected' || connectionState === 'idle'
                ? { label: 'Reconnect', onClick: onReconnect, 'data-testid': 'ws-reconnect' }
                : undefined
            }
          />
        </div>

        {/* Right: user email + sign out + hamburger menu */}
        <div className="flex items-center gap-3 shrink-0">
          {userEmail && (
            <span className="text-sm text-text-secondary">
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
          {/* ONE Call control (video-vs-audio is a choice INSIDE its
              picker) + a separate Transcribe control. Replaces the old
              `Hangout` and `Audio` buttons, which opened the same lobby
              and differed only by an audioOnly boolean. See
              components/call/. */}
          <CallToolbarControls
            inCall={hangoutOpen}
            inCallUserCalls={inCallUserCalls}
            onCallUser={callUser}
            onCallUsers={callUsers}
            onOpenHangout={(audioOnly) => openHangout('global-hangout', [], [], audioOnly)}
          />
          {/* Button, not IconButton: every other control in this row is
              bordered, and IconButton has no bordered variant — as a ghost it
              rendered as a bare glyph floating between two outlined buttons. */}
          <Button
            onClick={toggleTheme}
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle dark mode"
            variant="ghost"
            size="sm"
          >
            {isDark ? '☀' : '☽'}
          </Button>
          <Button onClick={onSignOut} variant="ghost" size="sm">
            Sign Out
          </Button>
          {/* Hamburger — app-level menu */}
          <AppMenu
            activeView={activeView}
            showDevTools={showDevTools}
            onToggleDevTools={() => setShowDevTools(v => !v)}
          />
        </div>
      </div>

      {/* Body — sidebar + main */}

      {/* Section sub-navigation — ONE band, whichever section is open.
          Renders nothing on a route with no section (a preview, the dashboard)
          rather than an empty bordered strip.

          ## Why this is window-anchored, and why it used to not be
          
          It used to live INSIDE the content column, which is offset by the
          sidebar's width. That made its left edge move with the sidebar:
          collapsed it landed at 88 (out-denting its own parent by 108px, which
          reads as broken), expanded at 292 against the global nav's 196. A
          floor of `max(32, 196 - sidebarWidth)` fixed the collapsed case by
          construction — 56 + 140 = 196, exactly aligned — but could do nothing
          for the expanded one, where the arithmetic goes negative. The comment
          it replaced concluded the two rows "can never share a left edge",
          because both candidate fixes move the global nav and make it jump
          ~200px on a sidebar toggle.

          There was a third option: move THIS row instead. The section band is
          chrome, not page content — it names the section, the same thing the
          global tab above it names — so it belongs in the window, not in the
          column. Anchored here at `GLOBAL_NAV_LEFT` it shares an exact left
          edge with the global nav at every sidebar width, and neither row
          moves when the sidebar toggles. The sidebar hangs below both, which
          is also what it looks like in every app that has this shape.

          It used to render three DIFFERENT bands. Documents wrapped its
          NavTabs in a full-width bordered row; Social and Pipelines handed the
          job to NavTabs itself, which is `inline-flex`, so their rule
          shrink-wrapped the tabs and stopped dead after the last one — about
          150px of hairline in a 1400px column. Collapsing them into a single
          descriptor is what stops that drifting apart again. */}
      {sectionNav && (
        <div
          data-testid="section-nav-band"
          style={{
            position: 'sticky',
            top: HEADER_H,
            zIndex: 33,
            // Chrome colour, not page colour, and a rule that runs the full
            // window width. The header above is the same surface with the same
            // rule, so the two nav rows read as one block of chrome sitting on
            // the page rather than as a header plus a stray strip of page
            // furniture.
            background: 'var(--color-surface)',
            borderBottom: '1px solid var(--color-border)',
            paddingLeft: GLOBAL_NAV_LEFT,
            paddingRight: '1.5rem',
            transition: 'background 200ms ease',
          }}
        >
          {/* `border-b-0`: the rule the active tab's 2px indicator completes is
              the container's, one line lower — the tabs must not draw a second
              one above it. */}
          <div className="flex items-center gap-1">
            <NavTabs
              items={sectionNav.items}
              activeHref={sectionNav.activeHref}
              aria-label={sectionNav.label}
              className="border-b-0"
              renderLink={renderNavLink}
            />
          </div>
        </div>
      )}

      <div style={{ display: 'flex', minHeight: `calc(100vh - ${chromeH}px)` }}>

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
            // Below the chrome, not just below the header. The section band is
            // window-anchored now (see the band's own comment), so it spans the
            // full width and the sidebar hangs beneath it.
            top: chromeH,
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
              {/* The column's header: what this column is, and the control
                  that folds it. The collapse used to be a lone ✕ at the top
                  right — first in a row of connection controls under ROOMS,
                  then, with those gone, by itself above the first section,
                  attached to nothing, and reading as "close" when nothing
                  closes (the 56px strip stays). A header row gives it a place:
                  the label is set like the section headers below it
                  (CHANNELS, ACTIVITY), and the glyph is the fold direction
                  rather than a dismiss. */}
              <div className="mb-3 flex h-6 items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-text-tertiary">
                  Workspace
                </span>
                <IconButton
                  aria-label="Collapse sidebar"
                  title="Collapse sidebar"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSidebarOpen(false)}
                  icon={'\u00AB'}
                />
              </div>
              {/* Persistent hangout rooms — sourced from platform-api room
                  registry via the realtime-modules client hook (now owned by
                  HangoutDomainProvider). Placed ABOVE Channels so room
                  presence stays visible on first load without scrolling past
                  per-channel rosters. The composite renders its own header;
                  nothing leaks through this slot. */}
              {!pageOwnsConversationList && (
              <HangoutRoomsSection
                rooms={hangoutRooms}
                occupancyAdapter={subscribeRoomsIndex}
                participantId={roomParticipantId}
                onJoinRoom={joinHangoutRoom}
                // A room's chat channel IS its call lobby: `room:<slug>`. One
                // name for one place, so the conversation and the call are
                // the same room rather than two things that happen to share a
                // label.
                onOpenConversation={(room) =>
                  navigate(`/social/chat?channel=${encodeURIComponent(`room:${room.slug}`)}`)
                }
              />
              )}
              <CollapsibleSidebar
              // Carries WHO was clicked. Navigating to '/social/chat' alone
              // was a no-op from that page — the user clicked a name and
              // nothing happened. The route opens (or creates) the DM named
              // by `?dm=`.
              onOpenConversation={(id, kind) =>
                navigate(
                  kind === 'channel'
                    ? `/social/chat?channel=${encodeURIComponent(id)}`
                    : `/social/chat?dm=${encodeURIComponent(id)}`,
                )
              }
              presenceUsers={presenceUsers}
              showConversations={!pageOwnsConversationList}
              conversations={dmConversations}
              liveChannels={liveChannels}
              peopleNames={peopleNames}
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
            />
            </>
          ) : (
            <CollapsedIconStrip
              connectionState={connectionState}
              onExpand={() => setSidebarOpen(true)}
              onPipelines={() => navigate('/pipelines')}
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


          {/* Route content — rendered by React Router. Wrapped in a
              padded container so the tab bar above stays flush to the
              header but the page content below has breathing room. */}
          {/* Full-bleed drops the padding and the stack gap. An infinite canvas
              has no width it wants, so every reserved pixel is drawing surface
              the user does not get. */}
          <div style={{
            padding: fullBleed ? 0 : '1rem 2rem 1.5rem',
            display: 'flex', flexDirection: 'column',
            gap: fullBleed ? 0 : '1rem',
            flex: 1, minHeight: 0,
          }}>
            <ApiDegradedBanner health={apiHealth} />
            <ErrorBoundary name="RouteContent">
              <Suspense fallback={<div>Loading...</div>}>
                <Outlet context={{ dockedVideoDocId, setDockedVideoDocId, sidebarOpen, setSidebarOpen, fullBleed, setFullBleed, activityEvents, openNewDocument } satisfies AppChromeContext} />
              </Suspense>
            </ErrorBoundary>
          </div>

          {/* Docked-video document — stays mounted across navigation to preserve IVS connection.
              Only rendered when user is NOT on the docked doc's route; otherwise the primary
              Outlet owns that doc's mount (avoids double-mount / conflicting portals). */}
          {dockedVideoDocId && location.pathname !== `/documents/${dockedVideoDocId}` && (
            <ErrorBoundary name="DockedVideoEditor">
              <Suspense fallback={<div>Loading...</div>}>
              <div className="hidden">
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
