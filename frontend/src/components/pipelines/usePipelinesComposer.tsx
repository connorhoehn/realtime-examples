// frontend/src/components/pipelines/usePipelinesComposer.tsx
//
// The pipelines page's composer, bound to the `/agent` planner. The look is
// ui-components' `ContextComposer` (the one composer every page uses: a
// 42 px idle row that expands to the `Agent ⌄` card on focus); this hook is
// the app half — it returns the props to spread onto it:
//
//   <ContextComposer context={PIPELINES_COMPOSER_CONTEXT} {...usePipelinesComposer(…)} />
//
// The context is an `initiative` (an agent surface with no thread of its
// own); the chip is not the context's but the planner's reference — the
// current row, or "All pipelines".
//
// ## Modes
//
//   Agent (⌥2)     the `/agent` planner: the instruction becomes a DRAFT
//                  definition the person owns (`useGeneratePipelineDraft`), or
//                  a published one whose first run has started ("Create and
//                  run"). The only mode that does anything here.
//   Chat (⌥1)      off, with the reason: a pipelines list has no conversation
//                  to post to. Nothing is ever sent as chat from this card.
//   Terminal (⌥3)  off, with the reason: a terminal line goes to a RUNNING
//                  agent loop, and this page attaches none.
//
// ## What a send does
//
// The primary button reads what the selected send option will do — "Create
// draft" or "Create and run" — and the option is picked from the "Draft only
// ⌄" select beside it (`submitLead`; the library's own `sendOptions` caret
// cannot show which option is current, and §4 risk 10 says the planner never
// fires on Enter without a chosen option). `/agent` is the same send with its
// prefix stripped; `/template <name>` opens the templates modal and `/blank`
// the new-pipeline modal — neither reaches the planner. "+" in the toolbar
// offers the same two.
//
// ## The status line is the task's phase, never a percentage
//
// While the planner works, a `TaskStrip` joined to the card says "Planning…
// 8 s". The result is the composer's own status line: "Draft created · 4
// steps — Open", "Run started — View run", or the server's reason verbatim
// (409 still planning, 422 unreadable instruction). A run's later phases come
// from `useAgentRunStatus` (the `pipeline:run:<runId>` frames), like the page
// editor's composer.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DropdownMenu,
  TaskStrip,
  type AgentTaskStatus,
  type DropdownMenuSection,
} from '@connorhoehn/ui-components/shared';
import {
  type ComposedMessage,
  type ComposerArgumentItem,
  type ComposerCommand,
  type ComposerContext,
  type ComposerMode,
  type ComposerStatus,
  type ContextComposerProps,
} from '@connorhoehn/ui-components/social/rich-composer';
import { taskStatusOfRun } from '../../chat/documentComposer';
import { useAgentRunStatus } from '../../hooks/useAgentRunStatus';
import {
  useGeneratePipelineDraft,
  type GenerateFn,
  type PipelineDraftAction,
  type PipelineDraftTask,
  type UseGeneratePipelineDraftOptions,
} from '../../hooks/useGeneratePipelineDraft';
import { pipelineTemplates } from './templates';

/** Why Chat is off: a pipelines list has no conversation. */
export const PIPELINES_CHAT_UNAVAILABLE = 'Pipelines have no conversation to post to — Agent (⌥2) plans a pipeline from what you type.';
/** Why Terminal is off: nothing on this page is a running loop. */
export const PIPELINES_TERMINAL_UNAVAILABLE = 'No running loop on this page — Terminal sends lines to a running agent loop.';

export const PIPELINES_DISABLED_MODES: readonly ComposerMode[] = ['chat', 'terminal'];
export const PIPELINES_MODE_REASONS: Readonly<Partial<Record<ComposerMode, string>>> = {
  chat: PIPELINES_CHAT_UNAVAILABLE,
  terminal: PIPELINES_TERMINAL_UNAVAILABLE,
};

