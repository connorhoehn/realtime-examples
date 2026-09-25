// frontend/src/components/doc-editor/DocumentEditorPage.tsx
//
// Top-level page component for the collaborative document editor.
// Switches between editor, ack (review), and reader modes.
// Accepts WebSocket and identity props from the parent layout.

import { useState, useEffect, useCallback, useContext, useRef, useMemo, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { VideoDockSlot, FloatingDockBar } from '@connorhoehn/ui-components/doc-editor';
import { CALL_DOCK_DRAG_TYPE } from '@connorhoehn/ui-components/video';
import type { ViewMode, DocumentMeta, Participant, CommentAnchor } from '../../types/document';
import type { UseWebSocketReturn } from '../../hooks/useWebSocket';
import type { GatewayMessage } from '../../types/gateway';
import { useCollaborativeDoc } from '../../hooks/useCollaborativeDoc';
import { useSectionCursorGate } from '../../hooks/useSectionCursorGate';
import { useDocumentComments } from '../../hooks/useDocumentComments';
import { useDocumentReviews } from '../../hooks/useDocumentReviews';
import { useDocumentItems } from '../../hooks/useDocumentItems';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { CANVAS_BODY_KEY } from '@connorhoehn/realtime-modules/client';
import { useRooms } from '../../hooks/useRooms';
import { useConversations } from '../../hooks/useConversations';
import { composeDestinations } from '../../hooks/useDocumentShare';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
import {
  DocumentShareDialog,
  type DocumentPerson,
  type GeneralAccess,
  type ShareEntry,
} from '@connorhoehn/ui-components/doc-editor';
import { NO_ACTIVE_SESSION } from '../../contexts/activeSession';
import type { ActiveSession, ActiveSessionApi, ActiveSessionPhase } from '../../contexts/activeSession';
// Namespace import on purpose: `useActiveSession` is landing in this provider
// separately, so the page must compile and run before the export exists. See
// useActiveSessionSafe below.
import * as HangoutDomainModule from '../../providers/HangoutDomainProvider';
// Namespace import for the same reason: the call is wrapped in a try/catch
// (useShareToRoomSafe) because the hook throws without a WebSocketProvider.
import * as ShareToRoomModule from '../../hooks/useShareToRoom';
import type { UseShareToRoomResult } from '../../hooks/useShareToRoom';
import {
  effectiveRoomLobby,
  roomLobbyToRemember,
  roomLabelFor,
  roomLobbyFromShareTarget,
  homeRoomNotice,
} from './documentRoom';
import { useRoomActivityNotices } from './useRoomActivityNotices';
import { useVersionHistory } from '../../hooks/useVersionHistory';
import { loadTypes, refreshTypesFromServer } from '../../hooks/useDocumentTypes';
import { useMyMentionsAndTasks } from '../../hooks/useMyMentionsAndTasks';
import { useVideoSessions } from '../../hooks/useVideoSessions';
import { useDocumentLifecycle } from '../../hooks/useDocumentLifecycle';
import type { DocumentLifecycleStatus, LifecycleAction } from '../../hooks/useDocumentLifecycle';
import { useDocumentActions } from './useDocumentActions';
import { useDocumentTransform } from '../../hooks/useDocumentTransform';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { reportFocusedSection } from '../../lib/captureContext';
import { useSidebarPanels } from './useSidebarPanels';
import { useNavigateOptional } from '../../hooks/useNavigateOptional';
import { dmChatChannelFor } from '../../lib/dmChannel';
import { conversationPath } from '../../chat/conversationPath';
import { useDocumentAsideOptional } from './explorer/documentAside';
import DocumentRoomBubbles from './DocumentRoomBubbles';
import DocumentHeader from './DocumentHeader';
import DocumentAutomationsModal from './automation/DocumentAutomationsModal';
// Optional: this page is also mounted in tests with no ToastProvider above it,
// and a missing provider should cost the toast, not the page.
import { ChatIcon, DockedAside, FloatingCard, PinnedSlot, useToastOptional } from '@connorhoehn/ui-components';
import { FollowModeBar } from '@connorhoehn/ui-components/doc-editor';
import VersionHistoryPanel from './VersionHistoryPanel';
import ActivityFeed from './ActivityFeed';
import DocumentComposerDock, { DIAGRAM_AGENT_UNAVAILABLE } from './DocumentComposerDock';
import { WorkbenchStoreContext, useEditorShellBinding, type DocumentTaskReport } from './editorShellBinding';
import { createPresentationFrom, presentationOpenPath } from './useCreatePresentation';
import { runPagePath } from '../../chat/runPanel';
import type { ChatAttachmentDescriptor } from '../../hooks/useChatAttachmentUpload';
import { EditorShell, WorkspaceDocumentHeaderNotices, DocumentLifecyclePill } from '@connorhoehn/ui-components/doc-editor';
import VideoCallPanel from './VideoCallPanel';
import DocumentCallHeaderButton from './call/DocumentCallHeaderButton';
import DocumentCallAsideHost from './call/DocumentCallAsideHost';
import { useDocumentCallPage } from './call/useDocumentCallPage';
import { useCallLocation } from './call/useCallLocation';
import { useDocumentCallOptional } from './call/documentCallContext';
import { firstName } from './call/documentCallModel';
import CallDockBinding from './call/CallDockBinding';
import { VideoHistoryPanel } from '@connorhoehn/ui-components/doc-editor';
import MyMentionsPanel from './MyMentionsPanel';
import DocumentChatPanel from './DocumentChatPanel';
import ReviewMode from './ReviewMode';
import ReaderMode from './ReaderMode';
import SectionList from './SectionList';
import CanvasDocumentPane from './canvas/CanvasDocumentPane';
import { legacyBodyOffer, startAsPage } from './legacyBodyOffer';
import SectionedDocumentNotice from './SectionedDocumentNotice';
import DiagramDocumentPane from './canvas/DiagramDocumentPane';
import type { DiagramPresenceActions } from '@connorhoehn/ui-components/diagram';
import { useIsCanvasDocument } from './canvas/useIsCanvasDocument';
import { scrollToDocumentTarget } from './canvas/scrollToDocumentTarget';
import { AttachmentsPanel } from '@connorhoehn/ui-components/doc-editor';
import SectionComments from './SectionComments';
import TableOfContents from './TableOfContents';
import { Button as UIButton, Banner, Card, CardHeader, EmptyState, IconButton, InfoIcon, Inline, PeopleIcon } from '@connorhoehn/ui-components';
import { BriefTab, WorkMetaBar } from './brief/BriefTab';
import { savedAgoLabel } from './brief/savedAgo';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import WorkItemsPanel from './WorkItemsPanel';
import { SuggestionModeProvider, useDocumentSuggestions, useSuggestionModeOptional } from '../../editor/suggestions/SuggestionModeContext';
import { useCommentSuggestionVerdicts } from './canvas/useCommentSuggestionVerdicts';
import { accessRoleOf, modeForAccess, modeFromSearch } from './documentAccess';
import { useHangoutDomainOptional } from '../../providers/HangoutDomainProvider';
import DocumentSuggestionsPane from '../../editor/suggestions/DocumentSuggestionsPane';
import { useDocumentImageUpload } from '../../hooks/useDocumentImageUpload';
import { useHitlMirror } from '../../hooks/useHitlMirror';
import { useActionItemMirror } from '../../hooks/useActionItemMirror';
import type { DocumentType } from '../../types/documentType';
import type { WorkflowChoice } from '../../chat/commands/workflowCommand';
import { useDocumentFileMenu } from './useDocumentFileMenu';
import { canvasFragmentToMarkdown } from './useDocumentActions';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Extract plain text from a Y.XmlFragment.
 * XmlFragment.toString() returns XML-like markup (e.g. `<paragraph>text</paragraph>`).
 * This strips the tags while preserving line breaks between block-level elements.
 */
function xmlFragmentToText(frag: { toString(): string }): string {
  const xml = frag.toString();
  return xml
    .replace(/<\/?(paragraph|heading|blockquote|codeBlock|bulletList|orderedList|listItem|taskList|taskItem|horizontalRule|hardBreak|doc)[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')       // strip remaining inline tags (bold, italic, etc.)
    .replace(/\n{3,}/g, '\n\n')    // collapse excessive newlines
    .trim();
}

/**
 * The `picture` claim from the Cognito ID token, or undefined.
 *
 * App.tsx reads the same claim from the same token (`decodeAvatarUrl`) and
 * hands the result to the app-wide chat and presence hooks — but not down this
 * page's props, and both of this page's call sites are files this change does
 * not own. Reading the claim here rather than threading a prop through them
 * keeps the change inside the editor; the token is `useIdentityContext().idToken`,
 * which IS `config.cognitoToken`, so the two decoders see the same string.
 *
 * Never throws: a malformed or absent token means initials, which is what
 * `Avatar` renders without a `src` anyway.
 */
function avatarUrlFromToken(idToken: string | null): string | undefined {
  if (!idToken) return undefined;
  try {
    const payload = JSON.parse(atob(idToken.split('.')[1])) as Record<string, unknown>;
    return typeof payload.picture === 'string' && payload.picture ? payload.picture : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Contextual call affordance
// ---------------------------------------------------------------------------
//
// WHY a local boolean could not carry this control:
//
// `showVideoCall` answers "is THIS page showing a video panel?". The Call
// button was asked to answer "are you on a call?", which is a different
// question with a different owner. The two agree only while the call happens
// to live on this page; the moment it lives anywhere else — the floating
// widget, or a room joined from the rooms list — the page renders an inactive
// "Call" button on top of a running call, and pressing it mounts a second
// panel and forks the call in two. The page cannot answer from its own state,
// so it reads the session (`ActiveSession`) and derives the control from it.
//
// `showVideoCall` stays for the one case the session genuinely cannot cover:
// the standalone/demo mount where there is no provider and the local panel IS
// the whole story.

/** Id this page registers its gutter under; also how it recognises "docked here". */
const DOC_VIDEO_DOCK_ID = 'doc-editor-gutter';
/** The second home a document offers the call: a row along its bottom edge. */
export const DOC_BOTTOM_ROW_DOCK_ID = 'doc-editor-bottom-row';

export type CallIntent =
  /** Nothing is running anywhere — mounting the panel is what starts a call. */
  | 'start'
  /** Member of a room whose call we are not on. */
  | 'join-room'
  /** A call is already live elsewhere: MOVE it here, never start another. */
  | 'bring-here'
  /** It is docked here: hand it back to the floating widget. */
  | 'pop-out'
  /** Standalone/demo: no session exists, so the local panel is the call. */
  | 'close-local';

export interface CallAffordance {
  label: string;
  /** True only when a call is really running — see `ActiveSession.inCall`. */
  active: boolean;
  /** Offerable but not running, e.g. a room call waiting to be joined. */
  available: boolean;
  intent: CallIntent;
}

/**
 * A call exists or is being born. Everything from `creating` onwards must be
 * treated as "there is already a call", because the damage — a second call —
 * is done by clicking during the negotiation window, not after it.
 */
function isCallInFlight(phase: ActiveSessionPhase): boolean {
  return phase === 'creating' || phase === 'joining' || phase === 'connecting' || phase === 'active';
}

/**
 * The whole button, as data. Pure so the four states can be pinned without a
 * provider, a socket or an SFU anywhere near the test.
 */
export function deriveCallAffordance(
  session: ActiveSession,
  opts: { dockedHere: boolean; showVideoCall: boolean },
): CallAffordance {
  if (isCallInFlight(session.phase)) {
    // Only `inCall` licenses the words "In call". Saying it while we are still
    // negotiating invites the second click that drops the call.
    const label = session.inCall ? 'In call' : 'Connecting…';
    return opts.dockedHere
      ? { label, active: true, available: false, intent: 'pop-out' }
      : { label, active: true, available: false, intent: 'bring-here' };
  }
  if (session.inRoomNotOnCall) {
    return {
      label: `Join ${session.roomName ?? session.roomSlug ?? 'room'}`,
      active: false,
      available: true,
      intent: 'join-room',
    };
  }
  if (opts.showVideoCall) {
    // The local panel being OPEN is not being in a call — it is a panel that
    // offers to start one ("Start a video call with collaborators on this
    // document"). Labelling it "In call" was a lie the live page told
    // immediately: click Call once and the button claimed a call that did not
    // exist, while the panel beside it still asked you to start one.
    //
    // Only `isCallInFlight` above may say "In call". This branch describes the
    // PANEL, so it names the panel.
    return { label: 'Video', active: true, available: false, intent: 'close-local' };
  }
  return { label: 'Call', active: false, available: false, intent: 'start' };
}

/**
 * The document is read-only, according to the server.
 *
 * Pure and exported so the rule can be pinned without mounting a page that
 * wants a WebSocket — the same reason `deriveCallAffordance` above is shaped
 * this way, and worth it here because this boolean is the ONLY thing standing
 * between an approved document and someone typing into it.
 *
 * It used to be `meta.status === 'final'`: a Y.Doc scalar any connected client
 * could set on itself over `crdt:update`, a path with no authorization at all.
 * Status is the lifecycle API's now, and this reads that.
 *
 * Two states lock, for different reasons. `finalized` is TERMINAL — no action
 * leaves it, for anyone. `approved` is signed off and comes back only through
 * the server's `reopen`. `draft`, `in_review` and `changes_requested` are all
 * states in which people are still expected to write, so none of them lock.
 *
 * `draft` is also what the hook reports before its first load completes, which
 * makes an unloaded page editable. That is the right way round: a spurious
 * lock on a slow network is a worse lie than a moment of optimism, and every
 * write is authorized server-side regardless of what this returns.
 */
export function isDocumentLocked(status: DocumentLifecycleStatus): boolean {
  return status === 'finalized' || status === 'approved';
}

/** What a page gets when nobody is answering: the contract's honest zero. */
const NO_SESSION_API: ActiveSessionApi = {
  session: NO_ACTIVE_SESSION,
  dockDragging: false,
  registerDockTarget: () => () => {},
  activeDockId: null,
  dockTo: () => {},
};

/**
 * Reads the session without requiring it.
 *
 * Two absences have to degrade rather than crash: the export does not exist
 * yet (it is being added to HangoutDomainProvider in parallel), and there is
 * no provider above us at all (the editor is mounted standalone in demos and
 * in tests). Hook order stays stable because whether the export exists is a
 * module-load fact, not a render-time one.
 */
function useActiveSessionSafe(): ActiveSessionApi {
  const hook = (HangoutDomainModule as unknown as {
    useActiveSession?: () => ActiveSessionApi;
  }).useActiveSession;
  let api: ActiveSessionApi | undefined;
  try {
    api = hook?.();
  } catch {
    // A provider-less mount throws in the same place on every render, so the
    // hook count does not drift.
    api = undefined;
  }
  return api ?? NO_SESSION_API;
}

/** What sharing looks like where there is no socket to share over. */
const NO_SHARE_TO_ROOM: UseShareToRoomResult = {
  canShare: false,
  roomName: null,
  sharing: false,
  error: null,
  share: async () => false,
  clearError: () => {},
};

/**
 * Same degrade-don't-crash contract as useActiveSessionSafe: useShareToRoom
 * reads the WebSocket context, which THROWS when there is no provider above
 * it — the standalone/demo mount and most of this page's tests. A page with no
 * socket has no room feed to post into, which is exactly `canShare: false`.
 */
function useShareToRoomSafe(): UseShareToRoomResult {
  const hook = (ShareToRoomModule as unknown as {
    useShareToRoom?: () => UseShareToRoomResult;
  }).useShareToRoom;
  let api: UseShareToRoomResult | undefined;
  try {
    api = hook?.();
  } catch {
    api = undefined;
  }
  return api ?? NO_SHARE_TO_ROOM;
}

export interface DocumentCallAffordanceProps {
  /** The page's local panel flag — only decides anything when no session exists. */
  showVideoCall: boolean;
  /** Mount the page's own panel. This STARTS a call, so it is intent-gated. */
  onStartLocal: () => void;
  /** Tear the page's own panel down. */
  onCloseLocal: () => void;
  /**
   * Enter the call the document's ROOM is already running.
   *
   * Distinct from `onStartLocal`, and the distinction is the whole point: the
   * affordance can already tell "this room has a call you are not on" from
   * "there is no call" — it renders "Join <room>" for the first — and then
   * both clicks mounted the page's own panel, i.e. started a SECOND call
   * beside the one it had just offered to join.
   *
   * Optional: a host with no hangout provider (a test, a read-only embed)
   * keeps the old fall-through rather than crashing.
   */
  onJoinRoom?: (slug: string) => void;
}

/**
 * The call control's state and click behaviour, without any markup.
 *
 * Extracted because the BUTTON now lives in DocumentHeader while the DOCK
 * lives in the page body — two render sites, one answer. Deriving it twice
 * would let the header and the dock disagree about whether a call is running,
 * which is the class of bug this whole contract exists to prevent.
 */
export function useDocumentCallAffordance(opts: DocumentCallAffordanceProps) {
  const { session, activeDockId, dockTo } = useActiveSessionSafe();
  const dockedHere = activeDockId === DOC_VIDEO_DOCK_ID;
  const affordance = deriveCallAffordance(session, {
    dockedHere,
    showVideoCall: opts.showVideoCall,
  });

  const onClick = useCallback(() => {
    switch (affordance.intent) {
      case 'bring-here': dockTo(DOC_VIDEO_DOCK_ID); break;
      case 'pop-out': dockTo(null); break;
      case 'close-local': opts.onCloseLocal(); break;
      case 'join-room': {
        // The room's own lobby, never a new one. Falling through to
        // `onStartLocal` here is what forked a document's call away from the
        // conversation it belongs to.
        const slug = session.roomSlug;
        if (slug && opts.onJoinRoom) opts.onJoinRoom(slug);
        else opts.onStartLocal();
        break;
      }
      default: opts.onStartLocal(); break;
    }
  }, [affordance.intent, dockTo, opts, session.roomSlug]);

  return { affordance, onClick };
}

/**
 * The document page's call DOCK. Registers the page's gutter as a home for the
 * call video, so "bring it here" has somewhere to land.
 */
export function DocumentCallAffordance() {
  const { session, registerDockTarget, activeDockId, dockTo } = useActiveSessionSafe();
  const dockedHere = activeDockId === DOC_VIDEO_DOCK_ID;

  // The node the live widget is portaled INTO, created once and never
  // replaced. React reconciles a portal by its container: hand it a different
  // container and it deletes the subtree and mounts a new one, which for a
  // call means a fresh <video> and a torn-down MediaStream every time the user
  // moves it. So the container's identity is constant and only its PARENT
  // changes — the same single-mount trick this page already uses for its local
  // VideoCallPanel (see `videoHost` below).
  const [dockHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('div');
    el.style.width = '100%';
    el.style.height = '100%';
    return el;
  });

  useEffect(() => {
    if (!dockHost) return;
    // Registering only OFFERS the surface; the widget decides. Yanking the
    // video in on mount would steal it from wherever the user put it.
    return registerDockTarget({ id: DOC_VIDEO_DOCK_ID, label: 'This document', element: dockHost });
  }, [registerDockTarget, dockHost]);

  // The slot only renders its content area while docked, so the host lives in
  // the document exactly as long as the call is ours to show. Undocked it is
  // detached rather than hidden: a portal into a detached node costs nothing,
  // where a hidden one keeps decoding video nobody can see.
  const [slotBody, setSlotBody] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!dockHost) return;
    if (slotBody) slotBody.appendChild(dockHost);
    else dockHost.parentNode?.removeChild(dockHost);
  }, [dockHost, slotBody]);
  useEffect(() => () => { dockHost?.parentNode?.removeChild(dockHost); }, [dockHost]);

  // A call that ended cannot still be docked. Without this the gutter keeps an
  // empty video frame open after the hang-up, and the button reads "pop out"
  // for a call that is gone.
  useEffect(() => {
    if (dockedHere && !isCallInFlight(session.phase)) dockTo(null);
  }, [dockedHere, session.phase, dockTo]);

  const handleDockDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    // Only a call may land here. Text, a file or a link dragged into the
    // gutter is a gesture aimed at the document; treating it as a dock request
    // would move the video for something the user never asked to move.
    if (!e.dataTransfer?.types?.includes(CALL_DOCK_DRAG_TYPE)) return;
    dockTo(DOC_VIDEO_DOCK_ID);
  }, [dockTo]);

  const handleUndock = useCallback(() => dockTo(null), [dockTo]);


  // The BUTTON is not rendered here any more — it lives in DocumentHeader,
  // which can now express all four states via `callVariant`/`callLabel`. It
  // sat here only because the header used to render its label off a boolean;
  // a lone button on its own full-width row left a band of dead space between
  // the header and the document, and read as a stray control rather than part
  // of the header's action group.
  //
  // What stays is the DOCK: the host element, its registration, and the slot.
  // Those are page geometry, not a header concern.
  return (
    // Fills the gutter column it is rendered into. The old `px-4` +
    // `ml-auto w-72` was page-band geometry from when this floated above the
    // toolbar — 288px of content pushed into a 280px column, which is what
    // clipped the video off its right edge.
    //
    // `canAccept` is the session, not this page's opinion: with no call there
    // is nothing to catch, and an always-present empty frame advertises a
    // feature that is not running to every reader who never makes a call.
    <div className="w-full pb-2">
      <div className="w-full">
        <VideoDockSlot
          docked={dockedHere}
          canAccept={session.inCall}
          // Also reachable by dragging the widget's body, not just its grip.
          dockId={DOC_VIDEO_DOCK_ID}
          label="Call"
          hint="Drop the call here to read alongside it"
          undockLabel="Pop the call back out"
          onRequestUndock={handleUndock}
          onDrop={handleDockDrop}
          data-testid="doc-call-dock"
        >
          {/* Landing pad for the live widget — see `dockHost`. */}
          <div ref={setSlotBody} className="h-full w-full" />
        </VideoDockSlot>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface DocumentEditorPageProps {
  documentId: string;
  /**
   * Rendered INSIDE another surface — beside a conversation — rather than as
   * the document route. The page then has no "back" (the thing you came from
   * is right there), no video dock (the call belongs to the conversation), and
   * the host frames it. Everything about the document itself is unchanged: the
   * same live editor, the same macros, the same collaboration.
   */
  embedded?: boolean;
  /**
   * This embed IS the window — let the call dock into it after all.
   *
   * `embedded` normally turns the video dock off because a document beside a
   * conversation is a reading pane and the call belongs to the thread next to
   * it. A whiteboard is the other case: it takes the whole pane, the thread
   * is not on screen, and two people drawing together are usually on a call
   * while they do it. Defaults to `!embedded`.
   */
  callDock?: boolean;
  /** The live title (Y meta), for a host that frames the document and shows the name itself. */
  onTitleChange?: (title: string) => void;
  documentType?: string;  // template type for auto-populating sections
  ws: UseWebSocketReturn;
  userId: string;
  displayName: string;
  color?: string;
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
  activityPublish: (eventType: string, detail: Record<string, unknown>) => void;
  activityEvents: import('../../hooks/useActivityBus').ActivityEvent[];
  onBack?: () => void;
  /** Whether the video call is docked to the left sidebar (managed by AppLayout) */
  isVideoDocked?: boolean;
  /** Dock the video panel to the left sidebar */
  onDockVideo?: () => void;
  /** Undock the video panel from the left sidebar */
  onUndockVideo?: () => void;
}

/** A `?mode=` deep link, read once. Absent, access decides — see documentAccess.ts. */
function getInitialMode(): ViewMode | null {
  if (typeof window === 'undefined') return null;
  return modeFromSearch(window.location.search);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * The document's SECOND dock: a row along the bottom edge.
 *
 * The gutter dock holds the call in a column beside the text — right when the
 * call is what you are doing. When the document is what you are doing and the
 * call is company, the people belong along the bottom, out of the page's
 * width. The reader chooses a destination by dragging the call. A diagram
 * has no gutter, so for it this is the only dock.
 *
 * Nothing renders while the page is just sitting there — no reserved band.
 * The offer appears only while a call is actually being dragged, as the
 * `ghost` below; the rest of the time this is invisible.
 *
 */
export function DocumentBottomRowDock() {
  const { session, registerDockTarget, activeDockId, dockTo, dockDragging } = useActiveSessionSafe();
  const dockedHere = activeDockId === DOC_BOTTOM_ROW_DOCK_ID;

  const [dockHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('div');
    el.style.width = '100%';
    return el;
  });

  useEffect(() => {
    if (!dockHost) return;
    return registerDockTarget({ id: DOC_BOTTOM_ROW_DOCK_ID, label: 'Bottom of this document', element: dockHost, layout: 'row' });
  }, [registerDockTarget, dockHost]);

  const [slotBody, setSlotBody] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!dockHost) return;
    if (slotBody) slotBody.appendChild(dockHost);
    else dockHost.parentNode?.removeChild(dockHost);
  }, [dockHost, slotBody]);
  useEffect(() => () => { dockHost?.parentNode?.removeChild(dockHost); }, [dockHost]);

  // The call ended while it was down here: nothing to show, so stop claiming it.
  useEffect(() => {
    if (dockedHere && !isCallInFlight(session.phase)) dockTo(null);
  }, [dockedHere, session.phase, dockTo]);

  return (
    <FloatingDockBar
      docked={dockedHere}
      // The ghost: only while the call is being dragged, only while there is
      // a call to drop. The widget's pointer-drag lands on `dockId`.
      ghost={dockDragging && session.inCall}
      dockId={DOC_BOTTOM_ROW_DOCK_ID}
      ghostLabel="Drop the call here — people along the bottom of this page"
      label="Call, along the bottom of this document"
      data-testid="doc-bottom-row-dock"
    >
      {/* Landing pad for the live row — see `dockHost`. */}
      <div ref={setSlotBody} className="w-full" />
    </FloatingDockBar>
  );
}

