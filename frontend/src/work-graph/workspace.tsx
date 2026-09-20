import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { ComposedMessage } from '@connorhoehn/ui-components/social/rich-composer';
import type { WorkGraphSelection, WorkGraphViewport, WorkReference } from './contracts';
import { DEFAULT_WORK_GRAPH_VIEWPORT } from './state';

export type ConversationDraft = Pick<ComposedMessage, 'html' | 'files' | 'command'>;
export interface DraftReply { messageId: string; author: string; text: string; timestamp?: string }
interface ConversationState { draft?: ConversationDraft; sending: boolean; replyTo: DraftReply | null }
const EMPTY_CONVERSATION: ConversationState = { sending: false, replyTo: null };

interface StoredGraphView {
  selection: WorkGraphSelection;
  viewport: WorkGraphViewport;
}

interface WorkGraphWorkspaceValue {
  view(scopeKey: string, initialSelection: WorkGraphSelection): StoredGraphView;
  updateSelection(scopeKey: string, selection: WorkGraphSelection): void;
  updateViewport(scopeKey: string, viewport: WorkGraphViewport): void;
  pendingReferences: WorkReference[];
  conversationState(channel: string): ConversationState;
  updateDraft(channel: string, draft: ConversationDraft, previous: ConversationDraft | undefined): void;
  setSending(channel: string, sending: boolean): void;
  setReply(channel: string, reply: DraftReply | null): void;
  clearReply(channel: string, expected: DraftReply | null): void;
  selectConversation(channel: string | null): void;
  addReference(reference: WorkReference, channel?: string | null): void;
  /** Clear only the captured sent references when supplied; retain newer additions. */
  clearReferences(channel?: string | null, sent?: WorkReference[]): void;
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
  const pendingReferences = references[conversation ?? ''] ?? [];

  const view = useCallback((scopeKey: string, initialSelection: WorkGraphSelection): StoredGraphView => (
    views[scopeKey] ?? { selection: initialSelection, viewport: DEFAULT_WORK_GRAPH_VIEWPORT }
  ), [views]);
  const updateSelection = useCallback((scopeKey: string, selection: WorkGraphSelection) => {
    setViews((current) => ({
      ...current,
      [scopeKey]: {
        ...current[scopeKey],
        selection,
        viewport: current[scopeKey]?.viewport ?? DEFAULT_WORK_GRAPH_VIEWPORT,
      },
    }));
  }, []);
  const updateViewport = useCallback((scopeKey: string, viewport: WorkGraphViewport) => {
    setViews((current) => ({
      ...current,
      [scopeKey]: {
        ...current[scopeKey],
        selection: current[scopeKey]?.selection ?? null,
        viewport,
      },
    }));
  }, []);
  const addReference = useCallback((reference: WorkReference, channel = conversation) => {
    setReferences((current) => {
      const key = channel ?? '';
      const pending = current[key] ?? [];
      return pending.some((item) => referenceKey(item) === referenceKey(reference))
        ? current
        : { ...current, [key]: [...pending, reference] };
    });
  }, [conversation]);
  const clearReferences = useCallback((channel = conversation, sent?: WorkReference[]) => {
    setReferences((current) => {
      const key = channel ?? '';
      const sentIds = sent ? new Set(sent.map(referenceKey)) : null;
      return { ...current, [key]: sentIds ? (current[key] ?? []).filter((item) => !sentIds.has(referenceKey(item))) : [] };
    });
  }, [conversation]);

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

  const value = useMemo<WorkGraphWorkspaceValue>(() => ({
    view,
    updateSelection,
    updateViewport,
    pendingReferences,
    conversationState, updateDraft, setSending, setReply, clearReply,
    selectConversation,
    addReference,
    clearReferences,
  }), [view, updateSelection, updateViewport, pendingReferences, addReference, clearReferences, conversationState, updateDraft, setSending, setReply, clearReply]);

  return <WorkGraphWorkspaceContext.Provider value={value}>{children}</WorkGraphWorkspaceContext.Provider>;
}

export function useWorkGraphWorkspace(): WorkGraphWorkspaceValue {
  const value = useContext(WorkGraphWorkspaceContext);
  if (!value) throw new Error('useWorkGraphWorkspace must be used inside WorkGraphWorkspaceProvider');
  return value;
}
