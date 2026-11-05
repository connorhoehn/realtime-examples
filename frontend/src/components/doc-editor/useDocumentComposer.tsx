// frontend/src/components/doc-editor/useDocumentComposer.tsx
//
// A page's (or a diagram's) composer, bound to what a document can actually do
// today. The look is ui-components' `ContextComposer` with a document-like
// context; this hook is the app half — it returns the props to spread onto
// it:
//
//   <ContextComposer context={{ kind: 'document', id, title }} {...useDocumentComposer(…)} />
//
// ## Modes
//
//   Agent (⌥2)     the default (the cross-app decision: a document page's dock
//                  opens in Agent mode). The document agent:
//                  `POST /api/documents/:id/agent-edit`, the pipeline `/doc`
//                  runs. Its edit comes back as PROPOSALS — see below. "Make a
//                  deck from this page" in the Page actions menu drafts a
//                  presentation from the page (`/api/deck/fixture
//                  {from:{documentId}}`) and opens it. Off with the reason
//                  where the host says so (a diagram), and for a reader
//                  (`canEdit: false` — agent-edit needs document:edit): the
//                  composer then opens in Chat.
//   Chat (⌥1)      the page's conversation (the room it is read in). Sent
//                  through the conversation panel's own send — the same
//                  `useChat` join, the same `/doc` command router — so there is
//                  one chat socket per page, not two. Available even before the
//                  page has a conversation: the editor host then passes an
//                  `onChatSend` that starts one on the first message. Off, with
//                  the reason, only when a host passes no `onChatSend` at all.
//   Terminal (⌥3)  off on a page: a terminal line goes to a RUNNING agent
//                  loop, and nothing attaches one to a page yet. The reason
//                  says so. A diagram does not offer it (the context's modes).
//
// ## Proposed edits (the agent's reply, in the canvas)
//
// The agent-edit run writes its change into the page as suggestion marks keyed
// by the run. `agentEditProposals` maps them to ui-components'
// `ProposedEditStrip`: one `streaming` proposal while the run works, then one
// `ready` proposal per change. Apply / Discard resolve the change through the
// suggestion registry's `acceptOne` / `rejectOne` — the Suggestions tab's own
// path, so the tab and the strip read and write the same marks. The host draws
// the strip in `EditorShell.proposal` from `onProposalsChange`. No Revise: the
// agent-edit route takes an instruction only, not a proposal to revise.
//
// ## Reply (a margin card's Reply)
//
// A card's Reply puts THIS composer into Reply mode for that comment
// (`startCommentReply`, the same per-document store as "Ask agent"): the bar
// above reads "Replying to frank on '…'" and the field is the library
// `CommentReplyComposer` at dock size (via `CommentReplyField`), rendered as
// the composite's `replacement`. Escape or × returns to the mode and draft the
// composer had — the draft is this hook's controlled state, never cleared by
// a reply.
//
// ## Slash commands and workflows
//
// The commands come from the editor's registry (`documentDockCommands`) —
// `/doc`, the one command the editor's send paths can route — plus
// `/workflow <pipeline>` and the composite's `Workflow ⌄` menu (R6): with a
// pipeline chosen, Send reads "Prepare run" and SAVES a run draft for this
// document (`useRunDraft.save`, one PUT) and opens the Run draft pane. It never
// starts a run — dispatch is the pane's button. On a diagram `/doc` is listed
// disabled with the diagram reason.
//
// ## Attachments
//
// The paperclip shows in Chat mode when the page has a conversation: files
// upload on that channel through `useChatAttachmentUpload` (the DM composer's
// path) and travel as `metadata.attachments` on the message. The document
// agent's contract takes an instruction, not files, so Agent mode has none.
//
// ## The strip is the run's phase, never a percentage
//
// The document agent is a pipeline run; its phase and step label come from
// `useAgentRunStatus`. A deck draft is one request, so its strip is that
// request's phase. Neither reports a completion fraction, so no bar is drawn.
// No Stop either: there is no cancel route for a pipeline run.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Banner, TaskStrip } from '@connorhoehn/ui-components/shared';
import { CommentHandoffBar, type ProposedEdit, type ProposedEditStripProps } from '@connorhoehn/ui-components/doc-editor';
import { useDocumentSuggestions, useSuggestionModeOptional } from '../../editor/suggestions/SuggestionModeContext';
import { suggestionKeyRunId } from '../../editor/suggestions/runSuggestionKey';
import { agentEditProposals, runSuggestions, streamingProposalId, suggestionProposalId, type ProposalVerdict } from './agentEditProposals';
import {
  matchComposerCommand,
  type ComposedMessage,
  type ComposerHint,
  type ComposerMode,
  type ComposerWorkflow,
  type ContextComposerProps,
  type RichChatComposerHandle,
  type RichChatDraft,
} from '@connorhoehn/ui-components/social/rich-composer';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { useChatAttachmentUpload, type ChatAttachmentDescriptor } from '../../hooks/useChatAttachmentUpload';
import {
  EDITOR_SUBMIT_LABELS,
  editorModeAvailability,
  editorModeFallback,
  editorModeHints,
} from '../../chat/composerModes';
import { documentDockCommands, pageAgentInstruction, pageTaskReport, type PageTask } from '../../chat/documentComposer';
import { requestAgentEdit, useAgentRunStatus } from '../../hooks/useAgentRunStatus';
import { useModelUnavailable } from '../../hooks/useApiHealth';
import type { DocumentTaskReport } from './editorShellBinding';
import { usePipelineCatalog, useRunDraft } from '@connorhoehn/realtime-modules/client';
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
import { RUN_DRAFT_PANEL_ID } from './explorer/RunDraftPane';
import {
  COMMENT_CHIP_PREFIX,
  clearCommentHandoff,
  clearCommentReply,
  handoffChipLabel,
  handoffInstruction,
  replyPlaceholder,
  useCommentHandoff,
  useCommentReplyTarget,
} from './canvas/commentAgentHandoff';
import { CommentReplyField } from './canvas/CommentReplyField';
import { READER_AGENT_REASON } from './documentAccess';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clip = (text: string, max = 48) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

