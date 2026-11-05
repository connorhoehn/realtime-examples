// useAllDocumentsComposer — the composer pinned under the All documents list
// (PLAN WS-K, lane L3; the mockup's bottom card). The look is ui-components'
// `ContextComposer` with a `search` context (agent only: the one composer
// every page uses, a 42 px idle row that expands to the card on focus); this
// hook is the app half, and `AllDocumentsComposer` below mounts the two:
//
//   <ContextComposer context={ALL_DOCUMENTS_CONTEXT} {...useAllDocumentsComposer(…)} />
//
// What it holds is the viewer's PROMPT CONTEXT (ui-components
// `usePromptContext`): the documents gathered from the list — by a row's
// "Add", by dragging a row onto the card, or from the "+" chip's search. They
// show as the composer's chips (on the idle row too); a drop lands on the
// idle row as well as the card.
//
// What Send does is always a pipeline, never a model call from the page
// ("pipelines drive the actual changes"): `/workflow presentation-deck
// <instruction>` with N documents
//   1. creates the new presentation the run will write into (the same
//      `createPresentationRow` as New document → Presentation),
//   2. saves a RUN DRAFT on it — `PUT /documents/:id/run-drafts/:draftId`
//      `{ pipelineId, instruction, sources: [{kind:'document', id} × N] }`;
//      the server read-checks every source as the caller and refuses the
//      whole draft naming any it cannot read,
//   3. opens that deck with its Run draft pane, where the estimate shows and
//      Dispatch starts the run (the draft path every page uses).
// The deck is PROVISIONAL until its first revision: abandoned, it is reaped
// by the platform's sweep leader after its TTL (platform provisionalDecks.ts).
// The `presentation-deck` pipeline (platform-api) re-checks each source as
// the requester, reads them all, drafts one deck through the model gate's
// deck pool and cites every source on its Sources slide.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Banner } from '@connorhoehn/ui-components/shared';
import { PromptContextPicker } from '@connorhoehn/ui-components/social';
import {
  usePromptContext,
  readPromptContextDrag,
  PROMPT_CONTEXT_DRAG_TYPE,
  PROMPT_CONTEXT_LIMIT,
  type PromptContextItem,
} from '@connorhoehn/ui-components/hooks';
import {
  ContextComposer,
  type ComposedMessage,
  type ComposerContext,
  type ComposerWorkflow,
  type ContextComposerProps,
  type RichChatComposerHandle,
  type RichChatDraft,
} from '@connorhoehn/ui-components/social/rich-composer';
import { usePipelineCatalog, putRunDraft } from '@connorhoehn/realtime-modules/client';
import type { RunDraftPutBody } from '@connorhoehn/realtime-modules/client/documents';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import {
  WORKFLOW_TRIGGER,
  parseWorkflowDraft,
  withWorkflowLine,
  workflowChoices,
  workflowCommand,
  type WorkflowChoice,
} from '../../chat/commands/workflowCommand';
import { useDocumentsTransport } from './brief/useBriefSections';
import { useDocumentAsideOptional } from './explorer/documentAside';
import { createPresentationRow } from './useCreatePresentation';
import type { DocumentInfo } from './DocumentListPage';

/** The Run draft pane's panel id (same as useDocumentComposer's). */
const RUN_DRAFT_PANEL_ID = 'run-draft';

/**
 * The pipelines this page can start: ones that build a NEW document from the
 * gathered sources. A pipeline that edits an open document (deck-revise, the
 * page agent) has nothing to edit here.
 */
export const ALL_DOCUMENTS_WORKFLOWS: readonly string[] = ['presentation-deck'];

/** What the All documents composer is attached to: an agent-only search surface. */
export const ALL_DOCUMENTS_CONTEXT: ComposerContext = { kind: 'search', id: 'all-documents', title: '' };

/**
 * Agent-mode placeholder. Empty, it carries what the old hint line above the
 * card said (drag documents in to use them together) — the idle row is one
 * line, and a hint above it would hold the card open.
 */
export function allDocumentsPlaceholder(count: number): string {
  if (count === 0) return 'Drag documents here to use them together, then /workflow to build from them…';
  return `/workflow to build something from ${count === 1 ? 'this document' : `these ${count} documents`}…`;
}

