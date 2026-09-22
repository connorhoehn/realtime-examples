// frontend/src/components/pipelines/ContextInspector.tsx
//
// Context Inspector — shows the accumulated pipeline context object at each
// step boundary during/after execution. Allows developers to inspect what
// data flowed into each step, what it produced, and how the context evolved.
//
// Data sources:
//   - pipeline.step.completed events (output per step)
//   - pipeline.llm.prompt events (resolved template)
//   - pipeline:run:checkpoint events (full context snapshot at boundaries)
//   - StepExecution.input / .output from the PipelineRun snapshot
//
// The component renders a collapsible JSON tree with syntax highlighting.
// New keys added by the active step are highlighted in green.
//
// Styling: Tailwind v4 token classes only (see frontend/src/index.css for the
// utilities-only build that makes these resolve). No inline `style={{...}}` —
// every value below is either a boolean/enum-driven class choice or a static
// design-token class; there are no per-instance dynamic widths/colors here
// that would need a CSS custom property. Class strings mirror the reference
// port already sitting (unexported, unbuilt) in
// ui-components/src/components/pipelines/ContextInspector.tsx +
// context-inspector/* — kept as one file here since this migration is scoped
// to this single file.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Chip, CODE_TONE_SOFT } from '@connorhoehn/ui-components';
import type { PipelineRun, StepAttempt, StepExecution } from '../../types/pipeline';
import { useEventStream } from './context/EventStreamContext';
import type { WildcardEvent } from './context/EventStreamContext';