export interface UseDocumentComposerOptions {
  documentId: string;
  documentTitle: string;
  idToken: string | null;
  displayName: string;
  /** The viewer, for the command registry's scope context. */
  userId?: string;
  /**
   * Chat mode's destination — the page's conversation. Absent when the page
   * has none; Chat is then off and says why. Resolves `false` when the
   * message could not be sent (the draft is kept). `attachments` are already
   * uploaded on `chatChannel` and go on the message as `metadata.attachments`.
   */
  onChatSend?: (text: string, attachments?: readonly ChatAttachmentDescriptor[]) => boolean | Promise<boolean>;
  /** The conversation's channel — where Chat mode's attachments upload. Absent: no paperclip. */
  chatChannel?: string;
  /** Drafts a deck from this page and opens it. Resolves the reason on failure. Absent: the action is not offered. */
  onMakeDeck?: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Where the strip's "Open run" goes. */
  onOpenRun?: (pipelineId: string, runId: string) => void;
  runHref?: (pipelineId: string, runId: string) => string;
  /** Called when the current task changes — the page hands it to the workbench. */
  onTaskChange?: (task: DocumentTaskReport | null) => void;
  /**
   * The agent's proposed edits, for the host's `EditorShell.proposal`
   * (`ProposedEditStrip`). `null` when there is nothing to show. Called only
   * when a proposal changed; the handlers are stable.
   */
  onProposalsChange?: (proposals: DocumentProposals | null) => void;
  /** What the composer sits under. Default `page`. */
  surface?: 'page' | 'diagram';
  /** Set when no pipeline can edit this document: Agent is then off and says this. */
  agentUnavailableReason?: string;
  /**
   * Whether the viewer may edit this document (the page's access — see
   * documentAccess.ts). Default true. A reader is not offered Agent: it is
   * listed but off with `READER_AGENT_REASON`, the composer opens in Chat,
   * and no proposed-edit strip is ever drawn. Replies still work.
   */
  canEdit?: boolean;
  /** Offers `/workflow <pipeline>` and `Workflow ⌄` (R6). */
  workflows?: boolean;
  /** The file kind, so the picker lists this kind's pipelines first. Default `page`. */
  fileKind?: 'page' | 'diagram';
  /** A workflow chosen elsewhere (the head's ⋯ → Run workflow…), applied once per `nonce`. */
  workflowRequest?: { choice: WorkflowChoice; nonce: number } | null;
  /** Stubbable for tests. */
  requestEdit?: typeof requestAgentEdit;
  apiBaseUrl?: string;
}

