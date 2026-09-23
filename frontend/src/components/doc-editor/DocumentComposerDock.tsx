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
//                  one chat socket per page, not two. Off, with the reason,
//                  when the page has no conversation.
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
import { FloatingComposerDock } from '@connorhoehn/ui-components/doc-editor';
import {
  RichChatComposer,
  type ComposedMessage,
  type ComposerMode,
} from '@connorhoehn/ui-components/social/rich-composer';
import type { AgentRunPhase } from '@connorhoehn/ui-components/social';
import {
  EDITOR_SUBMIT_LABELS,
  editorModeAvailability,
  editorModeFallback,
  editorModeHints,
} from '../../chat/composerModes';
import { requestAgentEdit, useAgentRunStatus, type AgentRunStatus } from '../../hooks/useAgentRunStatus';
import type { DocumentTaskReport } from './editorShellBinding';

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

/** The composer's text in Agent mode, without the `/agent` prefix the switchable composer adds for the chat router. */
export function pageAgentInstruction(message: Pick<ComposedMessage, 'text'>): string {
  return message.text.replace(/^\s*\/agent\b\s*/i, '').trim();
}

export interface DocumentComposerDockProps {
  documentId: string;
  documentTitle: string;
  idToken: string | null;
  displayName: string;
  /**
   * Chat mode's destination — the page's conversation. Absent when the page
   * has none; Chat is then off and says why. Resolves `false` when the
   * message could not be sent (the draft is kept).
   */
  onChatSend?: (text: string) => boolean | Promise<boolean>;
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
  /** Stubbable for tests. */
  requestEdit?: typeof requestAgentEdit;
  className?: string;
}

export function DocumentComposerDock({
  documentId,
  documentTitle,
  idToken,
  displayName,
  onChatSend,
  onMakeDeck,
  onOpenRun,
  runHref,
  onTaskChange,
  surface = 'page',
  agentUnavailableReason,
  requestEdit = requestAgentEdit,
  className,
}: DocumentComposerDockProps) {
  const noun = surface === 'diagram' ? 'diagram' : 'page';
  const [task, setTask] = useState<PageTask | null>(null);
  const [hiddenTaskId, setHiddenTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
  const modeHints = useMemo(() => editorModeHints(), []);

  const busy = task != null && report != null && (report.status === 'queued' || report.status === 'running');

  // ── send ─────────────────────────────────────────────────────────────────
  const onSend = useCallback(async (message: ComposedMessage): Promise<boolean> => {
    setError(null);
    if (nothingSendable) {
      setError(availability.modeUnavailableReasons[mode] ?? 'Nothing can be sent from here yet.');
      return false;
    }
    if (mode === 'chat') {
      const text = message.text.trim();
      if (!onChatSend || !text) return false;
      return onChatSend(text);
    }
    if (mode !== 'agent' || agentUnavailableReason) return false;
    const instruction = pageAgentInstruction(message);
    if (!instruction) return false;
    if (!idToken) { setError('Sign in to run the document agent.'); return false; }
    try {
      const run = await requestEdit(idToken, { documentId, instruction, requestedByName: displayName });
      setTask({ id: run.runId, kind: 'edit', instruction, startedAt: Date.now(), runId: run.runId, pipelineId: run.pipelineId });
      return true;
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The document agent could not be started.');
      return false;
    }
  }, [mode, nothingSendable, availability, onChatSend, agentUnavailableReason, idToken, requestEdit, documentId, displayName]);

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

  const above = error ? (
    <Banner variant="error" onDismiss={() => setError(null)} data-testid="page-composer-error">{error}</Banner>
  ) : undefined;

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
      composer={(
        <RichChatComposer
          onSend={onSend}
          mode={mode}
          working={busy}
          onModeChange={setMode}
          // The docked card (ui-components 2.377.0): `Agent ▾` as one menu,
          // the document it edits as a chip at the row's end, and the plain
          // themed surface — the console sky only while a run is in progress.
          modeControl="menu"
          // The strip is the mockup's set (ui-components 2.382.0): B, I,
          // link, bulleted list, `/ commands`; the rest under `?`.
          toolbar="compact"
          backdropTone={busy ? 'auto' : 'none'}
          references={[{ id: documentId, label: documentTitle || `Untitled ${noun}` }]}
          modeShortcuts
          modeTriggers
          disabledModes={availability.disabledModes}
          modeUnavailableReasons={availability.modeUnavailableReasons}
          modeHints={modeHints}
          modePlaceholders={{
            chat: `Message this ${noun}’s conversation…`,
            agent: agentUnavailableReason
              ?? `Tell the agent what to change in “${clip(documentTitle || `this ${noun}`, 32)}”…`,
            terminal: '$ a line for a running agent loop',
          }}
          submitLabel={EDITOR_SUBMIT_LABELS}
          {...(actionSections.length > 0 ? {
            submitLead: (
              <DropdownMenu
                trigger={<span className="text-xs font-medium">Page actions ▾</span>}
                triggerLabel="Page actions"
                triggerTestId="page-composer-actions"
                align="end"
                sections={actionSections}
              />
            ),
          } : {})}
          data-testid="page-composer"
        />
      )}
    />
  );
}

export default DocumentComposerDock;