export interface UseAllDocumentsComposerOptions {
  idToken: string | null;
  /** The "+" chip's search — the same documents the list searches. */
  searchDocuments: (query: string) => Promise<readonly PromptContextItem[]> | readonly PromptContextItem[];
  /** Creates a gateway document (useDocuments().createDocument). */
  createDocument: Parameters<typeof createPresentationRow>[0]['createDocument'];
  /** Opens the new presentation (with its Run draft pane). */
  onOpenDocument: (doc: DocumentInfo) => void;
  apiBaseUrl?: string;
}

/** The `ContextComposer` props this hook owns. */
export type AllDocumentsComposerProps = Pick<ContextComposerProps,
  | 'onSend' | 'modePlaceholders' | 'submitLabel' | 'commands' | 'workflows' | 'onWorkflow' | 'draft' | 'onDraftChange'
  | 'composerRef' | 'references' | 'onRemoveReference' | 'referencesAction' | 'referenceDrop' | 'allowAttachments'
  | 'above' | 'working' | 'label'
>;

function newDraftId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function clip(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text;
}

export function useAllDocumentsComposer({
  idToken,
  searchDocuments,
  createDocument,
  onOpenDocument,
  apiBaseUrl = PLATFORM_API_URL,
}: UseAllDocumentsComposerOptions): AllDocumentsComposerProps {
  const ctx = usePromptContext();
  const transport = useDocumentsTransport();
  const catalog = usePipelineCatalog({ apiBaseUrl, idToken, transport, enabled: true });
  const aside = useDocumentAsideOptional();
  const [draft, setDraft] = useState<RichChatDraft | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choices = useMemo(
    () => workflowChoices(catalog.summaries.filter((s) => ALL_DOCUMENTS_WORKFLOWS.includes(s.id)), 'presentation'),
    [catalog.summaries],
  );
  const choicesRef = useRef<readonly WorkflowChoice[]>(choices);
  choicesRef.current = choices;
  const commands = useMemo(() => [workflowCommand(() => choicesRef.current, { loading: catalog.loading })], [catalog.loading]);

  // "Workflow ▾" writes the same command line the /workflow menu would.
  const composerRef = useRef<RichChatComposerHandle | null>(null);
  const focusAfterPick = useRef(false);
  useEffect(() => {
    if (!focusAfterPick.current) return;
    focusAfterPick.current = false;
    const handle = composerRef.current;
    if (handle?.editor && !handle.editor.isDestroyed) handle.editor.commands.focus('end');
    else handle?.focus();
  }, [draft]);
  const pickWorkflow = useCallback((choice: WorkflowChoice) => {
    focusAfterPick.current = true;
    setDraft((current) => ({
      html: withWorkflowLine(current?.html ?? '', choice),
      files: current?.files ?? [],
      command: { trigger: WORKFLOW_TRIGGER, argument: { id: choice.id, label: choice.label, ...(choice.hint ? { hint: choice.hint } : {}) } },
    }));
  }, []);
  const onWorkflow = useCallback((id: string) => {
    const choice = choicesRef.current.find((c) => c.id === id);
    if (choice) pickWorkflow(choice);
  }, [pickWorkflow]);
  // The `Workflow ⌄` rows. While the catalog loads, fails or has nothing that
  // builds from documents, one disabled row says so rather than the menu vanishing.
  const workflowRows = useMemo<ComposerWorkflow[]>(() => {
    if (choices.length > 0) return choices.map((choice) => ({ id: choice.id, label: choice.label, ...(choice.hint ? { description: choice.hint } : {}) }));
    const label = catalog.loading ? 'Loading pipelines…' : catalog.error ? `Pipelines unavailable — ${catalog.error}` : 'No pipeline builds from documents yet';
    return [{ id: 'pipelines-status', label, disabled: true }];
  }, [choices, catalog.loading, catalog.error]);

  const onSend = useCallback(async (message: ComposedMessage): Promise<boolean> => {
    setError(null);
    setNotice(null);
    const picked = message.command?.trigger === WORKFLOW_TRIGGER ? message.command.argument : draft?.command?.argument;
    const parsed = parseWorkflowDraft(message.text, choicesRef.current, picked ?? null);
    if (!parsed) { setError('Pick what to build — Workflow ▾ or /workflow — then say what it should say.'); return false; }
    if (!parsed.pipelineId) {
      setError(parsed.named ? `No pipeline called “${parsed.named}” builds from documents here.` : 'Pick a pipeline from Workflow ▾.');
      return false;
    }
    if (!parsed.instruction) { setError('Say what the pipeline should make, after the workflow.'); return false; }
    const sources = ctx.items;
    if (sources.length === 0) { setError('Add at least one document — drag a row here, press Add, or use +.'); return false; }
    if (!idToken) { setError('Sign in to prepare a run.'); return false; }
    setBusy(true);
    try {
      const doc = await createPresentationRow({ createDocument }, clip(parsed.instruction.split(/[.\n]/)[0]!.trim() || 'Presentation', 80));
      // `provisionalTarget`: the deck was created for this draft, so the
      // platform marks it provisional and the sweep leader reaps it if the
      // draft is abandoned before its first revision (NFR #235).
      const body: RunDraftPutBody & { provisionalTarget: true } = {
        pipelineId: parsed.pipelineId,
        instruction: parsed.instruction.slice(0, 4000),
        sources: sources.map((s) => ({ kind: 'document' as const, id: s.id })),
        provisionalTarget: true,
      };
      await putRunDraft(apiBaseUrl, idToken, doc.id, newDraftId(), body);
      setDraft({ html: '', files: [] });
      aside?.open(RUN_DRAFT_PANEL_ID);
      onOpenDocument(doc);
      return true;
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The run could not be prepared.');
      return false;
    } finally {
      setBusy(false);
    }
  }, [draft?.command?.argument, ctx.items, idToken, createDocument, apiBaseUrl, aside, onOpenDocument]);

  const onDrop = useCallback((dataTransfer: DataTransfer) => {
    const items = readPromptContextDrag(dataTransfer);
    let refused = 0;
    for (const item of items) if (!ctx.add(item)) refused += 1;
    setNotice(refused > 0 ? `A prompt takes at most ${PROMPT_CONTEXT_LIMIT} documents — ${refused} not added.` : null);
  }, [ctx]);

  const references = useMemo(() => ctx.items.map((item) => ({ id: item.id, label: item.title, title: item.title })), [ctx.items]);

  // Only while there is something to say: `above` holds the card open.
  const above: ReactNode = error || notice ? (
    <>
      {error && <Banner variant="error" onDismiss={() => setError(null)} data-testid="alldocs-composer-error">{error}</Banner>}
      {notice && <Banner variant="info" onDismiss={() => setNotice(null)} data-testid="alldocs-composer-notice">{notice}</Banner>}
    </>
  ) : undefined;

  return {
    onSend,
    // All three: the context's chat placeholder would otherwise be derived.
    modePlaceholders: { chat: '', agent: allDocumentsPlaceholder(ctx.items.length), terminal: '' },
    submitLabel: { agent: 'Send', chat: 'Send', terminal: 'Send' },
    commands,
    workflows: workflowRows,
    onWorkflow,
    draft,
    onDraftChange: setDraft,
    composerRef,
    references,
    onRemoveReference: (id: string) => { ctx.remove(id); },
    referencesAction: <PromptContextPicker search={searchDocuments} data-testid="alldocs-composer-add" />,
    referenceDrop: { types: [PROMPT_CONTEXT_DRAG_TYPE], onDrop, hint: 'Drop to use together' },
    allowAttachments: false,
    above,
    working: busy,
    label: 'Documents composer',
  };
}

/**
 * The All documents page's composer, as the route mounts it (lazily):
 * ContextComposer with this hook's props. Pinned, never overlaid — the list's
 * scroll box ends at the card's top edge (the composer rule).
 */
export function AllDocumentsComposer({ className, ...options }: UseAllDocumentsComposerOptions & { className?: string }) {
  const composer = useAllDocumentsComposer(options);
  return (
    <ContextComposer
      context={ALL_DOCUMENTS_CONTEXT}
      {...composer}
      {...(className ? { className } : {})}
      data-testid="alldocs-composer-dock"
      composerTestId="alldocs-composer"
    />
  );
}

export default AllDocumentsComposer;
