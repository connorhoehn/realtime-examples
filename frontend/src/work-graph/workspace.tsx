import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ComposedMessage, ComposerMode } from '@connorhoehn/ui-components/social/rich-composer';
import type { WorkActivityView, WorkActivityWindow } from '@connorhoehn/ui-components/graph';
import type { WorkReferenceLabels } from './references';
import type { WorkGraphSelection, WorkGraphViewport, WorkReference } from './contracts';
import { DEFAULT_WORK_GRAPH_VIEWPORT } from './state';

export type ConversationDraft = Pick<ComposedMessage, 'html' | 'files' | 'command'>;

/**
 * A card only its author can see, held for a conversation they are not
 * currently looking at.
 *
 * There is no hidden message on the wire and this does not invent one. A
 * private Ask answer is exactly the app's existing `holdPrivateRun` card —
 * "Only you can see this", posted only if the reader chooses to — and the only
 * new thing here is WHERE it is created: the Recordings page, a route away
 * from the conversation it belongs to. So it waits above the router, keyed by
 * channel, until that conversation is next on screen.
 */
export interface HeldPrivateCard {
  id: string;
  channel: string;
  text: string;
  metadata: Record<string, unknown>;
  note: string;
  createdAt: string;
}
export interface DraftReply { messageId: string; author: string; text: string; timestamp?: string }
interface ConversationState {
  draft?: ConversationDraft;
  sending: boolean;
  replyTo: DraftReply | null;
  /**
   * What the composer is for in THIS conversation.
   *
   * It belongs here rather than in the page's own state because the chat
   * column's whole appearance now follows it: leaving a conversation that is
   * in Agent mode and coming back to find it light again reads as the agent
   * having gone away. The page unmounts and remounts across navigation; the
   * mode a person chose should not.
   */
  composerMode: ComposerMode;
}
const EMPTY_CONVERSATION: ConversationState = { sending: false, replyTo: null, composerMode: 'chat' };
const EMPTY_HELD: readonly HeldPrivateCard[] = [];

export interface StoredGraphView {
  /** Carries the inspector's exact revision and anchor, not just the node id. */
  selection: WorkGraphSelection;
  viewport: WorkGraphViewport;
  /** Chosen time range and follow-now; null until the viewer or the tick sets one. */
  window: WorkActivityWindow | null;
  /** Effort focus and unfolded sources. Never written by a window change. */
  activityView: WorkActivityView | null;
}

interface WorkGraphWorkspaceValue {
  view(scopeKey: string, initialSelection: WorkGraphSelection): StoredGraphView;
  updateSelection(scopeKey: string, selection: WorkGraphSelection): void;
  updateViewport(scopeKey: string, viewport: WorkGraphViewport): void;
  updateWindow(scopeKey: string, window: WorkActivityWindow): void;
  updateActivityView(scopeKey: string, activityView: WorkActivityView): void;
  pendingReferences: WorkReference[];
  conversationState(channel: string): ConversationState;
  updateDraft(channel: string, draft: ConversationDraft, previous: ConversationDraft | undefined): void;
  setSending(channel: string, sending: boolean): void;
  setReply(channel: string, reply: DraftReply | null): void;
  clearReply(channel: string, expected: DraftReply | null): void;
  /** Remember the composer's mode for one conversation. */
  setComposerMode(channel: string, composerMode: ComposerMode): void;
  selectConversation(channel: string | null): void;
  addReference(reference: WorkReference, channel?: string | null, labels?: WorkReferenceLabels): void;
  /** Remove one chip from a draft. The wire reference is unchanged by this. */
  removeReference(reference: WorkReference, channel?: string | null): void;
  /** Viewer-local chip text for a pending reference; never sent with it. */
  referenceLabels(reference: WorkReference): WorkReferenceLabels | undefined;
  /** Clear only the captured sent references when supplied; retain newer additions. */
  clearReferences(channel?: string | null, sent?: WorkReference[]): void;
  /** Private cards awaiting a conversation, newest last. */
  privateCards(channel: string): readonly HeldPrivateCard[];
  holdPrivateCard(card: HeldPrivateCard): void;
  releasePrivateCard(channel: string, id: string): void;
}

