// frontend/src/components/pipelines/PipelineRunDiff.tsx
//
// Full pipeline run diff view — compare two runs of the same pipeline
// side-by-side. Shows: summary, step-by-step comparison, output diff per
// step, and context evolution diff.
//
// Route: /pipelines/:pipelineId/compare?a=runIdA&b=runIdB

import { useMemo, useState } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  Button,
  Card,
  CollapsibleSection,
  EmptyState,
  Inline,
  SectionLabel,
  SkeletonCard,
  Stack,
  StatusPill,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
  type StatusPillState,
} from '@connorhoehn/ui-components/shared';

import { useCompareRuns } from './hooks/useCompareRuns';
import { aggregateCost, formatUsd } from './cost/llmPricing';
import type {
  PipelineDefinition,
  PipelineRun,
  RunStatus,
  StepExecution,
} from '../../types/pipeline';
import { formatDate, formatDuration } from './utils/formatTime';

// ---------------------------------------------------------------------------
// Local `cn` — matches the pattern PipelineRunsPanel.tsx established: no
// shared classname-merge util in this file, so `clsx` + `tailwind-merge`
// (already direct deps, ui-components uses the same pair internally).
// ---------------------------------------------------------------------------

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Props (for embedding) and route entry point
// ---------------------------------------------------------------------------

export interface PipelineRunDiffProps {
  pipelineId: string;
  runIdA: string;
  runIdB: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDelta(ms: number): string {
  if (ms === 0) return '0ms';
  const sign = ms > 0 ? '+' : '-';
  return `${sign}${formatDuration(Math.abs(ms))}`;
}

/** Maps a run status onto <StatusPill>'s fixed state vocabulary — mirrors
 * PipelineRunsPanel's `statusPillInfo` mapping (including `pending`). */
function runStatusVariant(s: RunStatus): StatusPillState {
  switch (s) {
    case 'completed':         return 'success';
    case 'rejected':          return 'error';
    case 'failed':            return 'error';
    case 'cancelled':         return 'neutral';
    case 'awaiting_approval': return 'warning';
    case 'stuck':             return 'warning';
    case 'running':           return 'info';
    case 'pending':           return 'pending';
    default:                  return 'neutral';
  }
}

/** Same mapping for a step's (freeform) status string. */
function stepStatusVariant(s: string): StatusPillState {
  switch (s) {
    case 'completed': return 'success';
    case 'failed':    return 'error';
    case 'cancelled': return 'neutral';
    case 'skipped':   return 'neutral';
    case 'running':   return 'info';
    case 'awaiting':  return 'warning';
    default:          return 'neutral';
  }
}

function lookupNodeName(
  def: PipelineDefinition | null,
  nodeId: string,
): string {
  if (!def) return nodeId;
  const node = def.nodes.find((n) => n.id === nodeId);
  if (!node) return nodeId;
  if (node.data.type === 'condition' && (node.data as { label?: string }).label) {
    return (node.data as { label: string }).label;
  }
  const label = (node.data as { label?: unknown }).label;
  if (typeof label === 'string' && label) return label;
  return node.type.charAt(0).toUpperCase() + node.type.slice(1);
}

function modelByNodeIdMap(def: PipelineDefinition | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!def) return map;
  for (const node of def.nodes) {
    if (node.data.type === 'llm') map.set(node.id, node.data.model);
  }
  return map;
}

function runCostLabel(
  run: PipelineRun,
  modelMap: Map<string, string>,
): string {
  const steps = Object.values(run.steps)
    .filter((s) => !!s.llm)
    .map((s) => ({
      model: modelMap.get(s.nodeId),
      tokensIn: s.llm?.tokensIn ?? 0,
      tokensOut: s.llm?.tokensOut ?? 0,
    }));
  return formatUsd(aggregateCost(steps).total);
}

// ---------------------------------------------------------------------------
// Simple JSON diff utilities
// ---------------------------------------------------------------------------

interface JsonDiffEntry {
  key: string;
  type: 'added' | 'removed' | 'changed' | 'unchanged';
  valueA?: string;
  valueB?: string;
}