// ---------------------------------------------------------------------------
// className helper — same clsx + tailwind-merge pair PipelineRunsPanel.tsx
// uses (both already direct deps; ui-components uses the same pair
// internally), so conditional Tailwind classes don't fight each other.
// ---------------------------------------------------------------------------

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface ContextInspectorProps {
  /** The run to inspect (from PipelineRunsContext). */
  run: PipelineRun | null;
  /** Currently selected step — controls which snapshot is shown. */
  activeStepId: string | null;
  /** Callback when the user clicks a step in the step list. */
  onStepSelect?: (stepId: string) => void;
  /**
   * hub#2226: when true AND the run is paused at `activeStepId`, the
   * inspector shows an "Edit" toggle on the input-context tab and exposes
   * the dirty edit buffer + per-row affordances. The Apply combo button
   * lives in the parent toolbar, but the inspector publishes its dirty
   * buffer + reset hook here so the toolbar can hand it to
   * `applyContextPatch`.
   */
  editable?: boolean;
  /**
   * hub#2226: notified whenever the user mutates the edit buffer for the
   * paused step. The parent uses this to enable the Apply combo button and
   * to read the buffer when the user clicks Apply.
   */
  onEditBufferChange?: (
    stepId: string,
    /** When `null`, the buffer was reset (Apply succeeded or user toggled off edit). */
    buffer: Record<string, unknown> | null,
  ) => void;
  /**
   * hub#2226: imperative ref consumers can call to drop the in-memory edit
   * buffer (e.g. after a successful Apply or after the run resumed past
   * pausedAtNodeId). Called by the parent via the `onEditBufferChange(_, null)`
   * round-trip is also acceptable, but a direct reset is simpler from the
   * toolbar callback.
   */
  resetEditBufferKey?: number;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface StepContextSnapshot {
  stepId: string;
  /** Context as it was before this step executed (input). */
  inputContext: Record<string, unknown>;
  /** What this step produced / added. */
  output: unknown;
  /** Context after this step's output was merged. */
  outputContext: Record<string, unknown>;
  /** For LLM steps: the resolved prompt template. */
  resolvedPrompt?: string;
  /** Keys that were newly added to the context by this step. */
  newKeys: string[];
  /** Full StepExecution for metadata access (LLM, error, approvals, duration). */
  stepExecution: StepExecution;
}

// ---------------------------------------------------------------------------
// Context accumulation logic (mirrors PipelineExecutor's accumulateContext)
// ---------------------------------------------------------------------------

function accumulateContext(
  context: Record<string, unknown>,
  stepId: string,
  output: unknown,
): Record<string, unknown> {
  const next = { ...context };
  const steps = { ...((next.steps as Record<string, unknown>) ?? {}) };
  steps[stepId] = output;
  next.steps = steps;

  if (output && typeof output === 'object' && !Array.isArray(output)) {
    Object.assign(next, output as Record<string, unknown>);
  }

  return next;
}

function findNewKeys(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const newKeys: string[] = [];
  for (const key of Object.keys(after)) {
    if (!(key in before)) {
      newKeys.push(key);
    }
  }
  return newKeys;
}

// ---------------------------------------------------------------------------
// Build step snapshots from a PipelineRun
// ---------------------------------------------------------------------------

function buildSnapshots(run: PipelineRun): StepContextSnapshot[] {
  // Order steps by startedAt (chronological execution order).
  const orderedSteps = Object.values(run.steps)
    .filter((s): s is StepExecution => s != null)
    .sort((a, b) => {
      const aStart = a.startedAt ? Date.parse(a.startedAt) : 0;
      const bStart = b.startedAt ? Date.parse(b.startedAt) : 0;
      return aStart - bStart;
    });

  const snapshots: StepContextSnapshot[] = [];
  let currentContext: Record<string, unknown> = {};

  // Seed from trigger payload if present.
  if (run.triggeredBy?.payload && typeof run.triggeredBy.payload === 'object') {
    currentContext = { ...run.triggeredBy.payload };
  }

  for (const step of orderedSteps) {
    const inputContext = { ...currentContext };
    const output = step.output;
    const resolvedPrompt = step.llm?.prompt;

    // Accumulate context with this step's output.
    let outputContext: Record<string, unknown>;
    if (output !== undefined) {
      outputContext = accumulateContext(currentContext, step.nodeId, output);
    } else {
      outputContext = { ...currentContext };
      // Still record in steps map even if output is undefined.
      const steps = {
        ...((outputContext.steps as Record<string, unknown>) ?? {}),
      };
      steps[step.nodeId] = output;
      outputContext.steps = steps;
    }

    const newKeys = findNewKeys(inputContext, outputContext);

    snapshots.push({
      stepId: step.nodeId,
      inputContext,
      output,
      outputContext,
      resolvedPrompt: resolvedPrompt || undefined,
      newKeys,
      stepExecution: step,
    });

    currentContext = outputContext;
  }

  return snapshots;
}

// ---------------------------------------------------------------------------
// JSON Tree component (recursive, collapsible, syntax highlighted)
// ---------------------------------------------------------------------------

interface JsonTreeProps {
  data: unknown;
  depth?: number;
  highlightKeys?: Set<string>;
  keyName?: string;
  isHighlighted?: boolean;
}

const MAX_DEPTH = 12;

type ValueType = 'string' | 'number' | 'boolean' | 'null' | 'bracket';

const VALUE_TYPE_CLASSES: Record<ValueType, string> = {
  string: 'text-code-green',
  number: 'text-code-peach',
  boolean: 'text-code-mauve',
  null: 'text-code-muted',
  bracket: 'text-code-comment',
};

function valueClasses(t: ValueType): string {
  return cn('text-xs', VALUE_TYPE_CLASSES[t]);
}

// Inline highlight wash for a new/changed value or key: a low-opacity
// code-green tint layered over the syntax-highlighted text.
const HIGHLIGHT_VALUE_BG = 'bg-[rgba(166,227,161,0.08)] rounded-sm px-0.5';
const HIGHLIGHT_KEY_BG = 'text-code-green font-bold bg-[rgba(166,227,161,0.1)] rounded-sm px-0.5';

function JsonTree({
  data,
  depth = 0,
  highlightKeys,
  keyName,
  isHighlighted = false,
}: JsonTreeProps) {
  const [collapsed, setCollapsed] = useState(depth > 2);

  if (depth > MAX_DEPTH) {
    return <span className={valueClasses('string')}>{"[max depth]"}</span>;
  }

  const highlighted = isHighlighted || (keyName != null && highlightKeys?.has(keyName));

  if (data === null) {
    return (
      <span className={cn(valueClasses('null'), highlighted && HIGHLIGHT_VALUE_BG)}>
        null
      </span>
    );
  }

  if (data === undefined) {
    return (
      <span className={cn(valueClasses('null'), highlighted && HIGHLIGHT_VALUE_BG)}>
        undefined
      </span>
    );
  }

  if (typeof data === 'boolean') {
    return (
      <span className={cn(valueClasses('boolean'), highlighted && HIGHLIGHT_VALUE_BG)}>
        {String(data)}
      </span>
    );
  }

  if (typeof data === 'number') {
    return (
      <span className={cn(valueClasses('number'), highlighted && HIGHLIGHT_VALUE_BG)}>
        {String(data)}
      </span>
    );
  }

  if (typeof data === 'string') {
    const display = data.length > 120 ? data.slice(0, 120) + '...' : data;
    return (
      <span className={cn(valueClasses('string'), highlighted && HIGHLIGHT_VALUE_BG)}>
        "{display}"
      </span>
    );
  }

  if (Array.isArray(data)) {
    if (data.length === 0) {
      return <span className={valueClasses('bracket')}>[]</span>;
    }
    return (
      <span>
        <span
          className="cursor-pointer select-none text-[9px] mr-1 text-code-muted inline-block w-3 text-center"
          onClick={() => setCollapsed((c) => !c)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setCollapsed((c) => !c); }}
        >
          {collapsed ? '▶' : '▼'}
        </span>
        <span className={valueClasses('bracket')}>[</span>
        {collapsed ? (
          <span className="text-code-muted italic text-[11px] ml-1">{data.length} items</span>
        ) : (
          <div className="pl-4">
            {data.map((item, i) => (
              <div key={i} className="leading-relaxed whitespace-nowrap">
                <span className="text-code-muted text-[11px]">{i}: </span>
                <JsonTree data={item} depth={depth + 1} highlightKeys={highlightKeys} />
                {i < data.length - 1 && <span className={valueClasses('bracket')}>,</span>}
              </div>
            ))}
          </div>
        )}
        <span className={valueClasses('bracket')}>]</span>
      </span>
    );
  }

  if (typeof data === 'object') {
    const entries = Object.entries(data);
    if (entries.length === 0) {
      return <span className={valueClasses('bracket')}>{'{}'}</span>;
    }
    return (
      <span>
        <span
          className="cursor-pointer select-none text-[9px] mr-1 text-code-muted inline-block w-3 text-center"
          onClick={() => setCollapsed((c) => !c)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setCollapsed((c) => !c); }}
        >
          {collapsed ? '▶' : '▼'}
        </span>
        <span className={valueClasses('bracket')}>{'{'}</span>
        {collapsed ? (
          <span className="text-code-muted italic text-[11px] ml-1">{entries.length} keys</span>
        ) : (
          <div className="pl-4">
            {entries.map(([key, val], i) => {
              const keyHighlighted = highlightKeys?.has(key) || isHighlighted;
              return (
                <div key={key} className="leading-relaxed whitespace-nowrap">
                  <span className={cn('text-xs font-medium text-code-blue', keyHighlighted && HIGHLIGHT_KEY_BG)}>
                    {key}
                  </span>
                  <span className={valueClasses('bracket')}>: </span>
                  <JsonTree
                    data={val}
                    depth={depth + 1}
                    highlightKeys={depth === 0 ? highlightKeys : undefined}
                    keyName={key}
                    isHighlighted={keyHighlighted}
                  />
                  {i < entries.length - 1 && <span className={valueClasses('bracket')}>,</span>}
                </div>
              );
            })}
          </div>
        )}
        <span className={valueClasses('bracket')}>{'}'}</span>
      </span>
    );
  }

  return <span className={valueClasses('string')}>{String(data)}</span>;
}

