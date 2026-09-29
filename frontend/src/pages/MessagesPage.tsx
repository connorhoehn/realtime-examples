// MessagesPage — person-to-person DM chat (2026-08-25 wave).
//
// Left: the user's conversation threads (gateway chat-conversations
// index) with unread badges driven by the DM chat notifications the
// gateway now emits. Right: the selected thread on a live gateway chat
// channel (`chat:dm:<sorted userIds>`, membership-enforced server-side).
// "+ New chat" opens the presence-aware people picker; picking someone
// derives the deterministic channel and opens it immediately — the
// thread materializes in the index on the first message.
//
// The thread's own header carries the channel's OTHER views — the files
// shared in it, the messages pinned to it, the times you were named in it.
// Those are the same conversation seen from a different angle and they belong
// to the channel, not to some separate corner of the app; putting them on the
// channel's own bar is what keeps them one place rather than a navigation
// errand. They sit INLINE on that bar: a row of tabs under a row of identity
// under the app nav is three horizontal bars before any content.
//
// All chrome is ui-components composites (ChannelHeader, Tabs,
// ConversationList, ChannelFilesPanel, PinnedMessagesPanel, MentionsPanel,
// InviteCandidateList, ChatPanel, Modal-hosted picker); this page only
// joins data sources.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useOutletContext, useParams, useSearchParams } from 'react-router';
import { useNavigateWithIdentity, devIdentityParam } from '../utils/devIdentityLink';
import type { DragEvent } from 'react';
import { VideoDockSlot } from '@connorhoehn/ui-components/doc-editor';
import { CALL_DOCK_DRAG_TYPE, DeviceSettingsPanel } from '@connorhoehn/ui-components/video';
import { approveRun, useAgentRunRetry, useAgentRunStatus, type AgentRunDecision } from '../hooks/useAgentRunStatus';
import { useRunSuggestionReview } from '../hooks/useRunSuggestionReview';
import { SuggestionModeProvider } from '../editor/suggestions/SuggestionModeContext';
import { mintRecordingShareLink, recordingIdsFromMessages, recordingPagePath, setRecordingExpiry, stampedRecordingExpiry, useRecordingCards, type RecordingPerson } from '../hooks/useRecordingCards';
import { RecordingExpiryDialog } from '@connorhoehn/ui-components/video';
import { ActivePeopleGrid, AddToChatDialog, CreateChannelDialog, CreateTeamDialog, MembersPanel, NewChatDialog, RailSectionHeader, TeamChannelTree } from '@connorhoehn/ui-components/social';
import { useChatMembers } from '../hooks/useChatMembers';
import { useToastOptional } from '@connorhoehn/ui-components';
import {
  ChatCommandProvider,
  ChatSidePanel,
  ChatSidePanelProvider,
  chatCommandsToComposer,
  parseChatCommand,
  parseRunPanelId,
  sidePanelFromSearch,
  sidePanelToSearch,
  useChatCommands,
  useRegisterChatCommands,
  useRunChatCommand,
  type AgentRunResult,
  type ChatCommandOutcome,
  type ChatCommandScopeContext,
  type ChatSidePanelRef,
  type ComposerArgumentItem,
  type ComposerCommand,
} from '@connorhoehn/ui-components/social';
import type { ComposerMode, ComposerProcess } from '@connorhoehn/ui-components/social/rich-composer';
import { buildAppChatCommands } from '../chat/commands';
import { deckPreviewFromMetadata, deckPreviewNote, svgDataUri, type DeckPreviewCard } from '../chat/deckPreviewCard';
import { saveDeckRevision } from '../components/doc-editor/deckApi';
import { createPresentationRow, presentationOpenPath } from '../components/doc-editor/useCreatePresentation';
import { commandArgumentFromMessageDocuments } from '../chat/commands/deps';
import { useServerChatCommands, useServerCommandTriggers } from '../chat/commands/serverCommands';
import {
  buildAppSidePanelRenderers,
  pipelinePanelFullPagePath,
  runPanelFullPagePath,
} from '../chat/sidePanels';
import { isWhiteboardDocument } from '../chat/whiteboard';
import { channelDisplayName, roomNameIndex, roomSlugOf } from '../chat/roomNames';
import { conversationPath } from '../chat/conversationPath';
import { runPanelRef } from '../chat/runPanel';
import { loadTypes } from '../hooks/useDocumentTypes';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { useAgentLoop } from '../hooks/useAgentLoop';
import { agentRunLoopOf, useAgentLoopCards } from '../hooks/useAgentLoopCards';
import { LEGACY_LAB_PARAM, labPanelRef, labRunIdOf, migrateLabSearch } from '../chat/labPanel';
import { refreshAgentLoopFleets, useAgentLoopFleet } from '../work-graph/agentLoopFleet';
import { CHAT_COMPOSER_MODES, chatComposerMode, composerProcessesOf, composerSendOptionsFor, conversationIsWorking } from '../chat/composerModes';
import { QuickOpenPalette, type QuickOpenCommand } from '../components/social/QuickOpenPalette';
import { ChatColumnSurface } from '../components/social/ChatColumnSurface';
import { copyText, COPY_FAILED_MESSAGE } from '../utils/clipboard';
import {
  ActivityIcon, AtIcon, Avatar, ChatLabPill, ChatLabShell, ChatPanel, ConversationRail, DocumentIcon, EmptyState, IconButton, PlusIcon, QuoteBlock, SearchInput, type ConversationItem,
} from '@connorhoehn/ui-components';
import {
  Banner, Button, ConfirmDialog, HangoutPreJoinShell, ImageLightbox, Input, Modal,
  ViewportFillRegion,
} from '@connorhoehn/ui-components';
import {
  ALL_CONVERSATION_FEATURES as CONVERSATION_FEATURES,
  callRefFromMetadata,
  documentRefFromMetadata,
  documentRefsFromMetadata,
  ChannelMentionsPanel,
  type ChannelFileItem,
  type ChannelMentionItem,
  type ConversationFeature,
} from '@connorhoehn/ui-components';
import {
  WrappedConversationSurface,
  WrappedStreamStage,
  capabilityNamesFor,
  conversationFeaturesFor,
} from '@connorhoehn/ui-components/integrations/realtime-modules';
import { useChannelRecordings } from '../hooks/useChannelRecordings';
import { useAuthedAttachmentSrc } from '../hooks/useAuthedAttachmentSrc';
import { useWatchableStream } from '../hooks/useWatchableStream';
import { usePreJoinCamera } from '../hooks/usePreJoinCamera';
import { useDevicePreferences } from '../hooks/useDevicePreferences';
import { useCollapsedSections } from '../hooks/useCollapsedSections';
import { useLiveLobbies } from '../hooks/useLiveLobbies';
import { channelForLobby } from '@connorhoehn/realtime-modules/call';
import { useLVSViewerCount } from '@connorhoehn/realtime-modules/client/video';
import { useActiveSession } from '../providers/HangoutDomainProvider';
import { useHangoutDomainOptional } from '../providers/HangoutDomainProvider';
import { updateRoom } from '@connorhoehn/realtime-modules/client/hangout-rooms';
import { useDocumentsUnavailable } from '../hooks/useDocumentAvailability';
import { useDocumentsDomainOptional } from '../providers/DocumentsDomainProvider';
import { SplitPane } from '@connorhoehn/ui-components';
import { useGateway } from '@connorhoehn/realtime-modules/client';
import { useSharedNotifications } from '../contexts/NotificationsContext';
import type { GatewayMessage } from '../types/gateway';
import { useIdentityContext } from '../contexts/IdentityContext';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import { isMuted, useConversations } from '../hooks/useConversations';
import { channelOf, findTeamChannel, useTeams } from '../hooks/useTeams';
import { useChannelPreviews } from '../hooks/useChannelPreviews';
import { useNarrowViewport } from '../hooks/useNarrowViewport';
import { useJumpToMessage } from '../hooks/useJumpToMessage';
import { useChat } from '../hooks/useChat';
import { useForwardMessage, type ForwardableMessage } from '../hooks/useForwardMessage';
import { ForwardMessageDialog } from '../components/social/ForwardMessageDialog';
import { useCapabilities, useChatReadReceipts, usePins, useReactions } from '@connorhoehn/realtime-modules/client';
import { RichChatSurface } from '../components/social/RichChatSurface';
import { GoLiveHeaderControl } from '../components/social/GoLiveHeaderControl';
import { ActivityView } from '../components/social/ActivityView';
import { useActivityInbox } from '../hooks/useActivityInbox';
import { usePipelinesDomainOptional } from '../providers/PipelinesDomainProvider';
import type { AppChromeContext } from '../components/AppLayout';
import type { ActivityEvent } from '../hooks/useActivityBus';
import { ShareDocumentPicker } from '../components/conversation-docs/ShareDocumentPicker';
import {
  composeDocumentShare,
  documentUrl,
  mergeChannelDocuments,
} from '../components/conversation-docs/channelDocuments';
import {
  dmChatChannelFor, dmChannelMembers, isDmChatChannel, isHashedDmGroupChannel,
} from '../lib/dmChannel';
import type { ConnectionState } from '../types/gateway';
import { ActiveWorkGraphPanel } from '../work-graph/WorkGraphPanel';
import { WorkNodeViewers } from '../work-graph/WorkNodeViewers';
import { WorkGraphWorkspaceProvider, useWorkGraphWorkspace } from '../work-graph/workspace';
import { workGraphCacheIdentity } from '../work-graph/cacheIdentity';
import { createWorkGraphApiClient, type WorkGraphPeopleSummary } from '../work-graph/api';
import { parseWorkGraphPanel, workGraphFullPagePath, workGraphPanelRef } from '../chat/workGraphPanel';
import { MessageWorkReferences } from '../work-graph/MessageWorkReferences';
import {
  authorizedOpenCapability,
  requireDocumentRoute,
  workGraphDrilldownDestination,
  workGraphDrilldownPath,
} from '../work-graph/drilldowns';
import { formatWorkReferenceLabel, workReferenceChipId } from '../work-graph/references';
import type { WorkReference, WorkReferenceResolution } from '../work-graph/contracts';

/**
 * A card only this viewer sees — a `visibility: 'private'` command outcome
 * waiting for its owner to post or dismiss it (ChatPanel's `localMessages`).
 */
type LocalChatMessage = import('@connorhoehn/ui-components/social').LocalChatMessage;

/**
 * How a named channel calls itself.
 *
 * A room's chat channel is `room:<slug>` — one name for one place, so the
 * conversation and the call are the same room. But the prefix is plumbing:
 * rendering `#room:asdf` leaks the key the same way "pinned by dev-bob" leaks
 * a userId. The room is called asdf.
 */
/**
 * What one of the rail's rows is CALLED — "#design", "Carol Nguyen".
 *
 * `conversationName` above answers the same question for the open thread and
 * cannot answer it for any other one: it reads `activePeers`, which only ever
 * describes the channel currently joined. A forward names a destination the
 * page is not looking at, so it needs the row's own identity — the same two
 * rules `ConversationList` renders by: a channel is its name behind a #, a DM
 * is whoever is in it.
 */
export function conversationTitle(item: ConversationItem): string {
  if (item.kind === 'channel') return `#${item.name ?? channelLabel(item.channel)}`;
  const names = item.peers.map((p) => p.displayName).filter(Boolean);
  return names.length > 0 ? names.join(', ') : 'Conversation';
}

export function channelLabel(channel: string): string {
  return channel.startsWith('room:') ? channel.slice('room:'.length) : channel;
}

/** The chat channel a notification belongs to, top-level or nested. */
function notificationChannel(n: { channel?: unknown; payload?: unknown }): string | undefined {
  const top = n.channel;
  if (typeof top === 'string') return top;
  const nested = (n.payload as { channel?: unknown } | undefined)?.channel;
  return typeof nested === 'string' ? nested : undefined;
}

/**
 * Which unread chat notifications are made read by having `activeChannel`
 * open and on screen? Pure so the rule is testable without a DOM: a
 * markup-only assertion here would pass with the whole effect deleted.
 *
 * Nothing is read while the tab is hidden — the thread being mounted behind
 * a backgrounded tab is not the same as someone reading it.
 */
export function notificationsClearedByViewing(
  notifications: Array<{ id: string; read?: boolean; type?: unknown; channel?: unknown; payload?: unknown }>,
  activeChannel: string | null,
  visible: boolean,
): string[] {
  if (!activeChannel || !visible) return [];
  return notifications
    .filter((n) => !n.read && (n.type as string) === 'chat' && notificationChannel(n) === activeChannel)
    .map((n) => n.id);
}

/**
 * Where the "New" line goes when nobody pressed "Mark as unread".
 *
 * Arriving at a channel that has unread messages is the case the line exists
 * for — it is how Teams tells you where to pick up — and it was the one case
 * that never drew one, because the only boundary this page supplied was the
 * one the mark-unread gesture writes.
 *
 * The count is the route. N unread means the first of them is N from the end,
 * so its timestamp is the boundary. The read-receipt store cannot answer this:
 * `useChatReadReceipts` drops the viewer's OWN cursor on purpose, since its
 * job is telling you who else has read your message.
 *
 * Clamped to what is loaded. The join push carries twenty and the count can
 * exceed it; an index off the front would put the line above the entire
 * transcript, which the panel reads as "no line" anyway — but silently, and
 * for the wrong reason.
 */
export function unreadBoundaryFromCount(
  messages: readonly { timestamp?: string }[],
  unreadCount: number,
): string | undefined {
  if (unreadCount <= 0) return undefined;
  const from = messages.length - unreadCount;
  // `from === 0` means every loaded message is unread, and a line above all of
  // them marks nothing — there is no "where you got to" to point at.
  if (from <= 0) return undefined;
  return messages[from]?.timestamp;
}

/** A stable "no events" so the inbox memo does not re-run on every render. */
const NO_ACTIVITY: readonly ActivityEvent[] = [];

/** Gateway push on join carries this many messages (CHAT_JOIN_HISTORY_LIMIT). */
const JOIN_HISTORY_LIMIT = 20;

/** Where the rail remembers whether it was collapsed. */
const RAIL_COLLAPSED_KEY = 'social.rail.collapsed';

/**
 * The team a channel is being created in, when it is being created in none.
 * A channel outside every team is a plain hangout room, so the same form
 * serves both and only the create call differs.
 */
const STANDALONE_CHANNEL = '\u0000standalone';
/** How many more to ask for on each "Load earlier messages". */
const HISTORY_PAGE = 50;

/**
 * "Go live" is ON for rooms; `VITE_GO_LIVE=0` turns it off.
 *
 * It shipped OFF, behind an undocumented `VITE_GO_LIVE=1`, because the product
 * question was open: is a broadcast a distinct thing you announce, or is every
 * room call implicitly watchable? That was the right default while the answer
 * was a component nobody could reach.
 *
 * It is the wrong default now. Everything the audience needs was built and
 * verified against a broadcast that could only ever be started BY ACCIDENT —
 * the live-now banner, the labelled Watch control, the viewer count that keeps
 * a measured zero apart from an unmeasured one, Leave, playback failures in
 * words. All of it hangs off a call somebody started for other reasons and LVS
 * happened to publish. A default-off entry point does not keep the question
 * open, it keeps the answer untestable: nobody can deliberately broadcast, so
 * nobody finds out whether deliberate broadcasting is any good.
 *
 * Rooms only, and the press starts a room call the header already offers — so
 * the only NEW consequence is a message in the channel, which the control now
 * states in words before the click and only posts once the stream is actually
 * up. That is a small enough bet to make by default and an easy one to take
 * back.
 */
const GO_LIVE_ENABLED = import.meta.env.VITE_GO_LIVE !== '0';

/**
 * Where LVS answers.
 *
 * Passed explicitly to everything that talks to it — the stage and the viewer
 * counter both — because this app mounts @connorhoehn/lvs-react's provider,
 * not realtime-modules' LVSProvider, so the hooks' context fallback resolves
 * to an empty base URL and they quietly do nothing.
 */
const LVS_BASE_URL = import.meta.env.VITE_VIDEO_ENDPOINT || 'http://localhost:3901';

/**
 * How long a "Going live…" is allowed to mean nothing.
 *
 * `joinRoomBySlug` can be refused outright (no such room, no access, a
 * platform-api that is down): it toasts and returns, and NO session ever
 * opens — so nothing the page watches ever changes, and the button sat on
 * "Going live…" until you navigated away. A spinner with no terminating
 * condition is a worse lie than an error.
 */
const GO_LIVE_TIMEOUT_MS = 20_000;

/** How often the broadcaster re-asks whether their stream has come up yet. */
const STREAM_POLL_MS = 5_000;

// Where a conversation lives in the address bar — lifted to src/chat so the
// Activity feed and the document's chat panel spell it the same way.
export { conversationPath };

/** The chat's dock target id — where the call lands when it is this conversation's call. */
const CHAT_DOCK_ID = 'chat-canvas';

/**
 * The keys that MEAN "go to this conversation". They are requests, and the
 * path is the answer, so they never travel on to the destination — carrying
 * them would make the page re-resolve a conversation it has already opened.
 */
function stripConversationParams(search: string): URLSearchParams {
  const params = new URLSearchParams(search);
  for (const key of ['dm', 'channel', 'jump', 'workGraphFull']) params.delete(key);
  return params;
}

function localCalendarDay(timezone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}


/**
 * The conversation page, under the two registries its body reads: the slash
 * commands (`useChatCommands` / `useRunChatCommand`) and the side-panel
 * renderers. The body registers the app's own commands into this layer; a
 * host mounting the page under providers of its own adds to both.
 *
 * What can open BESIDE the conversation, by kind, is `buildAppSidePanelRenderers`
 * (src/chat/sidePanels.tsx): the app's document, and the library's graph fed
 * by platform-api — so a run whose result is `{ kind: 'panel', panel: { kind:
 * 'graph', id } }` opens as a picture through `?panel=graph:<id>`. An
 * embedding project nests its own `ChatSidePanelProvider` to add kinds.
 */