/**
 * Flatten a JSON value to dot-notation key-value pairs. Handles nested objects
 * and arrays (arrays become key.0, key.1, etc). Depth is capped at 6 levels
 * to avoid runaway recursion on circular-ish structures.
 */
function flattenJson(
  obj: unknown,
  prefix = '',
  depth = 0,
): Map<string, string> {
  const result = new Map<string, string>();
  if (depth > 6 || obj == null) {
    result.set(prefix || '(root)', String(obj));
    return result;
  }

  if (typeof obj !== 'object') {
    result.set(prefix || '(root)', JSON.stringify(obj));
    return result;
  }

  if (Array.isArray(obj)) {
    if (obj.length === 0) {
      result.set(prefix || '(root)', '[]');
    } else {
      for (let i = 0; i < obj.length; i++) {
        const childPrefix = prefix ? `${prefix}.${i}` : String(i);
        for (const [k, v] of flattenJson(obj[i], childPrefix, depth + 1)) {
          result.set(k, v);
        }
      }
    }
    return result;
  }

  const entries = Object.entries(obj as Record<string, unknown>);
  if (entries.length === 0) {
    result.set(prefix || '(root)', '{}');
  } else {
    for (const [key, val] of entries) {
      const childPrefix = prefix ? `${prefix}.${key}` : key;
      for (const [k, v] of flattenJson(val, childPrefix, depth + 1)) {
        result.set(k, v);
      }
    }
  }
  return result;
}

function computeJsonDiff(a: unknown, b: unknown): JsonDiffEntry[] {
  const flatA = flattenJson(a);
  const flatB = flattenJson(b);
  const allKeys = new Set([...flatA.keys(), ...flatB.keys()]);
  const entries: JsonDiffEntry[] = [];

  for (const key of allKeys) {
    const valA = flatA.get(key);
    const valB = flatB.get(key);
    if (valA === undefined) {
      entries.push({ key, type: 'added', valueB: valB });
    } else if (valB === undefined) {
      entries.push({ key, type: 'removed', valueA: valA });
    } else if (valA !== valB) {
      entries.push({ key, type: 'changed', valueA: valA, valueB: valB });
    } else {
      entries.push({ key, type: 'unchanged', valueA: valA, valueB: valB });
    }
  }

  // Sort: changed/added/removed first, then unchanged
  const typeOrder: Record<JsonDiffEntry['type'], number> = {
    changed: 0,
    added: 1,
    removed: 2,
    unchanged: 3,
  };
  entries.sort((a, b) => {
    const o = typeOrder[a.type] - typeOrder[b.type];
    if (o !== 0) return o;
    return a.key.localeCompare(b.key);
  });

  return entries;
}

// ---------------------------------------------------------------------------
// Diff entry row — shared by the output diff and context diff sections.
// Tone classes mirror the pattern ui-components' own DiffOutputViewer uses
// (bg-success-bg/text-success-fg, bg-danger-bg/text-danger-fg, etc) — design
// tokens via Tailwind classes, no literal colour.
// ---------------------------------------------------------------------------

const DIFF_TYPE_CLASSES: Record<JsonDiffEntry['type'], string> = {
  added:     'bg-success-bg text-success-fg',
  removed:   'bg-danger-bg text-danger-fg line-through',
  changed:   'bg-warning-bg text-warning-fg',
  unchanged: 'text-text-tertiary',
};

