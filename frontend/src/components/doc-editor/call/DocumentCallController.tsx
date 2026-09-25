// frontend/src/components/doc-editor/call/DocumentCallController.tsx
//
// One document call per browser, owned above the routes.
//
// Mounted once inside `HangoutDomainProvider` (app-wide), so the call — its
// dock, its side panel, the follow target — outlives moving from one document
// to another (PLAN §8 risk 5), and the toolbar's Call button can read it.
// The page (`DocumentEditorPage`) renders the surfaces into its own frame
// through `DocumentCallAsideHost` / the dock binding; this component owns the
// state they read.
//
// Binding to RM's `useDocumentCall` lands with lane B's publish; until then
// the state is the honest idle value and the page's Call button opens the
// start drawer.

import { useCallback, useContext, useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import { useInRouterContext, useLocation } from 'react-router';
import { useIdentityContext } from '../../../contexts/IdentityContext';
import type { ActiveSession } from '../../../contexts/activeSession';
import {
  callSurfaceReducer,
  documentIdFromPath,
  headerCallAction,
  inCallCount,
  NO_CALL_SURFACE,
  toolbarCallLabel,
  type DocumentCallStateLike,
} from './documentCallModel';
import { DocumentCallContext, DocumentCallSessionReportContext, type DocumentCallContextValue } from './documentCallContext';

const IDLE_CALL: DocumentCallStateLike = {
  call: null,
  phase: 'idle',
  joined: false,
  isHost: false,
  elapsedMs: null,
  participants: [],
  following: null,
};

export interface DocumentCallControllerProps {
  children: ReactNode;
  /** True while the global hangout overlay holds a (non-document) call. */
  inOtherCall: boolean;
}

export function DocumentCallController(props: DocumentCallControllerProps) {
  // A provider test renders the domain with no router; the call then has no route.
  return useInRouterContext() ? <RoutedController {...props} /> : <ControllerCore {...props} pathname="" />;
}

function RoutedController(props: DocumentCallControllerProps) {
  const { pathname } = useLocation();
  return <ControllerCore {...props} pathname={pathname} />;
}

function ControllerCore({ children, inOtherCall, pathname }: DocumentCallControllerProps & { pathname: string }) {
  const routeDocumentId = documentIdFromPath(pathname);
  const { userId } = useIdentityContext();

  // Lane B: `useDocumentCall({ documentId: routeDocumentId, ... })` replaces this.
  const state: DocumentCallStateLike = IDLE_CALL;

  const [surface, dispatchSurface] = useReducer(callSurfaceReducer, NO_CALL_SURFACE);
  const [toolbarAnchor, setToolbarAnchor] = useState<HTMLElement | null>(null);

  const inDocumentCall = state.joined && state.phase !== 'ended' && state.phase !== 'idle';
  const header = useMemo(() => headerCallAction(state), [state]);
  const documentCallLive = state.call !== null && state.phase !== 'ended';
  const toolbarLabel = toolbarCallLabel({ onDocument: routeDocumentId !== null, documentCallLive, inDocumentCall, inOtherCall });

  // A drawer about THIS document's call-to-be closes when the route leaves
  // documents; the in-call panel stays (it follows the call, not the page).
  useEffect(() => {
    if (routeDocumentId === null && surface.surface === 'start') dispatchSurface({ type: 'close' });
  }, [routeDocumentId, surface.surface]);

  const onHeaderAction = useCallback(() => {
    if (header.intent === 'start') dispatchSurface({ type: 'toggle', surface: 'start' });
    else if (header.intent === 'toggle-panel') dispatchSurface({ type: 'toggle', surface: 'panel' });
    // 'join' binds to useDocumentCall().join with lane B.
  }, [header.intent]);

  const onToolbarAction = useCallback((): boolean => {
    if (inDocumentCall) { dispatchSurface({ type: 'toggle', surface: 'panel' }); return true; }
    if (routeDocumentId !== null && !inOtherCall && !documentCallLive) { dispatchSurface({ type: 'toggle', surface: 'start' }); return true; }
    return false;
  }, [inDocumentCall, routeDocumentId, inOtherCall, documentCallLive]);

  // Report the call up so `useActiveSession()` sees it (SPEC §5.3 last para).
  const report = useContext(DocumentCallSessionReportContext);
  const callId = state.call?.callId ?? null;
  const lobbyName = state.call?.documentId ?? null;
  const count = inCallCount(state.participants);
  const activePhase = state.phase;
  useEffect(() => {
    if (!report) return;
    if (!inDocumentCall || !callId) { report(null); return; }
    const session: ActiveSession = {
      inCall: activePhase === 'active',
      phase: activePhase === 'active' ? 'active' : activePhase === 'starting' ? 'creating' : 'connecting',
      lobbyName,
      roomSlug: null,
      roomName: null,
      callId,
      participantCount: Math.max(1, count),
      inRoomNotOnCall: false,
    };
    report(session);
  }, [report, inDocumentCall, callId, lobbyName, count, activePhase]);
  useEffect(() => () => report?.(null), [report]);

  const value = useMemo<DocumentCallContextValue>(() => ({
    routeDocumentId,
    selfUserId: userId,
    state,
    inDocumentCall,
    header,
    toolbarLabel,
    surface,
    dispatchSurface,
    onHeaderAction,
    onToolbarAction,
    setToolbarAnchor,
    toolbarAnchor,
  }), [routeDocumentId, userId, state, inDocumentCall, header, toolbarLabel, surface, onHeaderAction, onToolbarAction, toolbarAnchor]);

  return <DocumentCallContext.Provider value={value}>{children}</DocumentCallContext.Provider>;
}

export default DocumentCallController;