const WorkGraphWorkspaceContext = createContext<WorkGraphWorkspaceValue | null>(null);

function referenceKey(reference: WorkReference): string {
  return JSON.stringify([
    reference.personId,
    reference.day,
    reference.timezone,
    reference.sessionId ?? null,
    reference.target.kind,
    reference.target.id,
  ]);
}

/** Route-level and embedded hosts reuse the authenticated application's store. */
export function WorkGraphWorkspaceProvider({ children }: { children: ReactNode }) {
  const parent = useContext(WorkGraphWorkspaceContext);
  return parent ? <>{children}</> : <WorkspaceStore>{children}</WorkspaceStore>;
}

function WorkspaceStore({ children }: { children: ReactNode }) {
  const [views, setViews] = useState<Record<string, StoredGraphView>>({});
  const [conversations, setConversations] = useState<Record<string, ConversationState>>({});
  const [conversation, selectConversation] = useState<string | null>(null);
  const [references, setReferences] = useState<Record<string, WorkReference[]>>({});
  const [labels, setLabels] = useState<Record<string, WorkReferenceLabels>>({});
  const [held, setHeld] = useState<Record<string, HeldPrivateCard[]>>({});
  const pendingReferences = references[conversation ?? ''] ?? [];

  /**
   * The selection a link arrived with, remembered per scope.
   *
   * Without it, the FIRST write of any other field — a viewport nudge, the
   * follow-now tick — created the stored entry with `selection: null` and the
   * URL's selection vanished, taking the open detail pane with it. The link
   * said which node to show; nothing else here is entitled to forget that.
   */
  const linkSelections = useRef<Record<string, WorkGraphSelection>>({});
  const view = useCallback((scopeKey: string, initialSelection: WorkGraphSelection): StoredGraphView => {
    if (!(scopeKey in linkSelections.current)) linkSelections.current[scopeKey] = initialSelection;
    return views[scopeKey] ?? {
      selection: initialSelection,
      viewport: DEFAULT_WORK_GRAPH_VIEWPORT,
      window: null,
      activityView: null,
    };
  }, [views]);
  // One patch for every field, so a follow-now tick can never drop the effort
  // focus a viewer chose — a whole class of "the canvas keeps refitting" bugs.
  const patchView = useCallback((scopeKey: string, patch: Partial<StoredGraphView>) => {
    setViews((current) => ({
      ...current,
      [scopeKey]: {
        // An existing entry's selection is authoritative even when it is
        // null — clearing one is a real choice. The link's selection only
        // seeds an entry that does not exist yet.
        selection: scopeKey in current
          ? current[scopeKey].selection
          : (linkSelections.current[scopeKey] ?? null),
        viewport: current[scopeKey]?.viewport ?? DEFAULT_WORK_GRAPH_VIEWPORT,
        window: current[scopeKey]?.window ?? null,
        activityView: current[scopeKey]?.activityView ?? null,
        ...patch,
      },
    }));
  }, []);
  const updateSelection = useCallback((scopeKey: string, selection: WorkGraphSelection) => {
    patchView(scopeKey, { selection });
  }, [patchView]);
  const updateViewport = useCallback((scopeKey: string, viewport: WorkGraphViewport) => {
    patchView(scopeKey, { viewport });
  }, [patchView]);
  const updateWindow = useCallback((scopeKey: string, window: WorkActivityWindow) => {
    patchView(scopeKey, { window });
  }, [patchView]);
  const updateActivityView = useCallback((scopeKey: string, activityView: WorkActivityView) => {
    patchView(scopeKey, { activityView });
  }, [patchView]);
  const addReference = useCallback((
    reference: WorkReference,
    channel = conversation,
    referenceLabelsFor?: WorkReferenceLabels,
  ) => {
    if (referenceLabelsFor) {
      setLabels((current) => ({ ...current, [referenceKey(reference)]: referenceLabelsFor }));
    }
    setReferences((current) => {
      const key = channel ?? '';
      const pending = current[key] ?? [];
      return pending.some((item) => referenceKey(item) === referenceKey(reference))
        ? current
        : { ...current, [key]: [...pending, reference] };
    });
  }, [conversation]);
  const removeReference = useCallback((reference: WorkReference, channel = conversation) => {
    setReferences((current) => {
      const key = channel ?? '';
      return { ...current, [key]: (current[key] ?? []).filter((item) => referenceKey(item) !== referenceKey(reference)) };
    });
  }, [conversation]);
  const referenceLabels = useCallback(
    (reference: WorkReference) => labels[referenceKey(reference)],
    [labels],
  );
  const clearReferences = useCallback((channel = conversation, sent?: WorkReference[]) => {
    setReferences((current) => {
      const key = channel ?? '';
      const sentIds = sent ? new Set(sent.map(referenceKey)) : null;
      return { ...current, [key]: sentIds ? (current[key] ?? []).filter((item) => !sentIds.has(referenceKey(item))) : [] };
    });
  }, [conversation]);

  const privateCards = useCallback((channel: string) => held[channel] ?? EMPTY_HELD, [held]);
  const holdPrivateCard = useCallback((card: HeldPrivateCard) => {
    setHeld((current) => {
      const pending = current[card.channel] ?? [];
      return pending.some((item) => item.id === card.id)
        ? current
        : { ...current, [card.channel]: [...pending, card] };
    });
  }, []);
  const releasePrivateCard = useCallback((channel: string, id: string) => {
    setHeld((current) => ({ ...current, [channel]: (current[channel] ?? []).filter((item) => item.id !== id) }));
  }, []);

  const conversationState = useCallback((channel: string) => conversations[channel] ?? EMPTY_CONVERSATION, [conversations]);
  const updateDraft = useCallback((channel: string, draft: ConversationDraft, previous: ConversationDraft | undefined) => {
    setConversations((current) => {
      const state = current[channel] ?? EMPTY_CONVERSATION;
      return state.draft === previous ? { ...current, [channel]: { ...state, draft } } : current;
    });
  }, []);
  const setSending = useCallback((channel: string, sending: boolean) => {
    setConversations((current) => ({ ...current, [channel]: { ...(current[channel] ?? EMPTY_CONVERSATION), sending } }));
  }, []);
  const setReply = useCallback((channel: string, replyTo: DraftReply | null) => {
    setConversations((current) => ({ ...current, [channel]: { ...(current[channel] ?? EMPTY_CONVERSATION), replyTo } }));
  }, []);
  const clearReply = useCallback((channel: string, expected: DraftReply | null) => {
    setConversations((current) => current[channel]?.replyTo === expected
      ? { ...current, [channel]: { ...current[channel], replyTo: null } } : current);
  }, []);
  const setComposerMode = useCallback((channel: string, composerMode: ComposerMode) => {
    setConversations((current) => (current[channel]?.composerMode === composerMode
      ? current
      : { ...current, [channel]: { ...(current[channel] ?? EMPTY_CONVERSATION), composerMode } }));
  }, []);

  const value = useMemo<WorkGraphWorkspaceValue>(() => ({
    view,
    updateSelection,
    updateViewport,
    updateWindow,
    updateActivityView,
    pendingReferences,
    conversationState, updateDraft, setSending, setReply, clearReply, setComposerMode,
    selectConversation,
    addReference,
    removeReference,
    referenceLabels,
    clearReferences,
    privateCards,
    holdPrivateCard,
    releasePrivateCard,
  }), [privateCards, holdPrivateCard, releasePrivateCard, view, updateSelection, updateViewport, updateWindow, updateActivityView, pendingReferences, addReference, removeReference, referenceLabels, clearReferences, conversationState, updateDraft, setSending, setReply, clearReply, setComposerMode]);

  return <WorkGraphWorkspaceContext.Provider value={value}>{children}</WorkGraphWorkspaceContext.Provider>;
}

export function useWorkGraphWorkspace(): WorkGraphWorkspaceValue {
  const value = useContext(WorkGraphWorkspaceContext);
  if (!value) throw new Error('useWorkGraphWorkspace must be used inside WorkGraphWorkspaceProvider');
  return value;
}