function DiffEntryRow({ entry, keyWidthClass, showUnchangedValue }: {
  entry: JsonDiffEntry;
  keyWidthClass: string;
  showUnchangedValue?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-baseline gap-2 rounded-sm px-2 py-0.5 font-mono text-[11px]',
        DIFF_TYPE_CLASSES[entry.type],
      )}
    >
      <span className={cn('shrink-0 font-semibold', keyWidthClass)}>
        {entry.type === 'added' && '+ '}
        {entry.type === 'removed' && '- '}
        {entry.type === 'changed' && '~ '}
        {entry.type === 'unchanged' && showUnchangedValue && '  '}
        {entry.key}
      </span>
      {entry.type === 'changed' && (
        <span>
          <span className="opacity-70 line-through">{entry.valueA}</span>
          {' -> '}
          <span className="font-semibold">{entry.valueB}</span>
        </span>
      )}
      {entry.type === 'added' && <span>{entry.valueB}</span>}
      {entry.type === 'removed' && <span>{entry.valueA}</span>}
      {entry.type === 'unchanged' && showUnchangedValue && (
        <span className="opacity-50">{entry.valueA}</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section 1: Summary comparison
// ---------------------------------------------------------------------------

function RunSummaryCard({
  label,
  run,
  cost,
  testId,
}: {
  label: string;
  run: PipelineRun;
  cost: string;
  testId: string;
}) {
  return (
    <Card padding="sm" className="text-xs" data-testid={testId}>
      <Stack gap="xs">
        <SectionLabel as="span">{label}</SectionLabel>
        <Inline align="center" gap="sm">
          <span className="font-mono text-xs text-text-tertiary">
            {run.id.slice(0, 8)}
          </span>
          <StatusPill state={runStatusVariant(run.status)} label={run.status} size="sm" />
        </Inline>
        <div className="text-xs text-text-secondary">{formatDate(run.startedAt)}</div>
        <div className="font-mono text-xs">
          {formatDuration(run.durationMs)} | {cost}
        </div>
        <div className="text-[11px] text-text-tertiary">
          Trigger: {run.triggeredBy.userId ?? run.triggeredBy.triggerType}
        </div>
      </Stack>
    </Card>
  );
}

function SummarySection({
  runA,
  runB,
  modelMap,
}: {
  runA: PipelineRun;
  runB: PipelineRun;
  def: PipelineDefinition | null;
  modelMap: Map<string, string>;
}) {
  const durationA = runA.durationMs ?? 0;
  const durationB = runB.durationMs ?? 0;
  const delta = durationB - durationA;
  const costA = runCostLabel(runA, modelMap);
  const costB = runCostLabel(runB, modelMap);

  return (
    <CollapsibleSection title="Summary" defaultOpen data-testid="diff-summary-section">
      <Stack gap="md">
        <div className="grid grid-cols-2 gap-3">
          <RunSummaryCard label="Run A" run={runA} cost={costA} testId="diff-run-a-summary" />
          <RunSummaryCard label="Run B" run={runB} cost={costB} testId="diff-run-b-summary" />
        </div>

        <Inline
          align="center"
          gap="lg"
          className="rounded-md bg-surface-panel px-3.5 py-2.5"
          data-testid="diff-duration-delta"
        >
          <SectionLabel as="span">Duration delta</SectionLabel>
          <span
            className={cn(
              'font-mono text-sm font-bold',
              delta === 0
                ? 'text-text-secondary'
                : delta < 0
                  ? 'text-success-fg'
                  : 'text-danger-fg',
            )}
          >
            {formatDelta(delta)}
          </span>
          <span className="text-[11px] text-text-tertiary">
            ({delta < 0 ? 'faster' : delta > 0 ? 'slower' : 'same'} in Run B)
          </span>
        </Inline>
      </Stack>
    </CollapsibleSection>
  );
}

// ---------------------------------------------------------------------------
// Section 2: Step-by-step comparison
// ---------------------------------------------------------------------------

interface StepCompareRow {
  nodeId: string;
  name: string;
  a: StepExecution | undefined;
  b: StepExecution | undefined;
  durationDelta: number | undefined;
  statusDiffers: boolean;
  onlyInA: boolean;
  onlyInB: boolean;
  tokenDelta: number | undefined;
}

function buildStepRows(
  runA: PipelineRun,
  runB: PipelineRun,
  def: PipelineDefinition | null,
): StepCompareRow[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  if (def) {
    for (const n of def.nodes) {
      if (runA.steps[n.id] || runB.steps[n.id]) {
        ordered.push(n.id);
        seen.add(n.id);
      }
    }
  }
  for (const id of [...Object.keys(runA.steps), ...Object.keys(runB.steps)]) {
    if (!seen.has(id)) {
      ordered.push(id);
      seen.add(id);
    }
  }

  return ordered.map((nodeId) => {
    const a = runA.steps[nodeId];
    const b = runB.steps[nodeId];
    const aDur = a?.durationMs;
    const bDur = b?.durationMs;
    const durationDelta = aDur != null && bDur != null ? bDur - aDur : undefined;
    const statusDiffers = !!a && !!b && a.status !== b.status;
    const onlyInA = !!a && !b;
    const onlyInB = !a && !!b;

    const aTokens = a?.llm ? a.llm.tokensIn + a.llm.tokensOut : undefined;
    const bTokens = b?.llm ? b.llm.tokensIn + b.llm.tokensOut : undefined;
    const tokenDelta = aTokens != null && bTokens != null ? bTokens - aTokens : undefined;

    return {
      nodeId,
      name: lookupNodeName(def, nodeId),
      a, b,
      durationDelta,
      statusDiffers,
      onlyInA,
      onlyInB,
      tokenDelta,
    };
  });
}

function StepCompareCell({ step }: { step: StepExecution | undefined }) {
  if (!step) {
    return <span className="text-text-tertiary">(not run)</span>;
  }
  return (
    <div className="flex flex-col gap-0.5">
      <StatusPill state={stepStatusVariant(step.status)} label={step.status} size="sm" />
      <span className="font-mono text-[11px] text-text-secondary">
        {formatDuration(step.durationMs)}
      </span>
      {step.llm && (
        <span className="text-[10px] text-text-tertiary">
          {step.llm.tokensIn} in / {step.llm.tokensOut} out
        </span>
      )}
    </div>
  );
}

function StepComparisonSection({
  runA,
  runB,
  def,
}: {
  runA: PipelineRun;
  runB: PipelineRun;
  def: PipelineDefinition | null;
}) {
  const rows = useMemo(() => buildStepRows(runA, runB, def), [runA, runB, def]);

  return (
    <CollapsibleSection
      title="Step-by-step comparison"
      defaultOpen
      badge={`${rows.length} step${rows.length === 1 ? '' : 's'}`}
      data-testid="diff-steps-section"
    >
      <Table className="text-[13px]">
        <TableHead>
          <TableRow>
            <TableTh>Step</TableTh>
            <TableTh>Run A</TableTh>
            <TableTh>Run B</TableTh>
            <TableTh>Delta</TableTh>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={row.nodeId}
              className={cn(
                (row.onlyInA || row.onlyInB) && 'bg-warning-bg',
                !row.onlyInA && !row.onlyInB && row.statusDiffers && 'bg-danger-bg',
              )}
              data-testid={`diff-step-row-${row.nodeId}`}
            >
              <TableTd className="align-top">
                <div className="font-semibold">{row.name}</div>
                <div className="font-mono text-[10px] text-text-tertiary">
                  {row.nodeId}
                </div>
                {row.onlyInA && (
                  <StatusPill state="warning" label="only in A" size="sm" />
                )}
                {row.onlyInB && (
                  <StatusPill state="warning" label="only in B" size="sm" />
                )}
              </TableTd>
              <TableTd className="align-top">
                <StepCompareCell step={row.a} />
              </TableTd>
              <TableTd className="align-top">
                <StepCompareCell step={row.b} />
              </TableTd>
              <TableTd className="align-top font-mono">
                {row.statusDiffers && (
                  <div className="text-[11px] font-semibold text-danger-fg">
                    status differs
                  </div>
                )}
                {row.durationDelta != null && (
                  <div
                    className={cn(
                      'text-xs',
                      row.durationDelta === 0
                        ? 'text-text-tertiary'
                        : row.durationDelta < 0
                          ? 'text-success-fg'
                          : 'text-danger-fg',
                    )}
                  >
                    {formatDelta(row.durationDelta)}
                  </div>
                )}
                {row.tokenDelta != null && row.tokenDelta !== 0 && (
                  <div
                    className={cn(
                      'mt-0.5 text-[10px]',
                      row.tokenDelta < 0 ? 'text-success-fg' : 'text-danger-fg',
                    )}
                  >
                    {row.tokenDelta > 0 ? '+' : ''}{row.tokenDelta} tok
                  </div>
                )}
                {row.durationDelta == null && !row.statusDiffers && (
                  <span className="text-text-tertiary">--</span>
                )}
              </TableTd>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </CollapsibleSection>
  );
}

// ---------------------------------------------------------------------------
// Section 3: Output diff per step
// ---------------------------------------------------------------------------

function OutputDiffSection({
  runA,
  runB,
  def,
}: {
  runA: PipelineRun;
  runB: PipelineRun;
  def: PipelineDefinition | null;
}) {
  // Only show steps that have output in at least one run
  const stepsWithOutput = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    if (def) {
      for (const n of def.nodes) {
        const aHas = runA.steps[n.id]?.output != null;
        const bHas = runB.steps[n.id]?.output != null;
        if (aHas || bHas) {
          ordered.push(n.id);
          seen.add(n.id);
        }
      }
    }
    for (const id of [...Object.keys(runA.steps), ...Object.keys(runB.steps)]) {
      if (seen.has(id)) continue;
      const aHas = runA.steps[id]?.output != null;
      const bHas = runB.steps[id]?.output != null;
      if (aHas || bHas) {
        ordered.push(id);
        seen.add(id);
      }
    }
    return ordered;
  }, [runA, runB, def]);

  if (stepsWithOutput.length === 0) {
    return (
      <CollapsibleSection title="Output diff" defaultOpen={false} data-testid="diff-output-section">
        <div className="p-4 text-center text-xs text-text-tertiary">
          No step outputs to compare.
        </div>
      </CollapsibleSection>
    );
  }

  return (
    <CollapsibleSection
      title="Output diff"
      defaultOpen={false}
      badge={`${stepsWithOutput.length} step${stepsWithOutput.length === 1 ? '' : 's'}`}
      data-testid="diff-output-section"
    >
      <Stack gap="sm">
        {stepsWithOutput.map((nodeId) => (
          <StepOutputDiff
            key={nodeId}
            nodeId={nodeId}
            name={lookupNodeName(def, nodeId)}
            outputA={runA.steps[nodeId]?.output}
            outputB={runB.steps[nodeId]?.output}
          />
        ))}
      </Stack>
    </CollapsibleSection>
  );
}