/** "21 Sept, 08:42" — enough to tell two of a conversation's calls apart. */
function recordingWhen(startedAt?: string): string {
  if (!startedAt) return 'recording';
  const at = Date.parse(startedAt);
  if (!Number.isFinite(at)) return 'recording';
  return new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function MessagesPage() {
  const identity = useIdentityContext();
  const navigate = useNavigateWithIdentity();
  const [, setSearchParams] = useSearchParams();
  // The command a run was asked with ("/doc"), from the server's own list —
  // the run panel's instruction line reads back what the person typed.
  const commandFor = useServerCommandTriggers();
  // Functional updates, not a captured `searchParams`: the run panel opens a
  // document or a result AFTER a fetch.
  const openSidePanel = useCallback((panel: ChatSidePanelRef) => {
    setSearchParams((prev) => sidePanelToSearch(panel, prev));
  }, [setSearchParams]);
  const renderers = useMemo(
    () => buildAppSidePanelRenderers({
      apiBaseUrl: PLATFORM_API_URL,
      idToken: identity.idToken,
      navigate: (path) => navigate(path),
      me: identity.userId,
      commandFor,
      onOpenDocument: (documentId) => openSidePanel({ kind: 'document', id: documentId }),
      onOpenResult: (result) => {
        if (result.kind === 'panel') openSidePanel(result.panel);
        else if (result.kind === 'document') openSidePanel({ kind: 'document', id: result.documentId });
        else window.open(result.href, '_blank', 'noopener,noreferrer');
      },
      workGraphRenderer: (panel, api) => <ActiveWorkGraphPanel panel={panel} api={api} />,
    }),
    [identity.idToken, identity.userId, navigate, commandFor, openSidePanel],
  );
  return (
    <ChatCommandProvider>
      {/* Above BOTH columns on purpose. A document opened in the side panel
          mounts `DocumentEditorPage`, which would otherwise start a suggestion
          registry of its own — an island the conversation's run cards could not
          see, so a change accepted in that document's margin would leave its
          card in this thread still offering Accept and Reject. One registry per
          page means the margin and the card share what they know.
          `SuggestionModeProvider` yields to this one when it finds it. */}
      <SuggestionModeProvider user={{ id: identity.userId, name: identity.displayName }}>
        <WorkGraphWorkspaceProvider key={workGraphCacheIdentity(identity.userId, identity.idToken)}>
          <ChatSidePanelProvider renderers={renderers}>
            <MessagesPageBody />
          </ChatSidePanelProvider>
        </WorkGraphWorkspaceProvider>
      </SuggestionModeProvider>
    </ChatCommandProvider>
  );
}

function MessagesPageBody() {
  const identity = useIdentityContext();
  const gateway = useGateway();
  const workGraphWorkspace = useWorkGraphWorkspace();
  const workGraphApi = useMemo(() => createWorkGraphApiClient({
    baseUrl: PLATFORM_API_URL,
    getAccessToken: () => identity.idToken,
  }), [identity.idToken]);
  const [workGraphPeople, setWorkGraphPeople] = useState<WorkGraphPeopleSummary[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void workGraphApi.listPeople(controller.signal)
      .then(setWorkGraphPeople)
      .catch(() => { if (!controller.signal.aborted) setWorkGraphPeople([]); });
    return () => controller.abort();
  }, [workGraphApi]);
  const people = usePeopleDirectory();
  const { conversations, patchConversation, error: conversationsError, refresh } = useConversations(identity.idToken);
  // Teams and their channels. A channel is a room, so it would otherwise
  // appear twice: once under its team and once in the flat channel list.
  const teamsApi = useTeams(identity.idToken);
  const teamChannelSet = useMemo(
    () => new Set(teamsApi.teams.flatMap((t) => t.channels.map((c) => channelOf(c)))),
    [teamsApi.teams],
  );
  const [createTeamOpen, setCreateTeamOpen] = useState(false);
  const [createChannelFor, setCreateChannelFor] = useState<string | null>(null);
  // Each create form opens AT the + that asked for it. The ref is filled in
  // by the click that opens the form, so one ref per form is enough however
  // many + buttons can open it.
  const createTeamAnchor = useRef<HTMLElement | null>(null);
  const createChannelAnchor = useRef<HTMLElement | null>(null);
  const addToChatAnchor = useRef<HTMLElement | null>(null);
  const newChatAnchor = useRef<HTMLElement | null>(null);
  const shareDocAnchor = useRef<HTMLElement | null>(null);
  // The Forward button of whichever message was clicked. One ref for a whole
  // transcript of them, for the same reason as above: only the click that
  // opens the picker can say which one it came from, and only one is ever
  // open.
  const forwardAnchor = useRef<HTMLElement | null>(null);
  // The rail's width survives a reload: collapsing it is a workspace
  // preference, not a per-visit accident.
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(RAIL_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  // Too narrow to spend 300px on navigation. This is a PRESENTATION override,
  // not a preference: it never writes to storage, so widening the window gives
  // back exactly the rail the reader had chosen. Same shape as the team tree's
  // search filter — short-circuit above the stored state rather than into it.
  const narrowViewport = useNarrowViewport();
  const railCollapsedNow = narrowViewport || railCollapsed;
  // Which rail sections are folded away, remembered per browser.
  const sections = useCollapsedSections();
  const toggleRail = useCallback((next: boolean) => {
    setRailCollapsed(next);
    try {
      window.localStorage.setItem(RAIL_COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // A browser that refuses storage still gets the toggle, just not the memory.
    }
  }, []);
  // Pin / mute / unread are per person and per channel, and the gateway keeps
  // a row for every conversation the person has touched — channels included,
  // not only DMs — so the rail reads them from the same index.
  const conversationState = useMemo(
    () => new Map(conversations.map((c) => [c.channel, c])),
    [conversations],
  );
  const { notifications, markAsRead } = useSharedNotifications();
  const navigate = useNavigateWithIdentity();
  // Optional: the page renders in tests and embeds without a ToastProvider.
  const toastApi = useToastOptional();
  const applyConversationPatch = useCallback((channel: string, patch: Parameters<typeof patchConversation>[1]) => {
    void patchConversation(channel, patch).catch((err: unknown) => {
      toastApi?.toast(err instanceof Error ? err.message : 'Could not change that conversation', { type: 'error' });
    });
  }, [patchConversation, toastApi]);
  const toast = useCallback((message: string, opts?: { type?: 'info' | 'error' | 'success' | 'warning'; durationMs?: number }) => { toastApi?.toast(message, opts); }, [toastApi]);
  const [searchParams, setSearchParams] = useSearchParams();

  const [activeChannel, setActiveChannel] = useState<string | null>(null);
  // The open conversation is part of the URL: /social/chat/<channel>. The
  // path is the source on arrival (a link, a reload, back/forward) and the
  // mirror afterwards, so the address bar always names what is on screen.
  const { conversation: conversationParam, peers: peersParam, '*': channelSplat } = useParams();
  const location = useLocation();
  // Channels opened from a URL this session. Merged below with the ones this
  // user is actually in — on its own this would make the list depend on how
  // you arrived, which is exactly the instability being fixed.
  const [visitedChannels, setVisitedChannels] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** Why a `?dm=` link opened nothing. Null is the normal case. */
  const [linkRefusal, setLinkRefusal] = useState<string | null>(null);

  /**
   * Who is in a DM we opened THIS SESSION, keyed by channel.
   *
   * A member-addressed channel carries its own membership — `chat:dm:a:b`
   * parses straight back out — so for those this is redundant. A GROUP that
   * outgrew the 100-character cap does not: it is `chat:dmg:<sha1>`, the hash
   * is one-way, and `dmChannelMembers` correctly returns null. Without this
   * the group you just created is a row with no faces and a header that says
   * "Conversation", because the only other source of membership is the
   * conversations index, which has no row until the first message lands.
   */
  const [openedMembers, setOpenedMembers] = useState<Record<string, string[]>>({});


  const peopleById = useMemo(() => {
    const m = new Map(people.map((p) => [p.userId, p]));
    return m;
  }, [people]);

  // Unread chat notifications, grouped by channel.
  const unreadByChannel = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notifications) {
      if (n.read || (n.type as string) !== 'chat') continue;
      const ch = notificationChannel(n);
      if (!ch) continue;
      counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    return counts;
  }, [notifications]);

  // Mentions, kept SEPARATE from unread. "There is traffic here" and "someone
  // is waiting on you" are different facts, and rolling them into one number
  // is how a mention gets lost inside a busy channel's forty unread.
  const mentionsByChannel = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notifications) {
      if (n.read || (n.type as string) !== 'mention') continue;
      const ch = notificationChannel(n);
      if (!ch) continue;
      counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    return counts;
  }, [notifications]);
  const unreadMentionCount = useMemo(
    () => notifications.filter((n) => !n.read && (n.type as string) === 'mention').length,
    [notifications],
  );

  // ── The channels this user is in ─────────────────────────────────────
  //
  // The rail used to show whoever happened to be ONLINE, so it was a different
  // list on every load and the people you actually talk to came and went with
  // their connection. Membership is not presence: it is the channel this
  // session is connected to, plus the rooms this user belongs to, plus
  // anything opened by URL. All three are durable, so the rail is the same
  // list every time — and presence only decorates it.
  const hangoutForRooms = useHangoutDomainOptional();
  const activeSession = useActiveSession();
  const roomChannels = useMemo(
    () =>
      (hangoutForRooms?.hangoutRooms?.rooms ?? [])
        .map((r: { slug?: string }) => (r.slug ? `room:${r.slug}` : ''))
        .filter(Boolean),
    [hangoutForRooms?.hangoutRooms?.rooms],
  );
  // What each room is CALLED. The rail used to show the slug — the URL-safe
  // derivation of the name at the moment the room was made — so a room named
  // "Embedded chat audit" read as "embedded-chat-audit", and a renamed room
  // kept answering to its old name forever. See `channelDisplayName`.
  const roomNames = useMemo(
    () => roomNameIndex(hangoutForRooms?.hangoutRooms?.rooms as Array<{ slug?: string; name?: string }> | undefined),
    [hangoutForRooms?.hangoutRooms?.rooms],
  );
  /** The name to SHOW for a channel; `channelLabel` remains the key-stripper. */
  const nameOfChannel = useCallback(
    (channel: string) => channelDisplayName(channel, roomNames),
    [roomNames],
  );
  /**
   * Which rows may be renamed, answered per row.
   *
   * Only a ROOM has a name of its own — a DM is named by the people in it and
   * a plain channel has no record behind it to rename — and of those, only
   * the room's owner may, which is what the server enforces (`assertOwner`).
   * Offering the row to anyone else would be a menu item that 403s.
   */
  const roomsBySlug = useMemo(() => {
    const m = new Map<string, { slug: string; name: string; createdBy?: string }>();
    for (const r of (hangoutForRooms?.hangoutRooms?.rooms ?? []) as Array<{ slug?: string; name?: string; createdBy?: string }>) {
      if (r.slug) m.set(r.slug, { slug: r.slug, name: r.name ?? r.slug, createdBy: r.createdBy });
    }
    return m;
  }, [hangoutForRooms?.hangoutRooms?.rooms]);
  const canRenameChannel = useCallback((channel: string) => {
    const slug = roomSlugOf(channel);
    if (!slug) return false;
    const room = roomsBySlug.get(slug);
    return !!room && room.createdBy === identity.userId;
  }, [roomsBySlug, identity.userId]);
  /** The room being renamed, or null. Holds the slug, not the channel. */
  const [renameSlug, setRenameSlug] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const openRename = useCallback((channel: string) => {
    const slug = roomSlugOf(channel);
    if (!slug) return;
    setRenameSlug(slug);
    setRenameDraft(roomsBySlug.get(slug)?.name ?? slug);
  }, [roomsBySlug]);
  /** One rename, wherever it was asked for — the row menu or the title. */
  const renameChannelTo = useCallback(async (channel: string, name: string) => {
    const slug = roomSlugOf(channel);
    // The HEADER renders the name with a '#' in front of it, so editing the
    // title in place hands back "#Design Guild" — and storing that would put
    // the sigil in the room's actual name, where the next render would add a
    // second one. The '#' is decoration the header adds; it is not part of
    // what anything calls this room.
    const cleaned = name.replace(/^#+/, '').trim();
    if (!slug || !cleaned) return;
    try {
      await updateRoom(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => identity.idToken ?? '' },
        slug,
        { name: cleaned },
      );
      await hangoutForRooms?.hangoutRooms?.refetch?.();
    } catch (err) {
      toastApi?.toast(err instanceof Error ? err.message : 'Could not rename the channel', { type: 'error' });
    }
  }, [identity.idToken, toastApi, hangoutForRooms?.hangoutRooms]);
  const submitRename = useCallback(async () => {
    if (!renameSlug) return;
    const name = renameDraft.trim();
    // Same floor the server applies, checked here so an empty box does not
    // cost a round trip to be told what the button could have said.
    if (!name) return;
    setRenameBusy(true);
    try {
      await updateRoom(
        { baseUrl: PLATFORM_API_URL, getAuthToken: () => identity.idToken ?? '' },
        renameSlug,
        { name },
      );
      // Refetch rather than trusting an echo. `useHangoutRooms` CAN patch its
      // list in place from a `room.updated` frame, but only when it was given
      // a `ws` subscriber — and this app does not give it one, so the rename
      // landed on the server and the rail went on showing the old name.
      // Checked in the browser, which is the only place that gap is visible.
      await hangoutForRooms?.hangoutRooms?.refetch?.();
      setRenameSlug(null);
    } catch (err) {
      toastApi?.toast(err instanceof Error ? err.message : 'Could not rename the channel', { type: 'error' });
    } finally {
      setRenameBusy(false);
    }
  }, [renameSlug, renameDraft, identity.idToken, toastApi, hangoutForRooms?.hangoutRooms]);

  // ── Filing a conversation under a heading of your own ────────────────
  //
  // Per person and per conversation, stored on the row the gateway already
  // keeps at (userId, channel) — so two people in one channel file it
  // differently and neither sees the other's arrangement.
  const [sectionChannel, setSectionChannel] = useState<string | null>(null);
  const [sectionDraft, setSectionDraft] = useState('');
  const openSectionPicker = useCallback((channel: string) => {
    setSectionChannel(channel);
    setSectionDraft(conversationState.get(channel)?.section ?? '');
  }, [conversationState]);
  /** The headings this person already uses, so the picker suggests rather than interrogates. */
  const existingSections = useMemo(() => {
    const names = new Set<string>();
    for (const row of conversationState.values()) {
      const name = (row.section ?? '').trim();
      if (name) names.add(name);
    }
    return [...names].sort((a2, b2) => a2.localeCompare(b2));
  }, [conversationState]);
  const submitSection = useCallback(() => {
    if (!sectionChannel) return;
    const name = sectionDraft.trim();
    // Empty means "back to the default grouping", which the gateway spells
    // `null` — it REMOVEs the attribute rather than storing "".
    void applyConversationPatch(sectionChannel, { section: name || null });
    setSectionChannel(null);
  }, [sectionChannel, sectionDraft, applyConversationPatch]);

  // When each room was last alive, so a channel row carries a time the way a
  // DM row does and the rail's recency sort has something to sort rooms by.
  const roomActivityAt = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of (hangoutForRooms?.hangoutRooms?.rooms ?? []) as Array<{ slug?: string; lastActiveAt?: string }>) {
      if (r.slug && r.lastActiveAt) m.set(`room:${r.slug}`, r.lastActiveAt);
    }
    return m;
  }, [hangoutForRooms?.hangoutRooms?.rooms]);
  const namedChannels = useMemo(() => {
    const out: string[] = [];
    const add = (c: string | null | undefined) => {
      if (c && !isDmChatChannel(c) && !out.includes(c)) out.push(c);
    };
    add(gateway.currentChannel as string | undefined);
    roomChannels.forEach(add);
    visitedChannels.forEach(add);
    return out;
  }, [gateway.currentChannel, roomChannels, visitedChannels]);

  // Conversation rows for the list — index rows joined with the people
  // directory, plus a synthetic row for a just-started thread that has
  // no messages (and so no index row) yet.
  // Conversations with a call happening in them right now.
  //
  // The same derivation the app shell does, because this rail is the list
  // people actually read — the shell's sidebar does not even list rooms, so
  // wiring the badge only there meant a live room call was marked nowhere.
  // Everything already on the air when this client arrived. See the hook: the
  // signal below only reports what starts while you are connected, so without
  // this a broadcast in progress is badged nowhere.
  // The gateway's `ended` frames take a hung-up call off the list at once,
  // instead of at the next poll — or never, while platform-api could not end
  // the session because the SFU was down (A15).
  const ownCallForLive = useMemo(() => ({
    lobbyName: activeSession?.session?.lobbyName ?? null,
    live: activeSession?.session?.phase === 'active' || activeSession?.session?.phase === 'connecting',
  }), [activeSession?.session?.lobbyName, activeSession?.session?.phase]);
  const liveOnArrival = useLiveLobbies(identity.idToken, gateway.onMessage as never, ownCallForLive);

  const liveChannels = useMemo(() => {
    const out = new Set<string>(liveOnArrival);
    // Everyone else's calls, as the gateway reports them.
    for (const call of hangoutForRooms?.inCallUserCalls?.values() ?? []) {
      const channel = channelForLobby(call.lobbyName);
      if (channel) out.add(channel);
    }
    // And your own. `inCallUserCalls` is built from broadcasts ABOUT other
    // participants, so a call you are in by yourself appears in it nowhere —
    // the room you are actually calling from was the one row that never lit
    // up. Whose call it is has no bearing on whether the conversation has one.
    //
    // `ended` is excluded for the same reason `broadcastingHere` excludes it:
    // it is the phase a FAILED call lands in (activeSessionPhaseFor maps
    // `failed` → `ended`), and the session keeps its lobby for as long as the
    // call window stays open. Counting it badged the room Live in the rail and
    // put "Live now — a call is live here" over the conversation of the one
    // person who had just been told, two inches below, that their call ended
    // before it started. Nothing was live: the only witness was their own
    // failure.
    const own = channelForLobby(activeSession?.session?.lobbyName ?? null);
    const ownPhase = activeSession?.session?.phase;
    if (own && ownPhase !== 'idle' && ownPhase !== 'ended') out.add(own);
    return out;
  }, [
    liveOnArrival,
    hangoutForRooms?.inCallUserCalls,
    activeSession?.session?.lobbyName,
    activeSession?.session?.phase,
  ]);

  // The open thread's newest message, so the room it is in re-reads its
  // preview the moment something is said there (the notifications index
  // only moves for messages from OTHER people).
  const [threadNewest, setThreadNewest] = useState<{ channel: string; id: string } | null>(null);
  const previewSignals = useMemo(() => {
    const m = new Map<string, string>();
    for (const ch of namedChannels) {
      m.set(ch, `${unreadByChannel.get(ch) ?? 0}|${threadNewest?.channel === ch ? threadNewest.id : ''}`);
    }
    return m;
  }, [namedChannels, unreadByChannel, threadNewest]);
  const channelPreviews = useChannelPreviews({
    channels: namedChannels,
    idToken: identity.idToken,
    me: identity.userId,
    nameOf: (id) => peopleById.get(id)?.displayName,
    signals: previewSignals,
  });

  const items = useMemo<ConversationItem[]>(() => {
    const toItem = (channel: string, peers: string[], preview?: string, at?: string): ConversationItem => ({
      channel,
      peers: peers
        .filter((id) => id !== identity.userId)
        .map((id) => {
          const p = peopleById.get(id);
          return {
            userId: id,
            displayName: p?.displayName ?? id,
            avatarUrl: p?.avatarUrl,
            color: p?.color,
            online: p?.online,
          };
        }),
      lastMessagePreview: preview,
      lastMessageAt: at,
      unreadCount: unreadByChannel.get(channel) ?? 0,
      mentioned: (mentionsByChannel.get(channel) ?? 0) > 0,
      live: liveChannels.has(channel),
      pinned: conversationState.get(channel)?.pinned === true,
      muted: isMuted(conversationState.get(channel) ?? {}),
      // The heading this person filed it under, theirs alone.
      section: conversationState.get(channel)?.section ?? null,
    });
    const rows: ConversationItem[] = namedChannels.map((channel) => ({
      channel,
      kind: 'channel' as const,
      // A channel is not the sum of its members: #general does not want forty
      // stacked avatars, and its identity survives everyone leaving.
      name: nameOfChannel(channel),
      peers: [],
      // The last thing said, the way a DM row reads it; the room's own
      // activity time stands in until the first message is read.
      lastMessagePreview: channelPreviews.get(channel)?.preview,
      lastMessageAt: channelPreviews.get(channel)?.at ?? roomActivityAt.get(channel),
      unreadCount: unreadByChannel.get(channel) ?? 0,
      mentioned: (mentionsByChannel.get(channel) ?? 0) > 0,
      live: liveChannels.has(channel),
      pinned: conversationState.get(channel)?.pinned === true,
      section: conversationState.get(channel)?.section ?? null,
      muted: isMuted(conversationState.get(channel) ?? {}),
    }));
    // The conversations index now records channel traffic too (for recency
    // and previews); only the DM rows belong under "Direct messages" — a
    // room's message is not a conversation with its sender.
    rows.push(...conversations
      .filter((c) => isDmChatChannel(c.channel))
      .map((c) => toItem(c.channel, c.peers, c.lastMessagePreview, c.lastMessageAt)));
    if (activeChannel && !rows.some((r) => r.channel === activeChannel)) {
      // Never a hand-rolled prefix test: `dmChannelMembers` answers null for
      // a hashed group as well as for a non-DM, and null is not "nobody".
      // `openedMembers` is the only thing that knows who is in a `chat:dmg:`
      // thread before its first message, and an empty list here is what put
      // a faceless row under the title "Conversation".
      const members = dmChannelMembers(activeChannel) ?? openedMembers[activeChannel] ?? [];
      rows.unshift(toItem(activeChannel, members));
    }
    return rows;
    // `liveChannels` belongs here and was missing: it is READ above (every row
    // carries `live`), so without it the rail's Live badge only repainted when
    // something ELSE about the list changed — a new message, a new unread.
    // A broadcast starting while you sat on this page lit no badge at all,
    // which is the one moment the badge exists for.
  }, [conversations, conversationState, namedChannels, activeChannel, peopleById, unreadByChannel, mentionsByChannel, identity.userId, liveChannels, openedMembers, roomActivityAt, channelPreviews]);
  // Find a chat: the rail filters on what a person would type — a name, a
  // room — never hiding the one that is open.
  const [railQuery, setRailQuery] = useState('');
  // The tree's rows carry the same unread / mention / mute signals the flat
  // rows do, read from the same maps, so a channel says the same thing
  // wherever it is listed.
  const teamTree = useMemo(
    () => teamsApi.teams.map((team) => ({
      teamId: team.teamId,
      name: team.name,
      // Open the team you are reading, so the rail always shows where you are.
      expanded: team.channels.some((c) => channelOf(c) === activeChannel),
      pinned: !!team.favorite,
      channels: team.channels.map((c) => {
        const channel = channelOf(c);
        return {
          channel,
          name: c.name,
          unreadCount: unreadByChannel.get(channel) ?? 0,
          mentioned: (mentionsByChannel.get(channel) ?? 0) > 0,
          muted: isMuted(conversationState.get(channel) ?? {}),
          private: c.channelPrivacy === 'private',
          live: liveChannels.has(channel),
          // The SAME per-person pin the flat rows use, so a channel is
          // pinned once and says so wherever it is listed — first in its
          // team, and again in the rail's Pinned group.
          pinned: !!conversationState.get(channel)?.pinned,
        };
      }),
    })),
    [teamsApi.teams, unreadByChannel, mentionsByChannel, conversationState, liveChannels, activeChannel],
  );
  const visibleItems = useMemo(() => {
    // A team's channels live in the team tree above; leaving them in the flat
    // list too lists the same conversation twice. The tree opens the team you
    // are reading (see `teamTree`), so nothing is lost by taking them out.
    //
    // A PINNED one is the exception, and deliberately appears twice. Pinning
    // says "keep this where I can find it", and the whole point is a fixed
    // place at the top of the rail that does not move as teams collapse or
    // the list re-sorts. A pin that only marked a row inside a folded team
    // would be a pin you still have to go looking for.
    const outsideTeams = items.filter((it) => !teamChannelSet.has(it.channel) || it.pinned);
    const q = railQuery.trim().toLowerCase();
    if (!q) return outsideTeams;
    return outsideTeams.filter((it) =>
      it.channel === activeChannel
      || (it.name ?? '').toLowerCase().includes(q)
      || it.peers.some((p) => (p.displayName ?? p.userId ?? '').toLowerCase().includes(q)));
  }, [items, railQuery, activeChannel, teamChannelSet]);

  // Live chat on the selected channel via the app adapter (join +
  // history + reconnect re-join + sender metadata).
  const onMessage = useCallback(
    (handler: (msg: GatewayMessage) => void) => gateway.onMessage(handler as never),
    [gateway],
  );
  // Attachment thumbnails need the viewer's bearer; see the hook.
  const attachmentSrc = useAuthedAttachmentSrc();

  // Named once: the go-live announcement below has to check it, and a send
  // made while this is anything but 'connected' is dropped without a word.
  const connectionState = gateway.connectionState as ConnectionState;
  /** Can a send actually reach the gateway right now? Anything else drops it. */
  const connected = connectionState === 'connected';

  const chat = useChat({
    sendMessage: gateway.send as (msg: Record<string, unknown>) => void,
    onMessage,
    currentChannel: activeChannel ?? '',
    connectionState,
    displayName: identity.displayName,
  });
  useEffect(() => {
    const last = chat.messages[chat.messages.length - 1];
    if (activeChannel && last?.id) setThreadNewest({ channel: activeChannel, id: last.id });
  }, [chat.messages, activeChannel]);


  const handleSelect = useCallback((channel: string) => {
    // Each conversation keeps its own unsent references, including on return.
    workGraphWorkspace.selectConversation(channel);
    setActiveChannel(channel);
    // Opening a conversation leaves the shelf: two things cannot both own the
    // pane, and the one you just clicked is the one you meant.
    setShelfView(null);
  }, [workGraphWorkspace.selectConversation]);

  // Path → state. A named channel arriving by URL is one you have visited.
  useEffect(() => {
    if (!conversationParam) return;
    const channel = decodeURIComponent(conversationParam);
    if (channel === activeChannel) return;
    if (!isDmChatChannel(channel)) setVisitedChannels((prev) => (prev.includes(channel) ? prev : [...prev, channel]));
    handleSelect(channel);
    // Only the path is a trigger; `activeChannel` is read to skip a no-op.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationParam, handleSelect]);

  // State → path. `replace`, so browsing conversations does not stack history
  // entries; the search (`?doc=`) travels along untouched.
  // `?jump=<id>` once it has been honoured (see the jump effect below). It is
  // stripped HERE, by the one effect that writes the path, rather than by a
  // second `setSearchParams`: the router applies its location updates in a
  // transition, so a render can see the new `activeChannel` with the OLD
  // location, and this effect would put the stale search straight back.
  const [consumedJump, setConsumedJump] = useState<string | null>(null);
  /**
   * A conversation path this page has just navigated to itself, search and all.
   *
   * The effect below keeps the path in step with `activeChannel` by REPLACING
   * the location, and it builds that replacement from the search in its own
   * closure — the one committed before the navigation. When something else
   * navigates to the same conversation and adds a key (the Active Now entry
   * adds the graph panel), that stale search is written back over it. So the
   * effect stands down for a path this page already asked for.
   */
  const selfNavigatedPath = useRef<string | null>(null);
  useEffect(() => {
    if (!activeChannel) return;
    // Only while this page still owns the address bar. The page stays mounted
    // for a moment after a navigation away — the graph's pop-out, say — and
    // without this it dragged the reader straight back to the conversation.
    if (!location.pathname.startsWith('/social/chat')) return;
    const wanted = conversationPath(activeChannel, identity.userId);
    if (selfNavigatedPath.current === wanted) {
      if (location.pathname === wanted) selfNavigatedPath.current = null;
      return;
    }
    // `?dm=` / `?channel=` were the request; the path is now the answer, so
    // they do not travel along (the clear below would otherwise race this).
    const search = new URLSearchParams(location.search);
    search.delete('dm');
    search.delete('channel');
    if (consumedJump && search.get('jump') === consumedJump) search.delete('jump');
    const searchStr = search.toString() ? `?${search}` : '';
    if (location.pathname === wanted && location.search === searchStr) return;
    navigate({ pathname: wanted, search: searchStr }, { replace: true });
  }, [activeChannel, identity.userId, location.pathname, location.search, navigate, consumedJump]);

  // ── Opening a conversation from outside this page ────────────────────
  //
  // The shell sidebar lives outside this route and cannot reach its state, so
  // what to open travels in the URL — which also makes a conversation
  // linkable, something a click handler never is.
  //
  //   ?dm=<userId>   → the DM with that person, created if it does not exist
  //   ?channel=<id>  → a named channel
  //
  // Both were being set and NEITHER was read: clicking a name in the sidebar
  // changed the URL and opened nothing, and clicking a channel did not even
  // do that. The param is cleared once handled, or navigating away would be
  // undone on the next render.
  const openedParamRef = useRef<string | null>(null);
  useEffect(() => {
    // The path forms (`/dm/<peers>`, `/c/<channel>`) are the same request as
    // the query forms, spelled so a person can read them.
    const dm = searchParams.get('dm') ?? (peersParam ? decodeURIComponent(peersParam) : null);
    const named = searchParams.get('channel') ?? (channelSplat ? decodeURIComponent(channelSplat) : null);
    const wanted = dm ? `dm:${dm}` : named ? `ch:${named}` : null;
    if (!wanted || openedParamRef.current === wanted) return;
    openedParamRef.current = wanted;

    // Only when there is actually something to clear. The updater is handed a
    // snapshot of the search, and writing that snapshot back after an
    // unrelated navigation has added a key to the URL — a graph panel, say —
    // silently puts the older search in its place.
    const clear = () => {
      if (!searchParams.has('dm') && !searchParams.has('channel')) return;
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('dm');
        next.delete('channel');
        return next;
      }, { replace: true });
    };

    if (named) {
      setVisitedChannels((prev) => (prev.includes(named) ? prev : [...prev, named]));
      handleSelect(named);
      clear();
      return;
    }
    // A DM channel is derived from the two ids, so "message this person" works
    // from a cold start rather than only for people you have already met.
    // `?dm=` takes a comma-separated list, so a group conversation is
    // linkable for the same reason a one-to-one one is. A single id is the
    // overwhelmingly common case and still reads exactly as it did.
    const wantedMembers = [...new Set([identity.userId, ...dm!.split(',').filter(Boolean)])];
    void dmChatChannelFor(wantedMembers)
      .then((channel) => {
        // Same refusal as the picker, for the same reason — a link is not a
        // way around a conversation that cannot be delivered.
        if (isHashedDmGroupChannel(channel)) {
          setLinkRefusal(
            'That link is for a group too large to deliver to right now — nobody in it would receive a message.',
          );
          return;
        }
        setLinkRefusal(null);
        setOpenedMembers((prev) => (prev[channel] ? prev : { ...prev, [channel]: wantedMembers }));
        handleSelect(channel);
      })
      .finally(clear);
  }, [searchParams, setSearchParams, identity.userId, handleSelect, peersParam, channelSplat]);

  // Clear on VIEW, not on select and not on unmount.
  //
  // The old code cleared once, inside the click handler, over the
  // notifications array captured in that closure. Anything that arrived
  // afterwards — while you sat there reading the very thread it belonged
  // to — stayed unread forever: the nav badge climbed 2 → 5 and a "3" pill
  // sat on the open conversation. Re-running whenever the list changes is
  // what makes the open thread self-clearing.
  const [tabVisible, setTabVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    const onVis = () => setTabVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    for (const id of notificationsClearedByViewing(notifications, activeChannel, tabVisible)) {
      markAsRead(id);
    }
  }, [notifications, activeChannel, tabVisible, markAsRead]);

  /**
   * Start (or reopen) a DM with everyone picked.
   *
   * Takes a LIST because a conversation with two other people is the same
   * product as a conversation with one, and the surface used to be able to
   * express only the second: the picker was `selectMode="single"`, so every
   * channel shape past `chat:dm:a:b` — the whole group-DM half of the
   * transport, membership enforcement, hashed-channel fallback and all — was
   * reachable from nowhere in the app.
   *
   * `dmChatChannelFor` sorts and dedupes, so the same set of people always
   * lands in the same conversation no matter who started it or in what order
   * they were picked.
   */
  const [pickerError, setPickerError] = useState<string | null>(null);

  const handlePick = useCallback(async (userIds: string[]) => {
    const others = userIds.filter(Boolean);
    if (others.length === 0) return;
    const members = [...new Set([identity.userId, ...others])];
    const channel = await dmChatChannelFor(members);
    // REFUSED, not opened. Past 100 characters the channel name becomes a
    // one-way hash, and everything that finds a conversation for someone who
    // is not currently looking at it — the conversations index, and the
    // notification fan-out that rides the same member list — works by reading
    // the members back OUT of that name. Neither can. Verified with four
    // participants: the sender's message echoes back to the sender and
    // reaches nobody else at all, with no error on either side, and the
    // thread vanishes from the sender's own rail on reload.
    //
    // Opening it anyway would be the worse failure by a distance: a
    // conversation that looks completely normal and delivers nothing. Saying
    // no is the honest version until the gateway records group membership
    // somewhere other than the channel name.
    if (isHashedDmGroupChannel(channel)) {
      setPickerError(
        `That is too many people for one thread right now — messages in a group this large would not reach anyone. Try ${others.length - 1} or fewer.`,
      );
      return;
    }
    setPickerError(null);
    setPickerOpen(false);
    setOpenedMembers((prev) => (prev[channel] ? prev : { ...prev, [channel]: members }));
    handleSelect(channel);
  }, [identity.userId, handleSelect]);

  // ── Deeper history ───────────────────────────────────────────────────
  // The join push is capped at 20, so a 31-message thread reopened as
  // "Chat (20)" with the rest unreachable. Ask for a bigger slice on
  // demand; the gateway replaces the list with the deeper one.
  const [historyLimit, setHistoryLimit] = useState(JOIN_HISTORY_LIMIT);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    setHistoryLimit(JOIN_HISTORY_LIMIT);
    setLoadingMore(false);
  }, [activeChannel]);
  useEffect(() => { setLoadingMore(false); }, [chat.messages.length]);

  const handleLoadMore = useCallback(() => {
    const next = historyLimit + HISTORY_PAGE;
    setHistoryLimit(next);
    setLoadingMore(true);
    chat.loadHistory(next);
  }, [historyLimit, chat]);

  // A full page came back, so there may be more behind it. A short page
  // means we have reached the start of the thread.
  const hasMoreHistory = chat.messages.length >= historyLimit;

  // The index row appears server-side on the first send — refresh the
  // list shortly after our own sends so a new thread materializes.
  // `extra` is load-bearing: the rich composer sends the html body, mentions
  // and attachment descriptors through it. Dropping the second argument threw
  // all three away, so a link the sender created arrived as plain words.
  // Reactions are channel-scoped and keyed per message via targetId. The
  // gateway stores them and replays the channel's set on subscribe, so they
  // survive a reload and nothing here polls or caches.
  const { reactions, reactionsFor, toggle } = useReactions(activeChannel ?? '');

  // The message being quoted, held until send. Kept in the page rather than in
  // the composer because "reply" starts on a MESSAGE and ends in the composer:
  // two components, one intent.
  const conversationDraft = workGraphWorkspace.conversationState(activeChannel ?? '');
  const replyTo = conversationDraft.replyTo;
  const setReplyTo = useCallback((reply: typeof replyTo) => workGraphWorkspace.setReply(activeChannel ?? '', reply), [activeChannel, workGraphWorkspace.setReply]);

  // ── Forwarding ───────────────────────────────────────────────────────
  //
  // The message waiting for a destination. Held here for the same reason
  // `replyTo` is: the gesture starts on a MESSAGE, in the transcript, and
  // finishes in a dialog — neither component owns both halves.
  const [forwardingMessage, setForwardingMessage] = useState<ForwardableMessage | null>(null);
  const forwarder = useForwardMessage({
    sendMessage: gateway.send as (msg: Record<string, unknown>) => void,
    onMessage,
    connectionState,
    displayName: identity.displayName,
  });

  // ── The channel's other views ────────────────────────────────────────
  // Which one you are looking at is per-page, not per-channel: switching
  // conversations while on Files should show that channel's files, not throw
  // you back to the transcript.
  const docsDomain = useDocumentsDomainOptional();

  // Who is in a document right now. The thread's document cards read this, so
  // "Hank and Bob are editing now" is live rather than a record of a creation
  // that happened an hour ago.
  const documentEditors = useCallback(
    (documentId: string) =>
      (docsDomain?.presence?.[documentId] ?? []).map((u) => {
        // Document presence stamps a truncated CLIENT id as the display name
        // when it has nothing better, so "6ea7c8fd is editing now" is the
        // same leak as "pinned by dev-bob" — an id standing where a person
        // should be. Prefer the directory, then your own name, and let the
        // card fall back to "Someone" rather than print the id.
        const known = peopleById.get(u.userId)?.displayName;
        const self = u.userId === identity.userId ? identity.displayName : undefined;
        const stamped =
          u.displayName && u.displayName !== u.userId && !u.userId.startsWith(u.displayName)
            ? u.displayName
            : undefined;
        return { userId: u.userId, displayName: known ?? self ?? stamped };
      }),
    [docsDomain?.presence, peopleById, identity.userId, identity.displayName],
  );

  // A call record arrives from the gateway carrying userIds — the gateway
  // knows who was on the call but not what to call them, because display
  // names live in the people directory this page already has. Same rule as
  // document editors and pinned-by: never a raw id where a person should be,
  // and "Someone" rather than a key when we genuinely do not know.
  // A recording card opens on the recordings page, which has the player,
  // the transcript and the summary; its ⋯ menu copies that page's link.
  const openRecording = useCallback((recordingId: string) => {
    navigate(`/social/recordings/${encodeURIComponent(recordingId)}`);
  }, [navigate]);
  const copyRecordingLink = useCallback((recordingId: string) => {
    const url = `${window.location.origin}/social/recordings/${encodeURIComponent(recordingId)}`;
    void copyText(url).then((r) => {
      toastApi?.toast(r.ok ? 'Link copied.' : COPY_FAILED_MESSAGE, { type: r.ok ? 'success' : 'error' });
    });
  }, [toastApi]);

  // A link to one message. The route is this page's to know — the panel has no
  // router — and `?jump=` is already honoured on arrival, so the link lands the
  // reader ON the message with it highlighted rather than at the foot of a
  // conversation they then have to search.
  //
  // Built from the message's OWN channel, not `activeChannel`: the two are the
  // same today, and pinning it to the message is what keeps this honest if a
  // panel ever shows more than one conversation's messages at once.
  const copyMessageLink = useCallback((message: { id?: string; channel?: string }) => {
    const messageId = message.id;
    if (!messageId) return;
    const channel = message.channel ?? activeChannel;
    if (!channel) return;
    const url = `${window.location.origin}${conversationPath(channel, identity.userId)}?jump=${encodeURIComponent(messageId)}`;
    // The toast used to fire here, unconditionally and before the write had
    // been attempted: "Link copied." appeared whether or not anything reached
    // the clipboard, including when the API was absent entirely. A product
    // that claims to have done something it has not is worse than a quiet one.
    void copyText(url).then((r) => {
      toastApi?.toast(r.ok ? 'Link copied.' : COPY_FAILED_MESSAGE, { type: r.ok ? 'success' : 'error' });
    });
  }, [activeChannel, identity.userId, toastApi]);

  const callParticipants = useCallback(
    (callId: string) => {
      const record = chat.messages.find(
        (m) => (m.metadata as { kind?: string; callId?: string } | undefined)?.kind === 'call'
          && (m.metadata as { callId?: string }).callId === callId,
      );
      const raw = (record?.metadata as { participants?: Array<{ userId?: string; displayName?: string }> })
        ?.participants ?? [];
      return raw
        .filter((p): p is { userId: string; displayName?: string } => typeof p.userId === 'string')
        .map((p) => ({
          userId: p.userId,
          displayName:
            peopleById.get(p.userId)?.displayName
            ?? (p.userId === identity.userId ? identity.displayName : undefined)
            ?? p.displayName,
        }));
    },
    [chat.messages, peopleById, identity.userId, identity.displayName],
  );

  // A document is a place you go INTO. Navigating there in place makes the
  // conversation something you have left, with no visible way back beyond the
  // browser button — and the half-written reply goes with it. Opening
  // alongside keeps the thread where it was.
  // Beside, not away. The URL is the whole state — `?doc=<id>` for a
  // document (links people already hold keep working), `?panel=<kind>:<id>`
  // for anything else a command opens — so a link to a conversation can carry
  // what it is about, and Back closes it.
  const sidePanel = useMemo<ChatSidePanelRef | null>(
    () => sidePanelFromSearch(searchParams),
    [searchParams],
  );

  // ── The call, in the conversation it belongs to ─────────────────────
  //
  // When the call you are on is THIS conversation's call, it docks as the
  // mockup-02 shelf (UI `CallDock`, the document editor's in-call dock)
  // pinned directly above the composer — ChatPanel's `dock` slot — with the
  // composer keeping the bottom edge. It is a dock target like the document
  // gutter: the same live widget re-parents here rather than a second render
  // of the call. A shelf is one band, not a stage, so it stays put when a
  // document or panel opens beside the chat; the call's own side panel
  // (Chat / People / Effects / Devices / Captions) opens in that same
  // right-hand pane, as the `call` side-panel kind (`?panel=call:<tab>`).
  const { session: dockSession, registerDockTarget, activeDockId: dockActiveId, dockTo } = activeSession;
  const dockedInChat = dockActiveId === CHAT_DOCK_ID;
  // A dropped call (`dropped`: the SFU went away, Rejoin is on offer) keeps
  // its shelf — its phase reads `ended`, but popping it out to the floating
  // widget would move the Lost-the-call banner away from the conversation.
  const callIsThisConversation =
    !!activeChannel
    && channelForLobby(dockSession.lobbyName ?? null) === activeChannel
    && ((dockSession.phase !== 'idle' && dockSession.phase !== 'ended') || dockSession.dropped === true);
  // The conversation's view (Chat, Files, Documents, Pinned, Calls). Declared
  // here because the shelf reads it: the dock slot lives in the Chat view's
  // panel, so on any other view the call floats instead of docking into a
  // panel nobody can see (it did — no call controls at all on Documents).
  const [view, setView] = useState<ConversationFeature>('chat');
  // Activity / Mentions from the rail's shelf (see "A destination from the
  // shelf" below) replace
  // the conversation too, so they float the call the same way.
  const [shelfView, setShelfView] = useState<'activity' | 'mentions' | null>(null);
  const showChatCanvas = callIsThisConversation && view === 'chat' && !shelfView;
  const [chatDockHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('div');
    el.style.width = '100%';
    return el;
  });
  // The pane the call's side panel is portaled into while the shelf is here.
  // Created once and re-parented, like the dock host, so the overlay's portal
  // container never changes identity.
  const [callSideHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('div');
    el.style.display = 'flex';
    el.style.width = '100%';
    el.style.height = '100%';
    return el;
  });
  const [callSideSlot, setCallSideSlot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!callSideHost) return;
    if (callSideSlot) callSideSlot.appendChild(callSideHost);
    else callSideHost.parentNode?.removeChild(callSideHost);
  }, [callSideHost, callSideSlot]);
  useEffect(() => () => { callSideHost?.parentNode?.removeChild(callSideHost); }, [callSideHost]);
  const callSideTab = sidePanel?.kind === 'call' ? sidePanel.id : null;
  const [chatSlotBody, setChatSlotBody] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!chatDockHost) return;
    if (chatSlotBody) chatSlotBody.appendChild(chatDockHost);
    else chatDockHost.parentNode?.removeChild(chatDockHost);
  }, [chatDockHost, chatSlotBody]);
  useEffect(() => () => { chatDockHost?.parentNode?.removeChild(chatDockHost); }, [chatDockHost]);
  // Arriving at the conversation of the call you are on brings the call in —
  // once per arrival, so the shelf's pop-out (dockTo(null)) sticks until the
  // reader drops the call back or comes back to the conversation; leaving it
  // lets the call float again.
  const autoDockedForRef = useRef<string | null>(null);
  useEffect(() => {
    const arrival = showChatCanvas ? `${activeChannel}|${dockSession.lobbyName ?? ''}` : null;
    if (arrival && autoDockedForRef.current !== arrival && dockActiveId === null) {
      autoDockedForRef.current = arrival;
      dockTo(CHAT_DOCK_ID);
    }
    if (!arrival) autoDockedForRef.current = null;
    if (!showChatCanvas && dockedInChat) dockTo(null);
  }, [showChatCanvas, activeChannel, dockSession.lobbyName, dockActiveId, dockedInChat, dockTo]);
  const handleChatDockDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes(CALL_DOCK_DRAG_TYPE)) return;
    dockTo(CHAT_DOCK_ID);
  }, [dockTo]);
  // Docked: the portal host, bare — CallDock brings its own pop-out, so the
  // slot's undock control would be a second one. Floating (popped out, but
  // still this conversation's call): the slot's one-line drop prompt.
  const chatCallShelf = !showChatCanvas ? null : dockedInChat ? (
    <div ref={setChatSlotBody} className="w-full" data-testid="chat-call-dock" data-docked="true" />
  ) : (
    <VideoDockSlot
      compact
      docked={false}
      canAccept={dockSession.inCall}
      dockId={CHAT_DOCK_ID}
      label="Call"
      hint="Drop the call here to chat alongside it"
      onDrop={handleChatDockDrop}
      data-testid="chat-call-dock"
    />
  );
  // Functional updates, not a captured `searchParams`: commands open a panel
  // AFTER a fetch, and a snapshot taken when the command was sent would put
  // back whatever the URL said then.
  const openSidePanel = useCallback((panel: ChatSidePanelRef) => {
    setSearchParams((prev) => {
      const next = sidePanelToSearch(panel, prev);
      if (panel.kind !== 'work-graph') next.delete('workGraphFull');
      return next;
    });
  }, [setSearchParams]);
  const closeSidePanel = useCallback(() => {
    setSearchParams((prev) => {
      const next = sidePanelToSearch(null, prev);
      next.delete('workGraphFull');
      return next;
    });
  }, [setSearchParams]);
  const openDocument = useCallback((documentId: string) => openSidePanel({ kind: 'document', id: documentId }), [openSidePanel]);
  /** A finished run's "Open": a panel opens beside, a document opens as one, a link leaves. */
  const openRunResult = useCallback((result: AgentRunResult) => {
    if (result.kind === 'panel') openSidePanel(result.panel);
    else if (result.kind === 'document') openDocument(result.documentId);
    else window.open(result.href, '_blank', 'noopener,noreferrer');
  }, [openSidePanel, openDocument]);
  /**
   * THE LAB PANE — a running agent loop, BESIDE the conversation.
   *
   * A loop is a thing happening in this conversation, the way a call is, and
   * it gets the call's tiers rather than the column (LAB-PANE-PLAN.md): a card
   * in the transcript that streams the phase, the lab as the right-hand side
   * pane (`?panel=lab:<runId>`, the same column the call's People pane, the
   * run and the work graph use), and `ChatLabPill` above the composer while
   * the loop is live and its pane is closed. The message list, the composer
   * and the call shelf never leave. Until 2026-09-28 `?lab=<runId>` swapped
   * the whole column for the shell — with a call docked that hid the call,
   * and without one it hid every realtime update for the planner's 20–40 s.
   * An old `?lab=` link is rewritten to the pane on arrival (below).
   *
   * `openLoops` is the MEMORY behind the pill, keyed by conversation. Closing
   * the pane does not end the loop, so the composer keeps a way back to it.
   * Deliberately per-conversation: two threads can each have a loop, and the
   * pill in one must never open the other's.
   */
  const labRunId = labRunIdOf(sidePanel);
  const [openLoops, setOpenLoops] = useState<Record<string, string>>({});
  const openLab = useCallback((runId: string, channel?: string | null) => {
    const where = channel === undefined ? activeChannel : channel;
    if (where) setOpenLoops((prev) => (prev[where] === runId ? prev : { ...prev, [where]: runId }));
    // A loop this tab just started: the shared fleet re-reads now rather than
    // on its 30 s safety poll (NFR #10), so the composer's process shows up.
    refreshAgentLoopFleets();
    openSidePanel(labPanelRef(runId));
  }, [openSidePanel, activeChannel]);
  const closeLab = closeSidePanel;
  // `?lab=<runId>` is retired: a link written before the pane opens the pane,
  // once, replacing the history entry so Back does not bounce through it.
  useEffect(() => {
    if (!searchParams.has(LEGACY_LAB_PARAM)) return;
    setSearchParams((prev) => migrateLabSearch(prev) ?? prev, { replace: true });
  }, [searchParams, setSearchParams]);
  // A lab reached by a pasted link, not by typing the command: remember it too,
  // or closing the pane would lose the run the link was about.
  useEffect(() => {
    if (!labRunId || !activeChannel) return;
    setOpenLoops((prev) => (prev[activeChannel] === labRunId ? prev : { ...prev, [activeChannel]: labRunId }));
  }, [labRunId, activeChannel]);
  const rememberedLoopId = activeChannel ? openLoops[activeChannel] : undefined;

  // The split the person last chose, per browser: a chat wants a column and a
  // page wants width, and where the line goes is theirs to decide once.
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try { const v = Number(localStorage.getItem('chat-doc-split-ratio')); return v > 0 && v < 1 ? v : 0.45; } catch { return 0.45; }
  });
  const onSplitChange = useCallback((r: number) => {
    setSplitRatio(r);
    try { localStorage.setItem('chat-doc-split-ratio', String(r)); } catch { /* per-viewer convenience */ }
  }, []);
  // A whiteboard starts narrower on the chat side than a document does: a
  // canvas needs the room, and you are mostly drawing rather than reading.
  // The thread stays — you are sketching WITH the people in it, and their
  // messages are half the conversation.
  const [boardRatio, setBoardRatio] = useState<number>(() => {
    try { const v = Number(localStorage.getItem('chat-board-split-ratio')); return v > 0 && v < 1 ? v : 0.32; } catch { return 0.32; }
  });
  const onBoardSplitChange = useCallback((r: number) => {
    setBoardRatio(r);
    try { localStorage.setItem('chat-board-split-ratio', String(r)); } catch { /* per-viewer convenience */ }
  }, []);
  /**
   * A board, given the whole pane, on request.
   *
   * The default keeps the thread: you are sketching WITH the people in it, and
   * a board that swallowed the conversation stopped reading as part of a
   * channel. But a canvas does sometimes want everything — you are drawing,
   * not talking, and the column is in the way. So it is a control rather than
   * a rule, and the header says which way it currently is.
   *
   * Not remembered across sessions on purpose: "give me the room, now" is
   * about the next few minutes, and coming back tomorrow to a hidden
   * conversation is the thing that was wrong with making it the default.
   */
  const [boardExpanded, setBoardExpanded] = useState(false);
  /**
   * A destination from the shelf, which is NOT a conversation.
   *
   * Mentions span channels, so they cannot live inside the surface for one:
   * gated behind `activeChannel`, clicking Mentions with nothing open did
   * nothing at all, and a channel tab showing every channel's mentions was
   * lying about its own scope either way.
   *
   * (`shelfView` is declared beside `view`, above: the call shelf reads both.)
   */
  // Read receipts. The hook owns WHEN a read is reported — the document
  // visible, this panel active, the newest message on screen, coalesced —
  // so the page only says which channel, who is looking, whether this pane
  // is the thing on screen, and what the newest message is.
  //
  // The socket is handed over rather than read from context, the same way
  // useReactions takes it: this page has the handles, and a hidden context
  // dependency is what made the first attempt at reactions here unusable.
  const newestMessage = useMemo(() => {
    const last = chat.messages[chat.messages.length - 1];
    return last?.timestamp ? { ...(last.id ? { id: last.id } : {}), timestamp: last.timestamp } : null;
  }, [chat.messages]);
  const readReceipts = useChatReadReceipts(activeChannel ?? '', {
    socket: { send: gateway.send as (msg: Record<string, unknown>) => void, onMessage },
    currentUserId: identity.userId,
    // Reading the transcript is what counts. The Activity and Mentions
    // panes are not this conversation, and marking a thread read because
    // its name happens to be in the URL would be a receipt for something
    // nobody looked at.
    active: !!activeChannel && !shelfView,
    newestMessage,
  });
  // The gateway only knows a name if the reader's token carried one, so a
  // receipt can come back as a bare `dev-bob`. The page has the directory;
  // filling the name in here keeps "Seen by" saying what a person is called
  // rather than what the system calls them.
  const namedReceipts = useMemo(
    () => readReceipts.receipts.map((r) => ({
      ...r,
      displayName: r.displayName ?? peopleById.get(r.userId)?.displayName ?? r.userId,
    })),
    [readReceipts.receipts, peopleById],
  );


  // ── What this conversation actually offers ───────────────────────────
  // Two gates. The app DECLARES what it ships — documents drop out when it is
  // mounted without their provider, which is what a chat-plus-calls embed
  // looks like from here. The gateway says what it PROVISIONS, per channel,
  // and the surface renders the intersection.
  // A one-to-one DM is the two people in its name: no roster to manage, so
  // no Members tab. Adding a third person starts a NEW group conversation
  // (see `onMentionNonMember` below), the way Teams does.
  const isOneToOneDm = !!activeChannel && (dmChannelMembers(activeChannel)?.length ?? 0) === 2;
  const declaredFeatures = useMemo(
    () => conversationFeaturesFor({
      channel: activeChannel,
      hasDocuments: !!docsDomain,
      from: CONVERSATION_FEATURES,
    }).filter((f) => !(isOneToOneDm && f === 'members')),
    [docsDomain, activeChannel, isOneToOneDm],
  );
  const capabilityNames = useMemo(
    () => capabilityNamesFor(declaredFeatures),
    [declaredFeatures],
  );
  const caps = useCapabilities(capabilityNames, activeChannel ?? undefined);

  const activePeers = useMemo(() => {
    const row = items.find((r) => r.channel === activeChannel);
    return row?.peers ?? [];
  }, [items, activeChannel]);

  // Pins come from the library now: they are channel state served by the
  // gateway's REST half, which is not this app's business to know how to call.
  const pins = usePins(activeChannel);
  // A call that happened in this thread should be findable FROM this thread,
  // not only from a separate top-level page.
  const { recordings } = useChannelRecordings(activeChannel, identity.idToken);

  // ── Documents written in this conversation, or put into it ───────────
  // The gateway persists the channel a document was created in, and the
  // document list is already broadcast to every client — so this is a merge
  // over data the app has, not a second subscription. Documents created from
  // the workspace carry no channel and correctly appear in no thread.
  //
  // The second half is new. A document also belongs to a conversation when
  // somebody SHARED it here, and that fact has been sitting in the transcript
  // as `metadata.share` all along: the card scrolled away and the tab whose
  // whole job is "this conversation's documents" said the document did not
  // exist. `mergeChannelDocuments` reads both, and supplies the live editor
  // count the panel has always rendered and this page never sent.
  const resolveCreator = useCallback(
    // Same rule as pins: the store keys by userId, and a panel that renders
    // "dev-bob" has leaked the key rather than named a person. "you" rather
    // than your own name — the directory does not list the viewer.
    (userId: string) =>
      userId === identity.userId
        ? 'you'
        : peopleById.get(userId)?.displayName ?? userId,
    [identity.userId, peopleById],
  );
  const channelDocuments = useMemo(
    () =>
      mergeChannelDocuments({
        channel: activeChannel,
        documents: docsDomain?.documents ?? [],
        messages: chat.messages,
        presence: docsDomain?.presence,
        resolveCreator,
      }),
    [docsDomain?.documents, docsDomain?.presence, activeChannel, chat.messages, resolveCreator],
  );

  // ── Putting a document INTO the conversation ─────────────────────────
  //
  // The document editor could already send a page to a conversation; the
  // conversation could not send for one. From a thread the only document
  // action was "New document", so referring to a page that already existed
  // meant leaving the conversation, finding the page, opening its ⋯ menu and
  // picking out of a list the conversation you had just left. The card this
  // posts is byte-compatible with the editor's, so both land in the same
  // renderer (ChatPanel's DocumentActivityCard) and the same Documents tab.
  const [shareDocOpen, setShareDocOpen] = useState(false);
  const shareableDocuments = useMemo(
    () =>
      [...(docsDomain?.documents ?? [])]
        .sort((a, b) => Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? ''))
        .map((d) => ({
          documentId: d.id,
          title: d.title,
          ...(d.icon ? { icon: d.icon } : {}),
          ...(d.createdBy ? { createdBy: resolveCreator(d.createdBy) } : {}),
          ...(d.updatedAt ? { updatedAt: d.updatedAt } : {}),
          ...((docsDomain?.presence?.[d.id] ?? []).length
            ? { activeEditors: (docsDomain?.presence?.[d.id] ?? []).length }
            : {}),
        })),
    [docsDomain?.documents, docsDomain?.presence, resolveCreator],
  );

  // ── Calling the people you are already talking to ────────────────────
  // A conversation and a call are the same conversation. Starting one from
  // anywhere other than the thread you are reading means re-picking the
  // people you already have on screen.
  //
  // Optional on purpose: this page is also mounted in tests and in embeds
  // that ship chat WITHOUT video, and a missing provider should cost the
  // call button, not the page.
  const hangout = useHangoutDomainOptional();
  const callTargets = useMemo(
    () => activePeers.map((p) => ({ userId: p.userId, displayName: p.displayName })),
    [activePeers],
  );
  // Someone here is already on a call: the button becomes Join. Ringing a
  // person who is mid-call in this very conversation would start a SECOND
  // call rather than putting you in theirs.
  const peerCall = useMemo(() => {
    for (const p of activePeers) {
      const call = hangout?.inCallUserCalls.get(p.userId);
      if (call) return call;
    }
    return null;
  }, [activePeers, hangout]);

  // The live card's Join. The card knows the call's lobby (its metadata),
  // which is the one fact joining needs; the header's Join goes through
  // `peerCall`, which is built from broadcasts about other participants and
  // is empty right after a reload, so a Join built on it would START a
  // second call instead. Offered only to someone not already on a call.
  const inACall = !!activeSession?.session?.phase
    && activeSession.session.phase !== 'idle'
    && activeSession.session.phase !== 'ended';
  const joinCallFromCard = useCallback(
    (callId: string) => {
      if (!hangout || callTargets.length === 0) return;
      const record = chat.messages.find(
        (m) => (m.metadata as { kind?: string; callId?: string } | undefined)?.kind === 'call'
          && (m.metadata as { callId?: string }).callId === callId,
      );
      const lobbyName = (record?.metadata as { lobbyName?: string } | undefined)?.lobbyName;
      if (!lobbyName) return;
      hangout.openHangout(
        lobbyName,
        callTargets.map((t) => t.userId),
        callTargets.map((t) => t.displayName),
        false,
        true,
      );
    },
    [hangout, callTargets, chat.messages],
  );

  // Who is around right now, for the rail's tile grid. Presence is the
  // source, and a call in progress is the one thing worth saying beyond
  // "online" — it is the difference between someone you can message and
  // someone you can join.
  const activeNow = useMemo(
    () => {
      const sharing = new Map(workGraphPeople.map((summary) => [summary.personId, summary]));
      const known = new Map(people.map((p) => [p.userId, p]));
      // Sharing is voluntary and INDEPENDENT of presence: someone can hand you
      // their day's work and then close their laptop. Filtering the directory
      // could only ever hide such a person, because the directory is built
      // from presence plus a static list — so the sharers are unioned in, and
      // one the directory has never heard of is shown under the id we actually
      // know rather than dropped or given an invented name.
      const ids = [...new Set([
        ...people.filter((p) => p.online).map((p) => p.userId),
        ...sharing.keys(),
      ])];
      return ids.map((userId) => {
        const person = known.get(userId);
        const call = hangout?.inCallUserCalls.get(userId);
        const sharedWork = sharing.get(userId);
        return {
          userId,
          displayName: person?.displayName ?? userId,
          avatarUrl: person?.avatarUrl,
          inCall: !!call,
          ...(person?.online ? { status: 'online' as const } : {}),
          ...(sharedWork
            ? { workSharing: { state: sharedWork.sharing, fresh: sharedWork.fresh } }
            : {}),
          ...(call
            ? { activity: 'In a call' }
            : sharedWork?.fresh
              ? { activity: 'Sharing work now' }
              : sharedWork
                ? { activity: 'Shared work' }
                : {}),
        };
      });
    },
    [people, hangout, workGraphPeople],
  );

  // A `room:` conversation is a PLACE, not a set of people: you enter it
  // rather than ringing anyone, so it has no call targets and the ring path
  // below would refuse it. #asdf showed nine recorded calls in its Calls tab
  // and offered no way to start a tenth from the conversation.
  const roomSlug = activeChannel?.startsWith('room:')
    ? activeChannel.slice('room:'.length)
    : null;

  // Am I the one broadcasting this conversation's stream?
  //
  // `peerCall` cannot answer it: it scans the OTHER participants, so it is
  // null for the person who started the call. The active session knows which
  // room it belongs to, and that is the question — a broadcaster offered a
  // Watch button gets a second, two-seconds-late copy of what is already on
  // their screen, pulled over HLS.
  //
  // The session's phase for THIS room, or `idle` when the session belongs to
  // somewhere else. One derivation, because the two questions below are
  // genuinely different and were previously answered by the same boolean.
  const hangoutSession = hangout?.activeSession;
  const sessionPhaseHere =
    roomSlug && hangoutSession && hangoutSession.roomSlug === roomSlug
      ? hangoutSession.phase
      : 'idle';

  // "Do NOT offer me the audience affordances" — true from the moment a
  // session for this room exists, because a Watch button over a call you are
  // three seconds from joining is the same confusion as one over a call you
  // are already on.
  //
  // `ended` is excluded, and that is a fix rather than a detail: it is the
  // phase a FAILED call lands in (see activeSessionPhaseFor), and the old
  // `phase !== 'idle'` test meant a call that never came up — a busy camera,
  // a denied permission — permanently suppressed the room's Watch invite for
  // the person it failed for, while somebody else's broadcast ran.
  const broadcastingHere = sessionPhaseHere !== 'idle' && sessionPhaseHere !== 'ended';

  // "Am I actually ON AIR" — a much stronger claim, and the only one the Go
  // live control may render as "You are live". Everything between the click
  // and this is negotiation: WHIP, the room join round-trip, media. The old
  // boolean flipped the pill to "You are live" the instant a session object
  // existed, so the honest "Going live…" state lasted about one frame and a
  // call that then FAILED still read as a live broadcast.
  const onAirHere = sessionPhaseHere === 'active';

  // Watching is the other way into a conversation: near-realtime HLS, which a
  // CDN carries to any audience, instead of a peer connection per head. Only
  // offered when something is actually live — a Watch button for a stream
  // that has not started is a promise the product cannot keep.
  // One name for the conversation, shared by its header and its stream viewer
  // — two places calling the same thing something different is how a product
  // starts feeling like two products.
  // A team channel is titled by its NAME, not the slug its room needed to be
  // unique across the org: "#Design Reviews", not "#design-design-reviews".
  const teamChannelName = useMemo(
    () => (activeChannel ? findTeamChannel(teamsApi.teams, activeChannel)?.channel.name ?? null : null),
    [teamsApi.teams, activeChannel],
  );

  const conversationName =
    activePeers.map((p) => p.displayName).join(', ')
    || (activeChannel && namedChannels.includes(activeChannel)
      ? `#${teamChannelName ?? nameOfChannel(activeChannel)}`
      : 'Conversation');

  // The shelf's side panel, kept in the URL like every other pane beside the
  // chat. Closing only ever clears a CALL panel: the overlay reporting "no
  // tab" must not shut a document someone opened beside the thread.
  const onCallSideTabChange = useCallback((tab: string | null) => {
    setSearchParams((prev) => {
      if (tab) return sidePanelToSearch({ kind: 'call', id: tab }, prev);
      if (sidePanelFromSearch(prev)?.kind !== 'call') return prev;
      return sidePanelToSearch(null, prev);
    });
  }, [setSearchParams]);
  const callSidePanelTarget = useMemo(
    () => ({ element: callSideHost, activeTab: callSideTab, onTabChange: onCallSideTabChange }),
    [callSideHost, callSideTab, onCallSideTabChange],
  );
  useEffect(() => {
    if (!chatDockHost || !showChatCanvas) return;
    return registerDockTarget({
      id: CHAT_DOCK_ID,
      label: 'This conversation',
      element: chatDockHost,
      layout: 'shelf',
      title: conversationName,
      sidePanel: callSidePanelTarget,
    });
  }, [registerDockTarget, chatDockHost, showChatCanvas, conversationName, callSidePanelTarget]);
  // A call pane outlives nothing: popping the call out (its side panel goes
  // with the floating widget) or leaving the call's conversation closes it.
  const wasDockedInChatRef = useRef(false);
  useEffect(() => {
    const was = wasDockedInChatRef.current;
    wasDockedInChatRef.current = dockedInChat;
    if (sidePanel?.kind !== 'call') return;
    if ((was && !dockedInChat) || !callIsThisConversation) onCallSideTabChange(null);
  }, [dockedInChat, callIsThisConversation, sidePanel, onCallSideTabChange]);

  // The tail of the conversation, shaped for the stream's overlay ticker.
  // Newest last, and only a handful: an overlay is glanceable, not a
  // transcript — anyone who wants the whole thread closes the viewer, which
  // is one click away.
  const streamTicker = useMemo(
    () =>
      chat.messages
        // Event rows are CARDS in the thread, not sentences, and a ticker can
        // only show a sentence. Asked via the library's own readers rather
        // than a local rule: a shared document carries `metadata.share.kind`
        // while a created one carries `metadata.kind`, and a hand-rolled
        // check for one of them let the other through — which is exactly what
        // happened here.
        .filter((m) => !!m.content
          && !documentRefFromMetadata(m.metadata)
          && !callRefFromMetadata(m.metadata))
        .slice(-12)
        .map((m, i) => ({
          id: m.id ?? `${m.timestamp}-${i}`,
          displayName: m.displayName ?? 'Someone',
          content: m.content,
          timestamp: m.timestamp,
        })),
    [chat.messages],
  );

  const watchable = useWatchableStream(activeChannel, identity.idToken);
  const [watching, setWatching] = useState(false);

  // How many people are on the other side.
  //
  // The one number a broadcast is actually about, and NOTHING in this app was
  // asking for it: `useLVSViewerCount` shipped in realtime-modules with zero
  // callers, and StreamStage has taken a `viewerCount` prop the whole time
  // that nobody ever supplied — so every watch surface showed no audience at
  // all. LVS answers `GET /api/channels/:arn/viewers`.
  //
  // Only while a surface is actually showing it: watching, or broadcasting
  // with the (flag-gated) Go-live control on screen. A poll per conversation
  // you merely open is a request nobody reads.
  //
  // `null` is NOT zero. The hook returns null for "could not measure" (LVS
  // has no tracker: 503, or an unknown channel: 404) and a number when
  // somebody counted, and both the stage and the Go live control keep those apart —
  // so this must never `?? 0` to satisfy a type. It is spread conditionally at
  // the render sites instead.
  const countedChannel =
    watching || (GO_LIVE_ENABLED && onAirHere) ? watchable.channelArn : null;
  const { viewerCount } = useLVSViewerCount({
    channelArn: countedChannel,
    baseUrl: LVS_BASE_URL,
  });

  // Who is on the other end of the broadcast.
  //
  // An audio-only stream — which is what a call from a machine with a busy
  // camera produces, and the common case here — has NO picture to identify
  // it by, so the stage falls back to a generic mic glyph. That glyph says
  // "some audio" where the viewer's actual question is "whose".
  //
  // Same rule as pins, document editors and call participants on this page:
  // the session repository keys people by subject, so resolve through the
  // directory first, then your own name (the directory deliberately does not
  // list the viewer), and pass NOTHING rather than a raw `dev-bob` — the
  // stage's own fallback is honest, and an id printed where a person belongs
  // is worse than no name at all.
  //
  // KNOWN LIMIT: `startedBy` is who OPENED the session, not who is speaking
  // right now — in a room where the starter left and someone else kept
  // talking, this names the wrong person. It is nonetheless the best answer
  // available: `by-lobby` deliberately withholds the participant list, because
  // watching is a weaker right than joining. Naming the actual speaker needs
  // an active-speaker signal on the watch path, which does not exist yet.
  const broadcaster = useMemo(() => {
    const id = watchable.startedBy;
    if (!id) return undefined;
    const known = peopleById.get(id);
    if (known) return { name: known.displayName, avatarUrl: known.avatarUrl };
    if (id === identity.userId) return { name: identity.displayName, avatarUrl: undefined };
    return undefined;
  }, [watchable.startedBy, peopleById, identity.userId, identity.displayName]);
  // Leaving the conversation must close the viewer with it.
  useEffect(() => { setWatching(false); }, [activeChannel]);

  // A live-now banner you have already read and declined is a nag.
  //
  // Keyed on the BROADCAST, not on the conversation: dismissing this one must
  // not silence the next one, or someone who waves off a demo at 10am is never
  // told about the all-hands at 11. A channel that has not resolved yet has no
  // arn to key on, so the pre-broadcast wording gets its own sentinel.
  const [dismissedBroadcast, setDismissedBroadcast] = useState<string | null>(null);
  useEffect(() => { setDismissedBroadcast(null); }, [activeChannel]);
  const broadcastKey = watchable.channelArn ?? 'starting';

  // The audience arrives BEFORE the broadcast.
  //
  // `useWatchableStream` resolves once per conversation, which is exactly
  // wrong for the people watching a stream is for: someone already sitting in
  // the channel when it goes live was never offered a Watch button at all —
  // they had to leave the conversation and come back to be asked again. The
  // one group the feature exists to serve was the one group it did not reach.
  //
  // `liveChannels` is the gateway's own live-call signal, already on the wire
  // and already driving the rail's Live badge, so no polling is needed: re-ask
  // when this conversation flips either way. The follow-ups cover the gap
  // between a call starting and its LVS channel actually publishing — until
  // then `by-lobby` honestly 404s, and one ask at the moment of the flip would
  // land inside that window and conclude nothing is live.
  const activeIsLive = activeChannel ? liveChannels.has(activeChannel) : false;
  const refreshWatchable = watchable.refresh;
  const wasLiveRef = useRef<boolean | null>(null);
  useEffect(() => {
    const previous = wasLiveRef.current;
    wasLiveRef.current = activeIsLive;
    // The hook already asked once on mount; only a CHANGE is news.
    if (previous === null || previous === activeIsLive) return;
    refreshWatchable();
    if (!activeIsLive) return;
    const timers = [3000, 8000].map((ms) => setTimeout(refreshWatchable, ms));
    return () => timers.forEach(clearTimeout);
  }, [activeIsLive, refreshWatchable]);

  const startCall = useCallback((audioOnly: boolean) => {
    if (!hangout) return;
    if (roomSlug) {
      // `audioOnly` is deliberately ignored: a room's own settings decide
      // whether it is an audio or a video room, and entering one does not get
      // to redefine how it is set up — the same way joining a call already in
      // progress inherits its settings rather than imposing yours.
      hangout.joinRoomBySlug(roomSlug);
      return;
    }
    if (callTargets.length === 0) return;
    if (peerCall) {
      hangout.openHangout(
        peerCall.lobbyName,
        callTargets.map((t) => t.userId),
        callTargets.map((t) => t.displayName),
        audioOnly,
        true,
      );
      return;
    }
    hangout.callUsers(callTargets, audioOnly);
  }, [hangout, callTargets, peerCall, roomSlug]);

  // `dm-thread-chat` is ConversationSurface's own `${testId}-chat` pane — the
  // transcript, not the tab strip or the Pinned list beside it, so a jump
  // cannot land on a copy of the message in another view.
  const { jumpToMessage, highlightedMessageId: highlighted } = useJumpToMessage('dm-thread-chat');

  // `?jump=<messageId>` — a link that lands ON a message. The Activity feed's
  // run rows and the run panel's "Open chat" carry the card's id when they
  // know it. Honoured once the message is in the transcript, then stripped
  // so Back and a reload do not scroll again. With no `jump` but a run open
  // beside the chat, the run's own card is the place to land — found by the
  // run id its metadata carries.
  const jumpedRef = useRef<string | null>(null);
  useEffect(() => {
    const wanted = searchParams.get('jump');
    const runRef = !wanted && sidePanel?.kind === 'run' ? parseRunPanelId(sidePanel.id) : null;
    const key = wanted ? `jump:${wanted}` : runRef ? `run:${runRef.runId}` : null;
    if (!key || jumpedRef.current === key) return;
    const target = wanted
      ? (chat.messages.some((m) => m.id === wanted) ? wanted : null)
      : chat.messages.find((m) => (m.metadata as Record<string, unknown> | undefined)?.runId === runRef!.runId)?.id ?? null;
    if (!target) return;
    jumpedRef.current = key;
    jumpToMessage(target);
    if (wanted) setConsumedJump(wanted);
  }, [searchParams, sidePanel, chat.messages, jumpToMessage]);

  // Files are not a second store. Every attachment already rides the message
  // it arrived on, so the file list is a projection of the transcript —
  // newest first, which is the order people look for a file in.
  const files = useMemo<ChannelFileItem[]>(() => {
    const out: ChannelFileItem[] = [];
    for (const m of chat.messages) {
      for (const a of m.attachments ?? []) {
        out.push({
          messageId: m.id ?? '',
          attachment: a,
          author: m.displayName ?? 'Unknown',
          sentAt: m.timestamp,
        });
      }
    }
    return out.reverse();
  }, [chat.messages]);

  // Mentions come from the notification stream rather than from the
  // transcript: being named in a channel you have not opened is exactly the
  // case that matters, and those messages are not loaded here.
  const mentions = useMemo<ChannelMentionItem[]>(
    () =>
      notifications
        .filter((n) => (n.type as string) === 'mention')
        .map((n) => {
          const payload = (n.payload ?? {}) as {
            messageId?: string; channel?: string; senderUserId?: string;
            senderName?: string; text?: string;
          };
          const channel = notificationChannel(n) ?? '';
          // A named channel is not a DM, so it has no members to name it by —
          // the label falls back to the channel itself.
          const peers = (dmChannelMembers(channel) ?? []).filter((id) => id !== identity.userId);
          return {
            messageId: payload.messageId ?? n.id,
            channel,
            channelLabel: peers.map((id) => peopleById.get(id)?.displayName ?? id).join(', ') || undefined,
            // Name, then directory, then honest fallback. The payload used to
            // carry neither the name nor the text, which is why every row read
            // "Someone · general" with nothing quoted.
            author:
              payload.senderName
              ?? (payload.senderUserId ? peopleById.get(payload.senderUserId)?.displayName : undefined)
              ?? 'Someone',
            // `body` is the notification's own preview of the message and
            // predates the payload field, so older notifications still quote.
            excerpt: payload.text ?? (n as { body?: string }).body ?? '',
            at: (n as { createdAt?: string }).createdAt,
            unread: !n.read,
          };
        }),
    [notifications, identity.userId, peopleById],
  );

  const reactionsForMessage = useCallback(
    (messageId: string) =>
      reactionsFor(messageId).map((r) => ({
        emoji: r.emoji,
        userId: (r as { userId?: string; clientId?: string }).userId
          ?? (r as { clientId?: string }).clientId
          ?? '',
        displayName: (r as { displayName?: string }).displayName,
      })),
    [reactionsFor, reactions],
  );

  // A chip is a toggle, so clicking the one you already placed takes it back.
  // The hook decides which way it goes from the list it already holds — the
  // page only has to say who "you" are.
  const toggleReaction = useCallback(
    (messageId: string, emoji: string) =>
      toggle(emoji, { targetId: messageId, userId: identity.userId }),
    [toggle, identity.userId],
  );

  // ── Slash commands ───────────────────────────────────────────────────
  //
  // A draft that names a registered command is not a message to the room: it
  // is a command, and the registry (ui-components' ChatCommandProvider) says
  // what it does. The page only decides what to do with the OUTCOME: a run
  // lands in the thread as a card that shows the run moving, a panel opens
  // beside the conversation, a message is sent as one. The vocabulary itself
  // is registered below (`buildAppChatCommands`) and any provider above adds
  // to it — an embedding project's `/search` sits beside the app's `/doc`.
  const commands = useChatCommands();
  const runCommand = useRunChatCommand();
  const commandScopeCtx = useMemo<ChatCommandScopeContext>(() => ({
    channel: activeChannel ?? '',
    channelKind: activeChannel && isDmChatChannel(activeChannel) ? 'dm' : 'room',
    user: { id: identity.userId, displayName: identity.displayName },
    idToken: identity.idToken,
    sidePanel: { current: sidePanel, open: openSidePanel, close: closeSidePanel },
    toast,
    navigate,
  }), [activeChannel, identity.userId, identity.displayName, identity.idToken, sidePanel, openSidePanel, closeSidePanel, toast, navigate]);

  // ── Private run cards ──────────────────────────────────────────────────
  //
  // A command whose outcome says `visibility: 'private'` (/summarize) is shown
  // to the person who ran it and nobody else, as a card in their own thread
  // with "Post to conversation" and "Dismiss" under it. Posting sends the
  // card's metadata as a real message through the normal send path, so from
  // then on it is an ordinary agent-run card for everyone.
  //
  // IN MEMORY ONLY, keyed by channel. Nothing here is sent or stored: a page
  // reload loses every unposted card (the run itself keeps going, and its
  // page still exists — only the private card is gone). That is the point of
  // "private", not a gap to close.
  const [privateRuns, setPrivateRuns] = useState<Map<string, LocalChatMessage[]>>(() => new Map());
  // The one slide a `/deck --preview` drew, at full size in the app's own
  // viewer. It is a data URI of markup the server rendered, not a URL — the
  // preview was never stored anywhere a browser could fetch it from.
  const [deckPreviewImage, setDeckPreviewImage] = useState<{ src: string; alt: string; caption?: string } | null>(null);
  // Written after `holdPrivateRun` is defined; the card's Save runs long after
  // the render that made it and must not close over a torn-down send path.
  const saveDeckPreviewRef = useRef<(deck: DeckPreviewCard, channel: string, cardId: string) => Promise<void>>(
    async () => {},
  );
  const removePrivateRun = useCallback((channel: string, id: string) => {
    setPrivateRuns((prev) => {
      const list = prev.get(channel);
      if (!list || !list.some((m) => m.id === id)) return prev;
      const next = new Map(prev);
      const rest = list.filter((m) => m.id !== id);
      if (rest.length) next.set(channel, rest); else next.delete(channel);
      return next;
    });
  }, []);
  // The card's actions run long after the render that created them; they read
  // the send path and the documents domain through refs so a stale closure
  // cannot post through a torn-down chat or a null domain.
  const chatSendRef = useRef(chat.send); chatSendRef.current = chat.send;
  const docsDomainRef = useRef(docsDomain); docsDomainRef.current = docsDomain;
  const refreshRef = useRef(refresh); refreshRef.current = refresh;
  // The chips the composer draws above the editor, and the way back from a
  // chip id to the reference it names. Labels are viewer-local; see
  // `workReferenceLabels`.
  const draftWorkReferences = useMemo(
    () => workGraphWorkspace.pendingReferences.map((reference) => ({
      id: workReferenceChipId(reference),
      label: formatWorkReferenceLabel(workGraphWorkspace.referenceLabels(reference)) ?? 'Shared work item',
    })),
    [workGraphWorkspace],
  );
  const removeDraftWorkReference = useCallback((id: string) => {
    const reference = workGraphWorkspace.pendingReferences.find((candidate) => workReferenceChipId(candidate) === id);
    if (reference) workGraphWorkspace.removeReference(reference);
  }, [workGraphWorkspace]);

  /**
   * Preview → document: create the row, then file the drafted spec as `v1`.
   *
   * In that order and only in that order — the row is the thing the revision
   * hangs off, and a revision posted before it exists has nowhere to go. The
   * card stays on screen until both land, so a failure leaves the preview
   * where it was rather than half a deck in the explorer.
   */
  saveDeckPreviewRef.current = async (deck, channel, cardId) => {
    const createDocument = docsDomainRef.current?.createDocument;
    if (!createDocument || !identity.idToken) {
      toast('The presentation could not be created here', { type: 'error' });
      return;
    }
    try {
      const doc = await createPresentationRow({ createDocument }, deck.title);
      await saveDeckRevision(doc.id, deck.spec, 'v1', identity.idToken);
      docsDomainRef.current?.updateDocumentMeta(doc.id, { channel });
      removePrivateRun(channel, cardId);
      navigate(presentationOpenPath(doc.id));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'The presentation could not be saved', { type: 'error' });
    }
  };

  const holdPrivateRun = useCallback((channel: string, outcome: Extract<ChatCommandOutcome, { kind: 'run' }>, content: string, extra?: Record<string, unknown>) => {
    const metadata: Record<string, unknown> = { ...(extra ?? {}), ...outcome.card, kind: 'agent-run', runId: outcome.runId, pipelineId: outcome.pipelineId };
    const text = outcome.echo ?? content;
    const id = `private:${outcome.runId}`;
    const post = () => {
      chatSendRef.current(text, metadata);
      // The page the run writes joins THIS conversation only now: bound at
      // creation it would have shown in the channel's Documents tab while
      // its owner was still deciding whether to share it.
      const documentId = typeof metadata.documentId === 'string' ? metadata.documentId : null;
      if (documentId) docsDomainRef.current?.updateDocumentMeta(documentId, { channel });
      removePrivateRun(channel, id);
      window.setTimeout(refreshRef.current, 800);
    };
    // A `/deck --preview` card is a different offer from a run's: the run
    // produced something and the question is whether to share it; the preview
    // produced NOTHING and the question is whether to make it real. So its
    // card leads with "Save as document" and with the picture it drew, and
    // "Post to conversation" stays behind them for a preview worth showing.
    const deck = deckPreviewFromMetadata(metadata);
    const local: LocalChatMessage = {
      id,
      timestamp: new Date().toISOString(),
      displayName: identity.displayName,
      content: text,
      metadata,
      note: deck ? deckPreviewNote(deck) : 'Only you can see this — post it when it is ready.',
      actions: [
        ...(deck
          ? [
            {
              id: 'save',
              label: 'Save as document',
              primary: true,
              onSelect: () => { void saveDeckPreviewRef.current(deck, channel, id); },
            },
            ...(deck.thumbnailSvg
              ? [{
                id: 'preview',
                label: 'Open larger preview',
                onSelect: () => setDeckPreviewImage({
                  src: svgDataUri(deck.thumbnailSvg!),
                  alt: deck.thumbnailTitle ?? deck.title,
                  caption: `${deck.title} · preview · slide 1 of ${deck.slideCount}`,
                }),
              }]
              : []),
          ]
          : []),
        { id: 'post', label: 'Post to conversation', onSelect: post, primary: !deck },
        { id: 'dismiss', label: 'Dismiss', onSelect: () => removePrivateRun(channel, id) },
      ],
    };
    setPrivateRuns((prev) => {
      const next = new Map(prev);
      next.set(channel, [...(prev.get(channel) ?? []), local]);
      return next;
    });
  }, [identity.displayName, removePrivateRun]);
  /**
   * Cards made somewhere else in the app for THIS conversation.
   *
   * A transcript Ask is answered on the Recordings page, a route away from the
   * conversation the answer belongs to, so the card waits in the workspace
   * store — which lives above the router — until the reader is back here. It
   * is the same kind of card `holdPrivateRun` makes and offers the same two
   * choices: post it, or let it go. Nothing was ever sent.
   */
  const heldPrivateCards = workGraphWorkspace.privateCards(activeChannel ?? '');
  const localMessages = useMemo<LocalChatMessage[]>(
    () => [
      ...(activeChannel ? privateRuns.get(activeChannel) ?? [] : []),
      ...heldPrivateCards.map((card): LocalChatMessage => ({
        id: card.id,
        timestamp: card.createdAt,
        displayName: identity.displayName,
        content: card.text,
        metadata: card.metadata,
        note: card.note,
        actions: [
          {
            id: 'post',
            label: 'Post to conversation',
            primary: true,
            onSelect: () => {
              chatSendRef.current(card.text, card.metadata);
              workGraphWorkspace.releasePrivateCard(card.channel, card.id);
              window.setTimeout(refreshRef.current, 800);
            },
          },
          {
            id: 'dismiss',
            label: 'Dismiss',
            onSelect: () => workGraphWorkspace.releasePrivateCard(card.channel, card.id),
          },
        ],
      })),
    ],
    [privateRuns, activeChannel, heldPrivateCards, identity.displayName, workGraphWorkspace],
  );

  // The conversation as it is NOW, for callbacks that were created while a
  // different one was open. A command resolves after an await, and `chat.send`
  // posts wherever the hook is currently joined.
  const activeChannelRef = useRef(activeChannel);
  activeChannelRef.current = activeChannel;

  const postOutcome = useCallback((
    outcome: ChatCommandOutcome,
    content: string,
    extra?: Record<string, unknown>,
    /** Where the command was typed. A different conversation now means refuse. */
    channel?: string | null,
  ): boolean => {
    // A slash command can take seconds. Posting its outcome into whatever
    // thread the reader moved to meanwhile puts someone's words in the wrong
    // conversation — so the outcome is dropped and the draft is kept instead.
    if (channel !== undefined && channel !== activeChannelRef.current) return false;
    switch (outcome.kind) {
      case 'run':
        if (outcome.visibility === 'private' && activeChannel) {
          holdPrivateRun(activeChannel, outcome, content, extra);
          return true;
        }
        // The command still lands in the thread — as the run's card — so
        // everyone here sees what was asked and what happened, the way they
        // would a shared document or a call.
        chat.send(outcome.echo ?? content, { ...(extra ?? {}), ...outcome.card, kind: 'agent-run', runId: outcome.runId, pipelineId: outcome.pipelineId });
        // A loop's card carries `lab`, and a loop is the one run you are
        // meant to WATCH rather than wait for — so its lab opens as the side
        // pane the moment the run exists, in the conversation it was typed
        // in. The thread, the composer and the call shelf stay.
        if (outcome.card && typeof outcome.card === 'object' && 'lab' in outcome.card) {
          openLab(outcome.runId, channel ?? activeChannelRef.current);
        }
        window.setTimeout(refresh, 800);
        return true;
      case 'panel':
        openSidePanel(outcome.panel);
        if (outcome.echo) { chat.send(outcome.echo, extra); window.setTimeout(refresh, 800); return true; }
        return false;
      case 'message':
        chat.send(outcome.text, { ...(extra ?? {}), ...(outcome.metadata ?? {}) });
        window.setTimeout(refresh, 800);
        return true;
      default:
        return false;
    }
  }, [chat, refresh, openSidePanel, activeChannel, holdPrivateRun, openLab]);

  const sendAndRefresh = useCallback((
    content: string,
    extra?: Record<string, unknown>,
    command?: { trigger: string; argument?: ComposerArgumentItem },
  ): void | boolean | Promise<boolean> => {
    // Captured, not read later: everything below belongs to the conversation
    // this was typed in, including the references it carries.
    const channel = activeChannel;
    const sentReferences = workGraphWorkspace.pendingReferences;
    const outboundExtra = sentReferences.length > 0
      ? { ...(extra ?? {}), workReferences: sentReferences }
      : extra;
    const parsed = parseChatCommand(content, commands);
    if (parsed) {
      setReplyTo(null);
      // A picked argument wins outright. Absent one, the draft may still
      // name its document the OTHER way this composer offers: a `#Title`
      // reference typed inline rather than chosen from the command's own
      // menu. `extra.documents` is exactly what `RichChatSurface` carries
      // for those — see `commandArgumentFromMessageDocuments`'s own comment
      // for why a menu pick and a mention pick otherwise land differently.
      const argument = command?.argument
        ?? commandArgumentFromMessageDocuments(parsed.argumentText, outboundExtra?.documents as Array<{ id: string; label: string }> | undefined);
      // Returned, not fired and forgotten. The composer keeps the draft and
      // its attachments until this resolves, so a command that fails — or one
      // whose conversation the reader has left — does not clear the box with
      // nothing to show for it.
      return runCommand(content, { ...commandScopeCtx, ...(argument ? { argument } : {}) })
        .then((outcome) => {
          if (!outcome) return false;
          // Two different questions: did the command RUN (the composer may
          // clear), and did it post a message (the references rode along).
          // `/open` runs and posts nothing, and must still clear the draft.
          if (postOutcome(outcome, content, outboundExtra, channel)) {
            workGraphWorkspace.clearReferences(channel, sentReferences);
          }
          return channel === activeChannelRef.current;
        })
        .catch((err: unknown) => {
          toast(err instanceof Error ? err.message : 'That command failed', { type: 'error', durationMs: 6000 });
          return false;
        });
    }
    // The quote rides `metadata.replyTo`, which DdbChatStore persists and
    // replays verbatim — so a reply keeps its context through history and a
    // reload, with no second store to reconcile.
    chat.send(content, replyTo ? { ...(outboundExtra ?? {}), replyTo } : outboundExtra);
    workGraphWorkspace.clearReferences(channel, sentReferences);
    workGraphWorkspace.clearReply(channel ?? '', replyTo);
    window.setTimeout(refresh, 800);
  }, [chat, refresh, replyTo, commands, runCommand, commandScopeCtx, postOutcome, toast, workGraphWorkspace, activeChannel]);

  // An argument pick that IS the command (`/open <document>`): the composer
  // has cleared the draft and nothing goes through `onSend`.
  const runPickedCommand = useCallback((command: ComposerCommand, argument: ComposerArgumentItem) => {
    const text = `${command.trigger} ${argument.label}`;
    void runCommand(text, { ...commandScopeCtx, argument })
      .then((outcome) => { if (outcome) postOutcome(outcome, text); })
      .catch((err: unknown) => toast(err instanceof Error ? err.message : 'That command failed', { type: 'error', durationMs: 6000 }));
  }, [runCommand, commandScopeCtx, postOutcome, toast]);

  // The runs the thread mentions, so their cards can move. The card's
  // document rides along: a suggestion review needs the document the
  // suggestions live in, and the run's own record does not always say.
  //
  // The viewer's unposted private cards count too: their run is moving whether
  // or not anyone else can see it, and the card has to say so.
  const agentRuns = useMemo(
    () => [
      ...chat.messages.map((m) => m.metadata as Record<string, unknown> | undefined),
      ...localMessages.map((m) => m.metadata),
    ]
      .filter((md): md is Record<string, unknown> => !!md && md.kind === 'agent-run' && typeof md.runId === 'string')
      .map((md) => ({
        runId: md.runId as string,
        pipelineId: typeof md.pipelineId === 'string' ? md.pipelineId : 'document-agent-edit',
        ...(typeof md.documentId === 'string' ? { documentId: md.documentId } : {}),
      })),
    [chat.messages, localMessages],
  );
  // A retried run is tracked under the card's original run id — see useAgentRunRetry.
  const [runAliases, setRunAliases] = useState<Record<string, string>>({});
  const trackedRuns = useMemo(
    () => [...agentRuns, ...agentRuns.flatMap((run) => (runAliases[run.runId] ? [{ ...run, runId: runAliases[run.runId] }] : []))],
    [agentRuns, runAliases],
  );
  const agentRunStatusRaw = useAgentRunStatus(trackedRuns, identity.idToken);
  const agentRunStatus = useCallback((runId: string) => agentRunStatusRaw(runAliases[runId] ?? runId), [agentRunStatusRaw, runAliases]);

  // Recording cards: the live stage / thumbnail / expiry from the API, and
  // the people named from the same directory the rail uses.
  // A soft delete strips the metadata that carried the author's name, so a
  // deleted row would fall back to a client id. The directory still knows.
  // A call card says "live" because the gateway wrote that when the call was
  // answered and patches it to "ended" when the call ends. A gateway that
  // restarted mid-call never gets to patch it, and the stored card would
  // advertise a call, with a Join, forever. The live-lobby list is the other
  // witness: once platform-api has answered and the card's conversation is
  // not live anywhere (not on arrival, not per the gateway's in-call
  // broadcasts, not our own session), a card that has been "live" for over
  // a minute is stale and reads as ended. The minute keeps a call that
  // started seconds ago — before the next poll — from flickering.
  const stale = useCallback((m: typeof chat.messages[number]): boolean => {
    const meta = m.metadata as { kind?: unknown; live?: unknown; lobbyName?: unknown; startedAt?: unknown } | undefined;
    if (meta?.kind !== 'call' || meta.live !== true || !liveOnArrival.ready) return false;
    const channel = channelForLobby(typeof meta.lobbyName === 'string' ? meta.lobbyName : null);
    if (!channel || liveChannels.has(channel)) return false;
    const startedAt = typeof meta.startedAt === 'string' ? Date.parse(meta.startedAt) : NaN;
    return !Number.isFinite(startedAt) || Date.now() - startedAt > 60_000;
  }, [liveOnArrival.ready, liveChannels]);
  const threadMessages = useMemo(
    () => chat.messages.map((m) => {
      if ((m.deletedAt || (m.metadata as { deleted?: unknown } | undefined)?.deleted === true) && !m.displayName && m.userId) {
        return { ...m, displayName: peopleById.get(m.userId)?.displayName ?? (m.userId === identity.userId ? identity.displayName : m.userId) };
      }
      if (stale(m)) return { ...m, metadata: { ...m.metadata, live: false } };
      return m;
    }),
    [chat.messages, peopleById, identity.userId, identity.displayName, stale],
  );
  const recordingIds = useMemo(() => recordingIdsFromMessages(chat.messages), [chat.messages]);
  // The documents this transcript points at, and which of them can no longer
  // be opened. A card or chip onto a deleted (or unshared) document stays as a
  // record of the share but reads "No longer available" instead of offering a
  // way into an empty pane. One cached lookup per document id, never per
  // message — see `useDocumentsUnavailable`.
  const referencedDocumentIds = useMemo(() => {
    const ids: string[] = [];
    for (const m of chat.messages) {
      const card = documentRefFromMetadata(m.metadata);
      if (card?.documentId) ids.push(card.documentId);
      for (const ref of documentRefsFromMetadata(m.metadata)) ids.push(ref.id);
    }
    return [...new Set(ids)].sort();
  }, [chat.messages]);
  const documentUnavailable = useDocumentsUnavailable(referencedDocumentIds, identity);

  // See `unreadBoundaryFromCount` — read once per conversation, because the
  // panel freezes the first boundary it is given and is keyed per channel.
  const naturalUnreadFrom = useMemo(
    () => (activeChannel
      ? unreadBoundaryFromCount(threadMessages, unreadByChannel.get(activeChannel) ?? 0)
      : undefined),
    [activeChannel, unreadByChannel, threadMessages],
  );

  const resolveRecordingPerson = useCallback((userId: string): RecordingPerson | undefined => {
    const p = peopleById.get(userId);
    if (p) return { displayName: p.displayName, avatarUrl: p.avatarUrl };
    if (userId === identity.userId) return { displayName: identity.displayName };
    return undefined;
  }, [peopleById, identity.userId, identity.displayName]);
  const recordingCards = useRecordingCards(recordingIds, { idToken: identity.idToken, resolvePerson: resolveRecordingPerson });
  const shareRecording = useCallback((recordingId: string) => {
    void mintRecordingShareLink(identity.idToken, recordingId)
      .then(async (url) => {
        try { await navigator.clipboard.writeText(url); } catch { /* the toast still carries it */ }
        toastApi?.toast('Share link copied — it works for 7 days.', { type: 'success' });
      })
      .catch((err: unknown) => toastApi?.toast(err instanceof Error ? err.message : 'Could not create a share link', { type: 'error' }));
  }, [identity.idToken, toastApi]);
  // "View or change" on a card's expiry line opens the dialog for that recording.
  const [expiryRecordingId, setExpiryRecordingId] = useState<string | null>(null);
  const saveRecordingExpiry = useCallback(async (expiresAt: string | null) => {
    if (!expiryRecordingId) return;
    const saved = await setRecordingExpiry(identity.idToken, expiryRecordingId, expiresAt);
    recordingCards.applyDetail(expiryRecordingId, { expiresAt: saved });
    toastApi?.toast(saved ? 'Expiry updated.' : 'This recording will be kept until it is deleted.', { type: 'success' });
  }, [expiryRecordingId, identity.idToken, recordingCards, toastApi]);
  const downloadRecording = useCallback((recordingId: string) => {
    const url = recordingCards.detailFor(recordingId)?.composedUrl;
    if (url) window.open(url, '_blank', 'noopener');
    else toastApi?.toast('The composed video is not available yet.', { type: 'error' });
  }, [recordingCards, toastApi]);
  // Approve / Reject on a card whose run paused for a big edit. The status
  // names the approval step; the run store confirms the decision through the
  // same frames that move the card, so nothing is set optimistically here.
  const decideRun = useCallback((runId: string, decision: AgentRunDecision) => {
    if (!identity.idToken) { toast('Not signed in.', { type: 'error' }); return; }
    const stepId = agentRunStatus(runId)?.approvalStepId ?? 'approve';
    void approveRun(identity.idToken, { runId, stepId, decision })
      .catch((err: unknown) => toast(err instanceof Error ? err.message : `Could not ${decision} the edit`, { type: 'error' }));
  }, [agentRunStatus, identity.idToken, toast]);
  // Retry on a failed card: a new run from the failed step, followed by the same card.
  const retryRun = useAgentRunRetry(agentRuns, identity.idToken, agentRunStatus, runAliases, setRunAliases,
    (message, type) => toast(message, { type }));
  // Accept / Reject on a card whose run SUGGESTED its edit rather than
  // applying it. When the run's document is open in the side panel beside this
  // conversation, the marks are resolved right there and the verdict is only
  // RECORDED on the run; otherwise platform-api resolves them as a second run.
  // Either way the card settles on the `pipeline.run.reviewed` frame, and a
  // resolve made in that side panel's margin records itself here too — see
  // useRunSuggestionReview.
  const toastNotify = useCallback(
    (message: string, type: 'success' | 'info' | 'error') => toast(message, { type }),
    [toast],
  );
  const reviewRunDecision = useRunSuggestionReview({
    runs: agentRuns,
    statusFor: agentRunStatus,
    idToken: identity.idToken,
    byName: identity.displayName,
    notify: toastNotify,
  });
  // The composer's view of the registry: every command, out-of-scope ones
  // listed disabled with the reason as their hint. Memoised on the scope, or
  // the command bar would flicker with every message.
  const canCall = !!hangout && (callTargets.length > 0 || !!roomSlug);
  // `/call`'s scope reads this ref (see `buildAppChatCommands` below). It is
  // written HERE, before the memo that evaluates the scope, and not down with
  // the other refs: written after the memo, the render in which a call first
  // became possible (the peer's row arriving, the hangout provider mounting)
  // re-evaluated the scope against the PREVIOUS render's `false`, and since
  // `canCall` then stayed true nothing ever re-evaluated it — a DM with
  // someone online never listed `/call`.
  const canCallRef = useRef(canCall); canCallRef.current = canCall;
  const composerCommands = useMemo(
    () => chatCommandsToComposer(commands, commandScopeCtx),
    // `canCall` is read by /call's scope through the ref; it has to be a dep
    // for the bar to notice the call becoming possible.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commands, commandScopeCtx, canCall],
  );

  // ── Going live on purpose (prototype, off by default) ────────────────────
  //
  // Two halves, and the second is the whole point.
  //
  // Starting the broadcast is the part that already worked: joining the room's
  // call is what makes LVS publish its channel, so this reuses that path
  // rather than inventing a second one — a "broadcast" that is a different
  // mechanism from a call would be two things to keep alive, and the audience
  // cannot tell them apart anyway.
  //
  // ANNOUNCING it is what is missing today. A broadcast nobody is told about
  // has the same audience as no broadcast, which is exactly the state we are
  // in: the Watch button appears silently, only for people who happen to be
  // looking at the conversation at the moment it flips. The message goes into
  // the channel's own transcript because that is the surface everyone in the
  // room already reads, and it survives — someone who arrives ten minutes
  // late can still see that a broadcast was started and by whom.
  // ANNOUNCED WHEN IT IS TRUE, not when it is asked for.
  //
  // The announcement used to be posted in the same tick as the click, which
  // made it a prediction rather than a report — and the transcript is
  // permanent, so a broadcast that never came up left "🔴 Bob started a
  // broadcast — press Watch" sitting in the channel forever, pointing at
  // nothing. Every reader who acted on it got a black stage.
  //
  // So it waits for the one condition that makes the sentence true: a channel
  // that a viewer could actually watch. Announcing at "the call is up" would
  // still be too early — that is precisely the LVS-down state where there is
  // no stream to press Watch on.
  //
  // Intent is required as well as truth: `pendingAnnounceRef` is set only by a
  // press. Otherwise joining a room call the ordinary way — which also
  // publishes a channel — would post a broadcast announcement nobody asked
  // for, in a room where somebody merely wanted to talk.
  const [goingLive, setGoingLive] = useState(false);
  const [goLiveError, setGoLiveError] = useState<string | null>(null);
  const pendingAnnounceRef = useRef<string | null>(null);
  const goLiveTimer = useRef<number | null>(null);

  const clearGoLiveTimer = useCallback(() => {
    if (goLiveTimer.current) window.clearTimeout(goLiveTimer.current);
    goLiveTimer.current = null;
  }, []);
  useEffect(() => clearGoLiveTimer, [clearGoLiveTimer]);

  // ── The green room ───────────────────────────────────────────────────
  //
  // Going live used to be ONE unconfirmed click. Verified 2026-09-08 by
  // driving a real broadcast: `room-go-live` → 0 dialogs, 0 preview elements,
  // 0 <video> tags; 2.6s later the pill said live, and ~4s after that the page
  // auto-posted "🔴 Hank Anderson started a broadcast in #… — press Watch" to
  // the channel. The first time anyone saw themselves was in front of an
  // audience, and there was no way to check a mic, pick a camera, or back out.
  //
  // Every product that broadcasts to strangers has a pre-flight, and this
  // codebase already HAD one: `HangoutPreJoinShell` — self-view, mic/cam
  // toggles, a permission-fallback card, tests and stories — wired into
  // `/hangout-direct/:arn`, a route nothing links to. So this is not a new
  // screen; it is the existing one moved in front of the door it belongs to.
  //
  // It gates only the PRESS. Nothing downstream changes: `onJoin` runs exactly
  // the body that used to run on click, so the room join, the timeout and the
  // announcement are untouched.
  const [preflight, setPreflight] = useState(false);
  // `active`-gated, so the camera is acquired when the green room opens and
  // every track is stopped when it closes — the LED goes out on Cancel.
  // The mic and camera the person has chosen. Handed to the preview hook, not
  // just stored: a green room whose self-view ignores the camera you just
  // picked is the one screen in the app where "what you see is what you send"
  // has to hold.
  const { preferences: devicePreferences, setPreferences: setDevicePreferences } = useDevicePreferences();
  const [devicesOpen, setDevicesOpen] = useState(false);
  const preflightCam = usePreJoinCamera(preflight, devicePreferences);

  const startBroadcast = useCallback(() => {
    if (!hangout || !roomSlug || !activeChannel) return;
    setGoLiveError(null);
    setGoingLive(true);
    pendingAnnounceRef.current = roomSlug;
    hangout.joinRoomBySlug(roomSlug);
    // A refusal is silent HERE: joinRoomBySlug toasts and returns, no session
    // is ever created, and nothing this page watches changes. Without a
    // deadline the button says "Going live…" until you navigate away.
    clearGoLiveTimer();
    goLiveTimer.current = window.setTimeout(() => {
      goLiveTimer.current = null;
      pendingAnnounceRef.current = null;
      setGoingLive(false);
      setGoLiveError(
        'Could not start the broadcast — the room never opened. Check you still have access to it, then try again.',
      );
    }, GO_LIVE_TIMEOUT_MS);
  }, [hangout, roomSlug, activeChannel, clearGoLiveTimer]);

  // What the button now does: open the green room. Nothing is published and
  // nothing is announced until the person presses Go live inside it.
  const goLive = useCallback(() => {
    if (!hangout || !roomSlug || !activeChannel) return;
    setGoLiveError(null);
    setPreflight(true);
  }, [hangout, roomSlug, activeChannel]);

  const confirmGoLive = useCallback(() => {
    setPreflight(false);
    startBroadcast();
  }, [startBroadcast]);

  // The session opened: the deadline above has been met, and from here the
  // phase is the thing to watch rather than a timer.
  useEffect(() => {
    if (!broadcastingHere) return;
    clearGoLiveTimer();
    setGoingLive(false);
  }, [broadcastingHere, clearGoLiveTimer]);

  // The call FAILED. `ended` is the phase a failed session lands in, and it is
  // the shape a busy camera or a denied permission takes: media never opened,
  // so there was never anything to broadcast. Said in those terms because
  // "the call failed" is not actionable and "close whatever is using your
  // camera" is.
  const wasInSessionRef = useRef(false);
  const wasOnAirRef = useRef(false);
  useEffect(() => {
    if (sessionPhaseHere === 'ended' && wasInSessionRef.current) {
      pendingAnnounceRef.current = null;
      clearGoLiveTimer();
      setGoingLive(false);
      // Two different failures wearing the same phase. One never got media at
      // all — that is the camera/permission one, and the advice is real. The
      // other was on air and dropped, where telling somebody to close another
      // app would be a guess at a problem they demonstrably did not have.
      setGoLiveError(
        wasOnAirRef.current
          ? 'The broadcast dropped. Nobody can watch until you go live again.'
          : 'The call ended before it started. Check no other app is using your camera or microphone, then try again.',
      );
    }
    wasInSessionRef.current = broadcastingHere;
    if (onAirHere) wasOnAirRef.current = true;
    else if (sessionPhaseHere === 'idle') wasOnAirRef.current = false;
  }, [sessionPhaseHere, broadcastingHere, onAirHere, clearGoLiveTimer]);

  // ── What the press is actually going to do ───────────────────────────────
  //
  // Two facts the control could not say, both discovered only afterwards.
  //
  // 1. A room decides whether it has PICTURE. `settings.audioOnly` is what
  //    `joinRoomBySlug` hands to `openHangout`, so an audio-only room
  //    publishes no video track and every viewer gets the stage's mic glyph
  //    where a face should be. Nothing said so before the click: the
  //    broadcaster found out from someone else's screen, or not at all. Read
  //    positively — only a room record actually in hand claims this, because
  //    a list that has not loaded is not evidence of a video room.
  //
  // 2. Going live REPLACES whatever session is already open. `openHangout`
  //    sets one hangout state, so pressing this while broadcasting in #a
  //    tears that broadcast down and takes its audience with it — silently,
  //    under a resting hint that says only "Starts a broadcast in #b".
  //    Covers a plain call too (a DM lobby carries no roomSlug), because the
  //    replacement is the same either way.
  //
  // `label` is the one lever the resting state exposes; the "starts a
  // broadcast in #x" sentence is the control's tooltip, and `endHint` rides
  // the End button once live.
  const activeRoom = useMemo(
    () => (hangoutForRooms?.hangoutRooms?.rooms ?? []).find(
      (r: { slug?: string }) => !!roomSlug && r.slug === roomSlug,
    ) as { settings?: { audioOnly?: boolean } } | undefined,
    [hangoutForRooms?.hangoutRooms?.rooms, roomSlug],
  );
  const roomIsAudioOnly = activeRoom?.settings?.audioOnly === true;
  const sessionElsewhere =
    !!hangoutSession
    && hangoutSession.phase !== 'idle'
    && hangoutSession.phase !== 'ended'
    && hangoutSession.roomSlug !== roomSlug;
  const goLiveLabel = `${sessionElsewhere ? 'Switch to broadcasting here' : 'Go live'}${
    roomIsAudioOnly ? ' (audio only)' : ''
  }`;

  // Has the stream actually reached an audience?
  //
  // `undefined` until we are on air — before that "no stream" is not news,
  // it is just early. Once the call is up this is the whole difference
  // between broadcasting and talking to yourself, and it is the shape an LVS
  // outage takes: a perfectly good call publishing nothing.
  const streamReady = onAirHere ? !!watchable.channelArn : undefined;

  // On air with no channel yet — keep asking. `refreshWatchable` otherwise
  // fires only on a liveness FLIP plus two follow-ups, and a stream that takes
  // longer than eight seconds to publish (or an LVS that comes back) would
  // never be noticed by the one person watching for it.
  useEffect(() => {
    if (!onAirHere || watchable.channelArn) return;
    const id = window.setInterval(refreshWatchable, STREAM_POLL_MS);
    return () => window.clearInterval(id);
  }, [onAirHere, watchable.channelArn, refreshWatchable]);

  useEffect(() => {
    if (streamReady !== true) return;
    const slug = pendingAnnounceRef.current;
    if (!slug || slug !== roomSlug || !activeChannel) return;
    // The socket has to be there, and this is the one send on the page that
    // cannot be re-tried by a person.
    //
    // `sendMessage` no-ops silently when the socket is not OPEN
    // (useWebSocket.ts) — so announcing across a drop clears the intent, emits
    // nothing, and leaves a live broadcast that the room is never told about:
    // precisely the state this whole block exists to prevent, with the added
    // insult that the broadcaster's own control says "You are live". Holding
    // the intent instead costs nothing, because the reconnect is itself a
    // change of `connectionState` and re-runs this effect. `useChat`'s
    // reconnect re-join runs in the same commit and is declared above, so the
    // join is on the wire ahead of this send.
    //
    // A never-recovered socket loses the announcement, which is the honest
    // outcome: nobody could have watched it either.
    if (connectionState !== 'connected') return;
    pendingAnnounceRef.current = null;
    sendAndRefresh(
      `🔴 ${identity.displayName} started a broadcast in #${nameOfChannel(activeChannel)} — press Watch to join the audience.`,
      // A plain-text announcement, deliberately: a card kind nothing renders
      // yet would be an invisible message, and the ticker over the stream can
      // only show a sentence. The metadata is there for whatever decides to
      // read it later without changing what the message SAYS today.
      { kind: 'broadcast', roomSlug: slug },
    );
  }, [streamReady, roomSlug, activeChannel, identity.displayName, sendAndRefresh, connectionState]);

  // Switching conversations abandons an attempt that belonged to the old one.
  useEffect(() => {
    setGoingLive(false);
    setGoLiveError(null);
    pendingAnnounceRef.current = null;
    clearGoLiveTimer();
  }, [activeChannel, clearGoLiveTimer]);

  /**
   * Post the chosen document into the open conversation.
   *
   * No join handshake and no echo receipt, unlike the document editor's share
   * (useShareToRoom): this channel is the one the page is already subscribed
   * to and reading, so the transcript IS the receipt — the card appears in the
   * thread under the reader's eyes, or it does not.
   */
  const shareDocumentHere = useCallback(
    (documentId: string) => {
      const doc = (docsDomain?.documents ?? []).find((d) => d.id === documentId);
      if (!doc) return;
      const { content, metadata } = composeDocumentShare(
        {
          id: doc.id,
          title: doc.title,
          ...(doc.icon ? { icon: doc.icon } : {}),
          // Resolved to a display name here, not left as a raw user id: the
          // card renders this verbatim under "Created by", and a reader
          // should never be shown an id. Without it the card falls back to
          // the message sender and credits the sharer with writing it.
          ...(doc.createdBy ? { createdBy: resolveCreator(doc.createdBy) } : {}),
        },
        documentUrl(doc.id),
      );
      sendAndRefresh(content, metadata);
      setShareDocOpen(false);
    },
    [docsDomain?.documents, sendAndRefresh, resolveCreator],
  );

  // ── The app's slash commands, registered into the provider above ─────
  //
  // Built ONCE per page (per "documents exist here"), with every volatile
  // capability read through a ref: a command list rebuilt on each document
  // change would re-register on each and the composer bar would flicker.
  const docsRef = useRef(docsDomain); docsRef.current = docsDomain;
  const startCallRef = useRef(startCall); startCallRef.current = startCall;

  // Calling a conversation from the RAIL, where none of what a call needs —
  // the room's slug, the people to ring — has been derived yet, because that
  // all hangs off the open conversation. So: open it, then call it once the
  // page has caught up. The request survives exactly one channel change and
  // is dropped if the user goes somewhere else in the meantime.
  const [pendingCall, setPendingCall] = useState<{ channel: string; audioOnly: boolean } | null>(null);
  const startCallIn = useCallback((channel: string, kind: 'audio' | 'video') => {
    if (channel === activeChannel) {
      startCallRef.current(kind === 'audio');
      return;
    }
    handleSelect(channel);
    setPendingCall({ channel, audioOnly: kind === 'audio' });
  }, [activeChannel, handleSelect]);

  useEffect(() => {
    if (!pendingCall) return;
    if (activeChannel !== pendingCall.channel) {
      // They went somewhere else before it was ready. A call that arrives in
      // the wrong conversation is worse than one that never starts.
      if (activeChannel !== null) setPendingCall(null);
      return;
    }
    if (!roomSlug && callTargets.length === 0) return;
    const { audioOnly } = pendingCall;
    setPendingCall(null);
    startCallRef.current(audioOnly);
  }, [pendingCall, activeChannel, roomSlug, callTargets.length]);
  // `canCallRef` is declared beside `composerCommands`, which reads it.
  const shareRef = useRef(shareDocumentHere); shareRef.current = shareDocumentHere;
  const conversationNameRef = useRef(conversationName); conversationNameRef.current = conversationName;
  const recordingsRef = useRef(recordings); recordingsRef.current = recordings;
  const hasDocuments = !!docsDomain;
  const appCommands = useMemo(() => buildAppChatCommands({
    apiBaseUrl: PLATFORM_API_URL,
    docsDomain: hasDocuments
      ? {
          get documents() { return docsRef.current?.documents ?? []; },
          createDocument: (meta) => docsRef.current?.createDocument(meta),
        }
      : null,
    loadTypes,
    startCall: (audioOnly) => startCallRef.current(audioOnly),
    canCall: () => canCallRef.current,
    shareDocument: (documentId) => shareRef.current(documentId),
    conversationName: () => conversationNameRef.current,
    // `/deck --from transcript` reads THIS conversation's calls, named the way
    // the Calls tab names them.
    loadRecordings: () => recordingsRef.current.map((recording) => ({
      recordingId: recording.recordingId,
      label: `${conversationNameRef.current || 'This conversation'} · ${recordingWhen(recording.startedAt)}`,
      ...(recording.participantCount ? { hint: `${recording.participantCount} on the call` } : {}),
    })),
  }), [hasDocuments]);
  useRegisterChatCommands(appCommands);
  // The second layer, beneath the app's: every command platform-api lists
  // that the app does not already spell (`/search` from a server plugin) gets
  // a generic command whose run posts to the same dispatcher. A project that
  // only ships a server plugin sees its trigger in the composer with no
  // client code.
  const serverCommands = useServerChatCommands({ apiBaseUrl: PLATFORM_API_URL, idToken: identity.idToken, deps: { existing: appCommands, documentsAvailable: hasDocuments } });

  // ── Activity: what is waiting on you, and what happened around you ────────
  //
  // Across every channel, document and pipeline — the shelf's other
  // destination, above Mentions because an approval blocking a run outranks
  // being named in a thread. The events are the app's one activity stream,
  // handed down on the layout's outlet context; outside the layout (a bare
  // test mount) there is no context and the view simply has no events.
  const chrome = useOutletContext<AppChromeContext | undefined>();
  const activityEvents = chrome?.activityEvents ?? NO_ACTIVITY;
  // The rail sits against the sidebar, not 32px off it. The route container
  // pads every page by 2rem so text has a margin from the chrome, but this
  // page is chrome: a rail, a pane, a divider — three columns that read as
  // one surface with the sidebar beside them, and a band of empty panel
  // colour between the sidebar's border and the rail's border made the rail
  // look like a card that had been dropped in, not a column of the app. Only
  // the padding half of full-bleed — the sidebar stays as the user has it;
  // `useFullBleedRoute` would collapse it, which is for an infinite canvas.
  const setFullBleed = chrome?.setFullBleed;
  useEffect(() => {
    if (!setFullBleed) return;
    setFullBleed(true);
    return () => setFullBleed(false);
  }, [setFullBleed]);
  const pipelinesDomain = usePipelinesDomainOptional();
  const pipelineIndex = pipelinesDomain?.pipelineIndex;
  const nameFor = useCallback(
    (userId: string) => peopleById.get(userId)?.displayName,
    [peopleById],
  );
  // "Document agent edit", not "document-agent-edit": the index carries the
  // human name when it has loaded; until then the id stands in.
  const pipelineNameFor = useCallback(
    (pipelineId: string) => pipelineIndex?.find((p) => p.id === pipelineId)?.name,
    [pipelineIndex],
  );
  // The command a run was asked with ("/doc"), from the server's own list —
  // so an approval row reads back what the person typed.
  const commandFor = useServerCommandTriggers();
  const pathForChannel = useCallback(
    (channel: string) => conversationPath(channel, identity.userId),
    [identity.userId],
  );
  const activity = useActivityInbox({
    idToken: identity.idToken,
    me: identity.userId,
    activityEvents,
    nameFor,
    pipelineNameFor,
    commandFor,
    conversationPath: pathForChannel,
  });
  // The same call the run card in the thread makes; the approval row knows
  // its own step, so nothing has to be looked up.
  const decideWaiting = useCallback((approval: { runId: string; stepId: string }, decision: 'approve' | 'reject') => {
    if (!identity.idToken) { toast('Not signed in.', { type: 'error' }); return; }
    void approveRun(identity.idToken, { runId: approval.runId, stepId: approval.stepId, decision })
      .then(() => activity.refresh())
      .catch((err: unknown) => toast(err instanceof Error ? err.message : `Could not ${decision} the run`, { type: 'error' }));
  }, [identity.idToken, toast, activity]);

  // A URL that names a conversation opens that conversation. The shelf is a
  // choice made on THIS page; a navigation — a link, a row's Open, the
  // browser's back button — is a new question, and the answer is the address.
  const { key: locationKey } = useLocation();
  useEffect(() => {
    setShelfView(null);
  }, [locationKey]);
  // Nothing open and nothing refused: Activity is what the pane shows, rather
  // than "pick a conversation" over an empty column.
  const paneView: 'activity' | 'mentions' | null =
    shelfView ?? (!activeChannel && !linkRefusal ? 'activity' : null);
  useRegisterChatCommands(serverCommands);

  // A chat notification for some other thread means new activity — bump
  // the list so previews/ordering stay fresh without waiting for the poll.
  const lastNotifCount = useRef(0);
  useEffect(() => {
    const chatNotifs = notifications.filter((n) => (n.type as string) === 'chat').length;
    if (chatNotifs > lastNotifCount.current) refresh();
    lastNotifCount.current = chatNotifs;
  }, [notifications, refresh]);

  // Who is in this conversation — the gateway's answer — and the Teams
  // "add to chat" step for anyone who is not.
  const membership = useChatMembers(activeChannel ?? null);
  const [addToChat, setAddToChat] = useState<{ open: boolean; preselected: string[] }>({ open: false, preselected: [] });
  const openAddToChat = useCallback((preselected: string[] = [], trigger?: HTMLElement) => {
    // No trigger — the mention bucket, an empty-state action — means there is
    // nothing to point at, and the form opens centred instead.
    addToChatAnchor.current = trigger ?? null;
    setAddToChat({ open: true, preselected });
  }, []);
  const closeAddToChat = useCallback(() => setAddToChat({ open: false, preselected: [] }), []);
  const addToChatPeople = useMemo(
    () => people
      .filter((p) => p.userId !== identity.userId && !(membership.memberIds?.has(p.userId) ?? false))
      .map((p) => ({ id: p.userId, name: p.displayName, avatarUrl: p.avatarUrl, subtitle: p.online ? 'Online' : p.lastSeenLabel })),
    [people, identity.userId, membership.memberIds],
  );
  const memberRows = useMemo(
    () => membership.members.map((m) => ({
      id: m.userId,
      name: peopleById.get(m.userId)?.displayName ?? (m.userId === identity.userId ? identity.displayName : m.userId),
      avatarUrl: peopleById.get(m.userId)?.avatarUrl,
      role: m.role,
      addedAt: m.addedAt,
    })),
    [membership.members, peopleById, identity.userId, identity.displayName],
  );
  const canManageMembers = membership.open || membership.members.some((m) => m.userId === identity.userId && m.role === 'owner');
  // Removed while sitting in the thread: the gateway has already stopped the
  // messages; the page says so and goes home rather than showing a frozen room.
  useEffect(() => {
    if (!membership.removed || !activeChannel) return;
    toastApi?.toast(`You were removed from #${nameOfChannel(activeChannel)}.`, { type: 'error' });
    navigate('/social/chat');
  }, [membership.removed, activeChannel, toastApi, navigate]);
  const removeMember = useCallback((userId: string) => {
    membership.removeMember(userId, peopleById.get(userId)?.displayName).catch((err: unknown) => toastApi?.toast(err instanceof Error ? err.message : 'Could not remove them', { type: 'error' }));
  }, [membership, toastApi]);

  const pickerCandidates = useMemo(
    () => people.map((p) => ({
      userId: p.userId,
      name: p.displayName,
      avatarUrl: p.avatarUrl,
      color: p.color,
      online: p.online,
      lastSeenLabel: p.lastSeenLabel,
    })),
    [people],
  );

  // A whiteboard open beside the conversation does not get a column, it gets
  // the pane — see `isWhiteboardDocument`. Resolved from the documents list
  // rather than the editor, because the layout has to be decided before the
  // CRDT has loaded; an id we have not listed yet reads as "not a whiteboard"
  // and splits, which is the safe way to be wrong.
  const sidePanelIsWhiteboard = !!sidePanel
    && sidePanel.kind === 'document'
    && isWhiteboardDocument(docsDomain?.documents.find((d) => d.id === sidePanel.id));
  const workGraphExpanded = sidePanel?.kind === 'work-graph' && searchParams.get('workGraphFull') === '1';
  const toggleWorkGraphExpanded = useCallback(() => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (next.get('workGraphFull') === '1') next.delete('workGraphFull');
      else next.set('workGraphFull', '1');
      return next;
    });
  }, [setSearchParams]);
  // Pop-out is the OTHER gesture: expanding keeps the page (rail stays, chat
  // hides behind "Show chat"), while this leaves for the standalone route and
  // carries the thread it left so Close can come back to it.
  const popOutWorkGraph = useCallback((panel: ChatSidePanelRef) => {
    const state = parseWorkGraphPanel(panel);
    if (!state) return;
    navigate(workGraphFullPagePath(
      state,
      searchParams,
      activeChannel ? conversationPath(activeChannel, identity.userId) : null,
    ));
  }, [activeChannel, identity.userId, navigate, searchParams]);
  // A node selected in the graph opens the details pane as a fourth column, so
  // the activity pane needs room for BOTH: ~480px of canvas plus the ~340px
  // pane. Chat is the pane that gives first, which is what the split's own
  // primary minimum already expresses.
  /**
   * The loop behind lab mode. Null `runId` is the normal case — no fetch, no
   * poll, no stream — so this costs a conversation that is not running one
   * exactly nothing.
   */
  // Not `labRunId`: the pill in the composer shows the SAME numbers as the
  // lab's status line, so the summary has to keep being polled after the pane
  // closes. Polling stops on its own once the run is terminal.
  const agentLoop = useAgentLoop({
    apiBaseUrl: PLATFORM_API_URL,
    idToken: identity.idToken,
    runId: labRunId ?? rememberedLoopId ?? null,
  });

  /**
   * The loop cards in the transcript, live. A `/agent` card (its metadata
   * carries `lab`) shows the phase, the clock, the steps and the budget in
   * place, and "Open lab" opens the pane — so nothing has to take the
   * conversation's place to say the planner is still thinking. The run the
   * pane / pill is already reading is served from `agentLoop` rather than
   * read twice; the rest are the newest few in the loaded transcript
   * (`useAgentLoopCards`), never every historical run.
   */
  const watchedLoopId = labRunId ?? rememberedLoopId ?? null;
  const loopCardRunIds = useMemo(
    () => [
      ...chat.messages.map((m) => m.metadata as Record<string, unknown> | undefined),
      ...localMessages.map((m) => m.metadata),
    ]
      .filter((md): md is Record<string, unknown> => !!md && md.kind === 'agent-run' && typeof md.runId === 'string' && md.lab !== undefined && md.lab !== false)
      .map((md) => md.runId as string)
      .filter((runId) => runId !== watchedLoopId),
    [chat.messages, localMessages, watchedLoopId],
  );
  const loopCardStatus = useAgentLoopCards({ apiBaseUrl: PLATFORM_API_URL, idToken: identity.idToken, runIds: loopCardRunIds });
  const agentLoopStatus = useCallback((runId: string) => {
    if (runId !== watchedLoopId) return loopCardStatus(runId);
    // A summary that cannot be read at all claims no phase.
    if (!agentLoop.loop && agentLoop.error) return undefined;
    return agentRunLoopOf(agentLoop.loop);
  }, [watchedLoopId, loopCardStatus, agentLoop.loop, agentLoop.error]);

  /**
   * What the lab says about itself, derived rather than remembered.
   *
   * The title is the PLAN, not the typed line: the route does not return the
   * instruction, and the plan's step titles are what the loop is actually
   * doing. With a fallback plan that is the instruction anyway (platform's
   * fallback step is titled `instruction.slice(0, 80)`), so nothing is lost in
   * the honest case and something is gained in the planned one.
   */
  const labTitle = !agentLoop.loop
    ? 'Starting the agent loop…'
    : agentLoop.loop.plan.steps.map((s) => s.title).filter(Boolean).join(' · ')
      || (agentLoop.loop.plan.source === 'pending'
        // The plan lands 20-60s after the run does, so an empty rail here is
        // the normal first state and has to read as one.
        ? 'Planning the steps…'
        : agentLoop.loop.label || `Agent loop ${agentLoop.loop.runId}`);
  // `'pending'` is neither: claiming either would be a claim about a plan that
  // does not exist yet. The notice says what is happening instead.
  const labPlanSource = agentLoop.loop?.plan.source === 'fallback' ? 'fallback' as const
    : agentLoop.loop?.plan.source === 'planner' ? 'planner' as const
      : undefined;
  // A terminal tab exists once the box does. The URL behind it is minted on
  // request and never before — see `requestShell`.
  const labShell = agentLoop.loop?.lab.sessionId
    ? {
      sessionId: agentLoop.loop.lab.sessionId,
      ...(agentLoop.shellUrl ? { shellUrl: agentLoop.shellUrl } : {}),
      onRequestShell: agentLoop.requestShell,
    }
    : undefined;
  // A summary that cannot be read at all outranks the softer notices: with no
  // view there are no steps, no meter and no plan to qualify.
  const labNotice = (!agentLoop.loop && agentLoop.error) ? agentLoop.error : agentLoop.notice;
  /**
   * The pill the composer keeps while a loop this conversation started is
   * still live and its pane is closed — a pill beside an open lab would offer
   * to open what you are looking at, and a finished loop is reached from its
   * card's "Open lab".
   */
  const labLoopLive = !!rememberedLoopId && !['done', 'failed', 'stopped', 'budget'].includes(agentLoop.status);
  const labLoopPill = (!labRunId && labLoopLive && rememberedLoopId) ? (
    <ChatLabPill
      status={agentLoop.status}
      contextTokens={agentLoop.loop?.contextTokens ?? 0}
      contextBudgetTokens={agentLoop.loop?.contextBudgetTokens ?? 0}
      onOpen={() => openLab(rememberedLoopId)}
      data-testid="chat-lab-pill"
    />
  ) : null;

  /**
   * COMPOSER MODES — Chat, Agent, Terminal.
   *
   * The mode is kept PER CONVERSATION, in the workspace store above the
   * router. It was page state, which was defensible while the mode was a
   * three-word segmented control; it stopped being defensible once the mode
   * repaints the entire column. A conversation you left in Agent mode, with
   * the console surface and the star field, coming back light and ordinary
   * reads as the agent having been dismissed — and the page unmounts on every
   * navigation, so page state could not tell you otherwise.
   *
   * It still resets to Chat when the conversation's newest loop is gone,
   * because a terminal prompt addressed to nothing is a prompt that eats what
   * is typed into it.
   */
  // A saved "terminal" from before the conversation dropped Terminal reads as Chat.
  const composerMode = chatComposerMode(conversationDraft.composerMode);
  const setComposerMode = useCallback(
    (mode: ComposerMode) => workGraphWorkspace.setComposerMode(activeChannel ?? '', mode),
    [activeChannel, workGraphWorkspace.setComposerMode],
  );

  /**
   * The loops this conversation started, from the platform's own day listing
   * filtered by the channel each run recorded. Not `openLoops`, which only
   * remembers the ones THIS tab opened — a loop started from another window,
   * or before a reload, is still this conversation's process and still the
   * thing a person is asking "is it still going?" about.
   */
  const chatFleet = useAgentLoopFleet({
    idToken: identity.idToken,
    personId: identity.userId,
    day: localCalendarDay(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    enabled: !!activeChannel,
  });
  const channelLoops = useMemo(
    () => chatFleet.loops.filter((loop) => loop.chatChannel === activeChannel),
    [chatFleet.loops, activeChannel],
  );
  const composerProcesses = useMemo<ComposerProcess[]>(
    () => composerProcessesOf(channelLoops),
    [channelLoops],
  );
  /**
   * Whether this conversation has a loop mid-flight — planning, starting or
   * running. The backdrop reads it rather than the newest running loop: "is anything
   * working here" is a question about the conversation, and a loop still
   * planning is working even though there is nothing yet to instruct.
   */
  const conversationWorking = useMemo(() => conversationIsWorking(channelLoops), [channelLoops]);

  // No Terminal in a conversation (`CHAT_COMPOSER_MODES`): a running loop's
  // shell is its lab pane's (`ChatLabShell`), one press away on the process line.

  /**
   * "Send as agent task" is the Send button's own alternative, and it does
   * exactly what pressing Agent then Enter does: the composer rewrites the
   * draft to `/agent <text>` and it lands on the existing command path. So
   * this only has to move the switch.
   */
  const composerSendOptions = useMemo(() => composerSendOptionsFor(), []);
  const onComposerSendOption = useCallback((id: string) => {
    if (id === 'agent') setComposerMode('agent');
    else setComposerMode('chat');
  }, []);

  /** ⌘K — the conversations on the rail and the documents this page has. */
  const [quickOpen, setQuickOpen] = useState<{ open: () => void } | null>(null);
  const onQuickOpenReady = useCallback((open: () => void) => setQuickOpen({ open }), []);
  const quickOpenCommands = useMemo<QuickOpenCommand[]>(() => [
    ...visibleItems.map((item) => ({
      id: `conversation:${item.channel}`,
      // The row's own identity, exactly as the rail draws it: a channel by its
      // name, anyone else by who is in it.
      label: item.kind === 'channel'
        ? `#${item.name ?? item.channel}`
        : item.peers.map((peer) => peer.displayName).filter(Boolean).join(', ') || item.channel,
      group: 'Conversations',
      keywords: [item.channel],
      run: () => handleSelect(item.channel),
    })),
    ...(docsDomain?.documents ?? []).map((doc) => ({
      id: `document:${doc.id}`,
      label: doc.title || 'Untitled document',
      group: 'Documents',
      run: () => openDocument(doc.id),
    })),
  ], [visibleItems, docsDomain?.documents, handleSelect, openDocument]);

  /** "Open graph" from the lab: this viewer's own Active Now, today, here. */
  const openOwnWorkGraph = useCallback(() => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    openSidePanel(workGraphPanelRef({ personId: identity.userId, day: localCalendarDay(timezone), timezone }));
  }, [identity.userId, openSidePanel]);

  const workGraphPaneOpen = !!sidePanel
    && sidePanel.kind === 'work-graph'
    && !!parseWorkGraphPanel(sidePanel)?.selection;
  /**
   * The activity pane's floor, in the split's own terms.
   *
   * `minSecondaryPx` alone does not get there: the ratio is controlled by the
   * person's remembered split, and a remembered split is not an instruction to
   * squeeze a graph and a details pane into 600px. So the remembered value is
   * capped — never raised — by what the graph actually needs, measured from
   * the area the split is laid out in rather than from the window, which this
   * page is only one column of.
   */
  const paneArea = useRef<HTMLElement | null>(null);
  const [paneAreaWidth, setPaneAreaWidth] = useState(0);
  useEffect(() => {
    const element = paneArea.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setPaneAreaWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  /**
   * The chat column's own floor, and why it is a floor rather than a wish.
   *
   * `minSecondaryPx` alone used to decide this: the graph asked for 860px with
   * a details pane open, the remembered split was only ever capped by that
   * (`Math.min`), and NOTHING put a number under the conversation. So a
   * remembered ratio of 0.13 — one drag, months ago — left the chat column
   * **165px wide at a 1506px window**, measured. At that width the composer is
   * a sliver, and `ChatLabShell`'s status line (status · model · 42k / 200k ·
   * iterations · Stop · Back) cannot be laid out at all.
   *
   * PANES.md specifies 260 rail + ~375 chat + graph + 340 details; 340 is the
   * point below which the lab's own status line wraps. So the graph's ask is
   * capped by what the chat column must keep, and the remembered ratio is
   * clamped from BOTH ends.
   */
  const CHAT_MIN_PX = 340;
  // 860, not 820: the split floor is the OUTER width, and the pane column plus
  // its border leave the measured body a little short of it.
  const workGraphWantsPx = workGraphPaneOpen ? 860 : 480;
  const workGraphFloorPx = paneAreaWidth > 0
    ? Math.max(240, Math.min(workGraphWantsPx, paneAreaWidth - CHAT_MIN_PX))
    : workGraphWantsPx;
  const workGraphRatio = (() => {
    if (sidePanel?.kind !== 'work-graph' || paneAreaWidth <= 0) return splitRatio;
    const graphCap = Math.max(0.2, (paneAreaWidth - workGraphFloorPx) / paneAreaWidth);
    // A window too narrow for both floors gives the chat column its minimum
    // and lets the graph have the rest — the conversation is the thing being
    // looked at, and a 165px one is not a conversation.
    const chatFloor = Math.min(CHAT_MIN_PX / paneAreaWidth, graphCap);
    return Math.min(Math.max(splitRatio, chatFloor), graphCap);
  })();

  // Closing the board, or swapping it for a written document, puts the thread
  // back. Without this a page document would inherit a whiteboard's full
  // width and the conversation would stay hidden behind something that never
  // asked for the room.
  useEffect(() => {
    if (!sidePanelIsWhiteboard && boardExpanded) setBoardExpanded(false);
  }, [sidePanelIsWhiteboard, boardExpanded]);

  // One side pane for every view of this page: a conversation and the
  // Activity feed open the same thing beside themselves, from the same URL.
  const workGraphPanelApi = useMemo(
    () => ({ close: closeSidePanel, setTitle: () => { /* the panel owns its header */ } }),
    [closeSidePanel],
  );

  // The activity panel draws its OWN header — "Connor's activity / Working now
  // · Sharing with you" with expand, pop-out and close — because only it knows
  // whose work this is and what state they are in. Wrapping it in the generic
  // frame put a second title row above that one reading "Active work / in
  // #chat:dm:dev-connor:dev-frank", which named neither the person nor
  // anything a reader recognises.
  const sidePane = sidePanel?.kind === 'call' ? (
    // The call's side panel (CallSidePanel, portaled in by the overlay while
    // the shelf is docked here): it brings its own header, tabs and close.
    <div ref={setCallSideSlot} className="flex h-full min-h-0 w-full" data-testid="chat-call-side-panel" />
  ) : labRunId ? (
    // The agent loop's lab (`?panel=lab:<runId>`), in the pane the call's
    // People/Devices panel uses — never in place of the thread. The shell's
    // pane variant brings its own status line, Close and Escape; everything it
    // shows is what the run REPORTS (a fallback plan, a tail that will not
    // open, a mock runtime arrive as `notice`, said out loud).
    <ChatLabShell
      key={labRunId}
      variant="pane"
      className="h-full min-h-0 w-full border-l border-code-border"
      title={labTitle}
      status={agentLoop.status}
      model={agentLoop.loop?.model ?? 'unknown'}
      contextBudgetTokens={agentLoop.loop?.contextBudgetTokens ?? 0}
      contextTokens={agentLoop.loop?.contextTokens ?? 0}
      iterations={agentLoop.loop?.iterations ?? 0}
      {...(labPlanSource ? { planSource: labPlanSource } : {})}
      steps={agentLoop.steps}
      events={agentLoop.events}
      onInstruct={(text) => agentLoop.instruct(text)}
      onStop={() => { void agentLoop.stop(); }}
      onBackToChat={closeLab}
      onOpenRun={agentLoop.loop ? () => navigate(`/pipelines/${encodeURIComponent(agentLoop.loop!.pipelineId)}/runs/${encodeURIComponent(agentLoop.loop!.runId)}`) : undefined}
      onOpenGraph={openOwnWorkGraph}
      {...(labShell ? { shell: labShell } : {})}
      {...(labNotice ? { notice: labNotice } : {})}
      // Who else is watching this loop (NFR #174): presence on
      // `loop:<runId>`, which the gateway admits on the SAME run
      // rule as the run channel and the graph (#172) — an owner,
      // a document reader, or a viewer the run is shared with
      // through a work graph.
      headerAccessory={<WorkNodeViewers channel={`loop:${agentLoop.loop?.runId ?? labRunId}`} />}
      data-testid="chat-lab-shell"
    />
  ) : sidePanel?.kind === 'work-graph' ? (
    <section
      aria-label="Active work"
      className="flex h-full min-h-0 flex-col border-l border-border bg-surface"
      data-testid="chat-side-panel"
    >
      <ActiveWorkGraphPanel
        panel={sidePanel}
        api={workGraphPanelApi}
        expanded={workGraphExpanded}
        referenceChannel={activeChannel}
        onExpand={toggleWorkGraphExpanded}
        onPopOut={() => popOutWorkGraph(sidePanel)}
      />
    </section>
  ) : sidePanel ? (
    <ChatSidePanel
      panel={sidePanel}
      onClose={closeSidePanel}
      // WHERE this is, not just what it is. A document's title over a blank
      // pane says nothing about which conversation it belongs to, and the rail
      // highlight is a long way from the thing you are reading — so the header
      // that names it also names the channel it was written in. A panel opened
      // from a shelf view has no conversation to claim, and says nothing.
      subtitle={activeChannel ? `in #${nameOfChannel(activeChannel)}` : undefined}
      // Only a board offers this: a written document beside a thread is the
      // point of a written document, and there is nothing to expand away from.
      expanded={boardExpanded || workGraphExpanded}
      onToggleExpanded={sidePanelIsWhiteboard
        ? () => setBoardExpanded((v) => !v)
        : sidePanel.kind === 'work-graph'
          ? toggleWorkGraphExpanded
          : undefined}
      onOpenFullPage={
        sidePanel.kind === 'document'
          ? (p) => navigate(`/documents/${p.id}`)
          : sidePanel.kind === 'run'
            ? (p) => { const path = runPanelFullPagePath(p); if (path) navigate(path); }
            : sidePanel.kind === 'pipeline'
              ? (p) => { const path = pipelinePanelFullPagePath(p); if (path) navigate(path); }
              : sidePanel.kind === 'work-graph'
                ? popOutWorkGraph
              : undefined
      }
      data-testid="chat-side-panel"
    />
  ) : null;

  /**
   * Clicking a person in Active Now is "let me look at THEIR work and talk to
   * THEM about it" — so the graph opens beside an explicit one-to-one DM with
   * that person, not beside whichever conversation happened to be open. A work
   * card opened from a thread keeps its own conversation; that path never comes
   * through here.
   */
  const openPersonWorkGraph = useCallback(async (userId: string) => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const panel = workGraphPanelRef({
      personId: userId,
      day: localCalendarDay(timezone),
      timezone,
    });
    if (userId === identity.userId) { openSidePanel(panel); return; }
    const channel = await dmChatChannelFor([identity.userId, userId]);
    // Same refusal as the picker: a conversation whose membership cannot be
    // read back out of its name delivers nothing, silently.
    if (isHashedDmGroupChannel(channel)) { openSidePanel(panel); return; }
    setOpenedMembers((prev) => (prev[channel] ? prev : { ...prev, [channel]: [identity.userId, userId] }));
    // ONE navigation carrying both halves: the conversation in the path and
    // the graph in the search.
    //
    // Both halves move in the same commit: `handleSelect` puts the
    // conversation in state and the navigation puts it in the path, so the
    // effect that keeps those two in step finds them already agreeing and
    // leaves the search — panel included — alone. Doing only one of the two
    // lets that effect win and overwrite the other.
    const pathname = conversationPath(channel, identity.userId);
    selfNavigatedPath.current = pathname;
    handleSelect(channel);
    navigate({
      pathname,
      search: `?${sidePanelToSearch(panel, stripConversationParams(location.search))}`,
    });
  }, [handleSelect, identity.userId, location.search, navigate, openSidePanel]);

  /**
   * The graph panel, written once the conversation it belongs beside has
   * actually reached the path.
   *
   * Both halves at once does not work. The effect that writes a conversation
   * into the path replaces the search with the one the router last committed,
   * which was taken before the panel was added — so the panel is opened here,
   * as one explicit navigation, after that has settled.
   */


  const selectMessageWorkReference = useCallback((reference: WorkReference) => {
    openSidePanel(workGraphPanelRef({
      personId: reference.personId,
      day: reference.day,
      timezone: reference.timezone,
      selection: reference.target,
    }));
  }, [openSidePanel]);
  const openMessageWorkReference = useCallback(async (resolution: WorkReferenceResolution) => {
    if (resolution.state !== 'available') return;
    const capability = authorizedOpenCapability(
      resolution.reference.target,
      resolution.node ? [resolution.node] : [],
      resolution.edge ? [resolution.edge] : [],
    );
    if (!capability) return;
    try {
      const destination = workGraphDrilldownDestination(await workGraphApi.exchangeAction({
        target: resolution.reference.target,
        capability,
      }));
      if (!destination) return;
      // Same guard as the artifact pane's own open: a document-kind
      // reference has to land ON the document, not the bare `/documents`
      // explorer a degenerate exchange can answer with.
      if (destination.kind === 'route') requireDocumentRoute(capability, destination.path);
      // `?as=` is this tab's dev-identity override (sessionStorage-backed,
      // per `useAuth`), not part of the server's response — carried onto
      // the destination here rather than lost, the way every other
      // work-graph drilldown already does it (`workGraphDrilldownPath`).
      navigate(workGraphDrilldownPath(
        destination.path,
        resolution.reference.target,
        devIdentityParam(location.search),
      ));
    } catch (error) {
      toastApi?.toast(error instanceof Error && error.message ? error.message : 'That could not be opened.', { type: 'error' });
    }
  }, [navigate, workGraphApi, location.search, toastApi]);

  return (
    // The app shell is min-height:100vh, so `h-full` here resolved to
    // "as tall as the content" — a long thread grew the document and walked
    // the composer off the bottom of the window instead of scrolling inside
    // the list. ViewportFillRegion pins the pane to the window.
    <ViewportFillRegion className="flex" data-testid="messages-page">
      {/* The rail owns one selection, not two: the shelf and the list both
          answer "what is the pane showing", and a host that tracks them
          separately eventually highlights both. Mentions sit above the churn
          because a mention in a channel you have not opened is invisible in a
          list you have to scroll. */}
      <ConversationRail
        // DMs above channels HERE specifically, against the library default.
        //
        // Measured on a dev account: the rail carried 43 rows, 42 of them
        // abandoned test rooms (probe*, endaudit*, doc-join-*, masscast*,
        // bcastaudit*) that the rooms API hands back forever, and the one
        // conversation with a message in it was BELOW all of them — the 90th
        // of 120 tab stops on the page, and off the bottom of the rail on a
        // 1000px-tall window.
        //
        // Deleting the rooms was the obvious fix and the wrong one: the e2e
        // suite mints more on every run, so the rail would be buried again by
        // the end of the week. What is durable is the ordering. A DM is
        // addressed to you personally and a room is not, so DMs lead; and the
        // library now sorts each group by recency, so a room nobody has
        // spoken in sinks on its own without anyone having to garbage-collect
        // it. Both together put the newest message from a person at the top
        // of the rail no matter how many dead rooms exist.
        sectionOrder="dms-first"
        // Eight per group, most recent first; the rest fold behind
        // "Show N more". Forty rooms on the rail is a list to read, not scan.
        maxVisible={8}
        shelf={[
          // Badged with what is actually waiting — approvals for you, calls you
          // missed and have not looked at — never with the size of the feed.
          { id: 'activity', label: 'Activity', icon: <ActivityIcon size={15} />, count: activity.unread },
          { id: 'mentions', label: 'Mentions', icon: <AtIcon size={15} />, count: unreadMentionCount, urgent: true },
        ]}
        conversations={visibleItems}
        onTogglePin={(channel, next) => applyConversationPatch(channel, { pinned: next })}
        onToggleMute={(channel, next) => applyConversationPatch(channel, { muted: next })}
        onRename={openRename}
        canRename={(item) => canRenameChannel(item.channel)}
        onSetSection={openSectionPicker}
        // The boundary is the LAST MESSAGE's timestamp, not `now`. "Mark as
        // unread" means "I have not read that message", so the line has to
        // fall above it — a boundary stamped now sits after everything in the
        // thread, which is the definition of nothing being unread, and the
        // rail's own badge and the transcript's "New" line would both have
        // had nothing to point at.
        onMarkUnread={(channel) => applyConversationPatch(channel, {
          unreadFrom: items.find((it) => it.channel === channel)?.lastMessageAt ?? new Date().toISOString(),
        })}
        selected={
          paneView
            ? { kind: 'shelf', id: paneView }
            : activeChannel
              ? { kind: 'conversation', channel: activeChannel }
              : null
        }
        onSelect={(sel) => {
          if (sel.kind === 'shelf') setShelfView(sel.id === 'activity' ? 'activity' : 'mentions');
          else handleSelect(sel.channel);
        }}
        onStartCall={hangout ? startCallIn : undefined}
        collapsible
        collapsed={railCollapsedNow}
        onToggleCollapse={toggleRail}
        // No "+ New chat" row: the + now lives on the heading of the section
        // it creates into, which is where Teams and Slack put it and where
        // this rail was missing one.
        collapsedSections={sections.collapsed}
        onToggleSection={sections.setCollapsed}
        sectionActions={{
          Channels: [{
            label: 'Create a channel',
            onClick: (trigger) => {
              createChannelAnchor.current = trigger;
              setCreateChannelFor(STANDALONE_CHANNEL);
            },
            'data-testid': 'rail-create-channel',
          }],
          'Direct messages': [{
            label: 'New chat',
            // The picker opens AT this +, so the button has to reach the
            // popover — same hand-back as the channel and team actions above.
            onClick: (trigger: HTMLElement) => { newChatAnchor.current = trigger; setPickerOpen(true); },
            'data-testid': 'rail-new-chat',
          }],
        }}
        beforeList={
          <>
            {/* Who is around, before the list of places to talk. Presence was
                already on every row as a dot you had to hunt for; as faces it
                answers "is anyone there" without reading the rail. */}
            <div data-testid="rail-active-now-section">
                <RailSectionHeader
                  label="Active now"
                  presentational={false}
                  collapsed={sections.isCollapsed('Active now')}
                  onToggleCollapse={(next) => sections.setCollapsed('Active now', next)}
                  controls="rail-active-now"
                />
                {!sections.isCollapsed('Active now') && <ActivePeopleGrid
                  people={activeNow}
                  emptyLabel="Nobody is sharing work or online right now."
                  maxVisible={8}
                  onSelectPerson={(userId) => { void openPersonWorkGraph(userId); }}
                  // The tile and its work glyph are the same gesture here:
                  // looking at someone's shared work and talking to them about
                  // it is one act, so both open the DM and the graph together.
                  onSelectSharedWork={(userId) => { void openPersonWorkGraph(userId); }}
                  data-testid="rail-active-now"
                />}
              </div>
            {(teamTree.length > 0 || !teamsApi.loading) && (
              <TeamChannelTree
                // The same box that filters the flat rows below. Without it a
                // channel inside a team could not be found by typing its name,
                // which is the one case search is for.
                filter={railQuery}
                collapsed={sections.isCollapsed('Teams')}
                onToggleCollapse={(next) => sections.setCollapsed('Teams', next)}
                teams={teamTree}
                activeChannel={activeChannel}
                onSelectChannel={handleSelect}
                onCreateChannel={(teamId, trigger) => {
                  createChannelAnchor.current = trigger;
                  setCreateChannelFor(teamId);
                }}
                onCreateTeam={(trigger) => {
                  createTeamAnchor.current = trigger;
                  setCreateTeamOpen(true);
                }}
                onTogglePinChannel={(channel, next) => applyConversationPatch(channel, { pinned: next })}
                onTogglePinTeam={(teamId, next) => {
                  void teamsApi.setTeamFavorite(teamId, next).catch((err: unknown) => {
                    toastApi?.toast(err instanceof Error ? err.message : 'Could not change that favourite', { type: 'error' });
                  });
                }}
                onLeaveTeam={(teamId) => {
                  void teamsApi.leaveTeam(teamId).catch((err: unknown) => {
                    toastApi?.toast(err instanceof Error ? err.message : 'Could not leave that team', { type: 'error' });
                  });
                }}
                data-testid="team-tree"
              />
            )}
          </>
        }
        title="Chat"
        actions={
          <IconButton aria-label="New chat" title="New chat" size="sm" variant="ghost" icon={<PlusIcon size={14} />}
            onClick={(e) => { newChatAnchor.current = e.currentTarget; setPickerOpen(true); }} data-testid="rail-new-chat-header" />
        }
        header={<SearchInput value={railQuery} onChange={setRailQuery} placeholder="Find a chat" className="w-full" data-testid="rail-search" />}
        // "No conversations yet" is true for a new account and a LIE for a
        // gateway that is down or a token that has expired — and until now
        // the rail said it in both cases, because the hook swallowed the
        // failure whole. Same sentence, different fact.
        emptyLabel={
          conversationsError
            ? `Couldn’t load your conversations — ${conversationsError}.`
            : 'No conversations yet'
        }
        data-testid="dm-rail"
      />

      <section ref={paneArea} className="flex min-w-0 flex-1 flex-col">
        {paneView === 'activity' ? (
          // The same split a conversation gets: a run opened from the feed
          // (`/social/chat?panel=run:…`, when the event knows no
          // conversation) sits beside the feed rather than replacing it.
          <SplitPane
            data-testid="activity-split"
            dividerLabel="Resize activity and panel"
            ratio={splitRatio}
            onRatioChange={onSplitChange}
            minPrimaryPx={320}
            minSecondaryPx={420}
            primary={
          <ActivityView
            className="min-h-0 flex-1"
            waiting={activity.waiting}
            days={activity.days}
            older={activity.older}
            loading={activity.loading}
            error={activity.error}
            onRefresh={activity.refresh}
            // Every destination is a route, a conversation included: the
            // open channel lives in the path, so landing on it is a navigate
            // — and leaving the shelf, or the list would still show Activity
            // selected over an open thread.
            onOpen={(href) => {
              setShelfView(null);
              navigate(href);
            }}
            onDecide={decideWaiting}
            data-testid="activity-view"
          />
            }
            secondary={sidePane}
          />
        ) : paneView === 'mentions' ? (
          <ChannelMentionsPanel
            className="min-h-0 flex-1"
            mentions={mentions}
            onJump={(channel: string, messageId: string) => {
              // Land in the conversation the mention happened in, then scroll
              // to it — a mentions list that only tells you where something is
              // has made you do the navigation yourself.
              if (channel) handleSelect(channel);
              jumpToMessage(messageId);
            }}
          />
        ) : activeChannel && sidePanelIsWhiteboard && boardExpanded ? (
          // The board, given everything, because it was ASKED for — see
          // `boardExpanded`. The header keeps saying which channel this is
          // and carries "Show chat", so the way back is one press and the
          // thing is still visibly part of a conversation.
          <div className="flex min-h-0 flex-1 flex-col" data-testid="chat-board-expanded">
            {sidePane}
          </div>
        ) : activeChannel ? (
          <div className="relative flex min-h-0 flex-1" data-testid={workGraphExpanded ? 'work-graph-full-view' : undefined}>
          <div className={`flex min-h-0 w-full flex-1 ${workGraphExpanded ? 'invisible pointer-events-none' : ''}`}>
          <SplitPane
            data-testid="chat-split"
            className="w-full flex-1"
            dividerLabel="Resize conversation and document"
            // A board and a page want different amounts of room, and the
            // person's answer to "where does the line go" is different for
            // each — so they are remembered separately. The default for a
            // board still keeps the thread: you sketch WITH the people in it.
            // Expanding is a control (above), not the default.
            ratio={sidePanelIsWhiteboard ? boardRatio : workGraphRatio}
            onRatioChange={sidePanelIsWhiteboard ? onBoardSplitChange : onSplitChange}
            // 340, not 240: the same floor `workGraphRatio` clamps to. The
            // two have to agree or SplitPane's own drag clamp re-introduces
            // the sliver the moment the divider is touched.
            minPrimaryPx={sidePanel?.kind === 'work-graph' ? CHAT_MIN_PX : 280}
            // A board's toolbar does not wrap: below about 800px Excalidraw
            // keeps its desktop bar and the Library button walks off the right
            // edge of the pane. Measured, not guessed — 847px fits, 740px
            // clips. So a whiteboard gets a floor a document does not need.
            minSecondaryPx={sidePanelIsWhiteboard
              ? 820
              : sidePanel?.kind === 'work-graph'
                ? workGraphFloorPx
                : 420}
            primary={
          <>
                {/* The audience has to be TOLD.
                    The only other way to discover a broadcast is a bare 👁 glyph
                    in the header, between two other glyphs, with the answer in a
                    tooltip — which is hunting, and only works for someone who
                    already knows the feature exists. This says it in words, where
                    the conversation is, with a labelled button.
    
                    Shown on either signal, because the two resolve independently
                    and whichever arrives first is the honest moment to speak: the
                    room's live flag (rail badge, gateway + 20s poll) or a resolved
                    channel from `by-lobby`. Rooms only and never to the
                    broadcaster — the same rule as the Watch control itself.
    
                    Between the two there is a real gap: a call is up but LVS has
                    not published its channel yet, so there is nothing to watch.
                    That state says so and offers no button, rather than a Watch
                    that opens an empty stage.
    
                    There is a third state, and it is the one that actually bit.
                    `by-lobby` asks the SFU whether the channel is publishing, and
                    when LVS cannot be reached it falls back to the session's
                    participant list rather than calling the room dead. That list
                    leaks — a room call joins twice and hangs up once — so while
                    LVS is down, EVERY room that has ever hosted a call answers
                    "live" with a channel. Observed 2026-09-07 with LVS five hours
                    into a closed Redis client: this banner promised a broadcast
                    and Watch opened a black stage. `watchable.verified` says which
                    answer this is, and an unverified one is offered rather than
                    promised. */}
                {roomSlug && !broadcastingHere && (watchable.channelArn || activeIsLive)
                  && dismissedBroadcast !== broadcastKey && (
                  <div className="px-4 pt-2">
                    <Banner
                      variant="info"
                      title="Live now"
                      onDismiss={() => setDismissedBroadcast(broadcastKey)}
                      data-testid="watch-invite"
                    >
                      {watchable.channelArn ? (
                        <span className="flex items-center gap-2">
                          <span className="flex-1">
                            {/* A name or nothing — never a raw `dev-bob`. See
                                `broadcaster`. Unverified drops the name too: the
                                roster's word that a session exists is not evidence
                                that this person is on air right now. */}
                            {watchable.verified
                              ? broadcaster?.name
                                ? `${broadcaster.name} is broadcasting.`
                                : 'A broadcast has started here.'
                              : 'There may be a broadcast here — we could not reach the stream to check.'}
                          </span>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => setWatching(true)}
                            data-testid="watch-invite-cta"
                            data-verified={watchable.verified ? 'true' : 'false'}
                          >
                            {watchable.verified ? 'Watch' : 'Try watching'}
                          </Button>
                        </span>
                      ) : (
                        'A call is live here. There is nothing to watch yet.'
                      )}
                    </Banner>
                  </div>
                )}
                {pins.error && (
                  <Banner variant="error" title="Pinned messages could not be updated" data-testid="chat-pins-error">
                    {pins.error.message}
                  </Banner>
                )}
                <WrappedConversationSurface
                  // Double-click the title to rename, in place. Same gate as
                  // the rail's Rename row — the server allows only the room's
                  // owner — so the affordance is absent where it would 403.
                  onRename={activeChannel && canRenameChannel(activeChannel)
                    ? (next) => { void renameChannelTo(activeChannel, next); }
                    : undefined}
                  className="min-h-0 flex-1"
                  // The audience on the control that offers it. `null` renders no
                  // chip at all — "not measured" and "nobody watching" are
                  // different answers, and ViewerCount keeps them apart.
                  watchViewerCount={viewerCount}
                  // Going live on purpose, as one of the header's actions —
                  // beside the call and Watch controls, where the people who
                  // would press it already look. It used to be a full-width
                  // pill above the header with a grey sentence under it, which
                  // read as a second header. Rooms only: a DM has exactly two
                  // parties, so there is no audience larger than the set of
                  // speakers to broadcast to. Gated on `hangout` too: outside
                  // the hangout provider there is no way to start a call at
                  // all, so the control could only ever be a button that does
                  // nothing.
                  headerActions={
                    GO_LIVE_ENABLED && roomSlug && hangout ? (
                      <GoLiveHeaderControl
                        // ON AIR, not "a session object exists" — see `onAirHere`.
                        // The two used to be the same boolean, which is how the
                        // pill said "You are live" through the whole WHIP
                        // negotiation and kept saying it after the call failed.
                        live={onAirHere}
                        starting={goingLive || (broadcastingHere && !onAirHere)}
                        onGoLive={goLive}
                        // The broadcaster is the one person for whom a measured 0
                        // is worth the discouragement: it is the difference between
                        // "nobody came" and "the counter is broken". `null` means
                        // unmeasured and the chip renders no figure.
                        viewerCount={viewerCount}
                        // Being on a call vs being watched. An LVS that publishes
                        // nothing leaves a healthy call with no audience, and this
                        // is the only surface where anybody would find out.
                        streamReady={streamReady}
                        // Whether the claim can still be true. `streamReady`
                        // latches, so it catches a broadcast that never published
                        // and is silent about one that stops halfway. Verified
                        // 2026-09-08: offline mid-broadcast, the pill read "You are
                        // live · 1 watching" for the full 30s while the audience
                        // saw "The stream has stopped responding." The gateway's
                        // connection state is the cheap honest signal.
                        connection={
                          connectionState === 'connected' ? 'online'
                            : connectionState === 'disconnected' ? 'offline'
                              : 'unstable'
                        }
                        // Named, so the social cost of the press is concrete.
                        channelName={`#${nameOfChannel(activeChannel)}`}
                        // What the press will actually do — an audio-only room,
                        // and the session it is about to replace. See `goLiveLabel`.
                        label={goLiveLabel}
                        error={goLiveError}
                        // The broadcast IS the room call, so End is the domain's
                        // endSession: the overlay watches that signal and runs its
                        // own endCall(), the one thing that releases the LVS
                        // channel. Stopping here stops it for everyone watching.
                        onEndBroadcast={hangout.endSession}
                        endHint="Ends the broadcast for everyone watching."
                        data-testid="room-go-live"
                      />
                    ) : undefined
                  }
                  data-testid="dm-thread"
                  name={conversationName}
                  online={activePeers.some((p) => p.online)}
                  declare={declaredFeatures}
                  capabilities={caps.enabled}
                  // A gateway that is momentarily failing is not a gateway that
                  // provisions nothing: without this, one 500 silently strips
                  // every view until it recovers.
                  capabilitiesError={caps.error}
                  view={view}
                  onViewChange={setView}
                  // Calling is offered only when there is somebody to call and a
                  // hangout provider to call them with.
                  onStartCall={hangout && (callTargets.length > 0 || roomSlug) ? startCall : undefined}
                  // A room decides whether it is an audio room or a video room, so
                  // `startCall` ignores the argument here — see its own comment.
                  // Offering two buttons meant the one labelled "Audio call"
                  // started a video call.
                  callModeFixed={!!roomSlug}
                  // Rooms only. A DM has exactly two parties, so if a call is live
                  // there you are one of the people it is FOR — the right action is
                  // Join, which this header already offers. "Watch the conversation
                  // you are in, two seconds late" is never what anyone wants.
                  // Watching earns its place when the audience is larger than the
                  // set of speakers.
                  //
                  // And never to the person BROADCASTING it. Watching your own
                  // stream is a second, two-seconds-late copy of what is already
                  // on your screen, pulled over HLS — an affordance that can only
                  // confuse. The active session says which room it belongs to, so being
                  // in it is exactly the condition — see `broadcastingHere`.
                  onWatch={
                    roomSlug && watchable.channelArn && !broadcastingHere
                      ? () => setWatching(true)
                      : undefined
                  }
                  callInProgress={!!peerCall}
                  files={files}
                  // Same authenticated download route as the chat thumbnails —
                  // and the same 403 for an <img> that carries no bearer.
                  thumbnailSrc={attachmentSrc}
                  documents={channelDocuments}
                  onOpenDocument={openDocument}
                  onCreateDocument={
                    docsDomain
                      ? () =>
                          docsDomain.createDocument({
                            title: 'Untitled',
                            type: 'custom',
                            shape: 'page',
                            // The binding is the whole point: a document started
                            // here has to come back here, not land loose in the
                            // workspace.
                            channel: activeChannel ?? undefined,
                            // `open: true` is the DOCUMENTS page's mechanism —
                            // it matches the title against a queue that nothing
                            // on this page reads. So pressing New document put
                            // a row in the list and left you looking at the
                            // list. Opening it here is what the press meant.
                            open: false,
                            onCreated: (doc) => openDocument(doc.id),
                          })
                      : undefined
                  }
                  // The other half of the tab. `/diagram` could already make
                  // one of these and the editor has drawn them for a while,
                  // but nothing in a conversation offered it, so a whiteboard
                  // was reachable only by someone who knew the slash command.
                  // `type: 'diagram'` is what the layout and the call dock
                  // read back — the `shape` is client-side and never lands on
                  // the server (see `useDocuments.createDocument`).
                  onCreateWhiteboard={
                    docsDomain
                      ? () =>
                          docsDomain.createDocument({
                            title: 'Untitled whiteboard',
                            type: 'diagram',
                            icon: '🧭',
                            shape: 'diagram',
                            channel: activeChannel ?? undefined,
                            open: false,
                            onCreated: (doc) => openDocument(doc.id),
                          })
                      : undefined
                  }
                  pins={pins.pins.map((p) => ({
                    ...p,
                    // "you" rather than your own name: the people directory does
                    // not list the viewer, and "pinned by Bob Martinez" reads as
                    // somebody else when Bob is the one reading.
                    pinnedBy: p.pinnedBy === identity.userId
                      ? 'you'
                      : peopleById.get(p.pinnedBy)?.displayName ?? p.pinnedBy,
                  }))}
                  onUnpin={(messageId) => { void pins.unpin(messageId); }}
                  mentions={mentions}
                  onOpenMention={(channel, messageId) => {
                    if (channel && channel !== activeChannel) handleSelect(channel);
                    jumpToMessage(messageId);
                  }}
                  members={
                    <MembersPanel
                      members={memberRows}
                      open={membership.open}
                      canManage={canManageMembers}
                      currentUserId={identity.userId}
                      onAdd={(trigger) => openAddToChat([], trigger)}
                      onRemove={removeMember}
                      data-testid="conversation-members"
                    />
                  }
                  memberCount={membership.open ? undefined : membership.members.length}
                  recordings={recordings.map((r) => ({
                    ...r,
                    // Same rule as document editors and pinned-by: a displayName
                    // that IS the userId is not a name. Resolve through the
                    // directory, then let the panel fall back to a count rather
                    // than print "dev-grace" where a person belongs.
                    participants: r.participants?.map((pt) => {
                      const known = peopleById.get(pt.userId)?.displayName;
                      const stamped =
                        pt.displayName && pt.displayName !== pt.userId ? pt.displayName : undefined;
                      return { userId: pt.userId, displayName: known ?? stamped };
                    }),
                  }))}
                  onOpenRecording={(recordingId) => navigate(`/social/recordings/${recordingId}`)}
                  onJumpToMessage={jumpToMessage}
                >
                  {/* The chat column's backdrop is decided in ONE place, and
                      this is it: the wrapper sits around the composer ONLY (see
                      the `composer` prop below), so Agent and Terminal mode
                      crossfade just the compose box onto the dark particle
                      surface — the transcript above stays the ordinary light
                      surface in every mode. See ChatColumnSurface. */}
                  <ChatPanel
                    // One panel per conversation, which is the contract
                    // ChatPanel's unread-boundary ref is written against and
                    // which this page was quietly not honouring. Without it the
                    // panel is reused across a channel switch and carries its
                    // per-conversation state over: a draft typed in #general
                    // followed you into #watercooler and could be sent there,
                    // and the "New" line would point at a row in a thread you
                    // had left.
                    key={activeChannel ?? 'none'}
                    fill
                    localMessages={localMessages}
                    agentRunStatus={agentRunStatus}
                    onDecideRun={decideRun}
                    onReviewRun={reviewRunDecision}
                    onRetryRun={retryRun}
                    onOpenResult={openRunResult}
                    // Beside the chat, not away from it: the condensed run
                    // opens in the side pane; the full page is its footer's
                    // "Open full run".
                    // An agent loop's card streams where the loop is and
                    // opens its lab in the side pane — beside the thread.
                    agentLoopStatus={agentLoopStatus}
                    onOpenLab={(runId) => openLab(runId)}
                    onOpenRun={(runId) => {
                      const run = agentRuns.find((r) => r.runId === runId);
                      openSidePanel(runPanelRef(run?.pipelineId ?? 'document-agent-edit', runId));
                    }}
                    // ChannelHeader already names the conversation; the panel's
                    // own "Chat (n)" heading would be the second title on the
                    // same pane.
                    showHeader={false}
                    // "Carol is typing…". The transport is the chat service's
                    // own `chat/typing` relay, scoped to the channel this panel
                    // joined — not presence, which is pinned to the app-wide
                    // channel and would have announced your typing to #general
                    // (the reason this stayed unwired until 2026-09-15).
                    typingUsers={chat.typingUsers}
                    onTyping={chat.setTyping}
                    // The start of a conversation, said as one — who it is
                    // with, what it is for — where the first message will land.
                    emptyState={activeChannel ? (
                      <EmptyState
                        size="sm"
                        testId="conversation-intro"
                        icon={isDmChatChannel(activeChannel)
                          ? <Avatar name={conversationName} size={40} />
                          // A room's mark is a glyph in the same circle a
                          // person's initials sit in, not a bare `#` beside
                          // one: two different shapes for the same slot read
                          // as two different kinds of thing.
                          : <Avatar glyph="#" name={conversationName} size={40} />}
                        title={isDmChatChannel(activeChannel)
                          ? `This is the start of your conversation with ${conversationName}`
                          : `Welcome to ${conversationName}`}
                        body={isDmChatChannel(activeChannel)
                          ? 'Say hello, share a page, or start a call.'
                          : 'What is said here reaches everyone in the room.'}
                      />
                    ) : undefined}
                    messages={threadMessages}
                    onSend={sendAndRefresh}
                    onLoadMore={handleLoadMore}
                    hasMore={hasMoreHistory}
                    loadingMore={loadingMore}
                    // Image attachments render as thumbnails; anything else gets
                    // the generic file row. There IS something to resolve: the
                    // descriptor's URL is the gateway's authenticated download
                    // route, and an <img src> pointed at it carries no credential
                    // and comes back 403. See useAuthedAttachmentSrc.
                    attachmentSrc={attachmentSrc}
                    // The rich composer replaces ChatPanel's plain one: formatting,
                    // @mentions that notify, `:` emoji, and attachments that upload
                    // over HTTP before the message is sent.
                    currentUserId={identity.userId}
                    reactionsFor={reactionsForMessage}
                    onToggleReaction={toggleReaction}
                    // Where this person had read up to when they arrived, so
                    // the transcript can draw the "New" line there. The same
                    // per-person field "Mark as unread" writes in the rail.
                    // An explicit "Mark as unread" wins: it is the gesture whose
                    // whole purpose is to put the line somewhere of your
                    // choosing, and it can point further back than the unread
                    // count would.
                    {...((conversationState.get(activeChannel ?? '')?.unreadFrom as string | undefined) ?? naturalUnreadFrom
                      ? { unreadFrom: (conversationState.get(activeChannel ?? '')?.unreadFrom as string | undefined) ?? naturalUnreadFrom }
                      : {})}
                    readReceipts={namedReceipts}
                    readReceiptsEnabled={readReceipts.enabled}
                    pinnedMessageIds={pins.pinnedIds}
                    onTogglePin={(m) => {
                      const messageId = m.id ?? '';
                      if (!messageId) return;
                      if (pins.pinnedIds.has(messageId)) void pins.unpin(messageId);
                      else void pins.pin({
                        messageId,
                        text: m.content,
                        author: m.displayName ?? 'Unknown',
                        // When it was SAID. The panel stamps this rather than
                        // the pin time, so a pinned entry can be matched
                        // against the transcript; only this side is holding
                        // the message, so only this side can supply it.
                        sentAt: m.timestamp,
                      });
                    }}
                    onJumpToMessage={jumpToMessage}
                    highlightedMessageId={highlighted}
                    documentEditors={documentEditors}
                    documentUnavailable={documentUnavailable}
                    callParticipants={callParticipants}
                    onJoinCall={hangout && !inACall ? joinCallFromCard : undefined}
                    onOpenRecording={openRecording}
                    onCopyLink={copyMessageLink}
                    onCopyRecordingLink={copyRecordingLink}
                    onShareRecording={shareRecording}
                    onDownloadRecording={downloadRecording}
                    onOpenRecordingTranscript={(id) => navigate(recordingPagePath(id, 'transcript'))}
                    onManageRecordingExpiry={setExpiryRecordingId}
                    recordingStatus={recordingCards.statusFor}
                    onOpenDocument={openDocument}
                    renderMessageReferences={(message) => (
                      <MessageWorkReferences
                        metadata={message.metadata}
                        api={workGraphApi}
                        onSelect={selectMessageWorkReference}
                        onOpen={(resolution) => { void openMessageWorkReference(resolution); }}
                      />
                    )}
                    // Threading in CHANNELS, not in DMs — which is the split
                    // Teams makes, and for the same reason: a channel is many
                    // conversations sharing one room, and a DM is one.
                    threaded={!!activeChannel && !isDmChatChannel(activeChannel)}
                    // And a channel post stays in line, author and avatar and
                    // all. Your own message on the right is a 1:1 chat's idea;
                    // in a thread it puts your reply at the far right while
                    // the rail that says it IS a reply runs down the far left.
                    alignOwnMessages={!activeChannel || isDmChatChannel(activeChannel)}
                    onEditMessage={(m, text) => { if (m.id) chat.editMessage(m.id, text); }}
                    onDeleteMessage={(m) => { if (m.id) chat.deleteMessage(m.id); }}
                    // The panel hands back the thread's ROOT when Reply is
                    // pressed on a nested message, so a reply to a reply joins
                    // the thread instead of starting a second one.
                    onReply={(m) =>
                      setReplyTo({
                        messageId: m.id ?? '',
                        author: m.displayName ?? 'Unknown',
                        text: m.content,
                        timestamp: m.timestamp,
                      })
                    }
                    // The panel decides WHICH messages offer this — words
                    // only, never a card or a notice; see `onForwardMessage`
                    // in ChatPanel. The page only has to say where it can go.
                    onForwardMessage={(m: ForwardableMessage, trigger: HTMLElement) => {
                      forwardAnchor.current = trigger;
                      setForwardingMessage(m);
                    }}
                    // The call you are on, as the mockup-02 shelf pinned to the
                    // composer's top edge (see "The call, in the conversation
                    // it belongs to").
                    dock={chatCallShelf}
                    composer={
                      <ChatColumnSurface mode={composerMode} working={conversationWorking}>
                      <div className="flex flex-col gap-1.5">
                        {replyTo && (
                          <QuoteBlock quote={replyTo} onDismiss={() => setReplyTo(null)} />
                        )}
                        {/* A send while the socket is down USED TO VANISH.
                            `chat.send` handed the frame to the gateway bridge,
                            which drops it when there is no open socket: no error,
                            no queue, no retry — and the composer had already
                            cleared itself, so the words were gone with nothing
                            anywhere saying so. Verified in the browser: take the
                            connection down from the header, send, reconnect — the
                            message never appeared, never arrived, and never came
                            back.
    
                            `useChat` now holds those sends and flushes them on
                            reconnect; this says so, because a message that has not
                            gone anywhere yet is exactly the thing a sender needs
                            told. Disabling the composer instead was the first
                            attempt and it was WORSE: RichChatComposer rebuilds its
                            editor whenever `disabled` or `placeholder` changes
                            (they are in the useEditor deps), so freezing it threw
                            away whatever was half-written. Do not pass either of
                            those dynamically until that is fixed in the library. */}
                        {(!connected || chat.pendingCount > 0) && (
                          <Banner variant="warning" data-testid="composer-offline">
                            {chat.pendingCount > 0
                              ? `${chat.pendingCount === 1 ? 'A message is' : `${chat.pendingCount} messages are`} waiting — they will send when the connection is back.`
                              : connectionState === 'disconnected'
                                ? 'You are disconnected. Anything you send now is held until the connection is back.'
                                : 'Reconnecting. Anything you send now is held until the connection is back.'}
                          </Banner>
                        )}
                        {/* The placeholder is CONSTANT, and that is load-bearing.
                            It used to read `Reply to ${replyTo.author}…`, which
                            looks like a nicety and was in fact destroying work:
                            RichChatComposer builds its Tiptap extension list from
                            the placeholder and passes that list to `useEditor`'s
                            dependency array, so every placeholder change tears the
                            editor down and rebuilds it empty. Verified in the
                            browser — type a sentence, click Reply on a message,
                            and the sentence is gone.
    
                            The QuoteBlock directly above already names who is
                            being replied to, so nothing is lost by saying it once.
                            The library-side fix (keep the editor, update the
                            placeholder in place) is in ui-components source. */}
                        <RichChatSurface
                          key={activeChannel ?? ''}
                          channel={activeChannel ?? ''}
                          draft={conversationDraft.draft}
                          onDraftChange={(next, previous) => workGraphWorkspace.updateDraft(activeChannel ?? '', next, previous)}
                          disabled={conversationDraft.sending}
                          onSendingChange={(sending) => workGraphWorkspace.setSending(activeChannel ?? '', sending)}
                          memberIds={membership.memberIds}
                          onMentionNonMember={(id) => {
                            // In a one-to-one DM there is nothing to add them TO:
                            // a group conversation with the three of you starts.
                            if (isOneToOneDm && activeChannel) {
                              void handlePick([...(dmChannelMembers(activeChannel) ?? []).filter((m) => m !== identity.userId), id]);
                              return;
                            }
                            openAddToChat([id]);
                          }}
                          commands={composerCommands}
                          onCommand={runPickedCommand}
                          onSend={sendAndRefresh}
                          // One chip per reference, saying WHAT it points at —
                          // "Sprint review · v2 · Slide 4" — rather than a
                          // count, in the composer's own reference row above
                          // the editor. It used to ride `toolbarExtras`, which
                          // is a strip of icon-sized controls: at the chat
                          // column's width the chip truncated to "Sprint
                          // revie…" and overhung the graph beside it.
                          //
                          // The labels are held locally beside the reference;
                          // the reference itself goes on the wire opaque, so
                          // each reader resolves it against their own access.
                          references={draftWorkReferences}
                          onRemoveReference={removeDraftWorkReference}
                          // Referring to a page that already exists is a
                          // message, so the control lives in the composer's
                          // toolbar with attach and emoji — not as a loose
                          // pill under it. Offered only where documents exist.
                          // A loop that is still running after its lab pane
                          // closes has to stay ONE press away, or the button reads as
                          // "abandon it". `ChatLabPill` is the library's own
                          // one-line form of the lab's status line — the same
                          // dot, the same budget maths — and it rides the
                          // toolbar because that is the composer slot that
                          // takes a node rather than a label (`references` is
                          // a row of text chips, see `ComposerReferences`).
                          // MODES. `onModeChange` is the opt-in; without it
                          // the composer renders exactly what it rendered
                          // before. Agent mode needs nothing else here — the
                          // composer rewrites the draft to `/agent <text>` and
                          // it arrives through `onSend` on the existing
                          // command path, which is the whole point of doing it
                          // that way rather than adding a second send.
                          mode={composerMode}
                          onModeChange={setComposerMode}
                          modes={CHAT_COMPOSER_MODES}
                          processes={composerProcesses}
                          modePlaceholders={{
                            agent: 'Tell the agent what to do… (budget and model in the status line)',
                          }}
                          onQuickOpen={quickOpen?.open}
                          sendOptions={composerSendOptions}
                          onSendOption={onComposerSendOption}
                          toolbarExtras={(docsDomain || labLoopPill) ? (
                            <>
                              {labLoopPill}
                              {docsDomain ? (
                                <IconButton
                                  aria-label="Share a document"
                                  title="Share a document"
                                  variant="ghost"
                                  size="sm"
                                  icon={<DocumentIcon size={14} />}
                                  onClick={(e) => { shareDocAnchor.current = e.currentTarget; setShareDocOpen(true); }}
                                  data-testid="share-document-open"
                                />
                              ) : null}
                            </>
                          ) : undefined}
                        />
                      </div>
                      </ChatColumnSurface>
                    }
                  />
                  {/* The app's own viewer for a `/deck --preview` slide. The
                      bytes are markup the server rendered and handed back in
                      the card — there is no URL a new tab could open. */}
                  <ImageLightbox
                    images={deckPreviewImage ? [deckPreviewImage] : []}
                    openIndex={deckPreviewImage ? 0 : null}
                    onClose={() => setDeckPreviewImage(null)}
                  />
                  <ConfirmDialog
                    open={renameSlug !== null}
                    title="Rename this channel"
                    confirmLabel={renameBusy ? 'Renaming…' : 'Rename'}
                    confirmDisabled={renameBusy || !renameDraft.trim()}
                    onConfirm={() => { void submitRename(); }}
                    onCancel={() => setRenameSlug(null)}
                  >
                    <label htmlFor="rename-channel-name" className="mb-1 block text-sm text-text-primary">
                      Name
                    </label>
                    <Input
                      id="rename-channel-name"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value.slice(0, 100))}
                      placeholder="Channel name"
                      maxLength={100}
                      data-testid="rename-channel-input"
                    />
                    {/* The address does not move. Teams and Slack both keep
                        the slug when the name changes, and so does the server
                        — `updateRoom` is keyed by roomId and its update
                        expression has no `slug` field — so every link anyone
                        already holds keeps working. Said out loud because
                        "will this break the URL I shared?" is the reason
                        people do not press Rename. */}
                    <p className="mt-2 mb-0 text-xs text-text-tertiary" data-testid="rename-channel-note">
                      Links to #{renameSlug} keep working — only the name changes.
                    </p>
                  </ConfirmDialog>
                  <ConfirmDialog
                    open={sectionChannel !== null}
                    title="Move to a section"
                    confirmLabel={sectionDraft.trim() ? 'Move' : 'Remove from section'}
                    onConfirm={submitSection}
                    onCancel={() => setSectionChannel(null)}
                  >
                    <label htmlFor="conversation-section-name" className="mb-1 block text-sm text-text-primary">
                      Section
                    </label>
                    <Input
                      id="conversation-section-name"
                      value={sectionDraft}
                      onChange={(e) => setSectionDraft(e.target.value.slice(0, 60))}
                      placeholder="Work, Reading, Squad…"
                      maxLength={60}
                      list="conversation-sections"
                      data-testid="conversation-section-input"
                    />
                    {/* The headings already in use, offered rather than asked
                        for: the second thread you file belongs in a section
                        that exists, and retyping it from memory is how you end
                        up with "Work" and "work". */}
                    <datalist id="conversation-sections">
                      {existingSections.map((name) => <option key={name} value={name} />)}
                    </datalist>
                    <p className="mt-2 mb-0 text-xs text-text-tertiary" data-testid="conversation-section-note">
                      Only you see this. Clear the box to move it back to the default groups.
                    </p>
                  </ConfirmDialog>
                  <AddToChatDialog
                    open={addToChat.open}
                    anchor={addToChatAnchor}
                    conversationName={activeChannel ? `#${nameOfChannel(activeChannel)}` : 'this chat'}
                    people={addToChatPeople}
                    preselectedIds={addToChat.preselected}
                    onAdd={async (userIds, history) => {
                      await membership.addMembers(userIds, history, Object.fromEntries(userIds.map((id) => [id, people.find((p) => p.userId === id)?.displayName ?? id])));
                      toastApi?.toast(`Added ${userIds.length === 1 ? 'them' : `${userIds.length} people`} to the chat.`, { type: 'success' });
                    }}
                    onClose={closeAddToChat}
                    data-testid="add-to-chat"
                  />
                  <RecordingExpiryDialog
                    open={expiryRecordingId !== null}
                    expiresAt={expiryRecordingId ? (recordingCards.detailFor(expiryRecordingId)?.expiresAt ?? stampedRecordingExpiry(chat.messages, expiryRecordingId)) : undefined}
                    onSave={saveRecordingExpiry}
                    onClose={() => setExpiryRecordingId(null)}
                  />
              </WrappedConversationSurface>
              </>
                }
            secondary={workGraphExpanded ? null : sidePane}
          />
          </div>
          {workGraphExpanded && (
            <div className="absolute inset-0 flex min-h-0 flex-col bg-surface" data-testid="work-graph-full-panel">
              {sidePane}
            </div>
          )}
          </div>
        ) : (
          /* A link that opens nothing has to say so — silence here reads as a
             broken page rather than a refused destination. */
          <EmptyState
            icon={<span className="text-3xl" aria-hidden="true">💬</span>}
            title={linkRefusal ?? 'Pick a conversation, or start a new one.'}
            testId="dm-empty-state"
          />
        )}
      </section>

      {/* Watching, not joining: near-realtime HLS. The viewer is a modal rather
          than a docked widget because watching is a whole-attention activity —
          unlike a call, which people keep in the corner while they work. */}
      <Modal
        open={watching}
        onClose={() => setWatching(false)}
        title={`Watching ${conversationName}`}
        // Modal's default is a 380px card — the size of a confirm prompt. The
        // stage inside asked for 90vw and simply overflowed it, so the viewer
        // opened as a narrow white strip with the video hanging out of its
        // right edge and "Nothing is being broadcast right now" cut off
        // mid-word. Watching is the whole-attention activity this modal exists
        // for; it gets a stage-sized card.
        maxWidth={1100}
        // Leaving must be a thing you can SEE.
        //
        // Modal renders no close control of its own, so the only ways out of a
        // full-bleed black video stage were Escape and a backdrop click — both
        // invisible, and the second one unlikely on a card this size. Closing
        // is what actually stops watching: the Modal unmounts its children, the
        // stage tears the HLS player down with them, and the viewer count stops
        // being polled.
        //
        // In the footer rather than in the stage's own `controls` slot because
        // that slot is hidden in exactly the states you most want to leave from
        // — ended, not-started, error.
        footer={(
          <Button variant="secondary" onClick={() => setWatching(false)} data-testid="watch-leave">
            Leave
          </Button>
        )}
      >
        {/* `w-full` fills the card the Modal now sizes, instead of picking a
            viewport width of its own and hoping the two agree. */}
        <div className="h-[60vh] w-full">
          <WrappedStreamStage
            channelArn={watchable.channelArn}
            mode="near-realtime"
            // The conversation IS the stream's chat. A viewer watching a room
            // with the room's own thread hidden behind the modal would be
            // reading a silent broadcast while people talk in the next tab —
            // and the ticker was sitting here unused.
            chatMessages={streamTicker}
            // Passed explicitly: the hook's fallback is realtime-modules'
            // LVSProvider, and this app mounts @connorhoehn/lvs-react's
            // provider instead. Without it the stage renders "none" — a
            // viewer staring at a placeholder while the stream is live.
            baseUrl={LVS_BASE_URL}
            title={conversationName}
            // Who is talking. Only ever a resolved person — see `broadcaster`.
            // Omitted rather than passed as undefined-with-a-key so the
            // stage's own "Audio only" wording is what shows when nobody has
            // been identified, instead of a blank where a name should be.
            speakerName={broadcaster?.name}
            speakerAvatarUrl={broadcaster?.avatarUrl}
            placeholder="Waiting for the stream…"
            // "Try again" retried the PLAYLIST, which is the wrong half when
            // the honest failure is that the broadcast moved or is not up yet:
            // re-fetching a dead manifest fails the same way forever. This
            // re-asks platform-api which channel — if any — is live, so the
            // control recovers the actual state instead of the last one.
            onRetry={watchable.refresh}
            // Spread, never `?? 0`: null is "nobody counted" and 0 is a
            // counted empty house, and the stage renders no badge for the
            // first and "0 watching" for the second. Collapsing them would
            // hide exactly the failure worth catching — this count was
            // structurally absent until now.
            {...(viewerCount === null ? {} : { viewerCount })}
          />
        </div>
      </Modal>

      {/* Page-level, not inside the conversation branch: these open from the
          rail, which is there whatever the pane is showing. */}
      <CreateTeamDialog
        open={createTeamOpen}
        anchor={createTeamAnchor}
        // To the RIGHT of the rail, not over it: a 320px panel right-aligned
        // to a + at the rail's edge covers the very list it is adding to.
        placement="right"
        onCreate={async (input) => {
          const team = await teamsApi.createTeam(input);
          const first = team.channels[0];
          if (first) handleSelect(channelOf(first));
          toastApi?.toast(`${team.name} is yours. Add people and channels from its menu.`, { type: 'success' });
        }}
        onClose={() => setCreateTeamOpen(false)}
        data-testid="create-team"
      />
      <CreateChannelDialog
        open={createChannelFor !== null}
        anchor={createChannelAnchor}
        placement="right"
        teamName={
          createChannelFor === STANDALONE_CHANNEL
            ? 'Not in a team'
            : (teamsApi.teams.find((t) => t.teamId === createChannelFor)?.name ?? 'this team')
        }
        onCreate={async (input) => {
          if (!createChannelFor) return;
          if (createChannelFor === STANDALONE_CHANNEL) {
            const rooms = hangout?.hangoutRooms;
            if (!rooms) throw new Error('Channels need the hangout service, which is not connected right now.');
            const room = await rooms.createRoom({
              name: input.name,
              description: input.description,
              visibility: input.privacy === 'private' ? 'private' : 'org',
            });
            handleSelect(`room:${room.slug}`);
            return;
          }
          const channel = await teamsApi.createChannel(createChannelFor, input);
          handleSelect(channelOf(channel));
        }}
        onClose={() => setCreateChannelFor(null)}
        data-testid="create-channel"
      />

      {/* Anchored at the + that asked for it, like every other create in this
          rail. MULTI, not single: the one-click version could only ever
          produce `chat:dm:<you>:<them>`, so a group conversation — which this
          stack supports end to end (canonical sorted channel names,
          server-side membership, a hashed fallback once the name outgrows 100
          chars) — had no way in. The cost is one extra click for the common
          two-person case; the alternative was a whole conversation shape
          nobody could reach.

          One honest limit, and it is not this page's to fix: the gateway's
          conversations index is written from the members it can PARSE out of
          the channel name, so a group large enough to become
          `chat:dmg:<sha1>` is never indexed and will not be in the rail after
          a reload. Every member of the dev directory together is 81
          characters, so nothing the picker can build crosses that line
          today — but a real directory would. */}
      <NewChatDialog
        open={pickerOpen}
        anchor={newChatAnchor}
        candidates={pickerCandidates}
        error={pickerError}
        onStart={(userIds) => { void handlePick(userIds); }}
        onClose={() => { setPickerOpen(false); setPickerError(null); }}
        data-testid="dm-people-picker"
      />

      {/* The green room. Nothing has been published and nobody has been told
          at this point — Cancel leaves no trace, which is the whole property
          the one-click press did not have. */}
      <Modal
        open={preflight}
        onClose={() => setPreflight(false)}
        // The shell already carries "Before you go live" as its `eyebrow` and
        // names the channel in its one heading block — a `title` here would be
        // the repetition the redesign removed. `ariaLabel` keeps the
        // dialog's accessible name without rendering a visible title bar.
        // `rawChildren` skips Modal's default text-sm/text-secondary wrapper
        // div, which would otherwise impose its own font size/color on the
        // shell's hero preview and side panel instead of letting the shell
        // own its full layout.
        ariaLabel="Before you go live"
        rawChildren
        // Wide enough for the 16:9 hero preview to sit beside the join
        // column and device panel without either getting cramped — the
        // default 380px modal width was sized for form dialogs, not a
        // green room.
        maxWidth={960}
        data-testid="go-live-prejoin"
      >
        <HangoutPreJoinShell
          eyebrow="Before you go live"
          channelName={`#${activeChannel ? nameOfChannel(activeChannel) : ''}`}
          localIdentity={{
            displayName: identity.displayName,
            avatarSrc: peopleById.get(identity.userId)?.avatarUrl,
          }}
          previewStream={preflightCam.stream}
          permission={preflightCam.permission}
          permissionMessage={preflightCam.errorMessage}
          audioEnabled={preflightCam.audioEnabled}
          videoEnabled={preflightCam.videoEnabled}
          onToggleAudio={preflightCam.toggleAudio}
          onToggleVideo={preflightCam.toggleVideo}
          onRetryPermission={preflightCam.retry}
          // The mic/camera/speaker picker the Teams-style green room puts on
          // the preview itself. Picking a camera re-acquires the preview, so
          // the choice is visible before anyone else sees it.
          devicesSlot={<DeviceSettingsPanel value={devicePreferences} onChange={setDevicePreferences} />}
          devicesOpen={devicesOpen}
          onToggleDevices={setDevicesOpen}
          // Named for what the press does, not for joining a call — this is
          // the last moment before an audience, and "Join now" hides that.
          joinLabel="Go live"
          // The shell defaults to disabling Join until the CAMERA is granted,
          // which is right for a video hangout and wrong here: these rooms can
          // be audio-only, a broadcaster may have no camera at all, and an
          // audio broadcast is a real broadcast. Refusing to go live over a
          // missing camera would be a worse control than the unconfirmed click
          // this replaces. The pre-flight is here to let someone CHECK, not to
          // hold the door shut — the permission card still says what is wrong.
          joinDisabled={false}
          // The audience, and the message, said once more where the decision
          // is actually made.
          subtitleOverride={`Everyone in #${activeChannel ? nameOfChannel(activeChannel) : ''} will be told, and can watch.`}
          onJoin={confirmGoLive}
          onCancel={() => setPreflight(false)}
          data-testid="go-live-prejoin-shell"
        />
      </Modal>

      {/* Rendered page-level but ANCHORED to the message's Forward button:
          a dialog parented to the message row would unmount the moment that
          row left the window, while the anchor ref survives — and
          `InlinePopover` re-measures it on every scroll, so the panel rides
          along with the message instead of being stranded mid-screen. */}
      <ForwardMessageDialog
        open={forwardingMessage !== null}
        anchor={forwardAnchor}
        onClose={() => { setForwardingMessage(null); forwarder.clearError(); }}
        // The rail's own rows — every conversation this person is in, which
        // is the set the gateway will accept a send into. See the dialog.
        destinations={items}
        originChannel={activeChannel}
        originLabel={activeChannel ? conversationName : undefined}
        messageId={forwardingMessage?.id ?? ''}
        author={forwardingMessage?.displayName ?? 'Unknown'}
        preview={forwardingMessage?.content ?? ''}
        forwarding={forwarder.forwarding}
        error={forwarder.error}
        onPick={async (channel) => {
          const message = forwardingMessage;
          if (!message) return;
          const destination = items.find((it) => it.channel === channel);
          const label = destination ? conversationTitle(destination) : nameOfChannel(channel);
          const ok = await forwarder.forward(
            {
              messageId: message.id ?? '',
              channel: activeChannel ?? '',
              channelLabel: activeChannel ? conversationName : undefined,
              author: message.displayName ?? 'Unknown',
              authorUserId: message.userId,
              text: message.content,
              timestamp: message.timestamp,
            },
            { channel, label },
          );
          // Only on the gateway's own echo. A dialog that closes on the click
          // reports a success it has no evidence for — the exact failure the
          // ack-wait in `useForwardMessage` exists to catch.
          if (!ok) return;
          setForwardingMessage(null);
          toastApi?.toast(`Forwarded to ${label}.`, { type: 'success' });
        }}
        data-testid="forward-message"
      />

      <ShareDocumentPicker
        open={shareDocOpen}
        onClose={() => setShareDocOpen(false)}
        anchor={shareDocAnchor}
        documents={shareableDocuments}
        conversationName={conversationName}
        onPick={shareDocumentHere}
      />

      {/* ⌘K. Mounted at the page root so the shortcut works from anywhere on
          it, not only from inside the composer whose hint advertises it. */}
      <QuickOpenPalette commands={quickOpenCommands} onReady={onQuickOpenReady} />
    </ViewportFillRegion>
  );
}

export default MessagesPage;