// ---------------------------------------------------------------------------
// Shared content-area primitives
// ---------------------------------------------------------------------------

const SECTION_LABEL_CLASSES = 'text-[10px] text-code-muted font-semibold uppercase';
const CODE_BOX_CLASSES =
  'px-3 py-2.5 bg-surface-inset border border-border rounded-md text-xs text-text-primary whitespace-pre-wrap break-words leading-relaxed max-h-60 overflow-y-auto';

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

type TabId = 'input' | 'output' | 'prompt' | 'details' | 'attempts';

// ---------------------------------------------------------------------------
// AttemptCard — one column in the side-by-side attempt diff
// ---------------------------------------------------------------------------

function AttemptCard({ attempt, label }: { attempt: StepAttempt; label: string }) {
  const succeeded = !attempt.error;
  return (
    <div className="bg-code-bg rounded-md border border-code-border p-2.5 overflow-auto">
      <div className="text-[11px] font-bold text-code-text mb-2">{label}</div>
      <div className="flex gap-1.5 mb-1.5 items-center">
        <Chip palette="code" tone={succeeded ? 'success' : 'danger'} size="xs">
          {succeeded ? 'OK' : 'FAIL'}
        </Chip>
        {attempt.durationMs != null && (
          <span className="text-[10px] text-code-muted">{attempt.durationMs}ms</span>
        )}
      </div>
      {attempt.error && (
        <div className={cn('text-[11px] font-mono mb-1.5 px-2 py-1.5 rounded whitespace-pre-wrap break-words', CODE_TONE_SOFT.danger)}>
          {attempt.error}
        </div>
      )}
      {attempt.output !== undefined && (
        <div>
          <div className="text-[10px] text-code-muted font-semibold mb-1 uppercase">
            Output
          </div>
          <JsonTree data={attempt.output} depth={0} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// hub#2226 — ContextEditTable: per-key edit affordances for the paused step's
// input context. Renders one row per top-level key in `inputContext`, plus a
// "+ Add field" affordance at the bottom. Mutations route through the
// callbacks supplied by the parent so the dirty buffer stays in sync.
// ---------------------------------------------------------------------------

interface ContextEditTableProps {
  inputContext: Record<string, unknown>;
  buffer: Record<string, unknown>;
  parseErrors: Record<string, string>;
  newKeyDraft: { key: string; value: string };
  setNewKeyDraft: (d: { key: string; value: string }) => void;
  onCommitNewKey: () => void;
  onBeginEditKey: (key: string, currentValue: unknown) => void;
  onSetValue: (key: string, value: unknown) => void;
  onRemoveKey: (key: string) => void;
  onParseError: (key: string, msg: string) => void;
}

function classifyValue(v: unknown): 'string' | 'number' | 'boolean' | 'object' {
  if (typeof v === 'string') return 'string';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'object';
}

const EDIT_INPUT_CLASSES = 'w-full px-1.5 py-1 text-xs bg-code-bg text-code-text border border-code-border rounded-sm font-mono';
const EDIT_TEXTAREA_CLASSES = cn(EDIT_INPUT_CLASSES, 'min-h-[60px] resize-y');

function ContextEditTable({
  inputContext,
  buffer,
  parseErrors,
  newKeyDraft,
  setNewKeyDraft,
  onCommitNewKey,
  onBeginEditKey,
  onSetValue,
  onRemoveKey,
  onParseError,
}: ContextEditTableProps) {
  // Union of input-context keys + buffer keys (so newly-added fields render too).
  const keys = useMemo(() => {
    const set = new Set<string>([
      ...Object.keys(inputContext),
      ...Object.keys(buffer),
    ]);
    return Array.from(set);
  }, [inputContext, buffer]);

  return (
    <div data-testid="context-edit-table">
      {keys.map((key) => {
        const inBuffer = key in buffer;
        const baseValue = inBuffer ? buffer[key] : inputContext[key];
        const kind = classifyValue(baseValue);
        const dirty = inBuffer;

        return (
          <div
            key={key}
            className="grid grid-cols-[120px_1fr_auto] gap-2 items-start py-1.5 border-b border-code-border"
            data-testid={`context-edit-row-${key}`}
          >
            <span
              className={cn(
                'text-xs font-medium text-code-blue pt-1 overflow-hidden text-ellipsis whitespace-nowrap',
                dirty && 'text-code-green font-bold',
              )}
              title={key}
            >
              {key}
              {dirty && (
                <span className="ml-1 text-[9px]">●</span>
              )}
            </span>
            <div className="min-w-0">
              {kind === 'boolean' ? (
                <select
                  data-testid={`context-edit-input-${key}`}
                  value={String(baseValue as boolean)}
                  onChange={(e) => onSetValue(key, e.target.value === 'true')}
                  onFocus={() => onBeginEditKey(key, baseValue)}
                  className={EDIT_INPUT_CLASSES}
                >
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : kind === 'number' ? (
                <input
                  data-testid={`context-edit-input-${key}`}
                  type="number"
                  value={String(baseValue as number)}
                  onChange={(e) => {
                    const n = e.target.value === '' ? 0 : Number(e.target.value);
                    onSetValue(key, Number.isNaN(n) ? 0 : n);
                  }}
                  onFocus={() => onBeginEditKey(key, baseValue)}
                  className={EDIT_INPUT_CLASSES}
                />
              ) : kind === 'string' ? (
                <input
                  data-testid={`context-edit-input-${key}`}
                  type="text"
                  value={(baseValue as string) ?? ''}
                  onChange={(e) => onSetValue(key, e.target.value)}
                  onFocus={() => onBeginEditKey(key, baseValue)}
                  className={EDIT_INPUT_CLASSES}
                />
              ) : (
                <ObjectEditor
                  k={key}
                  initial={baseValue}
                  onCommit={(v) => onSetValue(key, v)}
                  onError={(msg) => onParseError(key, msg)}
                  onFocus={() => onBeginEditKey(key, baseValue)}
                />
              )}
              {parseErrors[key] && (
                <div
                  data-testid={`context-edit-parse-error-${key}`}
                  className="text-code-red text-[11px] mt-1"
                >
                  {parseErrors[key]}
                </div>
              )}
            </div>
            <div className="flex gap-1">
              {dirty && (
                <button
                  type="button"
                  data-testid={`context-edit-revert-${key}`}
                  onClick={() => onRemoveKey(key)}
                  title="Drop change"
                  className="px-1.5 py-0.5 text-[10px] bg-transparent text-code-comment border border-code-border rounded-sm cursor-pointer font-mono"
                >
                  ↺
                </button>
              )}
            </div>
          </div>
        );
      })}

      {/* Add field row */}
      <div
        className="grid grid-cols-[120px_1fr_auto] gap-2 items-start py-1.5 mt-2"
        data-testid="context-edit-add-row"
      >
        <input
          data-testid="context-edit-new-key"
          type="text"
          placeholder="key"
          value={newKeyDraft.key}
          onChange={(e) => setNewKeyDraft({ ...newKeyDraft, key: e.target.value })}
          className={EDIT_INPUT_CLASSES}
        />
        <input
          data-testid="context-edit-new-value"
          type="text"
          placeholder='value (string or JSON)'
          value={newKeyDraft.value}
          onChange={(e) => setNewKeyDraft({ ...newKeyDraft, value: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onCommitNewKey();
            }
          }}
          className={EDIT_INPUT_CLASSES}
        />
        <button
          type="button"
          data-testid="context-edit-add-btn"
          onClick={onCommitNewKey}
          disabled={!newKeyDraft.key.trim()}
          className={cn(
            'px-2.5 py-0.5 text-[11px] font-semibold border rounded-sm font-mono',
            newKeyDraft.key.trim()
              ? 'bg-code-green text-code-surface border-code-green cursor-pointer'
              : 'bg-transparent text-code-raised border-code-border cursor-not-allowed',
          )}
        >
          + Add field
        </button>
      </div>
    </div>
  );
}

interface ObjectEditorProps {
  k: string;
  initial: unknown;
  onCommit: (v: unknown) => void;
  onError: (msg: string) => void;
  onFocus: () => void;
}

function ObjectEditor({ k, initial, onCommit, onError, onFocus }: ObjectEditorProps) {
  const [text, setText] = useState<string>(() => {
    try {
      return JSON.stringify(initial, null, 2);
    } catch {
      return '';
    }
  });
  return (
    <textarea
      data-testid={`context-edit-input-${k}`}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onFocus={onFocus}
      onBlur={() => {
        try {
          const parsed = JSON.parse(text);
          onCommit(parsed);
        } catch (err) {
          onError(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
        }
      }}
      className={EDIT_TEXTAREA_CLASSES}
    />
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ContextInspector({
  run,
  activeStepId,
  onStepSelect,
  editable = false,
  onEditBufferChange,
  resetEditBufferKey,
}: ContextInspectorProps) {
  const [activeTab, setActiveTab] = useState<TabId>('input');
  const [compareIdx, setCompareIdx] = useState(0);
  // hub#2226: edit-mode state. Buffer is a flat key→value map (the merge
  // values that will become `{ mode: 'merge', values: editBuffer }`). It is
  // seeded empty when the user toggles edit on; mutations stay local until
  // the parent's Apply combo button runs `applyPatch`.
  const [editMode, setEditMode] = useState(false);
  const [editBuffer, setEditBuffer] = useState<Record<string, unknown>>({});
  const [editBufferStepId, setEditBufferStepId] = useState<string | null>(null);
  // Per-row JSON parse errors for object/array values (textarea blur).
  const [editParseErrors, setEditParseErrors] = useState<Record<string, string>>({});
  // Track in-flight new-key drafts (key name + raw value) before commit.
  const [newKeyDraft, setNewKeyDraft] = useState<{ key: string; value: string }>({
    key: '',
    value: '',
  });
  const [livePrompts, setLivePrompts] = useState<Map<string, string>>(new Map());
  const [liveCheckpoints, setLiveCheckpoints] = useState<Map<string, Record<string, unknown>>>(
    new Map(),
  );
  const prevRunIdRef = useRef<string | null>(null);

  // Reset live state when runId changes.
  useEffect(() => {
    const runId = run?.id ?? null;
    if (runId !== prevRunIdRef.current) {
      prevRunIdRef.current = runId;
      setLivePrompts(new Map());
      setLiveCheckpoints(new Map());
    }
  }, [run?.id]);

  // Subscribe to wildcard events for live checkpoint + prompt updates.
  const handler = useCallback(
    (envelope: unknown) => {
      if (!envelope || typeof envelope !== 'object') return;
      const { eventType, payload } = envelope as WildcardEvent;
      if (!payload || typeof payload !== 'object') return;

      const p = payload as Record<string, unknown>;
      const eventRunId = p.runId as string | undefined;
      if (!run?.id || eventRunId !== run.id) return;

      // Capture resolved prompts from LLM steps.
      if (eventType === 'pipeline.llm.prompt') {
        const stepId = p.stepId as string | undefined;
        const prompt = p.prompt as string | undefined;
        if (stepId && prompt) {
          setLivePrompts((prev) => {
            const next = new Map(prev);
            next.set(stepId, prompt);
            return next;
          });
        }
      }

      // Capture checkpoint events (full context snapshots at step boundaries).
      if (
        eventType === 'pipeline.run.checkpoint' ||
        eventType === 'pipeline.run.checkpointed' ||
        eventType === 'pipeline:run:checkpoint' ||
        eventType === 'pipeline:run:checkpointed'
      ) {
        const context = p.context as Record<string, unknown> | undefined;
        const stepId = p.stepId as string | undefined;
        if (context && stepId) {
          setLiveCheckpoints((prev) => {
            const next = new Map(prev);
            next.set(stepId, context);
            return next;
          });
        }
      }
    },
    [run?.id],
  );

  useEventStream('*', handler);

  // Build snapshots from the run's step data.
  const snapshots = useMemo(() => {
    if (!run) return [];
    return buildSnapshots(run);
  }, [run]);

  // Enhance snapshots with live data.
  const enrichedSnapshots = useMemo(() => {
    return snapshots.map((snapshot) => {
      const livePrompt = livePrompts.get(snapshot.stepId);
      const liveContext = liveCheckpoints.get(snapshot.stepId);
      return {
        ...snapshot,
        resolvedPrompt: snapshot.resolvedPrompt || livePrompt,
        outputContext: liveContext ?? snapshot.outputContext,
      };
    });
  }, [snapshots, livePrompts, liveCheckpoints]);

  // Determine which snapshot to show.
  const activeSnapshot = useMemo(() => {
    if (!activeStepId) return enrichedSnapshots[enrichedSnapshots.length - 1] ?? null;
    return enrichedSnapshots.find((s) => s.stepId === activeStepId) ?? null;
  }, [enrichedSnapshots, activeStepId]);

  // Tab visibility — only show "Resolved Prompt" tab when applicable.
  const showPromptTab = activeSnapshot?.resolvedPrompt != null;
  const stepAttempts = activeSnapshot?.stepExecution.attempts;
  const showAttemptsTab = (stepAttempts?.length ?? 0) >= 2;

  // Reset to 'input' tab if current tab becomes invalid.
  useEffect(() => {
    if (activeTab === 'prompt' && !showPromptTab) setActiveTab('input');
    if (activeTab === 'attempts' && !showAttemptsTab) setActiveTab('input');
  }, [activeTab, showPromptTab, showAttemptsTab]);

  // Reset attempt comparison cursor when the active step changes.
  useEffect(() => {
    setCompareIdx(0);
  }, [activeStepId]);

  // Highlight keys that were added by the active step.
  const newKeysSet = useMemo(() => {
    if (!activeSnapshot) return new Set<string>();
    return new Set(activeSnapshot.newKeys);
  }, [activeSnapshot]);

  // ── hub#2226 edit-mode: gating + buffer wiring ─────────────────────────
  const isPausedAtActive = !!(
    run &&
    run.status === 'paused_at_breakpoint' &&
    activeStepId &&
    (run.currentStepIds?.includes(activeStepId) ||
      // Some snapshots don't keep currentStepIds in sync; fall back to the
      // step's own status.
      activeSnapshot?.stepExecution.status === 'running' ||
      activeSnapshot?.stepExecution.status === 'awaiting' ||
      activeSnapshot?.stepExecution.status === 'pending')
  );
  const editingAllowed = !!editable && !!isPausedAtActive;

  // Reset buffer when the active step changes or the run resumes past it.
  useEffect(() => {
    if (!editingAllowed) {
      if (editMode) setEditMode(false);
      if (Object.keys(editBuffer).length > 0) setEditBuffer({});
      if (editBufferStepId) setEditBufferStepId(null);
      if (Object.keys(editParseErrors).length > 0) setEditParseErrors({});
    } else if (editBufferStepId && editBufferStepId !== activeStepId) {
      setEditBuffer({});
      setEditBufferStepId(null);
      setEditParseErrors({});
    }
    // We deliberately depend on the gating + active-step inputs only; the
    // setters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingAllowed, activeStepId]);

  // Imperative reset hook for the parent (e.g. after a successful Apply).
  useEffect(() => {
    if (resetEditBufferKey === undefined) return;
    setEditBuffer({});
    setEditBufferStepId(null);
    setEditParseErrors({});
    setNewKeyDraft({ key: '', value: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetEditBufferKey]);

  // Notify parent on every buffer change so it can drive the Apply button.
  useEffect(() => {
    if (!editingAllowed || !activeStepId) return;
    if (!onEditBufferChange) return;
    if (Object.keys(editBuffer).length === 0) {
      onEditBufferChange(activeStepId, null);
    } else {
      onEditBufferChange(activeStepId, editBuffer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editBuffer, editingAllowed, activeStepId]);

  const beginEditingKey = useCallback(
    (key: string, currentValue: unknown) => {
      setEditBufferStepId(activeStepId);
      setEditBuffer((prev) => {
        if (key in prev) return prev;
        return { ...prev, [key]: currentValue };
      });
    },
    [activeStepId],
  );

  const setBufferValue = useCallback(
    (key: string, value: unknown) => {
      setEditBufferStepId(activeStepId);
      setEditBuffer((prev) => ({ ...prev, [key]: value }));
      setEditParseErrors((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    [activeStepId],
  );

  const removeBufferKey = useCallback((key: string) => {
    setEditBuffer((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setEditParseErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const setParseError = useCallback((key: string, msg: string) => {
    setEditParseErrors((prev) => ({ ...prev, [key]: msg }));
  }, []);

  const discardChanges = useCallback(() => {
    setEditBuffer({});
    setEditBufferStepId(null);
    setEditParseErrors({});
    setNewKeyDraft({ key: '', value: '' });
  }, []);

  const commitNewKey = useCallback(() => {
    const key = newKeyDraft.key.trim();
    if (!key) return;
    // Parse the value text — try JSON first, fall back to string. Empty string
    // becomes empty string (not undefined) so the user can intentionally set "".
    let parsed: unknown = newKeyDraft.value;
    const v = newKeyDraft.value;
    if (v.trim().length > 0) {
      try {
        parsed = JSON.parse(v);
      } catch {
        parsed = v;
      }
    }
    setBufferValue(key, parsed);
    setNewKeyDraft({ key: '', value: '' });
  }, [newKeyDraft, setBufferValue]);

  if (!run || enrichedSnapshots.length === 0) {
    return (
      <div className="flex flex-col overflow-hidden h-full" data-testid="context-inspector">
        <div className="flex items-center justify-between px-3.5 py-2 border-b border-border shrink-0">
          <span className="text-xs font-bold text-text-primary tracking-wide uppercase">Context Inspector</span>
        </div>
        <div className="flex-1 overflow-auto px-3.5 py-2.5 font-mono text-xs flex items-center justify-center flex-col gap-2">
          <span className="text-[13px] text-code-muted">
            {!run ? 'Run a pipeline to inspect context flow' : 'Waiting for step execution data...'}
          </span>
          <span className="text-[11px] text-code-raised">
            {!run
              ? 'Trigger a run to see inputs, outputs, and context at each step.'
              : 'Context data will appear as steps complete.'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col overflow-hidden h-full" data-testid="context-inspector">
      {/* Header */}
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border shrink-0">
        <span className="text-xs font-bold text-text-primary tracking-wide uppercase">Context Inspector</span>
        {activeSnapshot && activeSnapshot.stepId && (
          <span className="text-[10px] text-code-muted">
            Step: {activeSnapshot.stepId.slice(0, 8)}
          </span>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-0 border-b border-border shrink-0">
        <button
          type="button"
          className={cn(
            'px-3.5 py-1.5 text-[11px] font-semibold bg-transparent border-none cursor-pointer uppercase tracking-wide border-b-2',
            activeTab === 'input' ? 'text-primary border-b-primary' : 'text-text-tertiary border-b-transparent',
          )}
          onClick={() => setActiveTab('input')}
        >
          Input Context
        </button>
        <button
          type="button"
          className={cn(
            'px-3.5 py-1.5 text-[11px] font-semibold bg-transparent border-none cursor-pointer uppercase tracking-wide border-b-2',
            activeTab === 'output' ? 'text-primary border-b-primary' : 'text-text-tertiary border-b-transparent',
          )}
          onClick={() => setActiveTab('output')}
        >
          Output
        </button>
        {showPromptTab && (
          <button
            type="button"
            className={cn(
              'px-3.5 py-1.5 text-[11px] font-semibold bg-transparent border-none cursor-pointer uppercase tracking-wide border-b-2',
              activeTab === 'prompt' ? 'text-primary border-b-primary' : 'text-text-tertiary border-b-transparent',
            )}
            onClick={() => setActiveTab('prompt')}
          >
            Resolved Prompt
          </button>
        )}
        <button
          type="button"
          className={cn(
            'px-3.5 py-1.5 text-[11px] font-semibold bg-transparent border-none cursor-pointer uppercase tracking-wide border-b-2',
            activeTab === 'details' ? 'text-primary border-b-primary' : 'text-text-tertiary border-b-transparent',
          )}
          onClick={() => setActiveTab('details')}
        >
          Details
        </button>
        {showAttemptsTab && (
          <button
            type="button"
            data-testid="attempts-tab"
            className={cn(
              'px-3.5 py-1.5 text-[11px] font-semibold bg-transparent border-none cursor-pointer uppercase tracking-wide border-b-2',
              activeTab === 'attempts' ? 'text-primary border-b-primary' : 'text-text-tertiary border-b-transparent',
            )}
            onClick={() => setActiveTab('attempts')}
          >
            Attempts ({stepAttempts?.length})
          </button>
        )}
      </div>

      {/* Body */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Step list sidebar */}
        <div className="w-[140px] shrink-0 border-r border-border overflow-y-auto">
          {enrichedSnapshots.map((snapshot, idx) => (
            <div
              key={snapshot.stepId || idx}
              className={cn(
                'px-2.5 py-1.5 text-[11px] font-mono border-b border-border overflow-hidden text-ellipsis whitespace-nowrap cursor-pointer',
                snapshot.stepId === (activeStepId ?? activeSnapshot?.stepId)
                  ? 'text-text-primary bg-surface-inset font-semibold'
                  : 'text-text-tertiary font-normal',
              )}
              onClick={() => onStepSelect?.(snapshot.stepId)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onStepSelect?.(snapshot.stepId);
              }}
              title={snapshot.stepId}
            >
              {snapshot.newKeys.length > 0 && (
                <span className="text-code-green mr-1 text-[9px]">+</span>
              )}
              <span className="text-[10px] text-code-comment mr-1">{idx + 1}.</span>
              {snapshot.stepId ? snapshot.stepId.slice(0, 8) : `step-${idx + 1}`}
            </div>
          ))}
        </div>

        {/* Content area */}
        <div className="flex-1 overflow-auto px-3.5 py-2.5 font-mono text-xs">
          {!activeSnapshot ? (
            <div className="flex items-center justify-center h-full text-text-tertiary text-xs italic">
              Select a step to inspect
            </div>
          ) : activeTab === 'input' ? (
            <div>
              <div className="flex items-center justify-between mb-2">
                <div className={SECTION_LABEL_CLASSES}>
                  Input context{activeSnapshot.stepId ? ` — step ${activeSnapshot.stepId.slice(0, 8)}` : ''}
                </div>
                {editingAllowed && (
                  <div className="flex gap-1.5 items-center">
                    {editMode && Object.keys(editBuffer).length > 0 && (
                      <button
                        type="button"
                        onClick={discardChanges}
                        data-testid="context-inspector-discard"
                        className="px-2 py-0.5 text-[10px] font-semibold bg-transparent text-code-red border border-code-border rounded-sm cursor-pointer font-mono"
                      >
                        Discard changes
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const next = !editMode;
                        setEditMode(next);
                        if (!next) discardChanges();
                      }}
                      data-testid="context-inspector-edit-toggle"
                      className={cn(
                        'px-2 py-0.5 text-[10px] font-semibold border rounded-sm cursor-pointer font-mono uppercase tracking-wide',
                        editMode
                          ? 'bg-warning text-white border-warning'
                          : 'bg-transparent text-warning-fg border-warning',
                      )}
                    >
                      {editMode ? 'Editing' : 'Edit'}
                    </button>
                  </div>
                )}
              </div>
              {Object.keys(activeSnapshot.inputContext).length === 0 && !(editingAllowed && editMode) ? (
                <div className="text-code-muted text-xs italic">
                  No input context (first step or no upstream output)
                </div>
              ) : editingAllowed && editMode ? (
                <ContextEditTable
                  inputContext={activeSnapshot.inputContext}
                  buffer={editBuffer}
                  parseErrors={editParseErrors}
                  newKeyDraft={newKeyDraft}
                  setNewKeyDraft={setNewKeyDraft}
                  onCommitNewKey={commitNewKey}
                  onBeginEditKey={beginEditingKey}
                  onSetValue={setBufferValue}
                  onRemoveKey={removeBufferKey}
                  onParseError={setParseError}
                />
              ) : (
                <JsonTree
                  data={activeSnapshot.inputContext}
                  highlightKeys={newKeysSet}
                />
              )}
            </div>
          ) : activeTab === 'output' ? (
            <div>
              <div className={cn(SECTION_LABEL_CLASSES, 'mb-2')}>
                Output{activeSnapshot.stepId ? ` — step ${activeSnapshot.stepId.slice(0, 8)}` : ''}
              </div>
              <JsonTree data={activeSnapshot.output} />
              {activeSnapshot.newKeys.length > 0 && (
                <div className="mt-3">
                  <div className="text-[10px] text-code-green font-semibold uppercase mb-1">
                    New context keys added
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {activeSnapshot.newKeys.map((key) => (
                      <Chip key={key} palette="code" tone="success" size="sm" mono>
                        {key}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : activeTab === 'prompt' ? (
            <div>
              <div className={cn(SECTION_LABEL_CLASSES, 'mb-2')}>
                Resolved prompt template
              </div>
              <div className={CODE_BOX_CLASSES}>
                {activeSnapshot.resolvedPrompt}
              </div>
            </div>
          ) : activeTab === 'details' ? (
            <div>
              <div className={cn(SECTION_LABEL_CLASSES, 'mb-2')}>
                Step execution details
              </div>
              <div className="flex flex-col gap-3">
                {/* Duration */}
                {activeSnapshot.stepExecution.startedAt && (
                  <div>
                    <div className="text-[11px] text-code-blue font-semibold mb-1">Duration</div>
                    <div className="text-[11px] text-code-text">
                      Started: {activeSnapshot.stepExecution.startedAt}
                      {activeSnapshot.stepExecution.completedAt && (
                        <>
                          <br />
                          Completed: {activeSnapshot.stepExecution.completedAt}
                          {activeSnapshot.stepExecution.durationMs != null && (
                            <>
                              <br />
                              Duration: {activeSnapshot.stepExecution.durationMs}ms
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* LLM details */}
                {activeSnapshot.stepExecution.llm && (
                  <div>
                    <div className="text-[11px] text-code-blue font-semibold mb-1">LLM Metrics</div>
                    <div className="text-[11px] text-code-text">
                      Tokens in: {activeSnapshot.stepExecution.llm.tokensIn}
                      <br />
                      Tokens out: {activeSnapshot.stepExecution.llm.tokensOut}
                      {activeSnapshot.stepExecution.llm.firstTokenLatencyMs != null && (
                        <>
                          <br />
                          First token latency: {activeSnapshot.stepExecution.llm.firstTokenLatencyMs}ms
                        </>
                      )}
                    </div>
                    {activeSnapshot.stepExecution.llm.response && (
                      <>
                        <div className="text-[11px] text-code-blue font-semibold mt-2 mb-1">
                          Response Text
                        </div>
                        <div className={CODE_BOX_CLASSES}>
                          {activeSnapshot.stepExecution.llm.response}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Error details */}
                {activeSnapshot.stepExecution.error && (
                  <div>
                    <div className="text-[11px] text-code-red font-semibold mb-1">Error</div>
                    <div className={cn(CODE_BOX_CLASSES, 'border-code-red bg-code-surface')}>
                      <div className="text-code-red font-semibold mb-1">
                        {activeSnapshot.stepExecution.error}
                      </div>
                    </div>
                  </div>
                )}

                {/* Approval records */}
                {activeSnapshot.stepExecution.approvals && activeSnapshot.stepExecution.approvals.length > 0 && (
                  <div>
                    <div className="text-[11px] text-code-blue font-semibold mb-1">
                      Approvals ({activeSnapshot.stepExecution.approvals.length})
                    </div>
                    {activeSnapshot.stepExecution.approvals.map((approval, idx) => (
                      <div key={idx} className={cn(CODE_BOX_CLASSES, 'mb-2')}>
                        <div className="flex gap-2 mb-1">
                          <Chip palette="code" tone={approval.decision === 'approve' ? 'success' : 'danger'} size="xs">
                            {approval.decision.toUpperCase()}
                          </Chip>
                          <span className="text-[11px] text-code-text">{approval.userId}</span>
                        </div>
                        {approval.comment && (
                          <div className="text-[11px] text-code-comment italic">
                            "{approval.comment}"
                          </div>
                        )}
                        <div className="text-[10px] text-code-muted mt-1">
                          {approval.at}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Status */}
                <div>
                  <div className="text-[11px] text-code-blue font-semibold mb-1">Status</div>
                  <div className="text-[11px] text-code-text">
                    {activeSnapshot.stepExecution.status}
                  </div>
                </div>
              </div>
            </div>
          ) : activeTab === 'attempts' && stepAttempts && stepAttempts.length >= 2 ? (
            <div>
              {/* Pair selector */}
              <div className="flex items-center gap-2 mb-3">
                <button
                  type="button"
                  data-testid="attempts-prev"
                  disabled={compareIdx === 0}
                  onClick={() => setCompareIdx((c) => c - 1)}
                  className={cn(
                    'px-2 py-0.5 text-[11px] bg-transparent border border-code-border rounded-sm font-mono',
                    compareIdx === 0 ? 'text-code-raised cursor-not-allowed' : 'text-code-text cursor-pointer',
                  )}
                >
                  ←
                </button>
                <span
                  data-testid="attempts-label"
                  className="text-[11px] text-code-comment flex-1 text-center"
                >
                  Attempt {compareIdx + 1} vs {compareIdx + 2} of {stepAttempts.length}
                </span>
                <button
                  type="button"
                  data-testid="attempts-next"
                  disabled={compareIdx >= stepAttempts.length - 2}
                  onClick={() => setCompareIdx((c) => c + 1)}
                  className={cn(
                    'px-2 py-0.5 text-[11px] bg-transparent border border-code-border rounded-sm font-mono',
                    compareIdx >= stepAttempts.length - 2 ? 'text-code-raised cursor-not-allowed' : 'text-code-text cursor-pointer',
                  )}
                >
                  →
                </button>
              </div>
              {/* Two-column diff */}
              <div className="grid grid-cols-2 gap-2.5">
                <AttemptCard attempt={stepAttempts[compareIdx]} label={`Attempt ${compareIdx + 1}`} />
                <AttemptCard attempt={stepAttempts[compareIdx + 1]} label={`Attempt ${compareIdx + 2}`} />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