// The page body. `DocumentEditorPage` (the default export, at the bottom of
// this file) mounts `SuggestionModeProvider` ABOVE it so the body can read the
// document's suggestions itself — see `hasSuggestions` and the `gutterLead`
// it gates. With the provider rendered inside this component, as it used to
// be, the page could not know whether the review pane had anything to say and
// had to pass a lead on the off-chance, which is what reserved the margin.
function DocumentEditorPageBody({
  documentId,
  embedded = false,
  callDock,
  onTitleChange,
  documentType,
  ws,
  userId,
  displayName,
  color = '#3b82f6',
  onMessage,
  // Renamed on the way in: the name `activityPublish` is taken further down
  // by the wrapper that ALSO posts room notices, and every call site in this
  // file goes through that. Nothing loses the bus — the wrapper's contract is
  // to call this for every event, first, unconditionally.
  activityPublish: publishActivityEvent,
  activityEvents,
  onBack,
  isVideoDocked,
  onDockVideo,
  onUndockVideo,
}: DocumentEditorPageProps) {
  // The mode is not chosen here: `access` below sets it from who the reader
  // is and where the document is in its lifecycle. A deep link may pin it.
  const [urlMode] = useState<ViewMode | null>(getInitialMode);
  const [mode, setMode] = useState<ViewMode>(urlMode ?? 'editor');
  // Inside the Documents route the page renders in the library EditorShell:
  // the route supplies crumbs, title, rename and the Editor / Comments /
  // Versions / History tabs (editorShellBinding.ts). Embedded beside a chat,
  // or mounted with no route (tests), it keeps its own header.
  const editorShellBinding = useEditorShellBinding();
  const shell = embedded ? null : editorShellBinding;
  const workbenchStore = useContext(WorkbenchStoreContext);
  const historyDeepLink = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('history') === '1';
  const {
    showHistory,
    showMyItems,
    showVideoHistory,
    showChat,
    toggleChat,
    openPanel,
    toggleHistory: panelToggleHistory,
    toggleMyItems: panelToggleMyItems,
    toggleVideoHistory: panelToggleVideoHistory,
    closePanel,
  } = useSidebarPanels({
    // With the shell, `?history=1` is the Versions tab (below), not a drawer.
    initialPanel: historyDeepLink && !shell ? 'history' : null,
  });
  const setShellTab = shell?.setActiveTab;
  useEffect(() => {
    if (historyDeepLink && setShellTab) setShellTab('versions');
    // Once, on arrival: the deep link names where to land, not a state to hold.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!setShellTab]);
  const [showVideoCall, setShowVideoCall] = useState(isVideoDocked ?? false);
  // How many changes are proposed: the Suggestions tab in the side column
  // registers only when there is at least one, and wears the count.
  const suggestionCount = useDocumentSuggestions().length;

  // Track window width for responsive TOC/video hiding
  const [windowWidth, setWindowWidth] = useState(typeof window !== 'undefined' ? window.innerWidth : 1400);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const showTOC = windowWidth >= 1200;
  const showInlineVideo = windowWidth >= 900;

  // Sticky scroll for video and TOC — starts in flow, switches to fixed on scroll
  const [sidebarFixed, setSidebarFixed] = useState(false);
  const videoSpacerRef = useRef<HTMLDivElement>(null);
  const tocSpacerRef = useRef<HTMLDivElement>(null);
  const [videoLeft, setVideoLeft] = useState(0);
  const [, setTocLeft] = useState(0);
  // Remember the initial top offset of the spacer divs (measured once on first scroll)
  const spacerInitialTopRef = useRef<number | null>(null);
  // Fixed top = AppLayout header (53px) + sticky doc header (~93px)
  const FIXED_TOP = 146;

  const updatePositions = useCallback(() => {
    // Measure the initial offset once from whichever spacer is present
    if (spacerInitialTopRef.current === null) {
      const spacer = videoSpacerRef.current ?? tocSpacerRef.current;
      if (spacer) {
        spacerInitialTopRef.current = spacer.getBoundingClientRect().top + window.scrollY;
      }
    }
    const threshold = spacerInitialTopRef.current ?? 250;
    const shouldFix = window.scrollY > threshold - FIXED_TOP;
    setSidebarFixed(shouldFix);
    // Capture left positions from the spacer divs
    if (videoSpacerRef.current) setVideoLeft(videoSpacerRef.current.getBoundingClientRect().left);
    if (tocSpacerRef.current) setTocLeft(tocSpacerRef.current.getBoundingClientRect().left);
  }, []);

  useEffect(() => {
    const onResize = () => {
      spacerInitialTopRef.current = null;
      updatePositions();
    };
    window.addEventListener('scroll', updatePositions, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.removeEventListener('scroll', updatePositions);
      window.removeEventListener('resize', onResize);
    };
  }, [updatePositions]);

  // Re-evaluate fixed positioning when video panel toggles
  useEffect(() => {
    // Small delay to let the spacer div mount
    const t = setTimeout(() => {
      spacerInitialTopRef.current = null;
      updatePositions();
    }, 50);
    return () => clearTimeout(t);
  }, [showVideoCall, updatePositions]);
  const [followingUserId, setFollowingUserId] = useState<string | null>(null);
  // The toolbar slot the canvas pane portals "Convert to page" into. State, not
  // a ref: the pane must RE-RENDER once the element exists, and a ref mutation
  // would leave it portaling into null forever.
  const [formatActionsEl, setFormatActionsEl] = useState<HTMLDivElement | null>(null);
  // Sectioned-format deprecation: when the notice is up, Convert to page renders
  // inside it instead of the toolbar slot (see SectionedDocumentNotice).
  const [deprecationSlotEl, setDeprecationSlotEl] = useState<HTMLElement | null>(null);
  const [commentSidebarOpen, setCommentSidebarOpen] = useState(false);
  const [commentSectionId, setCommentSectionId] = useState<string | null>(null);

  // `userId` on this page is the per-socket client id (see App.tsx). A DM
  // channel is named by the STABLE identities of its members — the same id
  // the chat page uses — so the identity context's is the one to derive from.
  const { idToken, userId: identityUserId } = useIdentityContext();
  // The viewer's own avatar, for messages they send FROM this page.
  //
  // `useChat` attaches `metadata.avatarUrl` to every outbound message and the
  // thread renders it; with nothing to attach, the same person's messages had
  // a picture in Messages and initials in a document — one person appearing as
  // two. The page is not handed an avatar (it takes `userId` and `displayName`
  // as props and neither call site has one to give), but it IS handed the
  // token the claim lives in, which is the same token App.tsx decodes for the
  // rest of the app. See `avatarUrlFromToken`.
  const viewerAvatarUrl = useMemo(() => avatarUrlFromToken(idToken), [idToken]);
  const videoSessions = useVideoSessions(documentId, idToken);

  const {
    meta,
    sections,
    synced,
    persistenceState,
    pendingUpdateCount,
    retryPersistence,
    updateMeta,
    addSection,
    updateSection,
    addItem: yjsAddItem,
    updateItem: yjsUpdateItem,
    removeItem: yjsRemoveItem,
    getSectionFragment,
    ydoc,
    provider,
    exportJSON,
    participants,
    awareness,
  } = useCollaborativeDoc({
    documentId,
    mode,
    ws,
    userId,
    displayName,
    color,
    onMessage,
  });
  useEffect(() => {
    if (!pendingUpdateCount) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pendingUpdateCount]);
  // The host beside a chat shows the document's name itself; keep it true
  // to the Y meta rather than to a list fetched before the last rename.
  useEffect(() => { if (onTitleChange && typeof meta?.title === 'string') onTitleChange(meta.title); }, [meta?.title, onTitleChange]);

  // ---- Canvas gate --------------------------------------------------------
  //
  // `meta.schemaVersion >= 2` is the ONE branch between the two authoring
  // surfaces. Above it the page is a single continuous document and `sections`
  // is frozen legacy data; below it nothing changes at all. Read here rather
  // than inside the pane because the section list, the section comment
  // sidebar, the TOC and the "load the demo" empty state all have to stand
  // down for a canvas, and those decisions are made above the pane.
  const isCanvas = useIsCanvasDocument(ydoc);
  /**
   * A document that IS a whiteboard, rather than a page containing one.
   *
   * Read from meta, not from the body: the body arrives over CRDT sync, so
   * inspecting it answers "unknown" for the first frames, and treating unknown
   * as "not a diagram" renders the page surface and swaps it a moment later.
   */
  const isDiagramDoc = meta?.docShape === 'diagram';
  // Whether the page has a margin column to dock a panel INTO. Only the
  // canvas page does (`gutterLead` below). A diagram is schemaVersion 2 too,
  // so `isCanvas` is true for it — but it is its own surface with no margin,
  // and gating the floating panels on `!isCanvas` alone left a diagram with
  // NO form of either: the header's "Chat · #room" and "My Items" buttons
  // flipped state and rendered nothing. Seen live in a room call: the
  // document shared into the call was a diagram, and its chat button did
  // nothing at all.
  const hasMarginColumn = isCanvas && !isDiagramDoc;
  // Where the conversation goes inside the explorer: its right-hand column,
  // on every kind of document. It used to dock into the canvas page's margin
  // column instead, which put the same conversation in two different places
  // depending on the shape of the document underneath — a card beside a page,
  // a column beside a diagram — and the card looked dropped in. One place.
  // Outside the explorer there is no column and the floating form stands.
  const documentAside = useDocumentAsideOptional();
  const chatInAside = showChat && !embedded && documentAside !== null;
  // On screen only when the column is open: collapsed, the panel has nowhere
  // to be, and the room reaches the reader as bubbles instead.
  const chatOnScreen = showChat && !(chatInAside && documentAside?.host === null);
  // Opening the conversation opens the column to it; the page's toggle is
  // the same gesture as choosing the tab.
  const openAside = documentAside?.open;
  useEffect(() => {
    if (chatInAside && openAside) openAside('conversation');
  }, [chatInAside, openAside]);
  // And the tab IS the request: the column coming to show the conversation
  // — opened to it, or switched to it — opens the panel, so there is no
  // "closed" state to explain in the column and no second button. On the
  // TRANSITION only: the page shows one panel at a time, so re-asserting
  // this while the tab stayed put would slam My Items shut the moment it
  // opened.
  const asideShowsConversation = !!documentAside && !documentAside.collapsed && documentAside.activeId === 'conversation';
  const asideShowedConversation = useRef(false);
  useEffect(() => {
    const was = asideShowedConversation.current;
    asideShowedConversation.current = asideShowsConversation;
    if (asideShowsConversation && !was && !embedded) openPanel('chat');
  }, [asideShowsConversation, embedded, openPanel]);
  // The header's toggle, with the conversation in the column: showing, it
  // folds the column — the same gesture in reverse — rather than leaving an
  // open column with an empty dock.
  const onToggleChat = useCallback(() => {
    if (chatInAside && asideShowsConversation && documentAside) {
      documentAside.close();
      closePanel();
      return;
    }
    toggleChat();
  }, [chatInAside, asideShowsConversation, documentAside, closePanel, toggleChat]);


  // Where a document can be sent.
  //
  // Sharing used to mean "post into the room I am sitting in" and nothing
  // else: no channel, no DM, not even a room you were not currently in. A
  // document that cannot be sent to a person is not connected to the chat in
  // any useful sense — sending someone a page you are writing is the whole
  // reason the two surfaces are in the same product.
  const { session: docCallSession } = useActiveSessionSafe();

  // Optional on purpose — a read-only embed or a component test renders this
  // page with no hangout provider, and the call control degrades to its old
  // behaviour rather than crashing. Declared HERE rather than beside its other
  // consumer further down because `hangoutRooms.rooms` is what puts a NAME to
  // the room the document remembers, and that has to be resolved with the rest
  // of the room derivation below.
  const hangoutDomain = useHangoutDomainOptional();

  // ------ The conversation this page belongs to ---------------------------
  //
  // Learned once, then remembered. The channel is the SAME one the header's
  // "Share to #room" button posts into with no explicit destination — both
  // steps come from useShareToRoom rather than being re-written here; see the
  // note at the top of DocumentChatPanel for what a one-character
  // disagreement costs.
  //
  // The live session is only the FIRST source. It used to be the only one, and
  // that made the chat panel and the share button appear and disappear for
  // reasons a reader could not see: `sourceId` is written as '' at every
  // creation site, so nothing on a document said which room it was in, and
  // opening the same page from the document list instead of from a room lost
  // its conversation entirely. So the first time a page IS read inside a room,
  // the room is written into meta (`roomLobby`) and the association survives
  // the session.
  const sessionRoomLobby =
    docCallSession.lobbyName ??
    (docCallSession.roomSlug ? `room:${docCallSession.roomSlug}` : null);
  const docRoomLobby = effectiveRoomLobby(meta, sessionRoomLobby);
  const docRoomChannel = docRoomLobby
    ? ShareToRoomModule.roomFeedChannel(docRoomLobby)
    : null;
  // The heading names the lobby the CHANNEL came from, not whichever room the
  // reader happens to be calling from. Those are the same thing most of the
  // time and were derived separately anyway: on a call in #standup with a
  // document that remembers #design, this read `#standup` over #design's
  // thread — in the panel heading and in the header's "Chat · #standup"
  // button, which is the same value. A heading exists to say where what you
  // type is going to land, so it has to come from the same lobby the channel
  // did. See `roomLabelFor`.
  const docRoomLabel = roomLabelFor({
    lobby: docRoomLobby,
    sessionLobby: sessionRoomLobby,
    sessionRoomName: docCallSession.roomName,
    sessionRoomSlug: docCallSession.roomSlug,
    // The live rooms list, so a renamed room is named rather than sluggified.
    // `UpdateRoomInput` carries no `slug`, so a rename never moves the channel
    // — only the name — and this list is the only thing that hears about it
    // (`room.updated` patches it in place).
    rooms: hangoutDomain?.hangoutRooms.rooms,
  });
  // ...and, when that room is not the room the reader is standing in, one
  // sentence saying so. The preference for the remembered room is right and
  // was silent: the panel showed another room's thread with nothing to
  // explain why. See `homeRoomNotice`.
  const docRoomHomeNotice = homeRoomNotice({
    lobby: docRoomLobby,
    sessionLobby: sessionRoomLobby,
    lobbyLabel: docRoomLabel,
    sessionLabel: docCallSession.roomName ?? docCallSession.roomSlug,
  });

  // The strip names this panel while the column is collapsed: press it and
  // the column opens with the conversation showing.
  // Registered whether or not there IS a room yet: with none, the tab opens
  // to the ways of getting one (see `conversationStart` below).
  const registerAsidePanel = documentAside?.registerPanel;
  useEffect(() => {
    if (!registerAsidePanel || embedded) return;
    return registerAsidePanel({
      id: 'conversation',
      label: docRoomLabel ? `#${docRoomLabel}` : 'Conversation',
      icon: <ChatIcon size={14} />,
      onOpen: () => openPanel('chat'),
    });
  }, [registerAsidePanel, docRoomLabel, embedded, openPanel]);
  // Suggestions are a tab of the same column, with the open count on it —
  // not a card in the canvas margin that appeared on its own, took 280px
  // from the sheet, and could not be put away. The column opens to it when
  // the first suggestion arrives; after that the reader decides.
  useEffect(() => {
    if (!registerAsidePanel || embedded || suggestionCount === 0) return;
    return registerAsidePanel({
      id: 'suggestions',
      label: 'Suggestions',
      icon: <span aria-hidden="true">✎</span>,
      badge: suggestionCount,
    });
  }, [registerAsidePanel, embedded, suggestionCount]);
  // Not auto-opened: each suggestion is a bubble in the canvas margin beside
  // the text it changes, so the reader sees it where they are. The tab is the
  // bulk view (accept all, reject all), opened when they want it.


  // Remember it. Guarded on `meta` existing (the CRDT has synced) and on the
  // value actually changing, because updateMeta writes to a Y.Map and an
  // unconditional write on every render is a sync storm. A page that already
  // remembers a room is NOT re-pointed at whichever room you happen to be
  // calling from — the document belongs to one conversation, and silently
  // moving it because someone opened it mid-call elsewhere would take the
  // history away from the people using it.
  useEffect(() => {
    const learn = roomLobbyToRemember(meta, sessionRoomLobby);
    if (!learn || !meta) return;
    updateMeta({ ...meta, roomLobby: learn });
  }, [meta, sessionRoomLobby, updateMeta]);

  // ------ Telling the room what happens in here ---------------------------
  //
  // Wraps the activity bus publish: every event still reaches the bus (and so
  // the sidebar feed) unchanged, and the four room-worthy ones ALSO land in
  // the conversation above as system notices. See `roomNotice.ts` for which
  // four and why the rest are refused, and `useRoomActivityNotices.ts` for why
  // wrapping the publish — rather than subscribing to the broadcast — is what
  // makes three open tabs post one notice instead of three.
  //
  // This has to be declared HERE, above the first handler that publishes, and
  // that is why the room derivation moved up with it: `handleAddItem` and
  // `handleAddComment` list the publish in their dependency arrays, which is
  // evaluated during render, so a `const` declared further down would be a
  // temporal-dead-zone throw rather than a stale closure.
  const activityPublish = useRoomActivityNotices({
    channel: docRoomChannel,
    documentId,
    documentTitle: meta?.title ?? '',
    displayName,
    sendMessage: ws.sendMessage,
    onMessage,
    connectionState: ws.connectionState,
    publish: publishActivityEvent,
  });


  // ---- Caret gate ---------------------------------------------------------
  // Wrap the provider ONCE, here at the page boundary, before handing it to
  // any editor. Every section editor writes the caret to the same awareness
  // key; the gate lets only the focused section's write through. See
  // useSectionCursorGate for the full story. `editorProvider` is a
  // transparent proxy — identical to `provider` except for that filter.
  const cursorGate = useSectionCursorGate(provider);
  const editorProvider = cursorGate.provider;

  // ---- REST-backed hooks (decoupled from Y.js) ----------------------------
  const {
    comments,
    addComment: restAddComment,
    resolveThread: restResolveThread,
    unresolveThread: restUnresolveThread,
  } = useDocumentComments({
    documentId,
    idToken,
    sendMessage: ws.sendMessage,
    onMessage,
    connectionState: ws.connectionState,
  });
  // Resolve on ACCEPT: a margin Accept / Reject of an agent's suggestion
  // settles the comment that asked for it (server-side, from the verdict).
  useCommentSuggestionVerdicts({ documentId, comments, idToken, byName: displayName });

  const {
    sectionReviews,
    reviewSection: restReviewSection,
  } = useDocumentReviews({
    documentId,
    idToken,
    sendMessage: ws.sendMessage,
    onMessage,
    connectionState: ws.connectionState,
  });

  const sectionIds = useMemo(() => sections.map(s => s.id), [sections]);

  const {
    items: restItems,
    addItem: restAddItem,
    updateItem: restUpdateItem,
    removeItem: restRemoveItem,
  } = useDocumentItems({
    documentId,
    sectionIds,
    idToken,
    sendMessage: ws.sendMessage,
    onMessage,
    connectionState: ws.connectionState,
  });

  // ------ Centralized document-events subscription --------------------------
  // All REST hooks (comments, reviews, items, workflows) listen for events on
  // these channels but none of them manage the subscription. This single effect
  // subscribes once and unsubscribes on unmount, avoiding race conditions.
  useEffect(() => {
    if (ws.connectionState !== 'connected' || !documentId) return;
    ws.sendMessage({
      service: 'document-events',
      action: 'subscribe',
      documentId,
    });
    return () => {
      ws.sendMessage({
        service: 'document-events',
        action: 'unsubscribe',
        documentId,
      });
    };
  }, [documentId, ws.connectionState, ws.sendMessage]);

  // ------ Document actions (demo, clear, export) ----------------------------

  const { demoLoaded, handleClearDocument, handleExport } = useDocumentActions({
    documentId,
    userId,
    ws,
    updateMeta,
    addSection,
    exportJSON,
    getSectionFragment,
    // A page-shaped document keeps its whole body in one fragment, so export
    // has to be told where to find it or it writes out a title and nothing.
    getCanvasFragment: () => (ydoc ? ydoc.getXmlFragment(CANVAS_BODY_KEY) : null),
    // The SHAPE, not a guess at it. Export used to infer "this is a page" from
    // `sections.length === 0`, which is false for every CONVERTED document —
    // conversion freezes the section array rather than clearing it — so those
    // documents exported their pre-conversion content instead of the page.
    isCanvas,
    comments,
  });

  // ------ Focus tracking + jump-to-user ------------------------------------

  const [showWorkItems, setShowWorkItems] = useState(false);
  // Doc bots: an instruction on a cadence, reviewed as suggestions.
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [focusedSectionId, setFocusedSectionId] = useState<string | null>(null);
  /**
   * Everyone who can be MENTIONED — which is not the same as everyone here.
   *
   * This list used to be `participants`, i.e. live presence in the document.
   * So `@Bob Martinez` matched only while Bob had the page open, and
   * mentioning someone who is NOT looking — the entire point of a mention —
   * matched nothing, published no `doc.mention`, and reached no inbox. The
   * author saw no failure: the comment posts either way.
   *
   * Proven A/B on one document in one run: with Bob absent his inbox read
   * "Mentions (0)"; with the identical comment and Bob present it read
   * "Mentions (1)".
   *
   * The directory is the right source — it is presence merged with the static
   * people list, so it knows someone who is offline. Participants stay unioned
   * in because presence can carry a display name the directory has not heard
   * of yet, and the fix must not narrow who is reachable.
   */
  const mentionDirectory = usePeopleDirectory({ includeSelf: true, includeTestIdentities: true });
  const mentionableNames = useMemo(
    () => [...new Set([
      ...mentionDirectory.map((p) => p.displayName),
      ...participants.map((p) => p.displayName),
    ].filter(Boolean))],
    [mentionDirectory, participants],
  );

  const handleJumpToUser = useCallback((participant: Participant) => {
    const isActive = participant.lastSeen && (Date.now() - participant.lastSeen) < 30000; // active within 30s

    // The reader's own access decides their mode; jumping to a person goes
    // to where they are, not to what they may do.
    if (!participant.currentSectionId) return;

    // Scroll to section (all modes use continuous scroll now)
    setTimeout(() => {
      const el = document.getElementById(`section-${participant.currentSectionId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (isActive) {
          // Radial flash effect to draw attention
          el.style.transition = 'box-shadow 0.3s ease';
          el.style.boxShadow = `0 0 0 3px ${participant.color}40`;
          setTimeout(() => { el.style.boxShadow = ''; }, 2000);
        }
      }
    }, 150);
  }, [mode, sections]);

  // ------ Follow mode -------------------------------------------------------

  const handleFollowUser = useCallback((participant: Participant) => {
    const targetId = participant.userId || participant.clientId;
    setFollowingUserId((prev) => (prev === targetId ? null : targetId));
  }, []);

  // The people on a diagram's presence pill, and what you can do with them
  // from there. Message and Call are the same two things Contacts offers;
  // Follow is this page's own viewport-following, toggled. Each is offered
  // only when the page can back it — no hangout domain, no Call.
  const navigateTo = useNavigateOptional();
  const diagramPresenceActions = useMemo<DiagramPresenceActions>(() => ({
    onMessage: (p) => navigateTo(`/social/chat?dm=${encodeURIComponent(p.userId)}`),
    ...(hangoutDomain
      ? { onCall: (p: { userId: string; displayName: string }) => hangoutDomain.openHangout(undefined, [p.userId], [p.displayName], false) }
      : {}),
    onFollow: (p) => setFollowingUserId((prev) => (prev === p.userId ? null : p.userId)),
  }), [navigateTo, hangoutDomain]);

  // Auto-scroll to the followed user's current section when it changes
  const followedSectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!followingUserId) {
      followedSectionRef.current = null;
      return;
    }
    const followed = participants.find(
      (p) => (p.userId || p.clientId) === followingUserId,
    );
    // Debug: log the raw awareness states to see what the remote user has
    if (provider?.awareness) {
      const states = provider.awareness.getStates();
      states.forEach((_state: Record<string, unknown>, cid: number) => {
        if (cid !== provider!.awareness.clientID) {
          // Remote awareness state logged for debugging — disabled in production
        }
      });
    }
    if (!followed || !followed.currentSectionId) {
      // Fallback: if no section is set, scroll to the first section
      if (followed && sections.length > 0) {
        const firstEl = document.getElementById(`section-${sections[0].id}`);
        if (firstEl && !followedSectionRef.current) {
          firstEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          followedSectionRef.current = '__initial__';
        }
      }
      return;
    }
    if (followed.currentSectionId === followedSectionRef.current) return;

    followedSectionRef.current = followed.currentSectionId;

    // Following goes where they are; the reader's access keeps its own mode.

    // Scroll to the followed user's section (all modes use continuous scroll)
    setTimeout(() => {
      const el = document.getElementById(`section-${followed.currentSectionId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.style.transition = 'box-shadow 0.3s ease';
        el.style.boxShadow = `0 0 0 3px ${followed.color}40`;
        setTimeout(() => { el.style.boxShadow = ''; }, 1500);
      }
    }, 100);
  }, [followingUserId, participants, mode, sections]);

  const stopCallFollow = useRef<() => void>(() => {});
  const editorScopeRef = useRef<HTMLDivElement | null>(null);
  const handleStopFollow = useCallback(() => {
    setFollowingUserId(null);
    stopCallFollow.current();
  }, []);

  // ------ Activity helpers --------------------------------------------------

  const handleAddItem = useCallback((sectionId: string, item: Omit<import('../../types/document').TaskItem, 'id'>) => {
    const newItem = { id: crypto.randomUUID(), ...item } as import('../../types/document').TaskItem;
    yjsAddItem(sectionId, newItem);
    restAddItem(sectionId, newItem).catch(() => { /* platform-api unavailable */ });
    const section = sections.find(s => s.id === sectionId);
    activityPublish('doc.add_item', { sectionTitle: section?.title, documentId, documentTitle: meta?.title });
  }, [yjsAddItem, restAddItem, sections, activityPublish, documentId, meta?.title]);

  const handleUpdateItem = useCallback((sectionId: string, itemId: string, patch: Partial<import('../../types/document').TaskItem>) => {
    yjsUpdateItem(sectionId, itemId, patch);
    restUpdateItem(sectionId, itemId, patch).catch(() => { /* platform-api unavailable */ });
  }, [yjsUpdateItem, restUpdateItem]);

  const handleRemoveItem = useCallback((sectionId: string, itemId: string) => {
    yjsRemoveItem(sectionId, itemId);
    restRemoveItem(sectionId, itemId).catch(() => { /* platform-api unavailable */ });
  }, [yjsRemoveItem, restRemoveItem]);


  // ------ Auto-focus first section on load ----------------------------------
  // Sets currentSectionId in awareness so other users know where we are.
  // Runs whenever sections load and no section is focused yet.
  useEffect(() => {
    if (sections.length === 0 || focusedSectionId) return;
    // Delay to ensure provider is ready (Y.Doc sync may still be in progress)
    const timer = setTimeout(() => {
      const firstId = sections[0].id;
      setFocusedSectionId(firstId);
      awareness.updateSection(firstId);
    }, 500);
    return () => clearTimeout(timer);
  }, [sections, focusedSectionId, awareness]);

  // ------ Section focus (awareness) ----------------------------------------

  // Voice capture reads this imperatively at the instant Transcribe is
  // pressed, to decide where a spoken remark attaches. Reporting it (rather
  // than letting capture guess from the viewport) is what makes the target a
  // fact about focus instead of an inference. Cleared on unmount so a stale
  // section can't outlive the page that owned it.
  useEffect(() => {
    reportFocusedSection(focusedSectionId);
  }, [focusedSectionId]);
  useEffect(() => () => reportFocusedSection(null), []);

  const handleSectionFocus = useCallback((sectionId: string) => {
    setFocusedSectionId(sectionId);
    awareness.updateSection(sectionId);
    // Open the caret gate for this section. Every section editor writes to
    // the same awareness `cursor` slot, so without this the published caret
    // is whichever editor mounted last, not where the user is.
    cursorGate.focusSection(sectionId);
  }, [awareness, cursorGate]);

  // ------ Comment sidebar ---------------------------------------------------

  const sectionListRef = useRef<HTMLDivElement>(null);
  const [commentSidebarTop, setCommentSidebarTop] = useState(0);

  const handleOpenComments = useCallback((sectionId: string) => {
    setCommentSectionId(sectionId);
    setCommentSidebarOpen(true);
    // Calculate the section's offset relative to the section list container
    requestAnimationFrame(() => {
      const sectionEl = document.getElementById(`section-${sectionId}`);
      const containerEl = sectionListRef.current;
      if (sectionEl && containerEl) {
        const sectionRect = sectionEl.getBoundingClientRect();
        const containerRect = containerEl.getBoundingClientRect();
        setCommentSidebarTop(sectionRect.top - containerRect.top);
      }
    });
  }, []);

  const handleCloseComments = useCallback(() => {
    setCommentSidebarOpen(false);
  }, []);

  // ------ Section comments (Y.js-persisted) --------------------------------

  // `anchor` is the canvas path: a comment on a SELECTION carries the Y.js
  // relative-position range it points at, so it can be positioned and painted
  // against the sentence rather than against a section that does not exist.
  // Absent for every section comment and every reply, which is the honest
  // shape — those comments never referred to a span of text.
  const handleAddComment = useCallback((
    sectionId: string,
    text: string,
    parentCommentId?: string | null,
    anchor?: CommentAnchor | null,
  ) => {
    restAddComment(sectionId, text, parentCommentId, anchor);
    activityPublish('doc.comment', { sectionId, text: text.slice(0, 50), documentId, documentTitle: meta?.title });

    // Who was actually mentioned, matched against people who exist.
    //
    // This used to be `/@[A-Z][a-zA-Z]*(?:\s[A-Z][a-zA-Z]*)*/g` — a
    // capitalisation heuristic with three faults: `@eve` never matched because
    // it demands a capital, `@Ana Please review` swallowed the following
    // capitalised words into the "name", and nothing was ever checked against
    // a real person, so `@Monday` was a mention of somebody called Monday.
    //
    // Names are matched longest-first so "@Ana Ruiz" is not read as "@Ana".
    // Everyone mentionable, not everyone present — see `mentionableNames`.
    // The owner is not added separately: they are in the directory whenever
    // they are somebody who can be mentioned at all, and reaching for
    // `documentOwner` from this callback would only tie a comment handler to
    // ownership state it does not otherwise need.
    //
    // Longest-first and CONSUMING. The sort alone was not enough and the
    // comment above it was wrong: sorting orders the results, it does not
    // exclude anything, so "@Ana Ruiz" matched "Ana Ruiz" AND "Ana" — a
    // different person, notified about a comment that never named her.
    // Blanking each match as it is taken is what actually stops the shorter
    // name matching the same span.
    let remaining = text;
    const mentionedNames = [...new Set(mentionableNames)]
      .sort((a, b) => b.length - a.length)
      .filter((name) => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`@${escaped}(?=\\s|$|[.!?,;:])`, 'i');
        if (!re.test(remaining)) return false;
        remaining = remaining.replace(re, ' '.repeat(name.length + 1));
        return true;
      });
    if (mentionedNames.length > 0) {
      const section = sections.find(s => s.id === sectionId);
      activityPublish('doc.mention', {
        sectionId,
        sectionTitle: section?.title ?? '',
        mentionedNames,
        commentText: text.slice(0, 80),
        authorName: displayName,
        documentId,
        documentTitle: meta?.title,
      });
    }
  }, [restAddComment, activityPublish, sections, displayName, documentId, meta?.title, mentionableNames]);

  const handleResolveThread = useCallback((sectionId: string, commentId: string) => {
    restResolveThread(sectionId, commentId);
    activityPublish('doc.resolve_thread', { sectionId, commentId, documentId, documentTitle: meta?.title });
  }, [restResolveThread, activityPublish, documentId, meta?.title]);

  const handleUnresolveThread = useCallback((sectionId: string, commentId: string) => {
    restUnresolveThread(sectionId, commentId);
    activityPublish('doc.unresolve_thread', { sectionId, commentId, reopenedBy: displayName, documentId, documentTitle: meta?.title });
  }, [restUnresolveThread, activityPublish, displayName, documentId, meta?.title]);

  // ------ My mentions & tasks -----------------------------------------------

  const myItems = useMyMentionsAndTasks({ sections, comments, displayName, userId });

  /**
   * "Take me to that item" — on either shape.
   *
   * This was `getElementById('section-' + sectionId)` and nothing else. A
   * canvas emits no section elements and files its comments under an EMPTY
   * section id, so on every page-shaped document the lookup was
   * `getElementById('section-')`, which is null, and clicking a row in My
   * Items did nothing at all — no scroll, no error, no clue. The comment id
   * is the canvas's landmark; see scrollToDocumentTarget.
   */
  const handleNavigateToSection = useCallback((sectionId: string, commentId?: string) => {
    setTimeout(() => {
      scrollToDocumentTarget({ sectionId, commentId });
    }, 150);
  }, []);

  const handleToggleMyItems = panelToggleMyItems;
  // With the shell, "Version history" in the ⋯ menu is the Versions tab.
  const shellActiveTab = shell?.activeTab;
  const handleToggleHistory = useMemo(
    () => (setShellTab
      ? () => setShellTab(shellActiveTab === 'versions' ? 'editor' : 'versions')
      : panelToggleHistory),
    [setShellTab, shellActiveTab, panelToggleHistory],
  );
  const handleToggleVideoHistory = panelToggleVideoHistory;

  // Split out of the old toggle: "open the panel" is the call-STARTING move and
  // must stay reachable only through an intent that has established no call is
  // running (see DocumentCallAffordance).
  // One derivation, two render sites: the header draws the button, the page
  // body draws the dock. See useDocumentCallAffordance.
  // Insert-diagram moved off the toolbar into the ⋯ menu; the editor that can
  // perform it lives in the canvas pane, so the pane hands the action up.
  const [insertDiagram, setInsertDiagram] = useState<(() => void) | null>(null);
  const [insertActionItems, setInsertActionItems] = useState<(() => void) | null>(null);
  const [insertHitl, setInsertHitl] = useState<(() => void) | null>(null);
  const [insertDecision, setInsertDecision] = useState<(() => void) | null>(null);
  const [insertField, setInsertField] = useState<(() => void) | null>(null);
  const [insertLinks, setInsertLinks] = useState<(() => void) | null>(null);
  const [insertAttachment, setInsertAttachment] = useState<(() => void) | null>(null);

  // `hangoutDomain` is resolved with the room derivation at the top of this
  // component — see the note there for why it had to move up.
  const callAffordance = useDocumentCallAffordance({
    showVideoCall,
    onStartLocal: () => handleStartLocalVideo(),
    onCloseLocal: () => handleCloseLocalVideo(),
    // A document bound to a room joins THAT room's call. Without this the
    // header offered "Join <room>" and then started a second, unrelated call
    // beside the live one.
    ...(hangoutDomain ? { onJoinRoom: (slug: string) => hangoutDomain.joinRoomBySlug(slug) } : {}),
  });

  const handleStartLocalVideo = useCallback(() => {
    setShowVideoCall(true);
    closePanel();
  }, [closePanel]);

  const handleCloseLocalVideo = useCallback(() => {
    setShowVideoCall(false);
    if (isVideoDocked) onUndockVideo?.();
  }, [isVideoDocked, onUndockVideo]);

  // Personal items belong to text documents, not the whiteboard surface.
  useEffect(() => {
    if (isDiagramDoc) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'm') {
        e.preventDefault();
        handleToggleMyItems();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleToggleMyItems, isDiagramDoc]);

  // ------ Version history --------------------------------------------------

  const versionChannel = `doc:${documentId}`;
  const versionHistory = useVersionHistory({
    channel: versionChannel,
    sendMessage: ws.sendMessage,
    onMessage,
  });

  // Fetch version list when the panel is opened
  useEffect(() => {
    if (showHistory) {
      versionHistory.fetchVersions();
    } else {
      versionHistory.clearPreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHistory]);

  // ------ Auto-populate sections when a new document is empty ----------
  // Looks up the user-defined DocumentType by name (passed via URL ?type=),
  // then creates one Y.js section per field definition.
  // Guard: wait for sync, check Y.js templateApplied flag to survive HMR.
  // Remote-first: the local cache is tried first (it was just refreshed by
  // the NewDocumentModal flow), but a cold browser landing directly on an
  // editor URL falls through to a server fetch before giving up.
  useEffect(() => {
    if (!synced || !documentType || !ydoc) return;

    let cancelled = false;

    const resolveType = async () => {
      const cached = loadTypes().find(t => t.name === documentType);
      if (cached) return cached;
      const remote = await refreshTypesFromServer();
      if (!remote.ok) return undefined;
      return remote.types.find(t => t.name === documentType);
    };

    void (async () => {
      const dt = await resolveType();
      if (cancelled || !dt) return;

      // Re-check the guards — sync may have delivered sections while the
      // fetch was in flight, and another tab may have applied the template.
      const yMeta = ydoc.getMap('meta');
      if (yMeta.get('templateApplied')) return;
      // A PAGE has no sections to populate. Writing one per document-type
      // field would put a set of section objects into the CRDT of a document
      // that renders none of them — invisible content, growing every time
      // someone opens the page with `?type=`. Read from the Y.Doc rather than
      // from `isCanvas`: this effect runs off `synced`, and the gate must be
      // whatever the CRDT says at the moment of the write.
      if (((yMeta.get('schemaVersion') as number | undefined) ?? 0) >= 2) return;
      const ySections = ydoc.getArray('sections');
      if (ySections.length > 0) return;

      ydoc.transact(() => {
        yMeta.set('templateApplied', true);
      });

      // Map SectionType (tasks, rich-text, decisions, checklist) → legacy Section.type
      const legacyType = (st: string): 'tasks' | 'decisions' | 'notes' | 'summary' | 'custom' => {
        if (st === 'tasks')     return 'tasks';
        if (st === 'decisions') return 'decisions';
        return 'notes';
      };

      updateMeta({
        id: documentId,
        title: meta?.title || dt.name,
        sourceType: 'notes',
        sourceId: '',
        createdBy: userId,
        createdByName: displayName,
        createdAt: new Date().toISOString(),
        aiModel: '',
        status: 'draft',
        documentType: dt.name,
      });

      for (const field of dt.fields) {
        addSection({
          id: crypto.randomUUID(),
          type: legacyType(field.sectionType),
          sectionType: field.sectionType,
          title: field.name,
          collapsed: field.defaultCollapsed,
          placeholder: field.placeholder || undefined,
          items: [],
        });
      }
    })();

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [synced, documentType, ydoc]);

  // ------ Fallback meta for the header -----------------------------------

  const headerMeta: DocumentMeta = meta ?? {
    id: documentId,
    title: '',
    sourceType: 'notes',
    sourceId: '',
    createdBy: '',
    createdAt: '',
    aiModel: '',
    status: 'draft',
  };

  // ------ Read-only, and where that fact lives now ------------------------
  //
  // It used to be `headerMeta.status === 'final'` — a CRDT scalar any connected
  // client could set on itself over `crdt:update`, a path with no authorization
  // at all. The whole point of the lifecycle work is that the SERVER owns this,
  // so the lock reads from the server's answer and the Y.Doc's copy is dead.
  //
  // Two states lock the document, for different reasons: `finalized` is
  // TERMINAL — nothing leaves it, for anyone — and `approved` is a signed-off
  // document that only the server's `reopen` action brings back. Everything
  // downstream (`editable` on sections and on the canvas, attachments, work
  // items) hangs off this one boolean.
  //
  // Before the first load `docLifecycle.status` defaults to 'draft', so a page
  // is editable until the server says otherwise. That is the right default: a
  // spurious lock on a slow network would be a worse lie than a moment of
  // optimism, and every write goes through the server anyway.
  //
  // The old client-side Finalize/Unlock pair — and the confirm dialog that
  // warned about overriding outstanding reviews — is DELETED, not hidden. It
  // was the only code left in the app that wrote status into the Y.Doc, and
  // leaving it is what would have kept two sources of truth alive. Its
  // replacement is `finalize`, an owner-only server transition that refuses
  // while reviews are outstanding, which arrives in `lifecycleActions` like
  // every other action.

  // ------ Server-enforced review lifecycle ---------------------------------
  //
  // The only status the app has. There is no client-side copy of the transition
  // table here on purpose: a second copy of the rules is exactly what made the
  // CRDT "Finalize" a lie.
  const docLifecycle = useDocumentLifecycle({
    documentId,
    idToken,
    // Read, never written. The hook turns a stale CRDT 'final' into a
    // `legacyClaim` the header renders as an unresolved CLAIM rather than as
    // a status — which is the only honest thing to do with a value the
    // server has no record of.
    legacyCrdtStatus: meta?.status,
  });

  /** See `isDocumentLocked`. */
  const isFinalized = isDocumentLocked(docLifecycle.status);

  // What this reader may do here, from their access and the lifecycle. It is
  // stated in the header, not offered as a choice.
  const access = useMemo(
    () => modeForAccess({ role: accessRoleOf(userId, meta), status: docLifecycle.status }),
    [userId, meta, docLifecycle.status],
  );
  useEffect(() => {
    setMode(urlMode ?? access.mode);
  }, [urlMode, access.mode]);

  const handleLifecycleAction = useCallback(
    (action: LifecycleAction, reason?: string) => {
      // `transition` never rejects — the refusal comes back as data and the
      // hook has already put it in `error`, which the header renders per kind.
      void docLifecycle.transition(action, reason).then((outcome) => {
        if (outcome.ok) {
          activityPublish('doc.lifecycle', {
            documentId,
            documentTitle: meta?.title,
            action: outcome.action,
            from: outcome.from,
            to: outcome.to,
          });
        }
      });
    },
    [docLifecycle, activityPublish, documentId, meta?.title],
  );

  // NOTE: there is deliberately no `onClaimOwnership` below.
  //
  // When the server refuses with 403 `owner_not_established` it is saying this
  // document has no owner on record. There IS a claim endpoint that would fix
  // that, and calling it here — on the error, or on mount — would recreate in
  // two requests the trust-on-first-use hole the lifecycle was built to close:
  // whoever OPENED a document first would silently become its owner. Claiming
  // has to be a deliberate, named act by a user who understands they are taking
  // the document on, which is why DocumentHeader only ever reaches it through a
  // button behind a dialog that says as much.
  //
  // useDocumentLifecycle exposes no claim call today, so no handler is passed
  // and the button does not appear. The refusal still explains itself (see the
  // ownerless note in DocumentHeader). The correct fix is a `claimOwnership()`
  // on the hook, next to `transition()`, wired to this prop — NOT a hand-rolled
  // fetch here, which would put an unaudited permission grant in a page.

  // ------ Share this page into the room feed ------------------------------

  const shareToRoom = useShareToRoomSafe();

  // Only the success half lives here; failures stay in the hook's `error`,
  // which is the value the receipt logic actually sets.
  const [shareSuccess, setShareSuccess] = useState<string | null>(null);

  // A confirmation that never leaves turns into permanent furniture and stops
  // being read. A failure has no timer — it is dismissed by the user or
  // replaced by the next attempt.
  useEffect(() => {
    if (!shareSuccess) return;
    const t = setTimeout(() => setShareSuccess(null), 5000);
    return () => clearTimeout(t);
  }, [shareSuccess]);

  const handleShareToRoom = useCallback(async () => {
    setShareSuccess(null);
    // The link is built ABSOLUTE here, from the route this page is reachable
    // at: the card is read from other tabs, other machines and notification
    // surfaces, where "/documents/42" resolves against the wrong origin or
    // nothing at all. (useShareToRoom resolves a relative href as a backstop,
    // but the canonical route is known here, so we hand it over whole rather
    // than rely on the sharer's current URL.)
    const path = `/documents/${documentId}`;
    const url = typeof window !== 'undefined'
      ? new URL(path, window.location.origin).toString()
      : path;
    const ok = await shareToRoom.share({
      id: documentId,
      title: (meta?.title ?? '').trim() || 'Untitled document',
      url,
    });
    // `shareToRoom.error` is read at RENDER time, not from this closure: the
    // hook sets it after the await, so the captured value here is stale.
    if (!ok) return;
    setShareSuccess(`Shared to #${shareToRoom.roomName ?? 'room'}`);
    // Only successes reach the feed: a failed share put nothing in the room,
    // so an activity entry claiming otherwise would be the lie the receipt
    // exists to prevent.
    activityPublish('doc.share_to_room', { documentId, documentTitle: meta?.title, room: shareToRoom.roomName });
  }, [shareToRoom, documentId, meta?.title, activityPublish]);

  const { conversations: shareConversations } = useConversations(idToken);
  // Rooms are share destinations too — see the note below about why they used
  // not to be.
  const { rooms: shareRooms, createRoom: createShareRoom } = useRooms({ idToken, onMessage });
  // A lookup table, not a picker: self and the ephemeral e2e identities are
  // included deliberately. Those are hidden from pickers so nobody is offered
  // a NEW conversation with them, but a conversation that already exists still
  // has to be named.
  const shareDirectory = usePeopleDirectory({ includeSelf: true, includeTestIdentities: true });
  const sharePeopleById = useMemo(
    () => new Map(shareDirectory.map((p) => [p.userId, p.displayName])),
    [shareDirectory],
  );
  const shareDestinations = useMemo(() => {
    type Dest = { channel: string; label: string };
    // Three buckets, so the truncation at the end can guarantee people a share
    // of the slots instead of letting rooms take all of them.
    const priority: Dest[] = [];
    const roomDests: Dest[] = [];
    const peopleDests: Dest[] = [];
    const seen = new Set<string>();
    const addTo = (bucket: Dest[], channel: string | null | undefined, label: string) => {
      if (!channel || seen.has(channel)) return;
      seen.add(channel);
      bucket.push({ channel, label });
    };
    const add = (channel: string | null | undefined, label: string) =>
      addTo(priority, channel, label);

    // Where the reader currently is, first: sending a page to the conversation
    // you just came from is the common case, and the first listed destination
    // is the one that gets used.
    if (ws.currentChannel) add(ws.currentChannel, `#${ws.currentChannel}`);
    // The room a call is happening in, if there is one.
    const slug = docCallSession.roomSlug;
    if (shareToRoom.roomName && slug) add(`room:${slug}`, `#${shareToRoom.roomName}`);
    // Then every person you talk to. Listing only DMs and the session's room
    // meant that on a normal page — no call in progress, no DMs yet — the menu
    // offered nowhere at all, which is a share feature that cannot share.
    //
    // Then every room, whether or not you are in one.
    //
    // These used to be missing, and the reason was one line: `useRooms` called
    // `useToast()`, which throws without a ToastProvider, and this page
    // degrades without its providers on purpose (see useActiveSessionSafe /
    // useShareToRoomSafe). The note here said a room you are IN appears above
    // as the current channel — true, and it meant a document could be sent to
    // the one conversation you happened to be looking at and nowhere else. A
    // sidebar full of rooms you could not send a page to is not a document
    // connected to the chat. `useRooms` now asks for the toast optionally, so
    // a missing provider costs the toast rather than the feature.
    for (const room of shareRooms) addTo(roomDests, room.channelId, `#${room.name}`);
    for (const c of shareConversations) {
      const others = c.peers.filter((p) => p !== userId);
      if (others.length === 0) continue;
      // Named via the people directory, with the id as the fallback for
      // someone it has never heard of. The note here used to say there was no
      // directory on this page; `usePeopleDirectory` is one, and
      // `useConversations` documents that its rows carry raw ids precisely so
      // callers can join against it. Kept identical to useDocumentShare's
      // version on purpose — a picker that labels the same person differently
      // depending on which surface you opened it from is the thing both
      // docblocks warn about.
      addTo(peopleDests, c.channel, others.map((id) => sharePeopleById.get(id) ?? id).join(', '));
    }
    // Same composition rule as the list row's picker, from the same function:
    // rooms used to be added first and the list truncated, so an account with
    // enough rooms could never see a person here at all.
    return composeDestinations(priority, roomDests, peopleDests, 12);
  }, [
    ws.currentChannel, shareToRoom.roomName, docCallSession.roomSlug,
    shareConversations, shareRooms, sharePeopleById, userId,
  ]);

  const handleShareTo = useCallback(async (channel: string, label: string): Promise<boolean> => {
    const path = `/documents/${documentId}`;
    const url = typeof window !== 'undefined'
      ? new URL(path, window.location.origin).toString()
      : path;
    const ok = await shareToRoom.share(
      { id: documentId, title: (meta?.title ?? '').trim() || 'Untitled document', url },
      { channel },
    );
    if (!ok) return false;
    setShareSuccess(`Shared to ${label}`);
    // Posting a page into a room is the clearest statement anyone makes about
    // where it belongs, and it used to teach the page nothing: you could share
    // a document into #design every week and its own chat panel would still
    // say it had no conversation. Only the first share counts — sharing a copy
    // into a second room does not move it.
    const adopt = roomLobbyFromShareTarget(meta, channel);
    if (adopt && meta) updateMeta({ ...meta, roomLobby: adopt });
    activityPublish('doc.share_to_room', { documentId, documentTitle: meta?.title, room: label });
    return true;
  }, [shareToRoom, documentId, meta, updateMeta, activityPublish]);

  const shareStatus = shareToRoom.error
    ? ({ tone: 'error', text: shareToRoom.error } as const)
    : shareSuccess
      ? ({ tone: 'success', text: shareSuccess } as const)
      : null;

  // Sharing is a fire-and-forget action whose RESULT lands somewhere you are
  // not looking — another channel. An inline status next to the button reads
  // as "Sharing…" and then quietly stops, which is indistinguishable from
  // nothing having happened. A toast is the one piece of chrome that survives
  // you looking away, so say it there too.
  const { toast } = useToastOptional() ?? {};
  // The suggestion machinery, for the header's mode row. Optional: a surface
  // without the provider simply has no Suggesting segment.
  const suggestionMode = useSuggestionModeOptional();
  const setSuggesting = suggestionMode?.setEnabled;
  useEffect(() => {
    setSuggesting?.(access.suggesting && !isFinalized);
  }, [setSuggesting, access.suggesting, isFinalized]);

  // ------ Transform across types ---------------------------------------------
  //
  // The premise the document system rests on: a type is a SHAPE a light model
  // can move content between, not a schema authored field by field. So every
  // canvas page offers "Transform to <type>" for every other known type. The
  // target page is created empty and a `document-transform` pipeline run fills
  // it as a collaborator — the original is never touched, which is what makes
  // this safe to put on every document.
  const documentsDomain = useDocumentsDomainOptional();
  const transformer = useDocumentTransform(idToken);
  const currentTypeName = (meta?.documentType as string | undefined) ?? documentType ?? '';
  // A pipeline run into another type ("Transform to X" / ⋯ → Create from this
  // › Choose template…).
  const transformTo = useMemo(() => {
    if (!isCanvas || !documentsDomain || !ydoc) return undefined;
    return (t: DocumentType) => {
      // A pipeline run, not a request. The new typed page is created EMPTY
      // (no type kick-start — the run is about to write it), then the
      // `document-transform` pipeline reads THIS page, plans the target
      // under the type's fields with every source macro carried verbatim,
      // and writes the new page as a collaborator. The person lands on the
      // new page and watches Haiku build it; the original is never touched.
      const body = ydoc.getXmlFragment(CANVAS_BODY_KEY);
      if (body.length === 0) {
        toast?.('Nothing to transform yet — the page is empty.', { type: 'info' });
        return;
      }
      toast?.(`Transforming into ${t.name}…`, { type: 'info' });
      documentsDomain.createDocument({
        title: `${(meta?.title as string | undefined)?.trim() || 'Untitled'} — ${t.name}`,
        type: t.name,
        icon: t.icon,
        documentTypeId: t.id,
        shape: 'page',
        bodyless: true,
        onCreated: (created) => {
          void transformer
            .transformRun({ documentId: created.id, sourceDocumentId: documentId, target: t, requestedByName: displayName })
            .then(() => toast?.(`Haiku is building the ${t.name} — the original is unchanged.`, { type: 'success' }))
            .catch((err: unknown) => toast?.(err instanceof Error ? err.message : 'Transform failed', { type: 'error' }));
        },
      });
    };
  }, [isCanvas, documentsDomain, ydoc, meta?.title, transformer, toast, documentId, displayName]);
  const transformItems = useMemo(() => {
    if (!transformTo) return [];
    return loadTypes()
      .filter((t) => t.name !== currentTypeName)
      .map((t) => ({ id: `transform-${t.id}`, label: `Transform to ${t.name}`, onSelect: () => transformTo(t) }));
  }, [transformTo, currentTypeName]);

  // Pictures on the page. The channel is the document's own, so a transfer is
  // announced to the people who have this page open and to nobody else.
  const { uploadImage, uploadFile } = useDocumentImageUpload(documentId, displayName);
  // ------ Agent callouts: the bridge to the inbox --------------------------
  //
  // A `macro:hitl` block in this page is an agent's question, and the person
  // it is addressed to has to be able to find it without knowing which
  // document it is in. Nothing outside an open editor can read a Y.Doc, so the
  // callout mirrors itself into a section item and THAT is what the inbox
  // queries — see `useHitlMirror`, which owns the whole contract, including
  // which side wins when the two disagree.
  //
  // `includeSelf`, unlike the share picker's reason for it: the author of a
  // callout is a legitimate addressee. Parking a decision for yourself in a
  // document you will not have open tomorrow is the same problem the inbox
  // solves for everybody else.
  const hitlDirectory = usePeopleDirectory({ includeSelf: true });
  const hitlPeople = useMemo(
    () => hitlDirectory.map((p) => ({ id: p.userId, name: p.displayName })),
    [hitlDirectory],
  );
  // No `userId` here on purpose — the hook reads the AUTH SUBJECT from the
  // identity context. This page's own `userId` prop is `clientId`, a per-tab
  // UUID, and handing it over addressed every callout to a socket.
  const hitlMirror = useHitlMirror({
    documentId,
    idToken,
    people: hitlPeople,
    onMessage,
  });
  // The same trick for ordinary assigned work. Separate from the callout
  // mirror on purpose: a callout's ROW owns whether an answer stuck, while an
  // action item's BODY owns everything including the tick — see the hook's
  // header. Sharing one projector would have to blur that.
  const actionItemMirror = useActionItemMirror({ documentId, idToken });

  const handleImageError = useCallback(
    (message: string) => {
      // A failed upload is invisible otherwise: nothing appears on the page and
      // the user is left to guess whether the file was too big, the wrong type,
      // or simply slow.
      if (toast) toast(message, { type: 'error' });
      else console.error('[document] image upload failed:', message);
    },
    [toast],
  );
  const toastedShareRef = useRef<string | null>(null);
  useEffect(() => {
    if (!shareStatus) { toastedShareRef.current = null; return; }
    const key = `${shareStatus.tone}:${shareStatus.text}`;
    if (toastedShareRef.current === key) return;
    toastedShareRef.current = key;
    toast?.(shareStatus.text, { type: shareStatus.tone === 'error' ? 'error' : 'success' });
  }, [shareStatus, toast]);

  const dismissShareStatus = useCallback(() => {
    shareToRoom.clearError();
    setShareSuccess(null);
  }, [shareToRoom]);

  // ------ Getting a conversation when there is none -------------------------
  //
  // With no room, the panel used to say so and stop. These are the three ways
  // to change that, each of which ends in `handleShareTo`: posting the page
  // somewhere is what makes that somewhere its conversation (a room is
  // adopted — see `roomLobbyFromShareTarget`; a person's chat is not, because
  // a DM is private and the field is permanent, so that share gets a receipt
  // with the way over to the chat instead).
  const startPeople = usePeopleDirectory();
  const [startBusy, setStartBusy] = useState(false);
  const [startReceiptPath, setStartReceiptPath] = useState<string | null>(null);
  // Resolves whether the page now has its conversation (the composer's first
  // Chat message waits on it).
  const startConversation = useCallback(async (): Promise<boolean> => {
    setStartBusy(true);
    setStartReceiptPath(null);
    try {
      const name = (meta?.title ?? '').trim() || 'Untitled document';
      // The hangout domain's create also announces the room to everyone
      // else's sidebar; outside that provider the plain REST create stands.
      const room = hangoutDomain
        ? await hangoutDomain.hangoutRooms.createRoom({ name })
        : await createShareRoom(name);
      const slug = 'slug' in room && room.slug ? room.slug : null;
      const channel = slug ? `room:${slug}` : ('channelId' in room ? room.channelId : null);
      if (!channel) throw new Error('The room came back without a channel');
      return await handleShareTo(channel, `#${room.name}`);
    } catch (err) {
      toast?.(`Couldn’t start a conversation: ${(err as Error).message}`, { type: 'error' });
      return false;
    } finally {
      setStartBusy(false);
    }
  }, [meta?.title, hangoutDomain, createShareRoom, handleShareTo, toast]);
  const addToRoom = useCallback(async (channel: string) => {
    const room = shareRooms.find((r) => r.channelId === channel);
    setStartBusy(true);
    setStartReceiptPath(null);
    try {
      await handleShareTo(channel, `#${room?.name ?? channel}`);
    } finally {
      setStartBusy(false);
    }
  }, [shareRooms, handleShareTo]);
  const sendToPerson = useCallback(async (personId: string) => {
    const person = startPeople.find((p) => p.userId === personId);
    setStartBusy(true);
    setStartReceiptPath(null);
    try {
      const channel = await dmChatChannelFor([identityUserId, personId]);
      await handleShareTo(channel, person?.displayName ?? personId);
      setStartReceiptPath(conversationPath(channel, identityUserId));
    } catch (err) {
      toast?.(`Couldn’t send to ${person?.displayName ?? personId}: ${(err as Error).message}`, { type: 'error' });
    } finally {
      setStartBusy(false);
    }
  }, [startPeople, identityUserId, handleShareTo, toast]);
  const conversationStart = useMemo(() => ({
    onStart: () => { void startConversation(); },
    rooms: shareRooms.filter((r) => r.channelId).map((r) => ({ id: r.channelId, label: `#${r.name}` })),
    onAddToRoom: (id: string) => { void addToRoom(id); },
    people: startPeople.map((p) => ({ id: p.userId, label: p.displayName })),
    onShareWith: (id: string) => { void sendToPerson(id); },
    busy: startBusy || shareToRoom.sharing,
    receipt: shareStatus
      ? {
          tone: shareStatus.tone,
          text: shareStatus.text,
          ...(startReceiptPath && shareStatus.tone === 'success'
            ? { actionLabel: 'Open the chat', onAction: () => navigateTo(startReceiptPath) }
            : {}),
        }
      : null,
  }), [startConversation, shareRooms, addToRoom, startPeople, sendToPerson, startBusy, shareToRoom.sharing, shareStatus, startReceiptPath, navigateTo]);

  // ------ Auto-dock video on navigate away --------------------------------
  const handleBack = useCallback(() => {
    if (showVideoCall && !isVideoDocked) {
      // Auto-dock the video to sidebar so the call persists
      onDockVideo?.();
    }
    onBack?.();
  }, [showVideoCall, isVideoDocked, onDockVideo, onBack]);

  // ------ Render ---------------------------------------------------------

  // ------ Who may type ----------------------------------------------------
  //
  // Two locks, and `editable=false` has to be REAL read-only — the canvas hides
  // its toolbar AND puts the ProseMirror view in read-only mode, rather than
  // greying out buttons over a still-typable document. Verified in the browser:
  // `contenteditable="false"`, no toolbar, and an insertText into the page is
  // rejected.
  //
  //   - reader and review modes are not editing surfaces at all
  //   - `isFinalized` is the SERVER's lock — `finalized` or `approved`
  const canvasEditable = mode === 'editor' && !isFinalized;

  // The body's ONE answer to "there is nothing to show here" — the demo
  // loader, the conversion prompt, or neither, never two. Decided in
  // `legacyBodyOffer`, whose header records the pair that used to appear
  // together and contradict each other.
  const bodyOffer = legacyBodyOffer({
    isCanvas,
    sectionCount: sections.length,
    demoLoaded,
    canConvert: canvasEditable,
  });
  const isEmpty = bodyOffer === 'empty';

  // What this file IS, for the shell's mark, the explorer row and Details:
  // the list record cannot tell a legacy sectioned document or an Excalidraw
  // board from a page, only the loaded body can. Reported once per change
  // (the store ignores a repeat) and withdrawn when the page goes.
  const reportedKindKey = !ydoc ? null
    : isDiagramDoc ? 'diagram'
      : !isCanvas && sections.length > 0 ? 'sectioned'
        // A canvas page filed under a type that reads as a diagram ("Diagram")
        // is still a page; say so, or its mark promises a board.
        : isCanvas ? 'page'
          : null;
  const reportFileKindRef = useRef(shell?.reportFileKind);
  reportFileKindRef.current = shell?.reportFileKind;
  useEffect(() => {
    reportFileKindRef.current?.(
      reportedKindKey === 'diagram' ? { kind: 'diagram', label: 'Excalidraw diagram' }
        : reportedKindKey === 'sectioned' ? { kind: 'page', label: 'Sectioned document (legacy)' }
          : reportedKindKey === 'page' ? { kind: 'page' }
            : null,
    );
  }, [reportedKindKey]);
  useEffect(() => () => reportFileKindRef.current?.(null), []);

  // Reviewing is reading plus remarking. Review is deliberately not an editing
  // surface, but hanging commenting off `editable` made it identical to Read.
  // The server's lock still wins: a finalized document is closed to everyone.
  const canvasCanComment = (mode === 'editor' || mode === 'ack') && !isFinalized;

  const handleCanvasConverted = useCallback(
    (report: { sectionsConverted: number; dropped: number }) => {
      activityPublish('doc.canvas_converted', {
        documentId,
        documentTitle: meta?.title,
        sectionsConverted: report.sectionsConverted,
        droppedFields: report.dropped,
      });
    },
    [activityPublish, documentId, meta?.title],
  );

  const handleCanvasFollowUser = useCallback(
    (targetId: string) => setFollowingUserId((prev) => (prev === targetId ? null : targetId)),
    [],
  );

  // ------ Clearing the way for a conversion --------------------------------
  //
  // The section list and the canvas cannot be on screen together: SectionList
  // renders realtime-modules' PRE-BUNDLED Tiptap adapter and the canvas renders
  // ui-components' `optimizeDeps.exclude`d one, and ProseMirror refuses the two
  // plugin sets in one page —
  //
  //   RangeError: Adding different instances of a keyed plugin (plugin$76)
  //
  // thrown from inside the SECTION editor, which drops the whole document page
  // into its error boundary. Verified live on a real 7-section document: hiding
  // the section list is the entire difference between a converted page and a
  // blank one.
  //
  // So converting takes the section list off screen first. The pane asks
  // (`onArm`), the conversion runs, and a REFUSAL brings it straight back —
  // nobody is left looking at a page that does not exist yet.
  const [canvasArmed, setCanvasArmed] = useState(false);

  // Off by default: whether a document is long enough to need navigating is a
  // reader's judgement, and an outline beside a two-paragraph note is a column
  // of emptiness next to the thing you came to read.
  const [showOutline, setShowOutline] = useState(false);

  // Ownership, from the document's own metadata. The owner is REAL — it is
  // whoever created the document — and so are the collaborators, who are the
  // people currently in it. What is mocked is the org half: `generalAccess`
  // and role changes are held in local state because there is no org model or
  // ACL to persist them to yet, and inventing one behind a dialog would make
  // this surface lie about who can actually open the page.
  //
  // The comment above was the intent; the wiring underneath it did the
  // opposite. `onChangeRole` wrote to local state and `onChangeGeneralAccess`
  // to a `useState`, so someone could set Ada to Commenter, close the dialog
  // satisfied, reload, and find it silently reverted — having been told
  // nothing. There are no ACL endpoints in platform-api at all, so there was
  // never anywhere for those writes to go.
  //
  // Both handlers are gone. `DocumentShareDialog` already renders roles as
  // static text when `onChangeRole` is absent and disables general access
  // when `onChangeGeneralAccess` is, so withholding them is a supported
  // read-only mode rather than a broken dialog — and `notice` says why, which
  // is the half that was missing. Who has access is still true and still
  // worth showing; only the ability to change it was fictional.
  const [shareOpen, setShareOpen] = useState(false);
  const generalAccess: GeneralAccess = 'restricted';

  const documentOwner = useMemo<DocumentPerson | null>(() => {
    const id = meta?.createdBy;
    if (!id) return null;
    // Documents created before `createdByName` was recorded carry only an id,
    // and "Owned by dev-eve" is a worse answer than the name the same person
    // is publishing through presence right now. The id stays the last resort:
    // a recognisable id beats a confidently wrong name.
    const fromPresence = participants.find((p) => p.userId === id)?.displayName;
    // Presence only knows who is online RIGHT NOW, and the owner of a document
    // you are reading is very often not. The directory knows them anyway, and
    // it is the same source the share menu resolves peers through — measured
    // here rendering "Owned by dev-alice" for a document whose owner the
    // directory could name.
    const fromDirectory = sharePeopleById.get(id);
    // `userId` here is the per-tab socket id; the owner is recorded by the
    // stable person id, which is the identity's.
    const self = id === userId || id === identityUserId ? displayName : undefined;
    // The explorer's list carries the name the gateway recorded at creation.
    const fromList = (documentsDomain?.documents.find((d) => d.id === documentId) as { createdByName?: string } | undefined)?.createdByName?.trim();
    return {
      userId: id,
      displayName: meta?.createdByName || fromList || fromPresence || fromDirectory || self || id,
    };
  }, [meta?.createdBy, meta?.createdByName, participants, sharePeopleById, userId, identityUserId, displayName, documentsDomain?.documents, documentId]);

  const documentCollaborators = useMemo<DocumentPerson[]>(() => {
    const seen = new Set<string>([documentOwner?.userId ?? '']);
    const out: DocumentPerson[] = [];
    for (const p of participants) {
      if (!p.userId || seen.has(p.userId)) continue;
      seen.add(p.userId);
      out.push({ userId: p.userId, displayName: p.displayName });
    }
    return out;
  }, [participants, documentOwner?.userId]);

  const sharePeople = useMemo<ShareEntry[]>(() => {
    const rows: ShareEntry[] = [];
    if (documentOwner) rows.push({ ...documentOwner, role: 'owner' });
    for (const p of documentCollaborators) {
      rows.push({ ...p, role: 'editor' });
    }
    return rows;
  }, [documentOwner, documentCollaborators]);

  // Is there a call that could live in the margin?
  //
  // CanvasDocumentView opens the gutter when a `gutterLead` is PRESENT, and
  // DocumentCallAffordance always returned a wrapper element — empty when
  // nobody is on a call, but not null. So every document permanently reserved
  // a 280px margin column for a call that was not happening: the page sat
  // off-centre with a wide band of nothing beside it, on every document, for
  // every reader who never makes a call.
  //
  // Mounting it only during a call is also when its dock registration matters:
  // "dock into this document" is an offer about a live call, and there is
  // nothing to catch otherwise.
  // A document beside the chat is a reading pane, not a place for the call to
  // land — the conversation it sits next to is where the call belongs. A
  // whiteboard embed overrides this with `callDock` to offer a bottom row
  // while keeping the conversation beside the canvas.
  const callDockHere = callDock ?? !embedded;
  const callCouldDockHere = isCallInFlight(docCallSession.phase) && callDockHere;

  // Single-mount VideoCallPanel. The portal container is a STABLE div (never
  // changes identity) — we move *that* div into either #inline-video-slot or
  // #sidebar-video-slot via appendChild. React's portal reconciliation treats
  // container change as unmount+remount, which tears down the IVS stage; by
  // keeping the container identical and only relocating it in the DOM, the
  // VideoCallPanel mount — and its IVS session — persists across docking.
  const [videoHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('div');
    el.style.width = '100%';
    return el;
  });

  useEffect(() => {
    if (!videoHost) return;
    if (!showVideoCall) {
      videoHost.parentNode?.removeChild(videoHost);
      return;
    }
    const targetId = isVideoDocked ? 'sidebar-video-slot' : 'inline-video-slot';
    const attach = () => {
      const target = document.getElementById(targetId);
      if (target && target !== videoHost.parentNode) {
        target.appendChild(videoHost);
        return true;
      }
      return target === videoHost.parentNode;
    };
    if (attach()) return;
    const interval = setInterval(() => { if (attach()) clearInterval(interval); }, 50);
    // Giving up SILENTLY is what let the canvas branch ship with no video slot
    // at all: the panel stayed mounted in the detached host, so there was no
    // error, no empty frame, and nothing in the console — the button just went
    // green and the feature was gone. A call that has nowhere to be shown is a
    // bug in the page, and it should say so.
    const timeout = setTimeout(() => {
      clearInterval(interval);
      if (!videoHost.parentNode) {
        console.error(
          `[DocumentEditorPage] the video panel has nowhere to render: #${targetId} never appeared. ` +
            `The call is mounted in a detached node and is invisible to the user.`,
        );
      }
    }, 2000);
    return () => { clearInterval(interval); clearTimeout(timeout); };
  }, [videoHost, showVideoCall, isVideoDocked, mode]);

  useEffect(() => () => {
    // Cleanup on unmount: detach the host from whichever slot owns it.
    videoHost?.parentNode?.removeChild(videoHost);
  }, [videoHost]);

  // ---- EditorShell (WS2) --------------------------------------------------
  //
  // The page's own slots in the shell: save state, the lifecycle pill, the
  // header's action cluster as head actions, what each tab shows, and the
  // floating composer. The route's half (crumbs, title, tabs) is `shell.shell`.
  const saveState = persistenceState === 'idle' ? undefined : {
    status: pendingUpdateCount > 0 && ws.connectionState !== 'connected' ? 'offline' as const : persistenceState,
    ...(persistenceState === 'error' || ws.connectionState !== 'connected' ? { onRetry: retryPersistence } : {}),
  };

  // Chat mode in the dock posts into the page's conversation THROUGH the
  // conversation panel's thread (DocumentChatPanel `registerSend`) — one join,
  // one command router. With the panel closed, sending opens it and waits for
  // the join; the draft is kept if it never comes.
  //
  // Attachments ride along as `metadata.attachments`, already uploaded by the
  // dock on the conversation's channel — the same shape the panel's own
  // composer sends, so the thread renders them the same way.
  type ConversationSend = (content: string, extra?: Record<string, unknown>) => void;
  const conversationSendRef = useRef<ConversationSend | null>(null);
  const conversationWaitersRef = useRef<Array<(send: ConversationSend | null) => void>>([]);
  const registerConversationSend = useCallback((send: ConversationSend | null) => {
    conversationSendRef.current = send;
    if (send) conversationWaitersRef.current.splice(0).forEach((resolve) => resolve(send));
  }, []);
  const sendToConversation = useCallback(async (text: string, attachments?: readonly ChatAttachmentDescriptor[]): Promise<boolean> => {
    const extra = attachments && attachments.length > 0 ? { attachments } : undefined;
    const ready = conversationSendRef.current;
    if (ready) { ready(text, extra); return true; }
    documentAside?.open('conversation');
    openPanel('chat');
    const send = await new Promise<ConversationSend | null>((resolve) => {
      conversationWaitersRef.current.push(resolve);
      setTimeout(() => resolve(null), 8000);
    });
    if (!send) {
      toast?.('The conversation did not open in time, so nothing was sent. Your message is still in the composer.', { type: 'error' });
      return false;
    }
    send(text, extra);
    return true;
  }, [documentAside, openPanel, toast]);
  // The composer's Chat before the page has a conversation (the document-calls
  // mockups 01/05): Chat is the default all the same, and the first message
  // starts the conversation — the panel's own "Start a conversation" (a room
  // named for the page, the page shared into it and adopted as `roomLobby`) —
  // then goes to it through the same send as any other. Nothing is created
  // until someone actually sends.
  const startingConversationRef = useRef<Promise<boolean> | null>(null);
  const sendToConversationStartingIt = useCallback(async (text: string, attachments?: readonly ChatAttachmentDescriptor[]): Promise<boolean> => {
    if (!docRoomChannel) {
      startingConversationRef.current ??= startConversation().finally(() => { startingConversationRef.current = null; });
      if (!(await startingConversationRef.current)) return false;
    }
    return sendToConversation(text, attachments);
  }, [docRoomChannel, startConversation, sendToConversation]);

  // "Make a deck from this page": the existing New presentation → From a
  // project document path (`/api/deck/fixture {from:{documentId}}`, then a row
  // and its v1), ending on the new deck.
  const createDocumentInDomain = documentsDomain?.createDocument;
  const pageTitle = meta?.title?.trim() || 'Untitled page';

  // The document call (app-wide controller) learns this page's awareness and
  // meta writer from here, and drives the page's follow: following someone in
  // the call scrolls to their section and shows the follow bar with it.
  const documentTitleOf = useCallback(
    (id: string) => (id === documentId ? pageTitle : documentsDomain?.documents.find((d) => d.id === id)?.title),
    [documentId, pageTitle, documentsDomain?.documents],
  );
  const callLocations = useCallLocation(provider, !embedded);
  const callLocationOf = useCallback((clientId: string) => callLocations.get(clientId), [callLocations]);
  const callSectionTitleOf = useCallback((sectionId: string) => sections.find((s) => s.id === sectionId)?.title, [sections]);
  const callFollow = useDocumentCallPage({
    documentId,
    title: pageTitle,
    participants,
    sectionTitleOf: callSectionTitleOf,
    locationOf: callLocationOf,
    updateMeta,
    titleOf: documentTitleOf,
    enabled: !embedded,
  });
  const callReviewCandidates = useMemo(
    () => (documentsDomain?.documents ?? []).map((d) => ({ id: d.id, title: d.title })),
    [documentsDomain?.documents],
  );
  const thisDocInfo = documentsDomain?.documents.find((d) => d.id === documentId);
  const callCollaboratorIds = useMemo(
    () => (thisDocInfo?.editors ? [thisDocInfo.createdBy, ...thisDocInfo.editors].filter(Boolean) : null),
    [thisDocInfo?.editors, thisDocInfo?.createdBy],
  );
  const documentCallForBubbles = useDocumentCallOptional();
  const documentCallOwnsHead = documentCallForBubbles !== null && !embedded;
  // The in-call follow bar names people by first name ("Following Alice", mockup 02).
  const followBarParticipants = useMemo(
    () => (callFollow.userId ? participants.map((p) => ((p.userId || p.clientId) === callFollow.userId ? { ...p, displayName: firstName(p.displayName) } : p)) : participants),
    [participants, callFollow.userId],
  );
  const callFollowUserId = callFollow.userId;
  stopCallFollow.current = callFollow.stop;
  useEffect(() => {
    if (callFollowUserId) setFollowingUserId(callFollowUserId);
  }, [callFollowUserId]);
  const makeDeckFromPage = useMemo(() => {
    if (!createDocumentInDomain || !idToken || !isCanvas || isDiagramDoc) return undefined;
    return async (): Promise<{ ok: true } | { ok: false; reason: string }> => {
      let failure: string | null = null;
      let opened = false;
      await createPresentationFrom({
        idToken,
        ...(identityUserId ? { personId: identityUserId } : {}),
        createDocument: createDocumentInDomain,
        onOpen: (doc) => { opened = true; navigateTo(presentationOpenPath(doc.id)); },
        notify: (message, tone) => {
          if (tone === 'error') failure = message;
          else toast?.(message, { type: 'info' });
        },
      }, { from: 'document', sourceId: documentId, title: `${pageTitle} — deck` });
      return opened ? { ok: true } : { ok: false, reason: failure ?? 'The deck was not created.' };
    };
  }, [createDocumentInDomain, idToken, isCanvas, isDiagramDoc, identityUserId, navigateTo, toast, documentId, pageTitle]);

  // The head's ⋯ file menu (useDocumentFileMenu). Edits need the page's own
  // editing rights; reads need only that it is open.
  const [workflowRequest, setWorkflowRequest] = useState<{ choice: WorkflowChoice; nonce: number } | null>(null);
  const fileCanEdit = mode === 'editor' && !isFinalized && !access.suggesting && !!idToken;
  const fileMenu = useDocumentFileMenu({
    documentId,
    title: meta?.title ?? '',
    ...(currentTypeName ? { typeName: currentTypeName } : {}),
    ...(() => { const icon = documentsDomain?.documents.find((d) => d.id === documentId)?.icon; return icon ? { icon } : {}; })(),
    kind: isDiagramDoc ? 'diagram' : isCanvas ? 'page' : 'legacy',
    canEdit: fileCanEdit,
    readOnlyReason: !idToken ? 'Sign in to change this document.' : `You can read this document but not change it — ${access.reason.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase())}.`,
    idToken,
    onRename: (title: string) => { shell?.shell.onTitleChange?.(title); updateMeta({ title }); },
    onExport: handleExport,
    ...(isCanvas ? { onRunWorkflow: (choice: WorkflowChoice) => setWorkflowRequest({ choice, nonce: Date.now() }) } : {}),
    ...(transformTo ? { onTransform: transformTo } : {}),
    ...(isCanvas && !isDiagramDoc && ydoc ? { getMarkdown: () => canvasFragmentToMarkdown(ydoc.getXmlFragment(CANVAS_BODY_KEY)) } : {}),
  });

  // The dock's task, handed to the workbench's task card. A stable function:
  // the binding is rebuilt on every route render.
  const reportTaskRef = useRef(shell?.reportTask);
  reportTaskRef.current = shell?.reportTask;
  const reportPageTask = useCallback((task: DocumentTaskReport | null) => reportTaskRef.current?.(task), []);

  const openThreads = Object.values(comments).reduce((sum, threads) => sum + threads.filter((t) => !t.resolved).length, 0);
  // The folded side column shows this on its Comments icon. Keyed by THIS
  // page's id straight into the store, not through the binding: the binding
  // is rebuilt per route render and can already name the next document while
  // this page is still reporting, which put a page's count on a deck's rail.
  // Cleared when the page leaves so the next file starts from nothing.
  useEffect(() => {
    workbenchStore?.reportOpenComments(documentId, openThreads);
  }, [workbenchStore, documentId, openThreads]);
  useEffect(() => () => { workbenchStore?.reportOpenComments(documentId, null); }, [workbenchStore, documentId]);
  const commentGroups = Object.entries(comments).filter(([, threads]) => threads.length > 0);
  const sectionTitleOf = (sectionId: string) => sections.find((s) => s.id === sectionId)?.title || (isCanvas ? 'On the page' : 'Untitled section');

  const renderShellTab = (tab: string) => {
    if (tab === 'comments') {
      return (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4" data-testid="page-comments-tab">
          {commentGroups.length === 0 ? (
            <EmptyState
              title="No comments yet"
              body="Select text on the page and choose Comment, and the thread shows up here as well as beside the sentence."
              actionLabel="Back to the page"
              onAction={() => setShellTab?.('editor')}
            />
          ) : commentGroups.map(([sectionId, threads]) => (
            <Card key={sectionId || 'page'} data-testid="page-comments-group">
              <CardHeader
                title={sectionTitleOf(sectionId)}
                meta={`${threads.filter((t) => !t.resolved).length} open · ${threads.length} total`}
              />
              <SectionComments
                comments={threads}
                onAddComment={(text, parentCommentId) => handleAddComment(sectionId, text, parentCommentId)}
                participants={participants}
                onResolveThread={(commentId) => handleResolveThread(sectionId, commentId)}
                onUnresolveThread={(commentId) => handleUnresolveThread(sectionId, commentId)}
              />
            </Card>
          ))}
        </div>
      );
    }
    if (tab === 'versions') {
      return (
        <VersionHistoryPanel
          docked
          versions={versionHistory.versions}
          loading={versionHistory.loading}
          previewTimestamp={versionHistory.previewTimestamp}
          onFetch={versionHistory.fetchVersions}
          onPreview={versionHistory.previewVersion}
          onClearPreview={versionHistory.clearPreview}
          onClose={() => setShellTab?.('editor')}
          onSaveVersion={versionHistory.saveVersion}
          onCompare={versionHistory.compareVersion}
          onClearCompare={versionHistory.clearCompare}
          compareSections={versionHistory.compareSections}
          compareTimestamp={versionHistory.compareTimestamp}
          currentSections={ydoc ? versionHistory.extractSections(ydoc) : []}
          onRestore={versionHistory.restoreVersion}
        />
      );
    }
    // History: what happened in this document, from the activity bus.
    return (
      <div className="mx-auto w-full max-w-3xl p-4" data-testid="page-history-tab">
        <ActivityFeed
          events={activityEvents.filter((e) => e.detail?.documentId === documentId)}
          participants={participants}
        />
      </div>
    );
  };

  // The shell names people by the ROUTE's presence id (the gateway's document
  // presence), the page's own list by its awareness identity; the two ids are
  // not the same kind of id for every login, so a miss falls back to the name.
  const shellPeople = shell?.shell.participants;
  const participantById = (id: string) => {
    const direct = participants.find((p) => p.userId === id || p.clientId === id);
    if (direct) return direct;
    const name = shellPeople?.find((u) => u.id === id)?.name;
    return name ? participants.find((p) => p.displayName === name) : undefined;
  };
  const followedShellId = followingUserId
    ? (shellPeople?.find((u) => u.id === followingUserId)?.id
      ?? shellPeople?.find((u) => u.name === participants.find((p) => (p.userId || p.clientId) === followingUserId)?.displayName)?.id
      ?? null)
    : null;

  const renderShell = () => {
    if (!shell) return null;
    const { meta: _owner, onTitleChange: renameInList, tabs, breadcrumbs, ...shared } = shell.shell;
    const canRename = mode === 'editor' && !isFinalized;
    const tab = shell.activeTab;
    const onEditorTab = tab === 'editor';
    const onBriefTab = tab === 'brief' && shell.tracked && !!shell.work;
    // R3.2: the save state under the title. While nothing is in flight the
    // receipt is the last save the server recorded ("Saved 3 hours ago").
    const savedAt = headerMeta.updatedAt || documentsDomain?.documents.find((d) => d.id === documentId)?.updatedAt;
    const savedAgo = savedAt ? savedAgoLabel(savedAt) : undefined;
    const shellSaveState = saveState ?? (savedAgo ? { status: 'saved' as const, detail: savedAgo } : undefined);
    // Work fields follow the platform's document:edit rule — owner or editor.
    const workRole = accessRoleOf(userId, meta);
    const workReadOnly = workRole === 'owner' || workRole === 'editor'
      ? undefined
      : 'Only the owner and editors can change this work item.';
    // The call's dock sits above the composer (SPEC §2.2): the composer keeps the bottom edge.
    const callDock = embedded ? null : <CallDockBinding />;
    const composer = isCanvas ? (
      <DocumentComposerDock
        documentId={documentId}
        documentTitle={isDiagramDoc ? (meta?.title?.trim() || 'Untitled diagram') : pageTitle}
        {...(isDiagramDoc ? { surface: 'diagram' as const, fileKind: 'diagram' as const, agentUnavailableReason: DIAGRAM_AGENT_UNAVAILABLE } : {})}
        {...(onBriefTab ? { referenceLabel: 'This work item' } : {})}
        workflows
        idToken={idToken}
        displayName={displayName}
        userId={userId}
        {...(docRoomChannel
          ? { onChatSend: sendToConversation, chatChannel: docRoomChannel }
          : !embedded ? { onChatSend: sendToConversationStartingIt } : {})}
        {...(makeDeckFromPage ? { onMakeDeck: makeDeckFromPage } : {})}
        onOpenRun={(pipelineId, runId) => navigateTo(runPagePath(pipelineId, runId))}
        runHref={runPagePath}
        onTaskChange={reportPageTask}
        workflowRequest={workflowRequest}
      />
    ) : undefined;
    // A tracked work item wears the Work mockup's head (EditorShell
    // variant="work-item"): "› Parent / Story <key>  ⋯", the title, the
    // description, the meta row. Share, details (with the lifecycle state),
    // the page and its versions are in ⋯. A plain file keeps the Folders
    // head below — mark, title, pill, folder path, Share · (i) · ⋯.
    const workItemHead = shell.tracked && !!shell.work;
    if (workItemHead) {
      const { kind: _kind, ...workShared } = shared;
      const lifecycleLabel = docLifecycle.lifecycle ? docLifecycle.status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : null;
      return (
        <EditorShell
          {...workShared}
          variant="work-item"
          title={shared.title || pageTitle}
          {...(canRename ? {
            onTitleChange: (title: string) => {
              renameInList?.(title);
              updateMeta({ title });
            },
          } : {})}
          {...(tabs ? { tabs: tabs.map((t) => (t.id === 'comments' ? { ...t, count: openThreads } : t)) } : {})}
          {...(shell.workCrumbs ? { breadcrumbs: shell.workCrumbs } : {})}
          {...(shell.itemType ? { itemType: shell.itemType } : {})}
          {...(shell.itemKey ? { itemKey: shell.itemKey } : {})}
          {...(shell.subtitle ? { subtitle: shell.subtitle } : {})}
          // Only a save in flight or a failed one: the receipt ("Saved 6 hours
          // ago") is not part of a work item's head.
          {...(saveState ? { saveState } : {})}
          metaBar={<WorkMetaBar work={shell.work!} people={shell.people} {...(workReadOnly ? { readOnlyReason: workReadOnly } : {})} />}
          {...(isDiagramDoc ? {} : { onParticipantClick: (id: string) => {
            const person = participantById(id);
            if (person) handleJumpToUser(person);
          } })}
          onFollowParticipant={(id: string) => {
            const person = participantById(id);
            if (person) handleFollowUser(person);
          }}
          followingParticipantId={followedShellId}
          headActions={renderHeader('actions', {
            workItem: true,
            items: [
              { id: 'work-share', label: 'Share…', onSelect: () => setShareOpen(true), group: 'share' as const },
              ...(documentAside ? [{
                id: 'work-details',
                label: `${shell.workbenchOpen ? 'Hide details' : 'Show details'}${lifecycleLabel ? ` · ${lifecycleLabel}` : ''}`,
                onSelect: shell.toggleWorkbench,
                group: 'file' as const,
              }] : []),
              ...(tab !== 'editor' ? [{ id: 'work-open-page', label: isDiagramDoc ? 'Open diagram' : 'Open page', onSelect: () => setShellTab?.('editor'), group: 'file' as const }] : []),
            ],
          })}
          surface={onEditorTab ? 'workspace' : 'plain'}
          className="min-h-0 flex-1"
          {...((onEditorTab || onBriefTab) && composer ? { footer: <>{callDock}{composer}</> } : {})}
        >
          {onEditorTab ? (
            <>
              {!followBelowRuler && followBar}
              {editorSurface}
            </>
          ) : onBriefTab ? (
            <BriefTab
              documentId={documentId}
              work={shell.work!}
              documents={documentsDomain?.documents ?? []}
              comments={comments}
              people={shell.people}
              {...(workReadOnly ? { readOnlyReason: workReadOnly } : {})}
              apiBaseUrl={PLATFORM_API_URL}
              idToken={idToken}
              onOpenDocument={shell.openDocument}
              onViewDiscussion={() => setShellTab?.('comments')}
            />
          ) : renderShellTab(tab)}
        </EditorShell>
      );
    }
    return (
      <EditorShell
        {...shared}
        // Who is here (the route's presence) sits in the shell's byline; the
        // owner line, the mode and My items are in ⋯ (R3.3), so the head row is
        // Share · (i) · ⋯ and cannot be pushed into itself on a narrow pane.
        title={shared.title || pageTitle}
        {...(canRename ? {
          onTitleChange: (title: string) => {
            renameInList?.(title);
            updateMeta({ title });
          },
        } : {})}
        {...(tabs ? { tabs: tabs.map((t) => (t.id === 'comments' ? { ...t, count: openThreads } : t)) } : {})}
        // A filed document names its folder inline after the pill (R3.1); the
        // trail above the title is only for one that is not in a folder.
        {...(shell.path ? { path: shell.path } : breadcrumbs ? { breadcrumbs } : {})}
        {...(shell.subtitle ? { subtitle: shell.subtitle } : {})}
        {...(shellSaveState ? { saveState: shellSaveState } : {})}
        {...(shell.tracked && shell.work ? {
          metaBar: <WorkMetaBar work={shell.work} people={shell.people} {...(workReadOnly ? { readOnlyReason: workReadOnly } : {})} />,
        } : {})}
        // The byline's avatars jump to and follow people, as the old header's
        // did. The shell names people by user id; the page's presence list
        // has the section they are in. A board has no sections to jump to,
        // so there a click follows (matches their viewport) instead.
        {...(isDiagramDoc ? {} : { onParticipantClick: (id: string) => {
          const person = participantById(id);
          if (person) handleJumpToUser(person);
        } })}
        onFollowParticipant={(id: string) => {
          const person = participantById(id);
          if (person) handleFollowUser(person);
        }}
        followingParticipantId={followedShellId}
        {...(docLifecycle.lifecycle ? { statusPill: <DocumentLifecyclePill status={docLifecycle.status} variant="tag" /> } : {})}
        headActions={(
          <>
            {/* The head row is three 40px bordered controls: Share, (i), ⋯. */}
            <UIButton size="md" variant="ghost" className="h-10 bg-surface font-medium" onClick={() => setShareOpen(true)} data-testid="page-share">
              <Inline as="span" gap="sm" wrap={false}><PeopleIcon size={18} aria-hidden="true" />Share</Inline>
            </UIButton>
            {!embedded && <DocumentCallHeaderButton />}
            {documentAside && (
              <IconButton
                aria-label={shell.workbenchOpen ? 'Hide details' : 'Show details'}
                aria-pressed={shell.workbenchOpen}
                title={shell.workbenchOpen ? 'Hide details' : 'Show details'}
                variant="outline"
                size="lg"
                icon={<InfoIcon size={18} />}
                onClick={shell.toggleWorkbench}
                data-testid="page-info"
              />
            )}
            {renderHeader('actions')}
          </>
        )}
        surface={onEditorTab ? 'workspace' : 'plain'}
        className="min-h-0 flex-1"
        {...((onEditorTab || onBriefTab) && composer ? { footer: <>{callDock}{composer}</> } : {})}
      >
        {onEditorTab ? (
          <>
            {!followBelowRuler && followBar}
            {editorSurface}
          </>
        ) : onBriefTab ? (
          <BriefTab
            documentId={documentId}
            work={shell.work!}
            documents={documentsDomain?.documents ?? []}
            comments={comments}
            people={shell.people}
            {...(workReadOnly ? { readOnlyReason: workReadOnly } : {})}
            apiBaseUrl={PLATFORM_API_URL}
            idToken={idToken}
            onOpenDocument={shell.openDocument}
            onViewDiscussion={() => setShellTab?.('comments')}
          />
        ) : renderShellTab(tab)}
      </EditorShell>
    );
  };
  const renderHeader = (variant: 'bar' | 'actions', head?: { workItem?: boolean; items?: Array<{ id: string; label: string; onSelect: () => void; group?: 'file' | 'share' | 'create' | 'view' }> }) => (
  <DocumentHeader
          variant={variant}
          // A work item's ⋯ is a borderless glyph on its crumb line.
          {...(head?.workItem ? { menuTrigger: 'ghost' as const } : {})}
          // The editor head is Share · (i) · ⋯ (R3.3): owner, mode, My items
          // and the review actions are in ⋯.
          {...(variant === 'actions' ? { actionsLayout: 'menu' as const, fileActions: fileMenu.fileActions } : {})}
          saveState={saveState}
          extraMenuItems={[
            ...(head?.items ?? []),
            // An untracked page becomes a work item (Brief tab, meta bar) by
            // its first work write; the Work column's checkbox does the same.
            ...(shell?.work && !shell.tracked && !shell.work.loading && !shell.work.error
              ? [{ id: 'track-work', label: 'Track as work item', onSelect: () => {
                const listed = documentsDomain?.documents.find((d) => d.id === documentId);
                // The Work column lists by scope: the parent page, else the type folder.
                const scopeId = listed?.parentId ? listed.parentId : listed?.type ? `type:${listed.type}` : undefined;
                shell.work?.update({ set: { status: 'next', ...(scopeId ? { scopeId } : {}) } }).catch(() => undefined);
              } }]
              : []),
            {
              id: 'automations',
              label: 'Automations…',
              onSelect: () => setAutomationsOpen(true),
            },
            ...shareDestinations.map((d) => ({
              id: `share-to-${d.channel}`,
              label: `Share to ${d.label}`,
              onSelect: () => { void handleShareTo(d.channel, d.label); },
            })),
            ...(isCanvas
              ? [{
                  id: 'toggle-outline',
                  label: showOutline ? 'Hide outline' : 'Show outline',
                  onSelect: () => setShowOutline((v) => !v),
                },
                // The spoken-work-items queue, which a page document had no way
                // to reach at all: its only control lived inside the section-list
                // branch, so on a canvas the button did not exist and everything
                // said into the transcriber piled up in a queue with no surface.
                // Docked into the margin beside the page, like My Items.
                {
                  id: 'toggle-work-items',
                  label: showWorkItems ? 'Hide spoken items' : 'From what you said',
                  onSelect: () => setShowWorkItems((v) => !v),
                }]
              : []),
            ...(insertActionItems
              ? [{ id: 'insert-action-items', label: 'Insert action items', onSelect: insertActionItems }]
              : []),
            // "Ask someone to decide" and not the old "Ask for a decision":
            // there is now an actual Decision block one row below, and two menu
            // entries that both read as "decision" would be a coin flip. This
            // one opens a QUESTION; the next one records an ANSWER.
            ...(insertHitl
              ? [{ id: 'insert-hitl', label: 'Ask someone to decide', onSelect: insertHitl }]
              : []),
            ...(insertDecision
              ? [{ id: 'insert-decision', label: 'Record a decision', onSelect: insertDecision }]
              : []),
            // A single named, typed VALUE — "Target date: 2026-11-01". Its own
            // row and its own words, not folded into "Insert action items":
            // a checklist is a list of things to do and a field is one answer,
            // and a menu that made the author guess which one holds a budget
            // would be the same coin flip the two decision rows were.
            ...(insertField
              ? [{ id: 'insert-field', label: 'Insert a field', onSelect: insertField }]
              : []),
            // The references a page points at, as a block rather than as three
            // anchors buried in a sentence. Its own row for the same reason the
            // field got one: a reader looking for the runbook is not looking for
            // prose, and a set a tool can read off the page is not a set typed
            // into one.
            ...(insertLinks
              ? [{ id: 'insert-links', label: 'Insert links', onSelect: insertLinks }]
              : []),
            ...(insertDiagram
              ? [{ id: 'insert-diagram', label: 'Insert diagram', onSelect: insertDiagram }]
              : []),
            // A file the page cannot show inline, as a card that opens it. The
            // last kind of thing the sectioned world could hold that a page
            // could not.
            ...(insertAttachment
              ? [{ id: 'insert-attachment', label: 'Insert attachment', onSelect: insertAttachment }]
              : []),
            // One row per other known type. A type is a shape a light model moves
            // content between; this is where that stops being a slogan. In the
            // file menu they are one row: Create from this › Choose template….
            ...(variant === 'actions' ? [] : transformItems),
          ]}
          // Only a legacy document has anything to offer here; on a canvas the
          // slot would be an empty div costing a gap in the action row.
          formatActionsRef={isCanvas ? undefined : setFormatActionsEl}
          // Inside the app the document call owns the head's call action
          // (`page-call-button`, SPEC §2.2 row 15); the header's own call
          // chip is for pages rendered without the call controller.
          {...(documentCallOwnsHead ? {} : {
            callVariant: callAffordance.affordance.active
              ? 'active' as const
              : callAffordance.affordance.available ? 'available' as const : 'idle' as const,
            callLabel: callAffordance.affordance.label,
            onToggleVideoCall: callAffordance.onClick,
          })}
          meta={headerMeta}
          mode={mode}
          suggesting={suggestionMode?.enabled ?? false}
          modeReason={access.reason}
          // In the shell the people ride in its byline (PresenceAvatars), not here.
          participants={variant === 'actions' ? [] : participants}
          onUpdateMeta={updateMeta}
          onExport={handleExport}
          onToggleHistory={handleToggleHistory}
          onToggleVideoHistory={handleToggleVideoHistory}
          onClearDocument={handleClearDocument}
          onJumpToUser={handleJumpToUser}
          sections={sections.map(s => ({ id: s.id, title: s.title }))}
          onToggleMyItems={isDiagramDoc ? undefined : handleToggleMyItems}
          // The room's conversation. No unread count is passed: this page has
          // no unread signal for a channel it is not subscribed to, and an
          // invented one would be a badge that is wrong rather than absent.
          //
          // Withheld while the column IS the conversation. The room named
          // itself three times on one screen — this button, the column's tab,
          // and the panel's own header — and the button was the one pointing at
          // something already occupying a third of the window. The column's tab
          // is the control now; closing is the panel's ✕ or the column's own
          // collapse, both of which sit next to what they close.
          //
          // The pill keeps the NAME (its other half is "Share to #room", which
          // needs a subject); what goes is the second way to press it.
          // One way into the conversation: in the explorer its column has a
          // Conversation tab, so the shell's head actions carry no second button.
          onToggleChat={asideShowsConversation || (variant === 'actions' && documentAside) ? undefined : onToggleChat}
          chatRoomName={docRoomLabel}
          myItemCount={myItems.length}
          // The shell's Comments tab wears the count.
          commentCount={variant === 'actions' ? undefined : Object.values(comments).reduce((sum, threads) => sum + threads.length, 0)}
          // Beside a conversation there is nothing to go back TO — it is right there.
          {...(embedded ? {} : { onBack: handleBack })}
          onFollowUser={handleFollowUser}
          followingUserId={followingUserId}
          lifecycleStatus={docLifecycle.lifecycle ? docLifecycle.status : undefined}
          lifecycleTerminal={docLifecycle.terminal}
          // A document the OLD button marked 'final' that the server has never
          // seen. Handed over so the header can render it as an unresolved claim
          // — the one remaining reason to read the CRDT's status at all.
          lifecycleLegacyClaim={docLifecycle.legacyClaim}
          lifecycleActions={docLifecycle.availableActions}
          lifecycleLoading={docLifecycle.loading}
          lifecycleBusy={docLifecycle.transitioning}
          lifecycleError={docLifecycle.error}
          onDismissLifecycleError={docLifecycle.clearError}
          onLifecycleAction={handleLifecycleAction}
          pastCallsCount={videoSessions.sessions.length}
          // No handler when there is no room — that absence is what hides the
          // control instead of greying it out.
          // The BUTTON is the quick action for the room you are already in, so it
          // still needs one — `canShare` no longer implies a room, it only means
          // the socket is live. Everywhere else to send this lives in the ⋯ menu.
          // In the shell, "Owned by" is the byline and Share a head action of its own.
          {...(variant === 'actions' ? { owner: documentOwner } : { owner: documentOwner, collaborators: documentCollaborators, onShare: () => setShareOpen(true) })}
          onShareToRoom={
            shareToRoom.canShare && shareToRoom.roomName ? handleShareToRoom : undefined
          }
          shareRoomName={shareToRoom.roomName}
          sharingToRoom={shareToRoom.sharing}
          shareStatus={shareStatus}
          onDismissShareStatus={dismissShareStatus}
        />
  );

  // On a canvas page in the shell, the follow bar sits between the ruler and
  // the page (mockups 02/03b/04/06), inside the editor column.
  const followBelowRuler = !!shell && isCanvas && !isDiagramDoc;
  const followBar = (
        <FollowModeBar
          followingUserId={followingUserId}
          participants={followBarParticipants}
          onStopFollow={handleStopFollow}
          appearance="bar"
          // Stop following only when the reader scrolls or types in the page
          // itself — not on a click in the dock, the top bar or the side panel.
          autoStopScope={editorScopeRef}
          {...(callFollow.location && callFollow.userId ? { location: callFollow.location } : {})}
        />
  );
  // onBlurCapture with no surviving relatedTarget inside this subtree
  // means focus left the document body entirely (clicked the header,
  // another panel, or out of the window). That is the only "blur" the
  // caret gate needs: moving between two sections fires focus on the new
  // one, which re-points the gate on its own.
  const editorSurface = (
        <div
          // In the shell the body fills the surface, so a canvas can take the
          // rest of it (`fitHeight="parent"`) and end above the composer dock.
          // A floor, so a squeezed pane (the workbench stacked under it below
          // 2xl) scrolls the page under the dock instead of crushing the sheet
          // to a sliver the composer then covers.
          // A canvas page in the shell runs edge to edge: its toolbar card and
          // sheet keep their own gutters on the workspace grey (WS-H).
          ref={editorScopeRef}
          className={shell ? `flex h-full min-h-[14rem] flex-col ${isCanvas && !isDiagramDoc ? 'p-0' : 'p-4'}` : 'flex-1 overflow-auto p-4'}
          onBlurCapture={(e) => {
            const next = e.relatedTarget as Node | null;
            if (!next || !e.currentTarget.contains(next)) cursorGate.blurSection();
          }}
        >
          {/* The lock, said in words.
              `finalized` and `approved` both make the page read-only but they are
              not the same fact, and a banner that called both "finalized" would
              tell someone their document is over when it is one `reopen` away
              from editable. Library Banner rather than a hand-rolled yellow box:
              the box it replaced was inline hex that could not follow the theme. */}
          {fileMenu.dialogs}
          {shell && (
            <WorkspaceDocumentHeaderNotices
              lifecycleError={docLifecycle.error}
              onDismissLifecycleError={docLifecycle.clearError}
              lifecycleLegacyClaim={docLifecycle.legacyClaim}
            />
          )}
          {isFinalized && mode === 'editor' && (
            <Banner variant="warning" data-testid="document-readonly-banner">
              {docLifecycle.status === 'finalized'
                ? 'This document is finalized. Nothing leaves that state, for anyone, so it is read-only from here on.'
                : 'This document is approved and read-only. Reopening it — if the server offers you that action — is what makes it editable again.'}
            </Banner>
          )}

          {/* Empty and sectionless. The sectioned format is deprecated, so this
              offers to start the document as a page (it used to load a sectioned
              demo). See `startAsPage` in legacyBodyOffer.ts. */}
          {isEmpty && (
            <EmptyState
              title="No document content yet."
              body="Start it as a page — one continuous document. The sectioned format is deprecated."
              actionLabel="Start as page"
              onAction={() => { if (ydoc) startAsPage(ydoc, { id: documentId, title: meta?.title || 'Untitled', createdBy: userId }); }}
            />
          )}

          {/* The canvas: one continuous page, in place of the section list.
              Rendered in every mode — `editable` is what separates authoring
              from reading, and a reader must still get the real page rather
              than the section renderers, which have no content to show once the
              document lives in `body`. */}
          {/* A diagram document is its OWN surface — not the canvas page with a
              board embedded in it. Checked before `isCanvas` because a diagram
              document is also schemaVersion 2, and the canvas branch would win. */}
          {isDiagramDoc && ydoc && (
            <DiagramDocumentPane
              ydoc={ydoc}
              provider={provider}
              user={{ userId, displayName, color }}
              editable={canvasEditable}
              followUserId={followingUserId}
              presenceActions={diagramPresenceActions}
            />
          )}

          {isCanvas && !isDiagramDoc && ydoc && (
            <div className={shell ? 'min-h-0 flex-1' : undefined} data-testid="page-canvas-slot">
            <CanvasDocumentPane
                {...(followBelowRuler ? { belowRuler: followBar } : {})}
                agentHandoff={!!shell}
                compact={embedded}
                fitHeight={shell ? 'parent' : 'viewport'}
              ydoc={ydoc}
              // The RAW provider, not `editorProvider`: the section cursor gate
              // drops caret writes that carry no sectionId, and a canvas has no
              // sections. See CanvasDocumentPane's prop docs.
              provider={provider}
              user={{ name: displayName, color }}
              uploadImage={uploadImage}
              onImageError={handleImageError}
              uploadFile={uploadFile}
              registerInsertAttachment={(fn) => setInsertAttachment(() => fn)}
              editable={canvasEditable}
              meta={meta}
              sections={sections}
              getSectionFragment={getSectionFragment}
              comments={comments}
              participants={participants}
              onAddComment={handleAddComment}
              onResolveThread={handleResolveThread}
              onUnresolveThread={handleUnresolveThread}
              onFollowUser={handleCanvasFollowUser}
              followingUserId={followingUserId}
              onConverted={handleCanvasConverted}
              canComment={canvasCanComment}
              armed={canvasArmed}
              onArm={setCanvasArmed}
              // The call lives in the margin beside the page: it scrolls with
              // the document, sits next to the text rather than over it, and
              // costs no vertical band above the toolbar.
              // The margin column, and everything that belongs beside the page
              // rather than over it. My Items used to be a fixed, full-height
              // drawer portalled to document.body: it covered the document
              // instead of the layout reflowing around it, and in an embedded
              // context it would cover the host's chrome too. Docked here it
              // sits next to the text it is about, and closing it gives the
              // page its full width back.
              // Suggesting is a segment of the header's mode row now, beside
              // Editing / Review / Read — the toolbar carried a second pill over
              // the same two axes and the two read as unrelated controls.
              // Beside a chat there is no margin column: the sheet takes the pane.
              //
              // Passed ONLY when something will actually stand in it.
              // CanvasDocumentView opens the 280px margin column on the lead's
              // PRESENCE, and `mode === 'editor'` used to be one of the reasons
              // to pass one — for the suggestions pane, which renders nothing
              // until a change is proposed. So every canvas in Editing mode
              // reserved a column for an empty fragment: the paper sat left of
              // centre with a blank band beside it (measured on a 1440px window:
              // 55px to the left of the sheet, 328px to the right) for a reader
              // with My Items, chat and comments all closed. The column now
              // exists exactly when a panel, a call or a proposal is there to
              // fill it, and the sheet recentres the moment the last one goes.
              gutterLead={embedded ? undefined : (
                // Not `showChat` alone: with the conversation in the explorer's
                // side column the margin held nothing, yet the sheet still sat
                // 280px left of centre (measured: 55px left of the paper, 390px
                // right, on a 1180px pane).
                callCouldDockHere || showMyItems || (showChat && !chatInAside) || showWorkItems || showVideoCall
                  ? (
                  <>
                    {callCouldDockHere && <DocumentCallAffordance />}
                    {/* The page's OWN video panel — the thing the Call button
                        mounts when no call is running anywhere yet.
                        `DocumentCallAffordance` above is a different object: it
                        catches a call that already EXISTS and is being moved
                        here.

                        This slot is why the Call button used to do nothing at
                        all on a page-shaped document. `videoHost` is a detached
                        div that the effect above appendChild's into whichever
                        slot is on screen, and the only slot that existed was on
                        the `!isCanvas` branch. So on a canvas the panel mounted,
                        rendered, and lived out its life inside a node that was
                        never in the document: no video element, no error, no
                        console output, and a button that turned green over
                        nothing. Measured live — the detached host held a fully
                        rendered `doc-video-panel` reading "Start a video call
                        with collaborators on this document".

                        The gutter is where every other docked surface on this
                        branch goes (My Items, chat, work items), so the call
                        lands beside the text like the rest of them. */}
                    {showVideoCall && !isVideoDocked && (
                      <div id="inline-video-slot" className="w-full pb-2" />
                    )}
                    {/* Suggesting lives here rather than in the header because
                        DocumentHeader offers only a MENU slot, and Editing /
                        Suggesting / Viewing is a segmented choice, not a menu
                        item. In the gutter it sits directly above the proposals
                        it governs, which is where a reviewer is looking anyway. */}
                    {/* Proposals from every section editor in one column. The
                        per-editor panel could only show one section's, so a
                        reviewer had to visit each section to discover a
                        suggestion existed. */}
                    {showMyItems && (
                      <MyMentionsPanel
                        docked
                        items={myItems}
                        onNavigateToSection={handleNavigateToSection}
                        onClose={closePanel}
                      />
                    )}
                    {/* The room's conversation, beside the page rather than over
                        it. Mounted only while open: the chat hook JOINS its
                        channel on mount, and a document opened and closed
                        without ever showing the panel should not have joined
                        anything. */}
                    {showChat && !chatInAside && (
                      <DocumentChatPanel
                        docked
                        channel={docRoomChannel}
                        start={conversationStart}
                        roomName={docRoomLabel}
                        homeRoomNotice={docRoomHomeNotice}
                        sendMessage={ws.sendMessage}
                        onMessage={onMessage}
                        connectionState={ws.connectionState}
                        displayName={displayName}
                        userId={userId}
                        avatarUrl={viewerAvatarUrl}
                        onClose={closePanel}
                        documentId={documentId}
                        idToken={idToken}
                        participants={participants}
                      />
                    )}
                    {showWorkItems && (
                      <div className="w-full overflow-y-auto rounded-lg border border-border bg-surface-panel">
                        <WorkItemsPanel
                          documentId={documentId}
                          idToken={idToken}
                          ydoc={ydoc}
                          // EMPTY on purpose, even though `sections` may be full.
                          // A converted document keeps its pre-conversion section
                          // array frozen in the CRDT; offering those as places to
                          // attach a remark would let someone file a change
                          // against a section that is not on the page and cannot
                          // be seen again. On a page everything is document-level,
                          // which is what the shape actually says.
                          sections={[]}
                          enabled={!isFinalized}
                          documentTitle={meta?.title}
                          onClose={() => setShowWorkItems(false)}
                        />
                      </div>
                    )}
                  </>
                ) : undefined
              )}
              showOutline={showOutline}
              // Wrapped, NOT passed as the setter itself.
              //
              // `setInsertDiagram(fn)` does not store `fn` — React reads a
              // function argument as an updater and CALLS it. So handing the
              // setter to `registerInsertDiagram` meant that registering the
              // insert-diagram callback INSERTED A DIAGRAM, every time the canvas
              // editor mounted. Every new page was born with a drawing canvas in
              // it, and a document reopened often enough collected one per mount
              // (measured: 14 in one real document). The extra arrow makes the
              // function the value instead of the instruction.
              registerInsertDiagram={(fn) => setInsertDiagram(() => fn)}
              // Same wrapping, same reason as the line above — see the comment
              // there. A bare `setInsertActionItems` would insert a checklist on
              // every canvas mount instead of registering the callback.
              registerInsertActionItems={(fn) => setInsertActionItems(() => fn)}
              // Wrapped for the third time, for the third time for the same
              // reason — see the diagram comment above.
              registerInsertHitl={(fn) => setInsertHitl(() => fn)}
              hitlMirror={hitlMirror}
              actionItemMirror={actionItemMirror}
              registerInsertDecision={(fn) => setInsertDecision(() => fn)}
              registerInsertField={(fn) => setInsertField(() => fn)}
              registerInsertLinks={(fn) => setInsertLinks(() => fn)}
            />
            </div>
          )}

          {/* Sectioned format is deprecated: every legacy document with sections
              opens under this notice. It hosts the Convert to page button when the
              viewer can convert. */}
          {!isCanvas && !isEmpty && ydoc && (
            <SectionedDocumentNotice onSlot={bodyOffer === 'convert' ? setDeprecationSlotEl : undefined} />
          )}

          {/* The conversion offer for a document still on sections. The same
              component, in its other state: it renders the prompt and nothing
              else, and pressing it runs `migrateLegacyDocument` over this
              document's real sections. Hidden when the page is read-only,
              because converting IS an edit. */}
          {bodyOffer === 'convert' && ydoc && (
            <div className="mb-3">
              <CanvasDocumentPane
                compact={embedded}
                ydoc={ydoc}
                provider={provider}
                user={{ name: displayName, color }}
                editable={canvasEditable}
                meta={meta}
                sections={sections}
                getSectionFragment={getSectionFragment}
                comments={comments}
                participants={participants}
                onAddComment={handleAddComment}
                onResolveThread={handleResolveThread}
                onUnresolveThread={handleUnresolveThread}
                onFollowUser={handleCanvasFollowUser}
                followingUserId={followingUserId}
                onConverted={handleCanvasConverted}
                convertSlot={deprecationSlotEl ?? formatActionsEl}
                armed={canvasArmed}
                onArm={setCanvasArmed}
              />
            </div>
          )}

          {/* Editor mode — centered content with inline comment sidebar */}
          {!isCanvas && !canvasArmed && !isEmpty && mode === 'editor' && ydoc && (
            <div ref={sectionListRef} className="relative flex min-w-0 gap-4">

              {/* Left: video sidebar — spacer reserves layout width; the actual
                  VideoCallPanel is portaled into #inline-video-slot. Single mount
                  means IVS stays connected when user docks to global sidebar. */}
              {showVideoCall && !isVideoDocked && showInlineVideo && (
                <PinnedSlot spacerRef={videoSpacerRef} width={240} pinned={sidebarFixed} top={FIXED_TOP} left={videoLeft} slotId="inline-video-slot" />
              )}
              {/* (docked video portal is rendered outside this conditional — see below) */}

              {/* Center: section content */}
              {/* Room on the right for the floating table of contents (192px) or
                  just a margin (48px); none beside a docked comment column. */}
              <div className={`min-w-0 flex-1 ${commentSidebarOpen ? 'pr-0' : (showTOC && sections.length > 1 && mode === 'editor' ? 'pr-48' : 'pr-12')}`}>
                <div className="mb-2 flex justify-end">
                  <UIButton
                    size="sm"
                    variant={showWorkItems ? 'secondary' : 'ghost'}
                    onClick={() => setShowWorkItems(v => !v)}
                    data-testid="toggle-work-items"
                  >
                    {showWorkItems ? 'Hide spoken items' : 'From what you said'}
                  </UIButton>
                </div>
                <SectionList
                  sections={sections.map(s => {
                    // Y.Doc is the primary live state. Merge in REST items that
                    // aren't already in Y.Doc (for docs that predate Y.js item storage).
                    const yItems = s.items ?? [];
                    const rItems = restItems[s.id] ?? [];
                    const merged = [
                      ...yItems,
                      ...rItems.filter(r => !yItems.some(y => y.id === r.id)),
                    ];
                    return { ...s, items: merged };
                  })}
                  getSectionFragment={getSectionFragment}
                  ydoc={ydoc}
                  provider={editorProvider}
                  user={{ name: displayName, color }}
                  editable={!isFinalized}
                  onUpdateSection={updateSection}
                  onAddItem={handleAddItem}
                  onUpdateItem={handleUpdateItem}
                  onRemoveItem={handleRemoveItem}
                  participants={participants}
                  onSectionFocus={handleSectionFocus}
                  focusedSectionId={focusedSectionId}
                  comments={comments}
                  onAddComment={handleAddComment}
                  onResolveThread={handleResolveThread}
                  onUnresolveThread={handleUnresolveThread}
                  onUpdateCursorInfo={awareness.updateCursorInfo}
                  onOpenComments={handleOpenComments}
                />

                <AttachmentsPanel documentId={documentId} editable={!isFinalized} />
              </div>

              {/* TOC rendered as fixed bottom-right overlay — see below */}

              {/* Right: work items raised from speech. Its own rail rather than a
                  tab inside comments, because a proposal is a pending CHANGE to
                  the document and a comment is not — filing them together would
                  make an unreviewed edit look like a remark. */}
              {showWorkItems && (
                <DockedAside offsetTop={commentSidebarTop} bodyPadding="none" data-testid="work-items-aside">
                  <WorkItemsPanel
                    documentId={documentId}
                    idToken={idToken}
                    ydoc={ydoc}
                    sections={sections.map(s => ({ id: s.id, title: s.title }))}
                    enabled={!isFinalized}
                    // The review list leads with the DOCUMENT, not the feature —
                    // without this it falls back to "This document", which is the
                    // same system-first framing the redesign existed to remove.
                    documentTitle={meta?.title}
                    onClose={() => setShowWorkItems(false)}
                  />
                </DockedAside>
              )}

              {/* Right: inline comment sidebar */}
              {commentSidebarOpen && commentSectionId && (
                <DockedAside
                  title={sections.find(s => s.id === commentSectionId)?.title ?? 'Comments'}
                  onClose={handleCloseComments}
                  closeLabel="Close comments"
                  offsetTop={commentSidebarTop}
                  data-testid="comment-aside"
                >
                    <SectionComments
                      comments={comments[commentSectionId] ?? []}
                      onAddComment={(text, parentCommentId) => handleAddComment(commentSectionId, text, parentCommentId)}
                      participants={participants}
                      onResolveThread={(commentId) => handleResolveThread(commentSectionId, commentId)}
                      onUnresolveThread={(commentId) => handleUnresolveThread(commentSectionId, commentId)}
                    />
                </DockedAside>
              )}
            </div>
          )}

          {/* Review (ack) mode */}
          {!isCanvas && !isEmpty && mode === 'ack' && ydoc && (
            <ReviewMode
              sections={sections}
              participants={participants}
              // Reviews are keyed server-side by the JWT `sub` (see
              // `platform-api/src/routes/sectionReviews.ts`) — the stable
              // identity, same value `IdentityProvider` seeds as
              // `identityUserId`. `userId` here is the per-connection CRDT
              // awareness id (`clientId` from `DocumentEditorRoute`), which
              // never matches a review's `userId`. Using it made `myReview`
              // lookups fail silently: the POST landed (201) and
              // `sectionReviews` updated, but the action bar never flipped to
              // the approved/status view because `reviews.find(r => r.userId
              // === userId)` always missed.
              userId={identityUserId}
              getSectionFragment={getSectionFragment}
              ydoc={ydoc}
              provider={editorProvider}
              sectionReviews={sectionReviews}
              reviewSection={(sectionId, status, comment) => {
                restReviewSection(sectionId, status, comment);
                const section = sections.find(s => s.id === sectionId);
                activityPublish(`doc.review_${status}`, {
                  sectionTitle: section?.title,
                  status,
                  documentId,
                  documentTitle: meta?.title,
                });
              }}
              comments={comments}
              onAddComment={handleAddComment}
              onResolveThread={handleResolveThread}
              onUnresolveThread={handleUnresolveThread}
              onSectionFocus={handleSectionFocus}
            />
          )}

          {/* Reader mode */}
          {!isCanvas && !isEmpty && mode === 'reader' && ydoc && (
            <ReaderMode
              sections={sections}
              participants={participants}
              meta={headerMeta}
              commentCounts={Object.fromEntries(
                Object.entries(comments).map(([id, arr]) => [id, arr.length]),
              )}
              sectionContentTexts={Object.fromEntries(
                sections.map(s => {
                  const frag = getSectionFragment(s.id);
                  return [s.id, frag ? xmlFragmentToText(frag) : ''];
                }),
              )}
              comments={comments}
              getSectionFragment={getSectionFragment}
              ydoc={ydoc}
              provider={editorProvider}
            />
          )}

          {/* Activity feed removed — shown in the global left sidebar instead */}
        </div>
  );

  const videoPortal = showVideoCall && videoHost ? createPortal(
    <VideoCallPanel
      documentId={documentId}
      userId={userId}
      idToken={idToken}
      meta={meta}
      updateMeta={updateMeta}
      sendMessage={ws.sendMessage}
      isDocked={isVideoDocked}
      onClose={() => { setShowVideoCall(false); if (isVideoDocked) onUndockVideo?.(); }}
      onDockToSidebar={!isVideoDocked ? (() => { onDockVideo?.(); }) : undefined}
      onUndock={isVideoDocked ? (() => { onUndockVideo?.(); }) : undefined}
      onCallEnd={() => { setShowVideoCall(false); onUndockVideo?.(); }}
    />,
    videoHost,
  ) : null;

  return (
    // Suggestion mode was built and never mounted — RichTextEditorRenderer is
    // its only consumer and nothing rendered the provider, so every section
    // editor came up with the extension absent. Mounting it here is what makes
    // an AI prose proposal expressible at all: the marks it stages are the
    // proposal, and without the extension there is nowhere to stage them.
    <div data-testid="document-editor-page" className="flex flex-col h-full">
      {videoPortal}
      {/* Embedded beside a chat the host frames the document (title, open full
          page, close); the page header's modes, owner, share and tools are the
          full page's business. */}
      {!embedded && !shell && renderHeader('bar')}
      {/* The call control lives here rather than in DocumentHeader because the
          header can only render two states off an `isCallActive` boolean —
          exactly the shortfall this change exists to fix. `onToggleVideoCall`
          is deliberately not passed above, so this is the page's only call
          button. */}
      {/* A canvas document puts the dock in its GUTTER, beside the sheet —
          see the `gutterLead` prop below. Rendering it here as well would
          register the same dock target twice and leave the old band of empty
          page above the toolbar. Sectioned documents have no gutter, so they
          keep it here. */}
      {!isCanvas && !embedded && <DocumentCallAffordance />}
      {/* The bottom row is offered by every document — page, canvas, diagram.
          A diagram has no gutter, so this is the only dock it has. */}
      {callDockHere && <DocumentBottomRowDock />}
      {shell ? renderShell() : (
        <>
          {followBar}
          {editorSurface}
        </>
      )}

      {/* Version history sidebar */}
      {showHistory && !shell && (
        <VersionHistoryPanel
          versions={versionHistory.versions}
          loading={versionHistory.loading}
          previewTimestamp={versionHistory.previewTimestamp}
          onFetch={versionHistory.fetchVersions}
          onPreview={versionHistory.previewVersion}
          onClearPreview={versionHistory.clearPreview}
          onClose={closePanel}
          onSaveVersion={versionHistory.saveVersion}
          onCompare={versionHistory.compareVersion}
          onClearCompare={versionHistory.clearCompare}
          compareSections={versionHistory.compareSections}
          compareTimestamp={versionHistory.compareTimestamp}
          currentSections={ydoc ? versionHistory.extractSections(ydoc) : []}
          onRestore={versionHistory.restoreVersion}
        />
      )}

      {/* Sharing. The people are real — the owner is whoever created the
          document, the rest are who is in it. Access is READ-ONLY: there are
          no ACL endpoints in platform-api, so the role controls that used to
          be here wrote to local state and were silently lost on reload. The
          dialog's own read-only mode plus a `notice` saying why is the honest
          version of that. */}
      <DocumentShareDialog
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        documentTitle={meta?.title}
        people={sharePeople}
        generalAccess={generalAccess}
        orgName="your organisation"
        notice="Access is shown, not set: this build has no permissions store yet, so roles here cannot be changed. Anyone who can reach the link can open the document."
        onCopyLink={() => {
          if (typeof navigator !== 'undefined' && navigator.clipboard) {
            void navigator.clipboard.writeText(window.location.href);
          }
        }}
      />

      {/* My mentions & tasks. On a CANVAS this is docked into the margin
          column beside the page (see `gutterLead` above); the floating form
          is for a surface with no margin to dock into — a legacy section
          document, or a diagram (see `hasMarginColumn`). */}
      {showMyItems && !isDiagramDoc && !hasMarginColumn && (
        <MyMentionsPanel
          items={myItems}
          onNavigateToSection={handleNavigateToSection}
          onClose={closePanel}
        />
      )}

      {/* The room's conversation. On a CANVAS this is docked into the margin
          column beside the page (see `gutterLead` above); the floating form
          is for a surface with no margin to dock into — a legacy section
          document, or a diagram (see `hasMarginColumn`). Floating, it is `position: fixed` at z-60 down the right
          edge and covers the document header's own buttons — including the
          one that opened it. */}
      {/* While the conversation is off screen, what the room says still
          reaches the reader — as bubbles in the corner, each a way back into
          the panel. Mounted for exactly that window; see the component. */}
      {!embedded && !chatOnScreen && docRoomChannel && (
        <DocumentRoomBubbles
          channel={docRoomChannel}
          ws={ws}
          onMessage={onMessage}
          userId={userId}
          displayName={displayName}
          roomLabel={docRoomLabel}
          hideCallNotices={documentCallForBubbles?.inDocumentCall ?? false}
          onOpen={() => { documentAside?.open('conversation'); openPanel('chat'); }}
        />
      )}
      {!embedded && documentAside && (
        <DocumentCallAsideHost
          documentId={documentId}
          documentTitle={pageTitle}
          participants={participants}
          documents={callReviewCandidates}
          collaboratorIds={callCollaboratorIds}
          onManageAccess={() => setShareOpen(true)}
        />
      )}
      {documentAside?.hosts.suggestions && createPortal(
        <DocumentSuggestionsPane canResolve={!isFinalized} variant="pane" />,
        documentAside.hosts.suggestions,
      )}
      {chatInAside && documentAside?.host && createPortal(
        <DocumentChatPanel
          docked
          fill
          channel={docRoomChannel}
          start={conversationStart}
          roomName={docRoomLabel}
          homeRoomNotice={docRoomHomeNotice}
          sendMessage={ws.sendMessage}
          onMessage={onMessage}
          connectionState={ws.connectionState}
          displayName={displayName}
          userId={userId}
          avatarUrl={viewerAvatarUrl}
          onClose={closePanel}
          documentId={documentId}
          idToken={idToken}
          participants={participants}
          registerSend={registerConversationSend}
        />,
        documentAside.host,
      )}
      {showChat && !hasMarginColumn && !chatInAside && (
        <DocumentChatPanel
          channel={docRoomChannel}
          start={conversationStart}
          roomName={docRoomLabel}
          homeRoomNotice={docRoomHomeNotice}
          sendMessage={ws.sendMessage}
          onMessage={onMessage}
          connectionState={ws.connectionState}
          displayName={displayName}
          userId={userId}
          avatarUrl={viewerAvatarUrl}
          onClose={closePanel}
          documentId={documentId}
          idToken={idToken}
          participants={participants}
        />
      )}

      {automationsOpen && (
        <DocumentAutomationsModal
          open
          onClose={() => setAutomationsOpen(false)}
          documentId={documentId}
          documentTitle={meta?.title}
          idToken={idToken}
          requestedByName={displayName}
        />
      )}

      {/* Past video conversations panel */}
      {showVideoHistory && (
        <VideoHistoryPanel
          sessions={videoSessions.sessions}
          loading={videoSessions.loading}
          onFetch={videoSessions.fetchSessions}
          onClose={closePanel}
        />
      )}

      {/* Table of contents — fixed bottom-right */}
      {/* Legacy only: the TOC links to `#section-<id>` anchors that the
          section renderers emit. On a canvas those elements do not exist —
          the headings carry the ids instead — so the panel would be a list of
          dead links. */}
      {/* Not in the Documents route: there the composer is the column's last
          row and nothing may float over it, and the sectioned format is
          deprecated (Convert to page is the way forward), so the outline is
          not carried into the workbench either. */}
      {!shell && !isCanvas && showTOC && !commentSidebarOpen && sections.length > 1 && mode === 'editor' && (
        <FloatingCard corner="bottom-right" width={160} maxHeight={280} data-testid="toc-card">
          <TableOfContents sections={sections.map(s => ({ id: s.id, title: s.title }))} focusedSectionId={focusedSectionId} />
        </FloatingCard>
      )}

    </div>
  );
}

export default function DocumentEditorPage(props: DocumentEditorPageProps) {
  return (
    <SuggestionModeProvider user={{ id: props.userId, name: props.displayName }}>
      <DocumentEditorPageBody {...props} />
    </SuggestionModeProvider>
  );
}
