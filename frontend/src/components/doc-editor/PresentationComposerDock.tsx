// frontend/src/components/doc-editor/PresentationComposerDock.tsx
//
// The presentation editor's floating composer: the library's
// `FloatingComposerDock` holding a `TaskStrip` and a compact
// Chat / Agent / Terminal `RichChatComposer`, bound to the real deck agent.
//
// ## Modes
//
//   Chat (⌥1)      posts to the file's conversation — only when the host
//                  passes one (`onChatSend`); otherwise it is off and says why
//   Agent (⌥2)     the deck agent: revise what the reference chip points at,
//                  add a slide, or draft a whole deck from a grounded file
//   Terminal (⌥3)  a line for the attached, RUNNING agent loop; off with a
//                  reason when there is none (the chat's rule, §3.9)
//
// `/run ` switches to Agent and `>` to Terminal (library `modeTriggers`); the
// shortcuts are bound on the composer, not the window.
//
// ## What the agent is pointed at
//
// One reference chip above the editor says it: "Deck · Slide 2", "Deck ·
// Slide 2 · Bullet 3", "New slide after Slide 2". It follows the slide on
// the stage until the person removes it, which points the agent at the whole
// deck. The "Deck actions" menu beside Send re-attaches the slide, narrows it
// to one part (title, a bullet, a column, the notes — the revise route's
// `target`), switches to "create a slide", or drafts a complete deck from a
// grounded file (a deck-scoped run given only that source).
//
// Every agent action is a pipeline run (`useDeckAgent`): the run writes the
// next revision and the editor opens it. The dock only starts runs and says
// what they are doing; "Open run" goes to the run itself. Undo restores the
// revision from before the run, as a new revision.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DropdownMenu, SegmentedControl, TaskStrip, type DropdownMenuSection } from '@connorhoehn/ui-components';
import { FloatingComposerDock, type DeckSlide, type DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import {
  RichChatComposer,
  type ComposedMessage,
  type ComposerMode,
  type ComposerStatus,
  type ComposerReference,
} from '@connorhoehn/ui-components/social/rich-composer';
import {
  EDITOR_SUBMIT_LABELS,
  editorModeAvailability,
  editorModeFallback,
  editorModeHints,
  sendLoopInstruction,
} from '../../chat/composerModes';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { deckGenerateSources, useDeckRecordings, type DeckGenerateSource, type DeckReviseTarget } from './deckApi';
import type { DeckAgentScope, UseDeckAgentResult } from './useDeckAgent';
import { documentTaskReportOf, targetLabel, useDocumentTask, type DocumentTask, type UseDocumentTaskResult } from './useDocumentTask';
import { useEditorShellBinding } from './editorShellBinding';
import { useNavigateOptional } from '../../hooks/useNavigateOptional';

/** What the next agent instruction acts on. `null` = the whole deck. */
export type DeckComposerReference =
  | { kind: 'slide'; slideId: string }
  | { kind: 'element'; slideId: string; target: DeckReviseTarget }
  | { kind: 'new-slide'; afterSlideId?: string };

export interface PresentationComposerDockProps {
  documentId: string;
  idToken: string | null;
  /** The deck's name, for the reference chip. */
  deckTitle: string;
  spec: DeckSpec | null;
  /** The page's deck agent (`useDeckAgent`) — the page holds it so the filmstrip can read `generatingSlideIds`. */
  agent: UseDeckAgentResult;
  /** The slide on the stage. */
  selectedSlideId?: string;
  /**
   * A generated slide (the Sources slide) is on the stage. It is not in the
   * spec and the agent cannot target it, so the reference drops to the whole
   * deck until a slide of the deck's own is selected again — the chip must
   * not keep naming the slide the stage just left.
   */
  stageGenerated?: boolean;
  /**
   * The deck's source options (the editor's picker list). Its page documents,
   * plus the viewer's recordings with a ready transcript, are what "Draft a
   * complete deck from" offers.
   */
  sourceOptions?: ReadonlyArray<{ documentId: string; title: string; kind?: 'document' | 'transcript' }>;
  /** Overrides the list above — tests, or a host with its own picker. */
  generateSources?: readonly DeckGenerateSource[];
  /** The slides an agent answer changed — the editor's `markChanged`, so the filmstrip says "Edited by agent". */
  onAgentChanged?: (slideIds: string[]) => void;
  /** An agent loop attached to this document (Terminal, Stop, Open run). */
  runId?: string | null;
  onOpenRun?: (runId: string) => void;
  /** Follows an "Open run" link. Default: an in-app navigation that keeps the tab's `?as=`. */
  onNavigate?: (href: string) => void;
  /** Chat mode's destination. Without it Chat is off and says why. */
  onChatSend?: (text: string, reference: DeckComposerReference | null) => void | boolean | Promise<void | boolean>;
  /** The task, when the host already reads it (to feed the workbench); else the dock reads its own. */
  documentTask?: UseDocumentTaskResult;
  /**
   * Called whenever the current task changes. Inside the Documents route the
   * dock already reports it to the workbench (`binding.reportTask`); this is
   * for anything else that wants it.
   */
  onTaskChange?: (task: DocumentTask | null) => void;
  /** Where "Open run" goes on the workbench card, for an attached loop. */
  runHrefOf?: (runId: string) => string | undefined;
  apiBaseUrl?: string;
  /** One-tap instructions shown beside the scope toggle in Agent mode. */
  suggestions?: readonly string[];
  className?: string;
}

/** One-tap instructions beside the scope toggle — the old agent box's chips, kept. */
export const DECK_DOCK_SUGGESTIONS = ['Make the title shorter', 'Tighten the bullets', 'Add speaker notes'] as const;

const clip = (text: string, max = 40) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The parts of a slide the revise route can target, as menu rows. */
export function slideTargets(slide: DeckSlide): Array<{ target: DeckReviseTarget; label: string }> {
  const rows: Array<{ target: DeckReviseTarget; label: string }> = [{ target: { field: 'title' }, label: `Title — ${clip(slide.title)}` }];
  if (slide.eyebrow) rows.push({ target: { field: 'eyebrow' }, label: `Eyebrow — ${clip(slide.eyebrow)}` });
  (slide.bullets ?? []).forEach((bullet, index) => rows.push({ target: { field: 'bullets', index }, label: `Bullet ${index + 1} — ${clip(bullet)}` }));
  if (slide.layout === 'two-column' && slide.columns) {
    rows.push({ target: { field: 'columns', index: 0 }, label: 'Left column' }, { target: { field: 'columns', index: 1 }, label: 'Right column' });
  }
  if (slide.layout === 'chart' && slide.chart) rows.push({ target: { field: 'chart' }, label: 'Chart' });
  if (slide.layout === 'quote' && slide.quote) rows.push({ target: { field: 'quote' }, label: `Quote — ${clip(slide.quote.text)}` });
  if (slide.layout === 'image' && slide.image) rows.push({ target: { field: 'image' }, label: 'Image' });
  rows.push({ target: { field: 'notes' }, label: slide.notes ? 'Speaker notes' : 'Speaker notes (none yet)' });
  return rows;
}

/** A reference is only kept while what it points at still exists. */
export function validReference(reference: DeckComposerReference | null, spec: DeckSpec | null): DeckComposerReference | null {
  if (!reference || !spec) return reference;
  if (reference.kind === 'new-slide') {
    return !reference.afterSlideId || spec.slides.some((slide) => slide.id === reference.afterSlideId) ? reference : { kind: 'new-slide' };
  }
  const slide = spec.slides.find((candidate) => candidate.id === reference.slideId);
  if (!slide) return null;
  if (reference.kind === 'element') {
    const ok = slideTargets(slide).some((row) => row.target.field === reference.target.field && row.target.index === reference.target.index);
    return ok ? reference : { kind: 'slide', slideId: slide.id };
  }
  return reference;
}

/** The chip's words: "Release plan · Slide 2 · Bullet 3". */
export function referenceLabel(reference: DeckComposerReference, spec: DeckSpec | null, deckTitle: string): string {
  const numberOf = (id?: string) => (id && spec ? spec.slides.findIndex((slide) => slide.id === id) + 1 : 0);
  if (reference.kind === 'new-slide') {
    const n = numberOf(reference.afterSlideId);
    return n > 0 ? `${deckTitle} · New slide after Slide ${n}` : `${deckTitle} · New slide`;
  }
  const n = numberOf(reference.slideId);
  const slide = n > 0 ? `Slide ${n}` : 'Slide';
  if (reference.kind === 'element') {
    const part = targetLabel(reference.target);
    return `${deckTitle} · ${slide} · ${part.charAt(0).toUpperCase()}${part.slice(1)}`;
  }
  return `${deckTitle} · ${slide}`;
}

/** The agent scope a reference sends. */
export function scopeOfReference(reference: DeckComposerReference | null): DeckAgentScope {
  if (!reference || reference.kind === 'new-slide') return { kind: 'deck' };
  if (reference.kind === 'element') return { kind: 'element', slideId: reference.slideId, target: reference.target };
  return { kind: 'slide', slideId: reference.slideId };
}

/** Agent-mode placeholder, saying what Enter will act on. */
export function agentPlaceholder(reference: DeckComposerReference | null, spec: DeckSpec | null): string {
  if (!reference) return 'Tell the agent what to change across the whole deck…';
  if (reference.kind === 'new-slide') return 'Describe the slide to add — the agent cites the deck’s sources…';
  const n = spec ? spec.slides.findIndex((slide) => slide.id === reference.slideId) + 1 : 0;
  if (reference.kind === 'element') {
    // "bullet 2" names one part already; "title" / "bullets" / "speaker notes" read with "the".
    const label = targetLabel(reference.target);
    const part = /\d$/.test(label) ? label : `the ${label}`;
    return `Tell the agent how to change ${part} on slide ${n || ''}…`.replace(' …', '…');
  }
  return `Tell the agent what to change on slide ${n || ''}…`.replace(' …', '…');
}

/** The composer's text in agent mode, without the `/agent` prefix the switchable composer adds for the chat router. */
export function agentInstruction(message: Pick<ComposedMessage, 'text'>): string {
  return message.text.replace(/^\s*\/agent\b\s*/i, '').trim();
}

/** What about a task is visible — its identity for "did it change". Functions are left out. */
export function taskSignature(task: DocumentTask | null): string {
  if (!task) return '';
  return JSON.stringify([task.id, task.source, task.title, task.status, task.phase, task.percent, task.startedLabel, task.reason, task.slideIds, !!task.onStop, task.stopping, task.pauseUnavailableReason, task.runId, task.runHref]);
}

type Notice = { tone: 'success' | 'info' | 'warning' | 'error'; text: string; undo?: boolean };

export function PresentationComposerDock({
  documentId,
  idToken,
  deckTitle,
  spec,
  agent,
  selectedSlideId,
  stageGenerated = false,
  sourceOptions,
  generateSources: generateSourcesOverride,
  onAgentChanged,
  runId = null,
  onOpenRun,
  onChatSend,
  documentTask,
  onTaskChange,
  runHrefOf,
  onNavigate,
  apiBaseUrl = PLATFORM_API_URL,
  suggestions = DECK_DOCK_SUGGESTIONS,
  className,
}: PresentationComposerDockProps) {
  const slideNumberOf = useCallback(
    (id: string) => {
      const index = spec?.slides.findIndex((slide) => slide.id === id) ?? -1;
      return index >= 0 ? index + 1 : undefined;
    },
    [spec],
  );
  // "Open run" keeps the tab's dev identity (`?as=`) like every other link.
  const navigateInApp = useNavigateOptional();
  const followRun = onNavigate ?? navigateInApp;
  const ownTask = useDocumentTask({ documentId, idToken, runId: documentTask ? null : runId, agent, slideNumberOf });
  const taskState = documentTask ?? ownTask;
  const { task, instructableRunId } = taskState;

  // Handed over only when something a reader would see changed: the task
  // object is rebuilt on every render, and a host that stores it in state
  // would otherwise loop.
  const taskKey = taskSignature(task);
  const taskRef = useRef(task);
  taskRef.current = task;
  // Through a ref: the binding (and its `reportTask`) is rebuilt whenever the
  // route re-renders, and the workbench store re-renders the route. Keyed on
  // the function, the effects below reported null-then-task on every render —
  // two store changes per render, an endless loop that hung the tab.
  const binding = useEditorShellBinding();
  const reportRef = useRef(binding?.reportTask);
  reportRef.current = binding?.reportTask;
  const hasBinding = !!binding;
  const runHrefRef = useRef(runHrefOf);
  runHrefRef.current = runHrefOf;
  useEffect(() => {
    onTaskChange?.(taskRef.current);
    reportRef.current?.(documentTaskReportOf(taskRef.current, runHrefRef.current));
  }, [taskKey, onTaskChange, hasBinding]);
  // The workbench outlives this editor (it sits in the explorer's column): a
  // closed editor must not leave its last task on the card.
  useEffect(() => () => { reportRef.current?.(null); }, [documentId]);

  // Recordings are read only when there is no override — one GET per open editor.
  const recordings = useDeckRecordings(idToken, !generateSourcesOverride);
  const generateSources = useMemo(
    () => generateSourcesOverride ?? deckGenerateSources(sourceOptions ?? [], recordings),
    [generateSourcesOverride, sourceOptions, recordings],
  );

  // ── modes ────────────────────────────────────────────────────────────────
  const availability = useMemo(
    () => editorModeAvailability({ hasConversation: !!onChatSend, instructableRunId: instructableRunId ?? null }),
    [onChatSend, instructableRunId],
  );
  const [requestedMode, setMode] = useState<ComposerMode>(onChatSend ? 'chat' : 'agent');
  const mode = editorModeFallback(requestedMode, availability);
  const modeHints = useMemo(() => editorModeHints(), []);

  // ── reference chip ───────────────────────────────────────────────────────
  // Follows the stage's slide until the person removes it ("whole deck") or
  // picks something else from the menu.
  const [reference, setReference] = useState<DeckComposerReference | null>(
    selectedSlideId ? { kind: 'slide', slideId: selectedSlideId } : null,
  );
  const [detached, setDetached] = useState(false);
  useEffect(() => {
    if (stageGenerated) {
      // Whole deck while the Sources slide is on the stage; a pending "new
      // slide" keeps its place after the last slide of the deck's own.
      setReference((current) => (current?.kind === 'new-slide' ? current : null));
      return;
    }
    if (detached || !selectedSlideId) return;
    setReference((current) => (current?.kind === 'new-slide' ? { kind: 'new-slide', afterSlideId: selectedSlideId }
      : current && 'slideId' in current && current.slideId === selectedSlideId ? current
        : { kind: 'slide', slideId: selectedSlideId }));
  }, [selectedSlideId, detached, stageGenerated]);
  const effectiveReference = validReference(reference, spec);

  const references = useMemo<ComposerReference[]>(
    () => (effectiveReference && mode === 'agent'
      ? [{ id: 'deck-reference', label: referenceLabel(effectiveReference, spec, deckTitle) }]
      : []),
    [effectiveReference, spec, deckTitle, mode],
  );
  const removeReference = useCallback(() => { setReference(null); setDetached(true); }, []);

  const selectedSlide = spec?.slides.find((slide) => slide.id === selectedSlideId);
  const selectedNumber = selectedSlideId ? slideNumberOf(selectedSlideId) : undefined;

  // ── notices ──────────────────────────────────────────────────────────────
  const [notice, setNotice] = useState<Notice | null>(null);
  const [hiddenTaskId, setHiddenTaskId] = useState<string | null>(null);

  const actionSections = useMemo<DropdownMenuSection[]>(() => {
    const sections: DropdownMenuSection[] = [];
    if (selectedSlide) {
      sections.push({
        label: `Point the agent at slide ${selectedNumber ?? ''}`.trim(),
        items: [
          {
            label: `Reference slide ${selectedNumber ?? ''}`.trim(),
            description: 'Revise the slide on the stage',
            active: effectiveReference?.kind === 'slide',
            onSelect: () => { setMode('agent'); setDetached(false); setReference({ kind: 'slide', slideId: selectedSlide.id }); },
            'data-testid': 'deck-action-reference-slide',
          },
          {
            label: 'Revise one part',
            description: 'A title, one bullet, a column, the notes',
            submenu: [{
              items: slideTargets(selectedSlide).map((row) => ({
                label: row.label,
                active: effectiveReference?.kind === 'element' && effectiveReference.target.field === row.target.field && effectiveReference.target.index === row.target.index,
                onSelect: () => { setMode('agent'); setDetached(true); setReference({ kind: 'element', slideId: selectedSlide.id, target: row.target }); },
                'data-testid': `deck-action-target-${row.target.field}${row.target.index !== undefined ? `-${row.target.index}` : ''}`,
              })),
            }],
            'data-testid': 'deck-action-revise-part',
          },
        ],
      });
    }
    sections.push({
      label: 'Create',
      items: [
        {
          label: selectedNumber ? `Add a slide after slide ${selectedNumber}` : 'Add a slide',
          description: 'Describe it; the agent writes it from the deck’s sources',
          active: effectiveReference?.kind === 'new-slide',
          onSelect: () => { setMode('agent'); setDetached(true); setReference({ kind: 'new-slide', ...(selectedSlideId ? { afterSlideId: selectedSlideId } : {}) }); },
          'data-testid': 'deck-action-create-slide',
        },
        {
          label: 'Whole deck',
          description: 'Revise across every slide',
          active: !effectiveReference,
          onSelect: () => { setMode('agent'); removeReference(); },
          'data-testid': 'deck-action-whole-deck',
        },
      ],
    });
    if (generateSources.length > 0) {
      sections.push({
        label: 'Draft a complete deck from',
        items: generateSources.map((source, index) => ({
          label: source.title,
          description: 'A run redrafts the deck from this file and saves it as the next revision',
          onSelect: () => {
            setNotice(null);
            void agent.generateDeck(source).then((outcome) => {
              if (!outcome.ok) return;
              if (outcome.result.revisionId) onAgentChanged?.(outcome.result.changedSlideIds);
              setNotice({ tone: outcome.result.revisionId ? 'success' : 'info', text: outcome.result.summary, undo: !!outcome.result.revisionId });
            });
          },
          'data-testid': `deck-action-generate-${index}`,
        })),
      });
    }
    return sections;
  }, [selectedSlide, selectedNumber, selectedSlideId, effectiveReference, generateSources, agent, removeReference, onAgentChanged]);

  // ── send ─────────────────────────────────────────────────────────────────
  /** One agent instruction against whatever the reference points at. */
  const runAgent = useCallback(async (instruction: string): Promise<boolean> => {
    if (!instruction) return false;
    setNotice(null);
    const outcome = effectiveReference?.kind === 'new-slide'
      ? await agent.createSlide(instruction, effectiveReference.afterSlideId)
      : await agent.revise(instruction, scopeOfReference(effectiveReference));
    if (!outcome.ok) return false; // keep the draft; the error banner says why
    const { summary, warnings, changedSlideIds, revisionId, rebasedOnto } = outcome.result;
    if (revisionId) onAgentChanged?.(changedSlideIds);
    const rebased = rebasedOnto ? `Saved on top of ${rebasedOnto}, which landed while the agent worked.` : '';
    setNotice({
      tone: !revisionId ? 'info' : warnings.length ? 'warning' : 'success',
      text: [summary, rebased, ...warnings].filter(Boolean).join(' '),
      undo: !!revisionId,
    });
    if (effectiveReference?.kind === 'new-slide') {
      // The new slide exists now; the next instruction is about it or the stage again.
      setDetached(false);
      setReference(selectedSlideId ? { kind: 'slide', slideId: selectedSlideId } : null);
    }
    return true;
  }, [effectiveReference, agent, selectedSlideId, onAgentChanged]);

  const onSend = useCallback(async (message: ComposedMessage): Promise<boolean> => {
    if (mode === 'chat') {
      if (!onChatSend) return false;
      const sent = await onChatSend(message.text.trim(), effectiveReference);
      return sent !== false;
    }
    return runAgent(agentInstruction(message));
  }, [mode, onChatSend, effectiveReference, runAgent]);

  /** This slide / Whole deck — the same switch as the chip, for one click. */
  const scopeValue = effectiveReference && effectiveReference.kind !== 'new-slide' ? 'slide' : effectiveReference ? 'new' : 'deck';
  const onScopeChange = useCallback((value: string) => {
    if (value === 'deck') { removeReference(); return; }
    if (selectedSlideId) { setDetached(false); setReference({ kind: 'slide', slideId: selectedSlideId }); }
  }, [removeReference, selectedSlideId]);

  const onShellCommand = useCallback((command: string) => {
    if (!instructableRunId) return;
    void sendLoopInstruction(apiBaseUrl, instructableRunId, command, idToken).then((outcome) => {
      setNotice({ tone: outcome.ok ? 'success' : outcome.busy ? 'info' : 'error', text: outcome.message });
    });
  }, [instructableRunId, apiBaseUrl, idToken]);

  const [dismissedUndoId, setDismissedUndoId] = useState<string | null>(null);
  const undo = useCallback(() => {
    void agent.undo().then((done) => {
      if (done) setNotice({ tone: 'info', text: 'Restored the revision from before the agent’s edit, saved as a new revision.' });
    });
  }, [agent]);

  // ── strip ────────────────────────────────────────────────────────────────
  const strip = task && task.id !== hiddenTaskId ? (
    <TaskStrip
      label={task.title}
      status={task.status}
      {...(task.phase ? { phase: task.phase } : {})}
      {...(task.percent !== undefined ? { percent: task.percent } : {})}
      {...(task.onStop ? { onStop: task.onStop } : {})}
      {...(task.runHref
        ? { onOpen: () => followRun(task.runHref!) }
        : task.runId && onOpenRun ? { onOpen: () => onOpenRun(task.runId!) } : {})}
      onDismiss={() => setHiddenTaskId(task.id)}
      data-testid="presentation-task-strip"
    />
  ) : undefined;

  // One status line INSIDE the composer, not a banner stacked on the dock:
  // the dock is pinned under the slide stage and every row it adds is a row
  // the stage loses (at 1280×720 the banner + scope + chips left it ~58 px).
  const error = agent.error;
  const undoAction = { label: 'Undo', onSelect: undo, 'data-testid': 'presentation-composer-undo' };
  const status: ComposerStatus | null = error ? {
    text: error.message,
    tone: error.kind === 'conflict' || error.kind === 'timeout' ? 'warning' : 'danger',
    onDismiss: agent.clearError,
    'data-testid': 'presentation-composer-error',
  } : notice ? {
    text: notice.text,
    tone: notice.tone === 'error' ? 'danger' : notice.tone,
    ...(notice.undo && agent.canUndo ? { action: undoAction } : {}),
    // The notice that offered Undo IS the offer: dismissing it must not hand
    // the line straight to the history-derived offer below, which reads as the
    // × doing nothing (live: two clicks to clear it).
    onDismiss: () => {
      if (notice.undo && agent.undoable) setDismissedUndoId(agent.undoable.revisionId);
      setNotice(null);
    },
    'data-testid': 'presentation-composer-notice',
  } : agent.canUndo && agent.undoable && dismissedUndoId !== agent.undoable.revisionId ? {
    // No notice in hand (a remount, a reload, another tab's run) but the head
    // is still the agent's edit: the history says so, and Undo stays offered.
    text: `${agent.undoable.label ? `${agent.undoable.label} is the agent’s edit.` : 'The open revision is the agent’s edit.'}${agent.undoable.beforeLabel ? ` Undo restores ${agent.undoable.beforeLabel} as a new revision.` : ''}`,
    tone: 'info',
    action: undoAction,
    onDismiss: () => setDismissedUndoId(agent.undoable?.revisionId ?? null),
    'data-testid': 'presentation-composer-undo-offer',
  } : null;
  // The scope rides the composer's mode row; suggestions show only for an
  // empty, focused input (or in its `?` menu when narrower) — see
  // RichChatComposer `density="compact"`, `modeRowEnd`, `suggestions`.
  const scopeControl = mode === 'agent' ? (
    <SegmentedControl
      size="sm"
      aria-label="What the agent edits"
      options={[
        { value: 'slide', label: selectedNumber ? `This slide (${selectedNumber})` : 'This slide' },
        { value: 'deck', label: 'Whole deck' },
        ...(scopeValue === 'new' ? [{ value: 'new', label: 'New slide' }] : []),
      ]}
      value={scopeValue}
      onChange={onScopeChange}
      disabled={agent.busy || !selectedSlideId}
      data-testid="presentation-composer-scope"
    />
  ) : undefined;
  const offeredSuggestions = mode === 'agent' && !agent.busy ? suggestions : [];

  return (
    <FloatingComposerDock
      label="Presentation composer"
      strip={strip}
      className={className}
      data-testid="presentation-composer-dock"
      composer={(
        <RichChatComposer
          onSend={onSend}
          density="compact"
          status={status}
          {...(scopeControl ? { modeRowEnd: scopeControl } : {})}
          suggestions={offeredSuggestions}
          onSuggestion={(suggestion) => { void runAgent(suggestion); }}
          mode={mode}
          working={agent.busy}
          onModeChange={setMode}
          // The docked card (ui-components 2.377.0): `Agent ▾` as one menu,
          // the slide chip and scope at the row's end, the plain themed
          // surface — the console sky only while a run is in progress.
          modeControl="menu"
          // The strip is the mockup's set (ui-components 2.382.0): B, I,
          // link, bulleted list, `/ commands`; the rest under `?`.
          toolbar="compact"
          backdropTone={agent.busy ? 'auto' : 'none'}
          modeShortcuts
          modeTriggers
          disabledModes={availability.disabledModes}
          modeUnavailableReasons={availability.modeUnavailableReasons}
          modeHints={modeHints}
          modePlaceholders={{
            chat: 'Message this presentation’s conversation…',
            agent: agentPlaceholder(effectiveReference, spec),
            terminal: '$ a line for the running agent loop',
          }}
          submitLabel={EDITOR_SUBMIT_LABELS}
          references={references}
          onRemoveReference={removeReference}
          {...(instructableRunId ? { onShellCommand } : {})}
          submitLead={(
            <DropdownMenu
              trigger={<span className="text-xs font-medium">Deck actions ▾</span>}
              triggerLabel="Deck actions"
              triggerTestId="presentation-composer-actions"
              align="end"
              sections={actionSections}
              data-testid="presentation-composer-actions-menu"
            />
          )}
          allowAttachments={false}
          data-testid="presentation-composer"
        />
      )}
    />
  );
}

export default PresentationComposerDock;