/** The send options, in menu order. `draft` is the default. */
export const PIPELINE_SEND_OPTIONS: ReadonlyArray<{ id: PipelineDraftAction; label: string; description: string }> = [
  { id: 'draft', label: 'Draft only', description: 'Saves a draft you can open, edit and publish' },
  { id: 'run', label: 'Create and run', description: 'Publishes the plan and starts its first run' },
];

/** The primary button per selected option. */
export const PIPELINE_SUBMIT_LABELS: Readonly<Record<PipelineDraftAction, string>> = {
  draft: 'Create draft',
  run: 'Create and run',
};

export const PIPELINES_PLACEHOLDER = 'Describe a pipeline…';

const clip = (text: string, max = 48) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * What the typed line asks for. Pure: the composer's text, nothing else.
 *   `/blank`            → open the new-pipeline modal
 *   `/template <name>`  → open the templates modal, filtered to `name`
 *   `/agent <text>`     → plan `<text>`
 *   anything else       → plan it
 */
export type ComposerIntent =
  | { kind: 'blank' }
  | { kind: 'template'; query: string }
  | { kind: 'plan'; instruction: string };

export function composerIntentOf(text: string): ComposerIntent {
  const trimmed = text.trim();
  if (/^\/blank\b/i.test(trimmed)) return { kind: 'blank' };
  const template = /^\/template\b\s*(.*)$/is.exec(trimmed);
  if (template) return { kind: 'template', query: (template[1] ?? '').trim() };
  return { kind: 'plan', instruction: trimmed.replace(/^\/agent\b\s*/i, '').trim() };
}

/** The strip's words for a submission, before and after the server answers. */
export function draftTaskStrip(
  task: PipelineDraftTask,
  elapsedSeconds: number,
  runPhase?: { status: AgentTaskStatus; phase: string },
): { label: string; status: AgentTaskStatus; phase: string } | null {
  const verb = task.action === 'run' ? 'Creating and running' : 'Drafting';
  if (task.phase === 'planning') {
    return { label: `${verb}: ${clip(task.instruction)}`, status: 'running', phase: `Planning… ${elapsedSeconds} s` };
  }
  if (task.phase === 'created' && task.action === 'run' && task.result.runId && runPhase) {
    return { label: `Running: ${task.result.pipeline.name}`, status: runPhase.status, phase: runPhase.phase };
  }
  return null;
}

/** The status line for a finished submission. Pure. */
export function draftTaskStatus(
  task: PipelineDraftTask,
  actions: { open: () => void; viewRun: (runId: string) => void },
): ComposerStatus | null {
  if (task.phase === 'planning') return null;
  if (task.phase === 'failed') {
    return { text: task.error.message, tone: task.error.inProgress ? 'warning' : 'danger', 'data-testid': 'pipelines-composer-status' };
  }
  const { result } = task;
  const steps = `${result.planner.steps} step${result.planner.steps === 1 ? '' : 's'}`;
  const planned = result.planner.source === 'fallback' ? ' · planned without the model' : '';
  if (task.action === 'run') {
    if (result.runId) {
      const runId = result.runId;
      return {
        text: `Run started · ${steps}${planned}`,
        tone: 'success',
        action: { label: 'View run', onSelect: () => actions.viewRun(runId), 'data-testid': 'pipelines-composer-view-run' },
        'data-testid': 'pipelines-composer-status',
      };
    }
    return {
      text: `Published, but the run did not start${result.runError ? `: ${result.runError}` : ''}`,
      tone: 'warning',
      action: { label: 'Open', onSelect: actions.open, 'data-testid': 'pipelines-composer-open' },
      'data-testid': 'pipelines-composer-status',
    };
  }
  return {
    text: `Draft created · ${steps}${planned}`,
    tone: 'success',
    action: { label: 'Open', onSelect: actions.open, 'data-testid': 'pipelines-composer-open' },
    'data-testid': 'pipelines-composer-status',
  };
}

