// frontend/src/components/doc-editor/DocumentComposerDock.tsx
//
// The page editor's floating composer: the library's `FloatingComposerDock`
// holding a `TaskStrip` and a compact Chat / Agent / Terminal
// `RichChatComposer`, bound to what a page can actually do today.
//
// ## Modes
//
//   Chat (⌥1)      the page's conversation (the room it is read in). Sent
//                  through the conversation panel's own send — the same
//                  `useChat` join, the same `/doc` command router — so there is
//                  one chat socket per page, not two. The default even
//                  before the page has a conversation: the editor host then
//                  passes an `onChatSend` that starts one on the first
//                  message. Off, with the reason, only when a host passes no
//                  `onChatSend` at all.
//   Agent (⌥2)     the document agent: `POST /api/documents/:id/agent-edit`,
//                  the pipeline `/doc` runs. "Make a deck from this page" in
//                  the Page actions menu drafts a presentation from the page
//                  (`/api/deck/fixture {from:{documentId}}`) and opens it —
//                  the replacement for the prototype's Page/Slides switch.
//   Terminal (⌥3)  off: a terminal line goes to a RUNNING agent loop, and
//                  nothing attaches one to a page yet. The reason says so.
//
// `/run ` switches to Agent and `>` to Terminal (library `modeTriggers`,
// refused with the reason while Terminal is off).
//
// ## Reply (a margin card's Reply)
//
// A card's Reply does not open a box in the card: it puts THIS composer into
// Reply mode for that comment (`startCommentReply`, the same per-document
// store as "Ask agent"). The bar above reads "Replying to frank on '…'", the
// field is the library `CommentReplyComposer` at dock size (via
// `CommentReplyField`: @mentions, `/resolve`, `/agent`, `/assign`, the
// dictation mic), its placeholder "Reply to frank…", focused. Send posts the
// reply to that comment through the card's own `onReply`. Escape or × returns
// to the mode and draft the composer had — the draft is this dock's
// controlled state (or a snapshot when uncontrolled), never cleared by a reply.
//
// ## Slash commands
//
// The strip's muted `/ commands` and the command bar come from the editor's
// registry (`chat/commands/editorCommands.ts`) — `/doc`, the one command the
// editor's send paths can route, and the same list the conversation panel
// registers. In Chat mode `/doc …` goes through the panel's router and lands
// in the thread as the run's card; in Agent mode `/doc` is the agent this
// mode already is, so the prefix is dropped and the instruction runs. On a
// diagram `/doc` is listed disabled with the diagram reason: nothing edits a
// board. No `/open`, `/agent`, `/deck` here — a row the dock could not route
// would be a promise.
//
// ## Attachments
//
// The paperclip shows in Chat mode when the page has a conversation: files
// upload on that channel through `useChatAttachmentUpload` (the DM
// composer's path) and travel as `metadata.attachments` on the message. In
// Agent mode there is none, and the `?` menu says where files go: the
// document agent's contract (`POST …/agent-edit`) is `instruction`,
// `chatChannel`, `requestedByName` — the pipeline reads the page and the
// instruction, nothing else — so a paperclip there would promise a file the
// agent never sees. It is not a disabled paperclip either (see the library's
// `allowAttachments` note): an affordance for what the product cannot do.
//
// ## Diagrams
//
// An Excalidraw document mounts the same dock (`surface="diagram"`). Chat is
// the same conversation. Agent is off, with the reason, whenever the host
// passes `agentUnavailableReason`: the document agent's pipeline edits a
// page's blocks, and the only diagram pipeline (`diagram-generate`, the
// chat's `/diagram`) draws a NEW board without reading one — so there is no
// pipeline that edits a diagram, and the dock does not pretend there is.
//
// ## The strip is the run's phase, never a percentage
//
// The document agent is a pipeline run; its phase and step label come from
// `useAgentRunStatus` (realtime-modules' `usePipelineRunStatus`: the
// `pipeline:run:<runId>` frames on the gateway socket, a snapshot to start
// from). A deck draft is one request, so its strip is that request's phase.
// Neither reports a completion fraction, so no bar is drawn. No Stop either:
// there is no cancel route for a pipeline run, and a dead button is worse
// than none.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Banner, DropdownMenu, TaskStrip, type AgentTaskStatus, type DropdownMenuSection } from '@connorhoehn/ui-components';
import { CommentHandoffBar, FloatingComposerDock } from '@connorhoehn/ui-components/doc-editor';
import {
  RichChatComposer,
  matchComposerCommand,
  type ComposedMessage,
  type ComposerCommand,
  type ComposerHint,
  type ComposerMode,
} from '@connorhoehn/ui-components/social/rich-composer';
import { chatCommandsToComposer, type AgentRunPhase, type ChatCommandScopeContext } from '@connorhoehn/ui-components/social';
import { editorDocumentCommands } from '../../chat/commands/editorCommands';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { useChatAttachmentUpload, type ChatAttachmentDescriptor } from '../../hooks/useChatAttachmentUpload';
import {
  EDITOR_SUBMIT_LABELS,
  editorModeAvailability,
  editorModeFallback,
  editorModeHints,
} from '../../chat/composerModes';
import { requestAgentEdit, useAgentRunStatus, type AgentRunStatus } from '../../hooks/useAgentRunStatus';
import { useModelUnavailable } from '../../hooks/useApiHealth';
import type { DocumentTaskReport } from './editorShellBinding';
import { usePipelineCatalog, useRunDraft } from '@connorhoehn/realtime-modules/client';
import { ChevronIcon } from '@connorhoehn/ui-components';
import type { RichChatComposerHandle, RichChatDraft } from '@connorhoehn/ui-components/social/rich-composer';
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

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The Run draft pane's `ContextColumn` panel id (WS-F `RunDraftPane`). */
export const RUN_DRAFT_PANEL_ID = 'run-draft';

