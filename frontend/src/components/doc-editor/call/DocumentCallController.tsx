// frontend/src/components/doc-editor/call/DocumentCallController.tsx
//
// One document call per browser, owned above the routes.
//
// Mounted once inside `HangoutDomainProvider` (app-wide), so the call — its
// dock, its side panel, the follow target, its LVS media session — outlives
// moving from one document to another (PLAN §8 risk 5), and the toolbar's
// Call button can read it. The document page renders the surfaces into its
// own frame (`DocumentCallAsideHost`, `CallDockBinding`) and reports what only
// it knows (awareness, the Y.Doc meta writer, titles) through `reportPage`.
//
// Hooks: RM `useDocumentCall` (signalling + PA record + follow),
// `useIncomingDocumentCalls` (the ring), `useMediaDevices` and
// `useAudioVideoSettings` (the pre-check and the settings drawer).

import { useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router';
import {
  useAudioVideoSettings,
  useDocumentCall,
  useIncomingDocumentCalls,
  useMediaDevices,
  type DocumentCallAwarenessParticipant,
  type IncomingDocumentCall,
} from '@connorhoehn/realtime-modules/client/video';
import { useToastOptional } from '@connorhoehn/ui-components/shared';
import { useIdentityContext } from '../../../contexts/IdentityContext';
import { useWebSocketContext } from '../../../contexts/WebSocketContext';
import { usePeopleDirectory } from '../../../hooks/usePeopleDirectory';
import { PLATFORM_API_URL } from '../../../utils/platformApi';
import type { ActiveSession } from '../../../contexts/activeSession';
import {
  callIdFromSearch,
  callSurfaceReducer,
  documentIdFromPath,
  headerCallAction,
  NO_CALL_SURFACE,
  readResume,
  RESUME_KEY,
  toolbarCallLabel,
  type ResumeRecord,
} from './documentCallModel';
import {
  DocumentCallContext,
  DocumentCallSessionReportContext,
  type DocumentCallContextValue,
  type DocumentCallPageReport,
} from './documentCallContext';
import DocumentCallMediaSession, { type DocumentCallMediaReport } from './DocumentCallMediaSession';
import IncomingDocumentCallPopover from '../../call/IncomingDocumentCallPopover';
import { useHangoutDomainOptional } from '../../../providers/HangoutDomainProvider';
import { useLocalPublishState, usePublishChange, type PendingPublishChange } from '../../hangout/usePublishControl';

export interface DocumentCallControllerProps {
  children: ReactNode;
  /** True while the global hangout overlay holds a (non-document) call. */
  inOtherCall: boolean;
}

export function DocumentCallController(props: DocumentCallControllerProps) {
  // A provider test renders the domain with no router; the call then has no route.
  return useInRouterContext() ? <RoutedController {...props} /> : <ControllerCore {...props} pathname="" search="" navigate={null} />;
}

function RoutedController(props: DocumentCallControllerProps) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return <ControllerCore {...props} pathname={pathname} search={search} navigate={navigate} />;
}

interface CoreProps extends DocumentCallControllerProps {
  pathname: string;
  search: string;
  navigate: ((to: string) => void) | null;
}