/** What the pipelines composer is attached to: an agent surface with no thread. */
export const PIPELINES_COMPOSER_CONTEXT: ComposerContext = { kind: 'initiative', id: 'pipelines', title: 'Pipelines' };

export const PIPELINES_MODES: readonly ComposerMode[] = ['chat', 'agent', 'terminal'];

export interface UsePipelinesComposerOptions {
  idToken: string | null;
  /** The row that is current, when one is — the reference chip and the planner's context. Absent: "All pipelines". */
  currentPipeline?: { id: string; name: string } | null;
  /** Opens a definition in the editor (`/pipelines/:id`). */
  onOpenPipeline: (pipelineId: string) => void;
  /** Opens a run (`/pipelines/:id/runs/:runId`). */
  onOpenRun: (pipelineId: string, runId: string) => void;
  /** Called once per created draft — the page refreshes its catalog and marks the row current. */
  onCreated?: UseGeneratePipelineDraftOptions['onCreated'];
  /** `/template <name>` and "+ › Template…". Absent: the command is off and says so. */
  onOpenTemplates?: (query?: string) => void;
  /** `/blank` and "+ › Start from blank". Absent: the command is off and says so. */
  onStartBlank?: () => void;
  /** Stubbable for tests. */
  generate?: GenerateFn;
}

/** The `ContextComposer` props this hook owns. */
export type PipelinesComposerProps = Pick<ContextComposerProps,
  | 'onSend' | 'mode' | 'onModeChange' | 'modes' | 'disabledModes' | 'modeUnavailableReasons' | 'modePlaceholders'
  | 'submitLabel' | 'submitLead' | 'commands' | 'onCommand' | 'toolbarExtras' | 'references' | 'contextChip'
  | 'allowAttachments' | 'status' | 'strip' | 'working' | 'label' | 'inputLabel'
>;

/** Seconds since `startedAt`, ticking once a second while `running`. */
function useElapsedSeconds(startedAt: number | null, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, startedAt]);
  if (startedAt === null) return 0;
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