/** The strip's props this hook owns — spread onto `ProposedEditStrip`. */
export type DocumentProposals = Pick<ProposedEditStripProps, 'proposals' | 'onApply' | 'onDiscard' | 'onApplyAll' | 'onDiscardAll'>;

/** The `ContextComposer` props this hook owns. */
export type DocumentComposerProps = Pick<ContextComposerProps,
  | 'onSend' | 'mode' | 'onModeChange' | 'modes' | 'disabledModes' | 'modeUnavailableReasons'
  | 'modeHints' | 'modePlaceholders' | 'submitLabel' | 'commands' | 'workflows' | 'onWorkflow'
  | 'draft' | 'onDraftChange' | 'composerRef' | 'references' | 'onRemoveReference' | 'onRemoveContext'
  | 'allowAttachments' | 'onMakeDeck' | 'makeDeckTestId' | 'above' | 'strip' | 'replacement'
  | 'modelUnavailable' | 'working'
>;

export function useDocumentComposer({
  documentId,
  documentTitle,
  idToken,
  displayName,
  userId,
  onChatSend,
  chatChannel,
  onMakeDeck,
  onOpenRun,
  runHref,
  onTaskChange,
  onProposalsChange,
  surface = 'page',
  agentUnavailableReason: hostAgentReason,
  canEdit = true,
  requestEdit = requestAgentEdit,
  apiBaseUrl = PLATFORM_API_URL,
  workflows = false,
  fileKind = 'page',
  workflowRequest,
}: UseDocumentComposerOptions): DocumentComposerProps {
  const noun = surface === 'diagram' ? 'diagram' : 'page';
  // A reader's reason comes first: whatever else is true, they cannot edit.
  const agentUnavailableReason = canEdit ? hostAgentReason : READER_AGENT_REASON;
  const [task, setTask] = useState<PageTask | null>(null);
  const [hiddenTaskId, setHiddenTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const modelUnavailable = useModelUnavailable();

  const runs = useMemo(
    () => (task?.kind === 'edit' ? [{ runId: task.runId, pipelineId: task.pipelineId }] : []),
    [task],
  );
  const statusFor = useAgentRunStatus(runs, idToken);
  const runStatus = task?.kind === 'edit' ? statusFor(task.runId) : undefined;
  const report = task ? pageTaskReport(task, runStatus, runHref) : null;

  // Handed over only when something visible changed: the report is rebuilt
  // every render and the workbench store would otherwise be written each time.
  const reportKey = report ? JSON.stringify(report) : '';
  const reportRef = useRef(report);
  reportRef.current = report;
  useEffect(() => { onTaskChange?.(reportRef.current); }, [reportKey, onTaskChange]);
  useEffect(() => () => onTaskChange?.(null), [onTaskChange]);

  // ── proposed edits: the run's suggestion marks, as the strip's proposals ──
  const suggestionRegistry = useSuggestionModeOptional();
  const documentSuggestions = useDocumentSuggestions();
  const editRunId = task?.kind === 'edit' ? task.runId : null;
  const [verdicts, setVerdicts] = useState<Record<string, ProposalVerdict>>({});
  const [applied, setApplied] = useState<ProposedEdit[]>([]);
  const [streamingHidden, setStreamingHidden] = useState(false);
  useEffect(() => { setVerdicts({}); setApplied([]); setStreamingHidden(false); }, [editRunId]);
  const proposals = useMemo(() => (task?.kind === 'edit'
    ? agentEditProposals({ runId: task.runId, instruction: task.instruction, runStatus, suggestions: documentSuggestions, verdicts, applied, streamingHidden })
    : []), [task, runStatus, documentSuggestions, verdicts, applied, streamingHidden]);
  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;
  // A verdict on this run's marks — from the strip or from the Suggestions tab
  // — settles its proposal: an accepted one shows "Applied" for a moment.
  useEffect(() => {
    if (!suggestionRegistry || !editRunId) return undefined;
    return suggestionRegistry.onResolved(({ suggestionKey, sectionId, decision }) => {
      if (suggestionKeyRunId(suggestionKey) !== editRunId) return;
      const id = suggestionProposalId({ sectionId, key: suggestionKey });
      setVerdicts((current) => ({ ...current, [id]: decision === 'accept' ? 'applied' : 'discarded' }));
      const was = proposalsRef.current.find((p) => p.id === id);
      if (decision === 'accept' && was) setApplied((current) => [...current.filter((p) => p.id !== id), { ...was, status: 'applied' }]);
    });
  }, [suggestionRegistry, editRunId]);
  useEffect(() => {
    if (applied.length === 0) return undefined;
    const timer = setTimeout(() => setApplied([]), 4000);
    return () => clearTimeout(timer);
  }, [applied]);
  const resolveProposal = useCallback((id: string, decision: 'accept' | 'reject') => {
    if (!editRunId) return;
    if (id === streamingProposalId(editRunId)) { if (decision === 'reject') setStreamingHidden(true); return; }
    if (!suggestionRegistry) return;
    const suggestion = runSuggestions(editRunId, suggestionRegistry.suggestions()).find((s) => suggestionProposalId(s) === id);
    if (!suggestion) return;
    try {
      if (decision === 'accept') suggestionRegistry.acceptOne(suggestion);
      else suggestionRegistry.rejectOne(suggestion);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The proposed edit could not be resolved.');
    }
  }, [editRunId, suggestionRegistry]);
  const onApplyProposal = useCallback((id: string) => resolveProposal(id, 'accept'), [resolveProposal]);
  const onDiscardProposal = useCallback((id: string) => resolveProposal(id, 'reject'), [resolveProposal]);
  const onApplyAllProposals = useCallback(() => {
    for (const p of proposalsRef.current) if (p.status === 'ready') resolveProposal(p.id, 'accept');
  }, [resolveProposal]);
  const onDiscardAllProposals = useCallback(() => {
    for (const p of proposalsRef.current) if (p.status === 'ready' || p.status === 'streaming') resolveProposal(p.id, 'reject');
  }, [resolveProposal]);
  const proposalsKey = JSON.stringify(proposals);
  useEffect(() => {
    onProposalsChange?.(proposalsRef.current.length === 0 || !canEdit ? null : {
      proposals: proposalsRef.current,
      onApply: onApplyProposal,
      onDiscard: onDiscardProposal,
      onApplyAll: onApplyAllProposals,
      onDiscardAll: onDiscardAllProposals,
    });
  }, [proposalsKey, canEdit, onProposalsChange, onApplyProposal, onDiscardProposal, onApplyAllProposals, onDiscardAllProposals]);
  useEffect(() => () => onProposalsChange?.(null), [onProposalsChange]);

  // ── modes ────────────────────────────────────────────────────────────────
  const modes = useMemo<ComposerMode[]>(() => (surface === 'diagram' ? ['chat', 'agent'] : ['chat', 'agent', 'terminal']), [surface]);
  const availability = useMemo(() => {
    const base = editorModeAvailability({ hasConversation: !!onChatSend, instructableRunId: null });
    const withAgent = !agentUnavailableReason ? base : {
      disabledModes: [...base.disabledModes, 'agent' as const],
      modeUnavailableReasons: {
        ...base.modeUnavailableReasons,
        agent: agentUnavailableReason,
        // The shared chat reason points at Agent, which is off here too.
        ...(base.modeUnavailableReasons.chat ? { chat: `This ${noun} has no conversation to post to yet.` } : {}),
      },
    };
    return { ...withAgent, disabledModes: withAgent.disabledModes.filter((m) => modes.includes(m)) };
  }, [onChatSend, agentUnavailableReason, noun, modes]);
  // Agent by default; `editorModeFallback` drops to Chat where Agent is off.
  const [requestedMode, setMode] = useState<ComposerMode>('agent');
  const mode = editorModeFallback(requestedMode, availability);
  // Every mode off (a diagram with no conversation): the placeholder says why,
  // and a send is refused with the same sentence. Not `disabled`: a disabled
  // composer hides its placeholder, and then the reason is nowhere on screen.
  const nothingSendable = availability.disabledModes.includes(mode);

  // ── workflows (R6): the catalog, the chosen pipeline, the run draft ──────
  const transport = useDocumentsTransport();
  const catalog = usePipelineCatalog({ apiBaseUrl, idToken, transport, enabled: workflows });
  const runDraft = useRunDraft(documentId, { apiBaseUrl, idToken, transport, enabled: workflows });
  const aside = useDocumentAsideOptional();
  const choices = useMemo(() => (workflows ? workflowChoices(catalog.summaries, fileKind) : []), [workflows, catalog.summaries, fileKind]);
  const choicesRef = useRef<readonly WorkflowChoice[]>(choices);
  choicesRef.current = choices;
  const workflowLoading = workflows && catalog.loading;
  const workflowCmd = useMemo(() => (workflows ? workflowCommand(() => choicesRef.current, { loading: workflowLoading }) : null), [workflows, workflowLoading]);
  // The composer is controlled so a workflow pick can write the command line;
  // the draft also carries the pick (`command.argument`) the chip names.
  const [draft, setDraft] = useState<RichChatDraft | undefined>(undefined);
  const [contextChip, setContextChip] = useState(true);
  useEffect(() => { setContextChip(true); }, [documentId]);

  // ── a margin comment handed over ("Ask agent", ⌥2, `/agent`) ─────────────
  // Agent mode, the comment as a second chip, the instruction prefilled and
  // the caret at its end. Nothing is sent: the person reviews and presses Send.
  const handoff = useCommentHandoff(documentId);
  const [resolveOnApply, setResolveOnApply] = useState(true);
  // ── Reply mode: a margin card's Reply, answered from here ────────────────
  const replyTarget = useCommentReplyTarget(documentId);
  // The document changed under a reply (or the composer left): it answers the old page's comment.
  useEffect(() => () => clearCommentReply(documentId), [documentId]);
  const commands = useMemo(() => {
    const base = documentDockCommands({
      documentId, displayName, idToken, ...(userId ? { userId } : {}), ...(chatChannel ? { chatChannel } : {}),
      ...(agentUnavailableReason ? { agentUnavailableReason } : {}), apiBaseUrl,
    });
    return workflowCmd ? [...base, workflowCmd] : base;
  }, [documentId, displayName, idToken, userId, chatChannel, agentUnavailableReason, apiBaseUrl, workflowCmd]);
  const filesGoToChat = !!chatChannel && !!onChatSend;
  const allowAttachments = mode === 'chat' && filesGoToChat;
  const { uploadAll } = useChatAttachmentUpload(chatChannel ?? null, displayName);
  const modeHints = useMemo(() => {
    const base = editorModeHints();
    if (!filesGoToChat) return base;
    const attach: ComposerHint = { key: '⌥1', label: 'attach files in Chat' };
    return { ...base, agent: [...(base.agent ?? []), attach], terminal: [...(base.terminal ?? []), attach] };
  }, [filesGoToChat]);

  const busy = task != null && report != null && (report.status === 'queued' || report.status === 'running');

  // ── send ─────────────────────────────────────────────────────────────────
  const prepareRun = useCallback(async (message: ComposedMessage): Promise<boolean> => {
    const picked = message.command?.trigger === WORKFLOW_TRIGGER ? message.command.argument : draft?.command?.argument;
    const parsed = parseWorkflowDraft(message.text, choicesRef.current, picked ?? null);
    if (!parsed) return false;
    if (!parsed.pipelineId) {
      setError(parsed.named
        ? `No pipeline called “${parsed.named}” — pick one from the /workflow list or Workflow ▾.`
        : 'Pick a pipeline from the /workflow list or Workflow ▾.');
      return false;
    }
    if (!parsed.instruction) { setError('Say what the pipeline should do, after the workflow.'); return false; }
    if (message.files.length > 0) { setError('A run draft takes your instruction, not files.'); return false; }
    if (!idToken) { setError('Sign in to prepare a run.'); return false; }
    try {
      await runDraft.save({
        pipelineId: parsed.pipelineId,
        instruction: parsed.instruction.slice(0, 4000),
        ...(contextChip ? { sources: [{ kind: 'document' as const, id: documentId }] } : {}),
      });
      aside?.open(RUN_DRAFT_PANEL_ID);
      return true;
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The run draft could not be saved.');
      return false;
    }
  }, [draft?.command?.argument, idToken, runDraft, contextChip, documentId, aside]);

  const onSend = useCallback(async (message: ComposedMessage): Promise<boolean> => {
    setError(null);
    // `/workflow …` never posts or edits: it prepares a run draft, in any mode.
    if (workflows && parseWorkflowDraft(message.text, choicesRef.current) != null) return prepareRun(message);
    if (nothingSendable) {
      setError(availability.modeUnavailableReasons[mode] ?? 'Nothing can be sent from here yet.');
      return false;
    }
    if (mode === 'chat') {
      const text = message.text.trim();
      if (!onChatSend || (!text && message.files.length === 0)) return false;
      // A listed-but-off command (`/doc` on a diagram) is refused here with
      // its reason rather than routed to a pipeline that would not edit this.
      const command = matchComposerCommand(text, commands);
      if (command?.disabled) { setError(command.hint ?? `${command.trigger} is not available here.`); return false; }
      if (message.files.length > 0 && !allowAttachments) { setError('Files go to the conversation in Chat mode.'); return false; }
      try {
        const attachments = message.files.length > 0 ? await uploadAll(message.files) : undefined;
        return onChatSend(text, attachments);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'The files could not be uploaded.');
        return false;
      }
    }
    if (mode !== 'agent' || agentUnavailableReason) return false;
    if (message.files.length > 0) {
      setError('The document agent reads the page and your instruction; it cannot take files. Switch to Chat (⌥1) to post them in the conversation.');
      return false;
    }
    const instruction = pageAgentInstruction(message);
    if (!instruction) return false;
    if (!idToken) { setError('Sign in to run the document agent.'); return false; }
    try {
      const run = await requestEdit(idToken, {
        documentId, instruction, requestedByName: displayName,
        ...(handoff ? { commentId: handoff.commentId, resolveOnApply } : {}),
      });
      setTask({ id: run.runId, kind: 'edit', instruction, startedAt: Date.now(), runId: run.runId, pipelineId: run.pipelineId });
      if (handoff) clearCommentHandoff(documentId, handoff.commentId);
      return true;
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The document agent could not be started.');
      return false;
    }
  }, [workflows, prepareRun, mode, nothingSendable, availability, onChatSend, commands, allowAttachments, uploadAll, agentUnavailableReason, idToken, requestEdit, documentId, displayName, handoff, resolveOnApply]);

  // A workflow pick writes the same command line the /workflow menu would, so
  // the chip and the send path are one.
  const composerRef = useRef<RichChatComposerHandle | null>(null);
  const focusAfterPick = useRef(false);
  // After the composer has applied the new draft (its effect runs before
  // this one), put the caret at the end — after the hidden command line.
  useEffect(() => {
    if (!focusAfterPick.current) return;
    focusAfterPick.current = false;
    const handle = composerRef.current;
    if (handle?.editor && !handle.editor.isDestroyed) handle.editor.commands.focus('end');
    else handle?.focus();
  }, [draft]);
  const pickWorkflow = useCallback((choice: WorkflowChoice) => {
    // The chip is in; the caret goes back to the draft so the instruction can
    // be typed straight after it (the menu otherwise keeps the focus).
    focusAfterPick.current = true;
    setDraft((current) => ({
      html: withWorkflowLine(current?.html ?? '', choice),
      files: current?.files ?? [],
      command: { trigger: WORKFLOW_TRIGGER, argument: { id: choice.id, label: choice.label, ...(choice.hint ? { hint: choice.hint } : {}), ...(choice.icon ? { icon: choice.icon } : {}) } },
      ...(current?.privacy ? { privacy: current.privacy } : {}),
    }));
  }, []);
  const onWorkflow = useCallback((id: string) => {
    const choice = choicesRef.current.find((c) => c.id === id);
    if (choice) pickWorkflow(choice);
  }, [pickWorkflow]);
  const appliedWorkflowRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!workflows || !workflowRequest || appliedWorkflowRequest.current === workflowRequest.nonce) return;
    appliedWorkflowRequest.current = workflowRequest.nonce;
    setError(null);
    setMode('agent');
    pickWorkflow(workflowRequest.choice);
  }, [workflows, workflowRequest, pickWorkflow]);
  const appliedHandoff = useRef<number | null>(null);
  useEffect(() => {
    if (!handoff || appliedHandoff.current === handoff.nonce) return;
    appliedHandoff.current = handoff.nonce;
    setError(null);
    setResolveOnApply(true);
    setMode('agent');
    // Controlled: the draft is the source of truth; the focus effect above
    // puts the caret at the end once the composer has applied it.
    focusAfterPick.current = true;
    setDraft({ html: `<p>${escapeHtml(handoffInstruction(handoff))}</p>`, files: [] });
  }, [handoff]);

  // Leaving Reply mode puts the caret back in the draft it left — the
  // controlled draft never went anywhere.
  const replying = replyTarget != null;
  const wasReplying = useRef(false);
  useEffect(() => {
    const was = wasReplying.current;
    wasReplying.current = replying;
    if (!was || replying) return;
    const editor = composerRef.current?.editor;
    if (!editor || editor.isDestroyed) { composerRef.current?.focus(); return; }
    editor.chain().focus('end').run();
  }, [replying]);

  // The `Workflow ⌄` rows. While the catalog loads, fails or is empty, one
  // disabled row says so rather than the menu vanishing.
  const workflowRows = useMemo<ComposerWorkflow[] | undefined>(() => {
    if (!workflows) return undefined;
    if (choices.length > 0) return choices.map((choice) => ({ id: choice.id, label: choice.label, ...(choice.hint ? { description: choice.hint } : {}) }));
    const label = workflowLoading ? 'Loading pipelines…' : catalog.error ? `Pipelines unavailable — ${catalog.error}` : 'No pipelines yet';
    return [{ id: 'pipelines-status', label, disabled: true }];
  }, [workflows, choices, workflowLoading, catalog.error]);

  const makeDeck = useCallback(() => {
    if (!onMakeDeck) return;
    const id = `deck-${Date.now()}`;
    const startedAt = Date.now();
    setError(null);
    setTask({ id, kind: 'deck', startedAt, status: 'running' });
    void onMakeDeck().then((outcome) => {
      setTask((current) => (current?.id === id
        ? { id, kind: 'deck', startedAt, status: outcome.ok ? 'done' : 'failed', ...(outcome.ok ? {} : { reason: outcome.reason }) }
        : current));
    });
  }, [onMakeDeck]);

  // ── rows ─────────────────────────────────────────────────────────────────
  const strip: ReactNode = task && report && task.id !== hiddenTaskId ? (
    <TaskStrip
      label={report.title}
      status={report.status}
      {...(report.phase ? { phase: report.phase } : {})}
      {...(task.kind === 'edit' && onOpenRun ? { onOpen: () => onOpenRun(task.pipelineId, task.runId) } : {})}
      onDismiss={() => setHiddenTaskId(task.id)}
      data-testid="page-task-strip"
    />
  ) : undefined;

  const handoffBar = handoff ? (
    <CommentHandoffBar
      author={handoff.author}
      {...(handoff.quote ? { quote: handoff.quote } : {})}
      resolveOnApply={resolveOnApply}
      onResolveOnApplyChange={setResolveOnApply}
      onDismiss={() => clearCommentHandoff(documentId, handoff.commentId)}
      data-testid="page-composer-comment"
    />
  ) : null;
  const errorBanner = error ? (
    <Banner variant="error" onDismiss={() => setError(null)} data-testid="page-composer-error">{error}</Banner>
  ) : null;
  const closeReply = useCallback(() => { if (replyTarget) clearCommentReply(documentId, replyTarget.nonce); }, [documentId, replyTarget]);
  const replyBar = replyTarget ? (
    <CommentHandoffBar
      variant="reply"
      author={replyTarget.author}
      {...(replyTarget.quote ? { quote: replyTarget.quote } : {})}
      onDismiss={closeReply}
      data-testid="page-composer-reply"
    />
  ) : null;
  const commentBar = replyBar ?? handoffBar;
  const above: ReactNode = commentBar || errorBanner ? <>{errorBanner}{commentBar}</> : undefined;

  const replacement: ReactNode = replyTarget ? (
    <CommentReplyField
      // One field per target: a second card's Reply remounts it focused,
      // empty, with that card's send paths.
      key={replyTarget.nonce}
      variant="dock"
      placeholder={replyPlaceholder(replyTarget.author)}
      mentionUsers={replyTarget.mentionUsers}
      submit={(text) => { replyTarget.submit(text); closeReply(); }}
      close={closeReply}
      {...(replyTarget.resolve ? { onResolve: replyTarget.resolve } : {})}
      {...(replyTarget.askAgent ? { onAskAgent: replyTarget.askAgent } : {})}
      onAssign={replyTarget.assign}
      data-testid="page-composer-reply-field"
    />
  ) : undefined;

  const references = useMemo(
    () => (handoff ? [{ id: `${COMMENT_CHIP_PREFIX}${handoff.commentId}`, label: handoffChipLabel(handoff) }] : []),
    [handoff],
  );
  const onRemoveReference = useCallback((id: string) => {
    if (id.startsWith(COMMENT_CHIP_PREFIX)) clearCommentHandoff(documentId, id.slice(COMMENT_CHIP_PREFIX.length));
  }, [documentId]);
  const onRemoveContext = useCallback(() => setContextChip(false), []);

  return {
    onSend,
    mode,
    onModeChange: setMode,
    modes,
    disabledModes: availability.disabledModes,
    modeUnavailableReasons: availability.modeUnavailableReasons,
    modeHints,
    modePlaceholders: {
      // The document-calls mockups' words: the conversation is the
      // document's, whether or not anyone has written in it yet.
      chat: `Message this ${surface === 'diagram' ? 'diagram' : 'document'}’s conversation…`,
      agent: agentUnavailableReason
        ?? `Tell the agent what to change in “${clip(documentTitle || `this ${noun}`, 32)}”…`,
      terminal: '$ a line for a running agent loop',
    },
    submitLabel: { ...EDITOR_SUBMIT_LABELS, agent: 'Send' },
    commands,
    ...(workflowRows ? { workflows: workflowRows, onWorkflow } : {}),
    draft,
    onDraftChange: setDraft,
    composerRef,
    references,
    onRemoveReference,
    onRemoveContext,
    allowAttachments,
    // Not offered while a task is in flight: one task at a time is what the
    // strip can say, and a menu row that does nothing is worse than none.
    ...(onMakeDeck && !busy ? { onMakeDeck: makeDeck, makeDeckTestId: 'page-action-make-deck' } : {}),
    above,
    strip,
    replacement,
    modelUnavailable: modelUnavailable ?? null,
    working: busy,
  };
}

export default useDocumentComposer;