/**
 * Why Agent is off on a diagram. True today: the document agent edits a
 * page's blocks, and `diagram-generate` only draws a new board from a chat.
 */
export const DIAGRAM_AGENT_UNAVAILABLE =
  'The agent can’t edit diagrams yet — no pipeline changes a board.';

/** A task this tab started on the page. */
export type PageTask =
  | { id: string; kind: 'edit'; instruction: string; startedAt: number; runId: string; pipelineId: string }
  | { id: string; kind: 'deck'; startedAt: number; status: 'running' | 'done' | 'failed'; reason?: string };

/** The run card's phase, as the strip's status. */
export function taskStatusOfRun(phase: AgentRunPhase | undefined): AgentTaskStatus {
  switch (phase) {
    case 'running': return 'running';
    case 'awaiting_approval': return 'awaiting';
    case 'completed': return 'done';
    case 'failed': return 'failed';
    case 'rejected': return 'stopped';
    case 'received':
    default: return 'queued';
  }
}

const clip = (text: string, max = 48) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * The task as the strip and the workbench show it. Pure, so the mapping from a
 * run's phase to words is testable without a socket.
 */
export function pageTaskReport(
  task: PageTask,
  runStatus: AgentRunStatus | undefined,
  runHref?: (pipelineId: string, runId: string) => string,
): DocumentTaskReport {
  if (task.kind === 'deck') {
    return {
      title: 'Making a deck from this page',
      status: task.status,
      phase: task.status === 'running' ? 'Drafting slides' : task.status === 'done' ? 'Opened the deck' : (task.reason ?? 'Failed'),
      startedAt: task.startedAt,
    };
  }
  const status = taskStatusOfRun(runStatus?.phase);
  const phase = status === 'queued' ? 'Starting'
    : status === 'running' ? (runStatus?.stepLabel ?? 'Editing the page')
      : status === 'awaiting' ? (runStatus?.detail ?? 'Waiting for approval')
        : status === 'done' ? (runStatus?.suggestion ? 'Suggested — review it on the page' : (runStatus?.detail ?? 'Edited the page'))
          : (runStatus?.detail ?? (status === 'failed' ? 'Failed' : 'Stopped'));
  return {
    title: `Editing: ${clip(task.instruction)}`,
    status,
    phase,
    startedAt: task.startedAt,
    ...(runHref ? { runHref: runHref(task.pipelineId, task.runId) } : {}),
  };
}

/**
 * The composer's text in Agent mode, without the `/agent` prefix the
 * switchable composer adds for the chat router — or a typed `/doc`, which in
 * this mode names the agent that is about to run anyway.
 */
export function pageAgentInstruction(message: Pick<ComposedMessage, 'text'>): string {
  return message.text.replace(/^\s*\/(?:agent|doc)\b\s*/i, '').trim();
}