export function usePipelinesComposer({
  idToken,
  currentPipeline,
  onOpenPipeline,
  onOpenRun,
  onCreated,
  onOpenTemplates,
  onStartBlank,
  generate,
}: UsePipelinesComposerOptions): PipelinesComposerProps {
  const [action, setAction] = useState<PipelineDraftAction>('draft');
  const [notice, setNotice] = useState<ComposerStatus | null>(null);
  const [stripHiddenFor, setStripHiddenFor] = useState<string | null>(null);
  const { task, busy, submit, dismiss } = useGeneratePipelineDraft({
    idToken,
    ...(onCreated ? { onCreated } : {}),
    ...(generate ? { generate } : {}),
  });

  // ── the run, once "Create and run" started one ───────────────────────────
  const runs = useMemo(
    () => (task?.phase === 'created' && task.result.runId ? [{ runId: task.result.runId, pipelineId: task.result.pipeline.id }] : []),
    [task],
  );
  const statusFor = useAgentRunStatus(runs, idToken);
  const runStatus = runs.length > 0 ? statusFor(runs[0]!.runId) : undefined;
  const runPhase = useMemo(() => {
    if (runs.length === 0) return undefined;
    const status = taskStatusOfRun(runStatus?.phase);
    const phase = status === 'queued' ? 'Starting'
      : status === 'running' ? (runStatus?.stepLabel ?? 'Running')
        : status === 'awaiting' ? (runStatus?.detail ?? 'Waiting for approval')
          : status === 'done' ? (runStatus?.detail ?? 'Completed')
            : (runStatus?.detail ?? (status === 'failed' ? 'Failed' : 'Stopped'));
    return { status, phase };
  }, [runs.length, runStatus]);

  const elapsed = useElapsedSeconds(task?.startedAt ?? null, busy);

  // ── send ─────────────────────────────────────────────────────────────────
  const onSend = useCallback(async (message: ComposedMessage): Promise<boolean> => {
    setNotice(null);
    const intent = composerIntentOf(message.text);
    if (intent.kind === 'blank') {
      if (!onStartBlank) { setNotice({ text: 'Starting from blank is not available here.', tone: 'warning' }); return false; }
      onStartBlank();
      return true;
    }
    if (intent.kind === 'template') {
      if (!onOpenTemplates) { setNotice({ text: 'Templates are not available here.', tone: 'warning' }); return false; }
      onOpenTemplates(intent.query || undefined);
      return true;
    }
    if (!intent.instruction) return false;
    if (busy) {
      setNotice({ text: 'Still planning your last request — wait for it to finish.', tone: 'warning' });
      return false;
    }
    if (!idToken) {
      setNotice({ text: 'Sign in to plan a pipeline.', tone: 'danger' });
      return false;
    }
    const hints = currentPipeline ? [`context: pipeline ${currentPipeline.id} (${currentPipeline.name})`] : undefined;
    const outcome = await submit(intent.instruction, action, hints ? { hints } : undefined);
    // The draft stays in the box on any failure so it can be sent again — the
    // same words replay the same request (see the hook).
    return outcome.ok;
  }, [busy, idToken, submit, action, currentPipeline, onOpenTemplates, onStartBlank]);

  // ── commands ─────────────────────────────────────────────────────────────
  const templateItems = useCallback((query: string): ComposerArgumentItem[] => {
    const q = query.trim().toLowerCase();
    return pipelineTemplates
      .filter((t) => !q || t.name.toLowerCase().includes(q) || t.id.toLowerCase().includes(q) || t.tags.some((tag) => tag.toLowerCase().includes(q)))
      .slice(0, 8)
      .map((t) => ({ id: t.id, label: t.name, hint: t.description, icon: t.icon }));
  }, []);

  const onCommand = useCallback((command: ComposerCommand, argument: ComposerArgumentItem) => {
    if (command.trigger === '/template') onOpenTemplates?.(argument.label);
  }, [onOpenTemplates]);

  const commands = useMemo<ComposerCommand[]>(() => [
    {
      trigger: '/agent',
      label: 'Plan a pipeline from an instruction',
      hint: 'The same planner as /agent in chat; [200k] and --model work here too',
      description: 'Plans the steps, saves a draft you own, and marks its row current. "Create and run" publishes it and starts the first run.',
    },
    {
      trigger: '/template',
      label: 'Start from a template',
      hint: onOpenTemplates ? 'type a template name' : 'Templates are not available here',
      disabled: !onOpenTemplates,
      argument: {
        placeholder: 'type a template name',
        search: templateItems,
        onPick: () => 'execute',
      },
    },
    {
      trigger: '/blank',
      label: 'Start from blank',
      hint: onStartBlank ? 'Opens the new-pipeline dialog' : 'Starting from blank is not available here',
      disabled: !onStartBlank,
    },
  ], [onOpenTemplates, onStartBlank, templateItems]);

  // "+" — the same two entry points as the header's buttons, from the card.
  const insertSections = useMemo<DropdownMenuSection[]>(() => {
    const items = [
      ...(onOpenTemplates ? [{ label: 'Template…', description: 'Pick one of the built-in pipelines to start from', onSelect: () => onOpenTemplates(), 'data-testid': 'pipelines-composer-insert-template' }] : []),
      ...(onStartBlank ? [{ label: 'Start from blank', description: 'An empty pipeline with a name', onSelect: onStartBlank, 'data-testid': 'pipelines-composer-insert-blank' }] : []),
    ];
    return items.length > 0 ? [{ label: 'New pipeline', items }] : [];
  }, [onOpenTemplates, onStartBlank]);

  // ── the "Draft only ▾" select beside the primary button ──────────────────
  const selected = PIPELINE_SEND_OPTIONS.find((o) => o.id === action) ?? PIPELINE_SEND_OPTIONS[0]!;
  const sendOptionSections = useMemo<DropdownMenuSection[]>(() => [{
    label: 'When you send',
    items: PIPELINE_SEND_OPTIONS.map((option) => ({
      label: option.label,
      description: option.description,
      checked: option.id === action,
      onSelect: () => setAction(option.id),
      'data-testid': `pipelines-send-option-${option.id}`,
    })),
  }], [action]);

  // ── strip and status ─────────────────────────────────────────────────────
  const stripWords = task && task.requestId !== stripHiddenFor ? draftTaskStrip(task, elapsed, runPhase) : null;
  const strip: ReactNode = task && stripWords ? (
    <TaskStrip
      label={stripWords.label}
      status={stripWords.status}
      phase={stripWords.phase}
      {...(task.phase === 'created' && task.result.runId ? { onOpen: () => onOpenRun(task.result.pipeline.id, task.result.runId!) } : {})}
      onDismiss={() => setStripHiddenFor(task.requestId)}
      data-testid="pipelines-task-strip"
    />
  ) : undefined;

  const taskStatus = useMemo<ComposerStatus | null>(() => (task ? draftTaskStatus(task, {
    open: () => { if (task.phase === 'created') onOpenPipeline(task.result.pipeline.id); },
    viewRun: (runId) => { if (task.phase === 'created') onOpenRun(task.result.pipeline.id, runId); },
  }) : null), [task, onOpenPipeline, onOpenRun]);
  const status: ComposerStatus | null = notice
    ? { ...notice, onDismiss: () => setNotice(null), 'data-testid': 'pipelines-composer-status' }
    : taskStatus ? { ...taskStatus, onDismiss: dismiss } : null;

  const references = useMemo(() => [
    currentPipeline
      ? { id: currentPipeline.id, label: currentPipeline.name, icon: '⚙', title: `Planning in the context of ${currentPipeline.name}` }
      : { id: 'all-pipelines', label: 'All pipelines', icon: '📄', title: 'Planning a new pipeline' },
  ], [currentPipeline]);

  const toolbarExtras = insertSections.length > 0 ? (
    <DropdownMenu
      trigger={<span aria-hidden="true">+</span>}
      triggerLabel="New pipeline"
      triggerTitle="Template or blank"
      triggerTestId="pipelines-composer-insert"
      align="start"
      sections={insertSections}
    />
  ) : undefined;

  return {
    onSend,
    mode: 'agent',
    // Agent is the only mode that works here; the menu shows why the others are off.
    onModeChange: noModeChange,
    modes: PIPELINES_MODES,
    disabledModes: PIPELINES_DISABLED_MODES,
    modeUnavailableReasons: PIPELINES_MODE_REASONS,
    modePlaceholders: {
      chat: PIPELINES_CHAT_UNAVAILABLE,
      agent: PIPELINES_PLACEHOLDER,
      terminal: PIPELINES_TERMINAL_UNAVAILABLE,
    },
    submitLabel: { agent: PIPELINE_SUBMIT_LABELS[action], chat: PIPELINE_SUBMIT_LABELS[action], terminal: PIPELINE_SUBMIT_LABELS[action] },
    submitLead: (
      <DropdownMenu
        trigger={<span className="text-sm">{selected.label} ▾</span>}
        triggerLabel={`Send option: ${selected.label}`}
        triggerTestId="pipelines-send-option"
        align="end"
        sections={sendOptionSections}
      />
    ),
    commands,
    onCommand,
    ...(toolbarExtras ? { toolbarExtras } : {}),
    // The planner's reference is the chip, not the context's.
    references,
    contextChip: false,
    allowAttachments: false,
    status,
    strip,
    working: busy,
    label: 'Pipelines composer',
    // The editor is a named textbox since ui-components 2.403.1.
    inputLabel: 'Describe a pipeline',
  };
}

const noModeChange = () => {};

export default usePipelinesComposer;