function ControllerCore({ children, inOtherCall, pathname, search, navigate }: CoreProps) {
  const routeDocumentId = documentIdFromPath(pathname);
  const { userId, displayName, idToken } = useIdentityContext();
  const ws = useWebSocketContext();

  // The call is about the last document shown: moving off documents keeps it.
  const lastDocumentId = useRef<string | null>(routeDocumentId);
  if (routeDocumentId) lastDocumentId.current = routeDocumentId;
  const callDocumentId = routeDocumentId ?? lastDocumentId.current ?? '';

  // What the page knows and reports (awareness, meta writer, titles).
  const [page, setPage] = useState<DocumentCallPageReport | null>(null);
  const reportPage = useCallback((next: DocumentCallPageReport | null) => setPage(next), []);

  const [media, setMedia] = useState<DocumentCallMediaReport | null>(null);
  const [surface, dispatchSurface] = useReducer(callSurfaceReducer, NO_CALL_SURFACE);
  const [toolbarAnchor, setToolbarAnchor] = useState<HTMLElement | null>(null);

  const directory = usePeopleDirectory({ includeSelf: true });
  const people = useMemo(
    () => Object.fromEntries(directory.map((p) => [p.userId, { displayName: p.displayName, ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}) }])),
    [directory],
  );
  const gateway = useMemo(() => ({ sendMessage: ws.sendMessage, onMessage: ws.onMessage, connectionState: ws.connectionState }), [ws.sendMessage, ws.onMessage, ws.connectionState]);
  const idTokenRef = useRef(idToken);
  idTokenRef.current = idToken;
  const platformApi = useMemo(() => ({
    baseUrl: PLATFORM_API_URL,
    getAuthHeaders: (): Record<string, string> => (idTokenRef.current ? { Authorization: `Bearer ${idTokenRef.current}` } : {}),
  }), []);
  const identity = useMemo(() => ({ userId, displayName }), [userId, displayName]);
  const awareness = useMemo<{ participants: DocumentCallAwarenessParticipant[] } | undefined>(
    () => (page && page.documentId === callDocumentId ? { participants: page.awareness } : undefined),
    [page, callDocumentId],
  );

  const av = useAudioVideoSettings({ preview: surface.surface === 'settings' || surface.surface === 'start' });
  const devices = useMediaDevices();

  const inviteCallId = routeDocumentId ? callIdFromSearch(search) : null;
  const pageMetaWriter = page?.documentId === callDocumentId ? page.updateMeta : undefined;
  const call = useDocumentCall({
    documentId: callDocumentId,
    gateway,
    platformApi,
    identity,
    ...(awareness ? { awareness } : {}),
    settings: av.settings,
    callId: inviteCallId,
    media,
    people,
    ...(navigate ? { onNavigate: (id: string) => navigate(`/documents/${encodeURIComponent(id)}`) } : {}),
    ...(pageMetaWriter ? { updateDocumentMeta: pageMetaWriter } : {}),
  });

  // The ring. Joining from the popover opens the host document and joins.
  const joinRef = useRef(call.join);
  joinRef.current = call.join;
  const onAccept = useCallback((invite: IncomingDocumentCall, m: { micOn: boolean; cameraOn: boolean }) => {
    if (navigate && documentIdFromPath(window.location.pathname) !== invite.documentId) navigate(`/documents/${encodeURIComponent(invite.documentId)}`);
    void joinRef.current(invite.callId, m);
  }, [navigate]);
  const incoming = useIncomingDocumentCalls({ gateway, localUserId: userId || null, onAccept });

  const inDocumentCall = call.joined && call.phase !== 'ended' && call.phase !== 'idle';
  // RM counts the live roster for a call you are not in (0.97.1+), never a stale session count.
  const othersCount = call.inCallCount;
  const header = useMemo(() => headerCallAction({ ...call, participants: call.joined ? call.participants : [] }, othersCount), [call, othersCount]);
  // A ring for a call this browser has not discovered yet (the document was
  // open before the call began): re-read it, so the popover and the head's
  // `Join · N` have the call and its count.
  const ringCallId = incoming.current?.callId ?? null;
  const refreshCall = call.refresh;
  // A ring for a call this browser has not discovered yet (the document was
  // open before the call began): ask once; RM keeps it live from then on.
  useEffect(() => { if (ringCallId) refreshCall(); }, [ringCallId, refreshCall]);
  // Ringing counts as a call on this document: the toolbar reads Call, not Start call (mockup 05).
  const documentCallLive = header.live || incoming.current?.documentId === routeDocumentId;
  const toolbarLabel = toolbarCallLabel({ onDocument: routeDocumentId !== null, documentCallLive, inDocumentCall, inOtherCall });

  // A start drawer is about the document on screen: it closes when the route
  // leaves documents. The in-call panel stays (it follows the call).
  useEffect(() => {
    if (routeDocumentId === null && surface.surface === 'start') dispatchSurface({ type: 'close' });
  }, [routeDocumentId, surface.surface]);
  // Starting or joining swaps the start drawer out; ending closes the call's surfaces.
  useEffect(() => {
    if (inDocumentCall && surface.surface === 'start') dispatchSurface({ type: 'close' });
  }, [inDocumentCall, surface.surface]);
  const wasInCall = useRef(false);
  useEffect(() => {
    if (wasInCall.current && !inDocumentCall && surface.surface !== 'start') dispatchSurface({ type: 'close' });
    wasInCall.current = inDocumentCall;
  }, [inDocumentCall, surface.surface]);

  // Whether the dock may show the call (connecting, ended or failed): only for
  // a call this browser joined or tried to join — Join call from the popover
  // or an invite link mounts it in `connecting` (SPEC §2.5), and a join that
  // fails before it connects is shown there, not dropped on the floor — until
  // dismissed (or the call goes idle). A failed start stays in the start
  // drawer, which has its own banner. `everInCall` picks the banner's copy.
  const [hadJoined, setHadJoined] = useState(false);
  const [everInCall, setEverInCall] = useState(false);
  useEffect(() => { if (inDocumentCall) { setHadJoined(true); setEverInCall(true); } }, [inDocumentCall]);
  useEffect(() => { if (call.phase === 'connecting') setHadJoined(true); }, [call.phase]);
  useEffect(() => { if (call.phase === 'idle') { setHadJoined(false); setEverInCall(false); } }, [call.phase]);
  const dismissDock = useCallback(() => setHadJoined(false), []);

  const lastMedia = useRef({ micOn: true, cameraOn: true });
  useEffect(() => {
    if (inDocumentCall) lastMedia.current = { micOn: call.self.audioOn, cameraOn: call.self.cameraOn };
  }, [inDocumentCall, call.self.audioOn, call.self.cameraOn]);

  // Invite link `/documents/<id>?call=<callId>` (SPEC §5.2): once the call
  // resolves, join it — once per link, with the last-used media.
  const joinedFromLink = useRef<string | null>(null);
  const linkCallId = call.call?.callId ?? null;
  useEffect(() => {
    if (!inviteCallId || linkCallId !== inviteCallId || call.joined || call.phase === 'ended') return;
    if (joinedFromLink.current === inviteCallId) return;
    joinedFromLink.current = inviteCallId;
    void call.join(inviteCallId, lastMedia.current);
  }, [inviteCallId, linkCallId, call]);

  // The host muted or removed you: say so (RM `moderation`).
  const { toast } = useToastOptional() ?? {};
  const moderationAt = call.moderation?.at ?? null;
  const moderationRef = useRef(call.moderation);
  moderationRef.current = call.moderation;
  useEffect(() => {
    const m = moderationRef.current;
    if (!m || !toast) return;
    const by = directory.find((p) => p.userId === m.by)?.displayName ?? 'The host';
    toast(m.kind === 'muted' ? `${by} muted you` : `${by} removed you from the call`, { type: m.kind === 'removed' ? 'error' : 'info' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moderationAt]);

  // Who may publish (RM `useDocumentCall`, fed by the media session). Ours:
  // told when the host makes us view-only or lets us publish again; a grant
  // never starts anything, the dock and the toast offer "Turn on camera and
  // mic". The host's: a confirmed revoke / grant per person, keyed by user id;
  // a 403 means we are not the host after all, and the row action goes away.
  const publish = useLocalPublishState({
    publishRevoked: call.publishRevoked ?? false,
    publishRevokedReason: call.publishRevokedReason ?? null,
    startPublishing: call.startPublishing ?? null,
    toast: toast ?? null,
  });
  const revokePublishFor = call.revokePublish;
  const grantPublishFor = call.grantPublish;
  const applyPublishChange = useCallback(async (change: PendingPublishChange) => {
    const run = change.action === 'revoke' ? revokePublishFor : grantPublishFor;
    if (!run) throw new Error('This call cannot change who may publish');
    await run(change.id);
  }, [revokePublishFor, grantPublishFor]);
  const publishChange = usePublishChange({
    apply: applyPublishChange,
    isNotHost: (err) => (err as { status?: unknown } | null)?.status === 403,
    toast: toast ?? null,
  });

  // Resume after a reload (SPEC §4.3, PLAN §6): the tab remembers the call it
  // is in (sessionStorage, per tab) and rejoins it once on load; leaving
  // forgets it. The gateway keeps the seat for the rejoin grace.
  const resumeTried = useRef(false);
  useEffect(() => {
    if (resumeTried.current) return;
    resumeTried.current = true;
    let rec: ResumeRecord | null = null;
    try { rec = readResume(window.sessionStorage.getItem(RESUME_KEY), Date.now()); } catch { rec = null; }
    if (!rec) return;
    lastMedia.current = { micOn: rec.micOn, cameraOn: rec.cameraOn };
    void joinRef.current(rec.callId, { micOn: rec.micOn, cameraOn: rec.cameraOn }).catch(() => {
      try { window.sessionStorage.removeItem(RESUME_KEY); } catch { /* per-tab convenience */ }
    });
  }, []);
  const joinedCallId = inDocumentCall ? call.call?.callId ?? null : null;
  const joinedDocId = call.call?.documentId ?? null;
  const selfMic = call.self.audioOn;
  const selfCam = call.self.cameraOn;
  useEffect(() => {
    if (!joinedCallId || !joinedDocId) return;
    const write = () => {
      try {
        window.sessionStorage.setItem(RESUME_KEY, JSON.stringify({ callId: joinedCallId, documentId: joinedDocId, micOn: selfMic, cameraOn: selfCam, at: Date.now() }));
      } catch { /* per-tab convenience */ }
    };
    write();
    const timer = setInterval(write, 15_000);
    window.addEventListener('pagehide', write);
    return () => { clearInterval(timer); window.removeEventListener('pagehide', write); };
  }, [joinedCallId, joinedDocId, selfMic, selfCam]);
  const wasJoined = useRef(false);
  useEffect(() => {
    if (wasJoined.current && !inDocumentCall) {
      try { window.sessionStorage.removeItem(RESUME_KEY); } catch { /* per-tab convenience */ }
    }
    wasJoined.current = inDocumentCall;
  }, [inDocumentCall]);

  const onHeaderAction = useCallback(() => {
    if (header.intent === 'start') dispatchSurface({ type: 'toggle', surface: 'start' });
    else if (header.intent === 'toggle-panel') dispatchSurface({ type: 'toggle', surface: 'panel' });
    else if (call.call) void call.join(call.call.callId, lastMedia.current);
  }, [header.intent, call]);

  const onToolbarAction = useCallback((): boolean => {
    if (inDocumentCall) { dispatchSurface({ type: 'toggle', surface: 'panel' }); return true; }
    if (routeDocumentId !== null && !inOtherCall && !documentCallLive) { dispatchSurface({ type: 'toggle', surface: 'start' }); return true; }
    return false;
  }, [inDocumentCall, routeDocumentId, inOtherCall, documentCallLive]);

  // Join order (RM carries no join time): the order people are first seen in
  // the call, kept for the call's life. Tiles and People go host first, then this.
  const joinSeqRef = useRef<{ callId: string | null; seq: Map<string, number> }>({ callId: null, seq: new Map() });
  const seqCallId = call.call?.callId ?? null;
  if (joinSeqRef.current.callId !== seqCallId) joinSeqRef.current = { callId: seqCallId, seq: new Map() };
  for (const p of call.participants) {
    const seq = joinSeqRef.current.seq;
    if ((p.state === 'in-call' || p.state === 'reconnecting') && !seq.has(p.userId)) seq.set(p.userId, seq.size);
  }
  const joinSeq = joinSeqRef.current.seq;

  // Pop-out (dock ⤢, panel ⤢): hand the media to the global overlay on the
  // same lobby, and release this browser's dock session so there is one
  // publisher. The call's signalling stays here. Closing the overlay brings
  // the media back to the dock.
  const hangout = useHangoutDomainOptional();
  const [poppedOut, setPoppedOut] = useState(false);
  const openHangout = hangout?.openHangout;
  const meta = call.call;
  const popOut = useCallback(() => {
    if (!openHangout || !meta) return;
    setPoppedOut(true);
    openHangout(meta.lobbyName || meta.documentId, [], [], meta.media === 'audio', true);
  }, [openHangout, meta]);
  const overlayOpen = hangout?.hangoutOpen ?? false;
  useEffect(() => { if (poppedOut && !overlayOpen) setPoppedOut(false); }, [poppedOut, overlayOpen]);
  useEffect(() => { if (!inDocumentCall) setPoppedOut(false); }, [inDocumentCall]);

  // Report the call up so `useActiveSession()` sees it (SPEC §5.3 last para).
  const report = useContext(DocumentCallSessionReportContext);
  const callId = call.call?.callId ?? null;
  const lobbyName = call.call?.documentId ?? null;
  const count = call.inCallCount;
  const activePhase = call.phase;
  useEffect(() => {
    if (!report) return;
    if (!inDocumentCall || !callId) { report.session(null); return; }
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
    report.session(session);
  }, [report, inDocumentCall, callId, lobbyName, count, activePhase]);
  useEffect(() => () => { report?.session(null); report?.lobby(null); }, [report]);
  const knownLobby = call.call ? (call.call.lobbyName || call.call.documentId) : (incoming.current ? (incoming.current.lobbyName || incoming.current.documentId) : null);
  useEffect(() => { report?.lobby(knownLobby); }, [report, knownLobby]);

  const value = useMemo<DocumentCallContextValue>(() => ({
    routeDocumentId,
    selfUserId: userId,
    state: call,
    call,
    av,
    devices,
    incoming,
    media,
    publish,
    publishChange,
    directory,
    reportPage,
    page,
    popOut,
    poppedOut,
    hadJoined,
    everInCall,
    dismissDock,
    inDocumentCall,
    othersCount,
    joinSeq,
    header,
    toolbarLabel,
    surface,
    dispatchSurface,
    onHeaderAction,
    onToolbarAction,
    setToolbarAnchor,
    toolbarAnchor,
  }), [routeDocumentId, userId, call, av, devices, incoming, media, publish, publishChange, directory, reportPage, page, popOut, poppedOut, hadJoined, everInCall, dismissDock, inDocumentCall, othersCount, joinSeq, header, toolbarLabel, surface, onHeaderAction, onToolbarAction, toolbarAnchor]);

  const lvs = call.lvs;
  const desiredMedia = useMemo(() => ({ audioOn: call.self.audioOn, cameraOn: call.self.cameraOn }), [call.self.audioOn, call.self.cameraOn]);
  return (
    <DocumentCallContext.Provider value={value}>
      {children}
      <IncomingDocumentCallPopover inOtherCall={inOtherCall} />
      {call.joined && !poppedOut && lvs.stageToken && lvs.participantId && (
        <DocumentCallMediaSession
          key={lvs.sessionId ?? lvs.participantId}
          stageToken={lvs.stageToken}
          participantId={lvs.participantId}
          userId={userId}
          sessionId={lvs.sessionId}
          lobbyName={call.call ? (call.call.lobbyName || call.call.documentId) : null}
          desired={desiredMedia}
          onReport={setMedia}
        />
      )}
    </DocumentCallContext.Provider>
  );
}

export default DocumentCallController;