export interface DocumentDockCommandInput {
  documentId: string;
  displayName: string;
  idToken: string | null;
  userId?: string;
  chatChannel?: string;
  /** Set on a diagram: `/doc` is listed, disabled, with this as its hint. */
  agentUnavailableReason?: string;
  apiBaseUrl?: string;
}

/**
 * The dock's slash commands: the editor registry, scoped to THIS document as
 * the open one (`/doc`'s `document-open` scope), in the composer's shape. Pure,
 * so a test can read the list without a socket.
 */
export function documentDockCommands({
  documentId, displayName, idToken, userId = '', chatChannel = '', agentUnavailableReason, apiBaseUrl = PLATFORM_API_URL,
}: DocumentDockCommandInput): ComposerCommand[] {
  const ctx: ChatCommandScopeContext = {
    channel: chatChannel,
    user: { id: userId, displayName },
    idToken,
    sidePanel: { current: { kind: 'document', id: documentId }, open: () => {}, close: () => {} },
  };
  return chatCommandsToComposer(editorDocumentCommands(apiBaseUrl), ctx).map((command) => (
    agentUnavailableReason && command.trigger === '/doc'
      ? { ...command, disabled: true, hint: agentUnavailableReason }
      : command
  ));
}

export interface DocumentComposerDockProps {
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
  /**
   * The conversation's channel — where Chat mode's attachments upload. Absent
   * (no conversation, or a host that cannot upload) means no paperclip.
   */
  chatChannel?: string;
  /** Drafts a deck from this page and opens it. Resolves the reason on failure. Absent: the action is not offered. */
  onMakeDeck?: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Where "Open run" goes. */
  onOpenRun?: (pipelineId: string, runId: string) => void;
  runHref?: (pipelineId: string, runId: string) => string;
  /** Called when the current task changes — the page hands it to the workbench. */
  onTaskChange?: (task: DocumentTaskReport | null) => void;
  /**
   * What the dock sits under — the words it uses ("Page composer",
   * "this page’s conversation"). Default `page`.
   */
  surface?: 'page' | 'diagram';
  /**
   * Set when no pipeline can edit this document: Agent is then off and says
   * this. The dock never runs a page edit against a surface it cannot change.
   */
  agentUnavailableReason?: string;
  /**
   * Offers `/workflow <pipeline>` and "Workflow ▾" (R6, PLAN §1.5): with a
   * pipeline chosen, Send reads "Prepare run" and SAVES a run draft for this
   * document (`useRunDraft.save`, one PUT) and opens the Run draft pane. It
   * never starts a run — dispatch is the pane's button.
   */
  workflows?: boolean;
  /** The file kind, so the picker lists this kind's pipelines first. Default `page`. */
  fileKind?: 'page' | 'diagram';
  /**
   * A workflow chosen elsewhere (the head's ⋯ → Run workflow…): set as the
   * draft's chip exactly as "Workflow ▾" would, once per `nonce`.
   */
  workflowRequest?: { choice: WorkflowChoice; nonce: number } | null;
  /** The context chip's words. Default: the document's title ("This work item" on a Brief). */
  referenceLabel?: string;
  /** Stubbable for tests. */
  requestEdit?: typeof requestAgentEdit;
  apiBaseUrl?: string;
  className?: string;
}