function StepOutputDiff({
  nodeId,
  name,
  outputA,
  outputB,
}: {
  nodeId: string;
  name: string;
  outputA: unknown;
  outputB: unknown;
}) {
  const [expanded, setExpanded] = useState(false);
  const diff = useMemo(() => computeJsonDiff(outputA, outputB), [outputA, outputB]);
  const changedCount = diff.filter((e) => e.type !== 'unchanged').length;

  if (changedCount === 0) {
    return (
      <div className="rounded-md bg-surface-panel px-3 py-2">
        <span className="text-xs font-semibold">{name}</span>
        <span className="ml-2 text-[11px] text-text-tertiary">
          (no differences)
        </span>
      </div>
    );
  }

  return (
    <div
      className="overflow-hidden rounded-md border border-border"
      data-testid={`diff-output-${nodeId}`}
    >
      <Button
        type="button"
        variant="ghost"
        fullWidth
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex items-center gap-2 border-none bg-surface-panel px-3 py-2 text-left font-[inherit]"
      >
        <span className="text-[11px] text-text-tertiary">
          {expanded ? '▼' : '▶'}
        </span>
        <span className="text-xs font-semibold">{name}</span>
        <span className="font-mono text-[10px] text-text-tertiary">
          {nodeId}
        </span>
        <StatusPill
          state="warning"
          label={`${changedCount} difference${changedCount === 1 ? '' : 's'}`}
          size="sm"
          className="ml-auto"
        />
      </Button>
      {expanded && (
        <div className="flex flex-col gap-0.5 px-3 py-2">
          {diff
            .filter((e) => e.type !== 'unchanged')
            .map((entry, i) => (
              <DiffEntryRow
                key={`${entry.key}-${i}`}
                entry={entry}
                keyWidthClass="min-w-[120px]"
              />
            ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section 4: Context evolution diff
// ---------------------------------------------------------------------------

function ContextDiffSection({
  runA,
  runB,
}: {
  runA: PipelineRun;
  runB: PipelineRun;
}) {
  const diff = useMemo(
    () => computeJsonDiff(runA.context, runB.context),
    [runA.context, runB.context],
  );
  const changedCount = diff.filter((e) => e.type !== 'unchanged').length;

  return (
    <CollapsibleSection
      title="Context evolution diff"
      defaultOpen={false}
      badge={changedCount > 0 ? `${changedCount} difference${changedCount === 1 ? '' : 's'}` : undefined}
      data-testid="diff-context-section"
    >
      {changedCount === 0 ? (
        <div className="p-4 text-center text-xs text-text-tertiary">
          Final contexts are identical.
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {diff.map((entry, i) => (
            <DiffEntryRow
              key={`${entry.key}-${i}`}
              entry={entry}
              keyWidthClass="min-w-[160px]"
              showUnchangedValue
            />
          ))}
        </div>
      )}
    </CollapsibleSection>
  );
}

// ---------------------------------------------------------------------------
// Main component (embeddable via props)
// ---------------------------------------------------------------------------

function PipelineRunDiffContent({ pipelineId, runIdA, runIdB }: PipelineRunDiffProps) {
  const navigate = useNavigateWithIdentity();

  // Remote-first with a localStorage fallback -- see hooks/useCompareRuns.ts.
  // This view used to read localStorage only, so it could never render a
  // server-stored pipeline.
  const { loading, def, runA, runB } = useCompareRuns(pipelineId, runIdA, runIdB);
  const modelMap = useMemo(() => modelByNodeIdMap(def), [def]);

  if (loading) {
    return (
      <div className="p-8" data-testid="diff-loading">
        <SkeletonCard />
      </div>
    );
  }

  if (!def) {
    return (
      <div className="p-8">
        <EmptyState
          icon="🔍"
          title="Pipeline not found"
          body="It may have been deleted. Go back to the pipelines list."
          actionLabel="Back to pipelines"
          onAction={() => navigate('/pipelines')}
        />
      </div>
    );
  }

  if (!runA || !runB) {
    return (
      <div className="p-8" data-testid="diff-run-missing">
        <EmptyState
          icon="🔍"
          title="Run not found"
          body="One or both runs are unavailable -- they may have been trimmed from history."
          actionLabel="Back to runs"
          onAction={() => navigate(`/pipelines/${pipelineId}/runs`)}
        />
      </div>
    );
  }

  return (
    <div
      className="mx-auto flex w-full max-w-[1400px] flex-col gap-5 p-6 text-text-primary"
      data-testid="pipeline-run-diff"
    >
      {/* Breadcrumb header */}
      <Inline align="center" gap="md">
        <Button
          type="button"
          variant="link"
          onClick={() => navigate(`/pipelines/${pipelineId}/runs`)}
          className="text-[13px]"
        >
          &larr; {def.name}
        </Button>
        <span className="text-text-tertiary">/</span>
        <span className="text-lg font-bold text-text-primary">Diff view</span>
        <span className="ml-auto font-mono text-[11px] text-text-tertiary">
          {runIdA.slice(0, 8)} vs {runIdB.slice(0, 8)}
        </span>
      </Inline>

      {/* Section 1: Summary */}
      <SummarySection runA={runA} runB={runB} def={def} modelMap={modelMap} />

      {/* Section 2: Step-by-step comparison */}
      <StepComparisonSection runA={runA} runB={runB} def={def} />

      {/* Section 3: Output diff */}
      <OutputDiffSection runA={runA} runB={runB} def={def} />

      {/* Section 4: Context evolution diff */}
      <ContextDiffSection runA={runA} runB={runB} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Route page — reads pipelineId from URL params, runIds from query params
// ---------------------------------------------------------------------------

export default function PipelineRunDiffPage() {
  const { pipelineId } = useParams<{ pipelineId: string }>();
  const [searchParams] = useSearchParams();

  const runIdA = searchParams.get('a');
  const runIdB = searchParams.get('b');

  if (!pipelineId || !runIdA || !runIdB) {
    return <Navigate to="/pipelines" replace />;
  }

  return <PipelineRunDiffContent pipelineId={pipelineId} runIdA={runIdA} runIdB={runIdB} />;
}