export function DocumentComposerDock({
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
  surface = 'page',
  agentUnavailableReason,
  requestEdit = requestAgentEdit,
  apiBaseUrl = PLATFORM_API_URL,
  workflows = false,
  fileKind = 'page',
  workflowRequest,
  referenceLabel,
  className,
}: DocumentComposerDockProps) {
  const noun = surface === 'diagram' ? 'diagram' : 'page';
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

  // ── modes ────────────────────────────────────────────────────────────────
  const availability = useMemo(() => {
    const base = editorModeAvailability({ hasConversation: !!onChatSend, instructableRunId: null });
    if (!agentUnavailableReason) return base;
    return {
      disabledModes: [...base.disabledModes, 'agent' as const],
      modeUnavailableReasons: {
        ...base.modeUnavailableReasons,
        agent: agentUnavailableReason,
        // The shared chat reason points at Agent, which is off here too.
        ...(base.modeUnavailableReasons.chat ? { chat: `This ${noun} has no conversation to post to yet.` } : {}),
      },
    };
  }, [onChatSend, agentUnavailableReason, noun]);
  const [requestedMode, setMode] = useState<ComposerMode>('chat');
  const mode = editorModeFallback(requestedMode, availability);
  // Every mode off (a diagram with no conversation): the placeholder says why,
  // and a send is refused with the same sentence. Not `disabled`: a disabled
  // composer hides its placeholder, and then the reason is nowhere on screen.
  const nothingSendable = availability.disabledModes.includes(mode);

  // ── commands and attachments ─────────────────────────────────────────────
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
  // The composer is controlled so "Workflow ▾" can write the command line;
  // the draft also carries the pick (`command.argument`) the chip names.
  const [draft, setDraft] = useState<RichChatDraft | undefined>(undefined);
  const draftText = (draft?.html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').trim();
  const workflowInDraft = workflows && /^\/workflow\b/i.test(draftText);
  const [contextChip, setContextChip] = useState(true);
  useEffect(() => { setContextChip(true); }, [documentId]);

  // ── a margin comment handed over (WS-J lane B: "Ask agent", ⌥2, `/agent`) ─
  // Agent mode, the comment as a second chip, the instruction prefilled and
  // the caret at its end. Nothing is sent: the person reviews and presses Send.
  const handoff = useCommentHandoff(documentId);
  const [resolveOnApply, setResolveOnApply] = useState(true);
  // ── Reply mode: a margin card's Reply, answered from here ────────────────
  const replyTarget = useCommentReplyTarget(documentId);
  // The document changed under a reply: it answers the old page's comment.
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

  // "Workflow ▾": choose the pipeline without typing — writes the same command
  // line the /workflow menu would, so the chip and the send path are one.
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
    const html = `<p>${escapeHtml(handoffInstruction(handoff))}</p>`;
    if (workflows) {
      // Controlled: the draft is the source of truth; the focus effect above
      // puts the caret at the end once the composer has applied it.
      focusAfterPick.current = true;
      setDraft({ html, files: [] });
      return;
    }
    const editor = composerRef.current?.editor;
    if (editor && !editor.isDestroyed) editor.chain().setContent(html).focus('end').run();
    else composerRef.current?.focus();
  }, [handoff, workflows]);

  // Leaving Reply mode puts the caret back in the draft it left. Controlled
  // (`workflows`), the draft never went anywhere; uncontrolled, it is the
  // snapshot taken as Reply opened.
  const uncontrolledDraft = useRef<string | null>(null);
  const replying = replyTarget != null;
  const wasReplying = useRef(false);
  if (replying && !wasReplying.current && !workflows) {
    const editor = composerRef.current?.editor;
    uncontrolledDraft.current = editor && !editor.isDestroyed ? editor.getHTML() : null;
  }
  useEffect(() => {
    const was = wasReplying.current;
    wasReplying.current = replying;
    if (!was || replying) return;
    const editor = composerRef.current?.editor;
    if (!editor || editor.isDestroyed) { composerRef.current?.focus(); return; }
    const chain = editor.chain();
    if (!workflows && uncontrolledDraft.current) chain.setContent(uncontrolledDraft.current);
    uncontrolledDraft.current = null;
    chain.focus('end').run();
  }, [replying, workflows]);

  const workflowSections = useMemo<DropdownMenuSection[]>(() => (choices.length > 0 ? [{
    label: 'Pipelines',
    scroll: choices.length > 8,
    items: choices.map((choice) => ({
      label: choice.label,
      ...(choice.hint ? { description: choice.hint } : {}),
      active: draft?.command?.argument?.id === choice.id,
      onSelect: () => pickWorkflow(choice),
      'data-testid': `page-composer-workflow-${choice.id}`,
    })),
  }] : [{ items: [{ label: workflowLoading ? 'Loading pipelines…' : catalog.error ? `Pipelines unavailable — ${catalog.error}` : 'No pipelines yet' }] }]), [choices, draft?.command?.argument?.id, pickWorkflow, workflowLoading, catalog.error]);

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

  // Not offered while a task is in flight: one task at a time is what the
  // strip can say, and the menu has no disabled rows (a row that does nothing
  // is the thing this dock avoids).
  const actionSections = useMemo<DropdownMenuSection[]>(() => (onMakeDeck && !busy ? [{
    label: 'This page',
    items: [{
      label: 'Make a deck from this page',
      description: 'Drafts a presentation that cites this page, then opens it',
      onSelect: makeDeck,
      'data-testid': 'page-action-make-deck',
    }],
  }] : []), [onMakeDeck, busy, makeDeck]);

  // ── strip ────────────────────────────────────────────────────────────────
  const strip = task && report && task.id !== hiddenTaskId ? (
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
  // NFR #225: the model is unreachable (probe or open breaker) — say so here,
  // before an edit fails fast or a deck comes back as the offline outline.
  const modelBanner = modelUnavailable ? (
    <Banner variant="warning" data-testid="page-composer-model-unavailable">{modelUnavailable}</Banner>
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
  const above = commentBar || errorBanner || modelBanner ? <>{modelBanner}{errorBanner}{commentBar}</> : undefined;

  return (
    <FloatingComposerDock
      label={surface === 'diagram' ? 'Diagram composer' : 'Page composer'}
      strip={strip}
      above={above}
      // Pinned by the shell (ui-components 2.376.0): the dock spans the column
      // inside the same 1rem gutter the canvas view is wrapped in (`p-4`,
      // DocumentEditorPage), so its edges are the toolbar's and the status
      // bar's, and its bottom edge is the column's. No padding of its own —
      // the gutter above it is the wrapper's, and there is nothing below.
      {...(className ? { className } : {})}
      data-testid="page-composer-dock"
      composer={replyTarget ? (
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
      ) : (
        <RichChatComposer
          ref={composerRef}
          onSend={onSend}
          mode={mode}
          working={busy}
          onModeChange={setMode}
          // The docked card (ui-components 2.377.0): `Agent ▾` as one menu,
          // the document it edits as a chip at the row's end, and the plain
          // themed surface — the console sky only while a run is in progress.
          modeControl="menu"
          // The strip is the Folders mockup's set (ui-components 2.386.0):
          // B, I, code, link, list, quote, attach, then Workflow ⌄ and
          // `/ commands`; no `?` or `⋯` — the folded marks, page actions and
          // keys are under `Agent ⌄`.
          toolbar="editor"
          backdropTone={busy ? 'auto' : 'none'}
          references={[
            ...(contextChip ? [{ id: documentId, label: referenceLabel || documentTitle || `Untitled ${noun}` }] : []),
            ...(handoff ? [{ id: `${COMMENT_CHIP_PREFIX}${handoff.commentId}`, label: handoffChipLabel(handoff) }] : []),
          ]}
          onRemoveReference={(id: string) => {
            if (id.startsWith(COMMENT_CHIP_PREFIX)) clearCommentHandoff(documentId, id.slice(COMMENT_CHIP_PREFIX.length));
            else setContextChip(false);
          }}
          {...(workflows ? {
            draft,
            onDraftChange: (next: RichChatDraft) => setDraft(next),
            toolbarExtras: (
              <DropdownMenu
                // The mockup's control: a bordered 36px button, "Workflow ⌄",
                // the strip's 15px type (ui-components 2.386.0 sizes the rest).
                trigger={<span className="inline-flex items-center gap-2">Workflow<ChevronIcon size={14} aria-hidden="true" /></span>}
                triggerClassName="h-9 px-3 text-[15px] font-medium text-text-primary"
                triggerLabel="Workflow"
                triggerTestId="page-composer-workflow"
                align="start"
                sections={workflowSections}
              />
            ),
          } : {})}
          modeShortcuts
          modeTriggers
          disabledModes={availability.disabledModes}
          modeUnavailableReasons={availability.modeUnavailableReasons}
          modeHints={modeHints}
          modePlaceholders={{
            // The document-calls mockups' words: the conversation is the
            // document's, whether or not anyone has written in it yet.
            chat: `Message this ${surface === 'diagram' ? 'diagram' : 'document'}’s conversation…`,
            agent: agentUnavailableReason
              ?? `Tell the agent what to change in “${clip(documentTitle || `this ${noun}`, 32)}”…`,
            terminal: '$ a line for a running agent loop',
          }}
          submitLabel={workflowInDraft ? 'Prepare run' : { ...EDITOR_SUBMIT_LABELS, agent: 'Send' }}
          commands={commands}
          allowAttachments={allowAttachments}
          // Page actions sit under `Agent ⌄` after the modes (2.386.0): the
          // mockup's strip ends in Send alone.
          {...(actionSections.length > 0 ? { moreActions: actionSections, moreActionsLabel: 'Page actions' } : {})}
          data-testid="page-composer"
        />
      )}
    />
  );
}

export default DocumentComposerDock;
