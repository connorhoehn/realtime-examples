// frontend/src/components/pipelines/PipelineRunComparePage.tsx
//
// Side-by-side run comparison view. Route:
//   /pipelines/:pipelineId/runs/compare/:runIdA/:runIdB
//
// Useful for "what changed between this run and that run" debugging — different
// LLM responses, different durations, different paths through Conditions.
//
// Reads the definition and both runs REMOTE-FIRST via `useCompareRuns`, with
// the localStorage run history as an offline fallback. It used to read only
// localStorage, which is why Compare landed on "Pipeline not found" for every
// server-stored pipeline. The page is read-only.

import { useMemo } from 'react';
import { Navigate, useParams } from 'react-router';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import {
  Button,
  Chip,
  Disclosure,
  EmptyState,
  Inline,
  SectionLabel,
  SkeletonCard,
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
// Helpers
// ---------------------------------------------------------------------------

function formatDelta(ms?: number): string {
  if (ms == null) return '—';
  const sign = ms > 0 ? '+' : ms < 0 ? '' : '';
  return `${sign}${formatDuration(Math.abs(ms))}`.replace(/^(\+|-)?/, ms === 0 ? '' : (ms > 0 ? '+' : '-'));
}

function statusVariant(s: StepExecution['status']): StatusPillState {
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

function lookupNodeName(
  def: PipelineDefinition | null,
  nodeId: string,
): string {
  if (!def) return nodeId;
  const node = def.nodes.find((n) => n.id === nodeId);
  if (!node) return nodeId;
  // Any node may carry a human label (platform-owned pipelines do); the type is the fallback.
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
// Word-level diff (LCS over whitespace-split tokens)
// ---------------------------------------------------------------------------

type DiffPart = { type: 'eq' | 'add' | 'del'; text: string };

/**
 * Tiny LCS-based word diff. Splits both inputs on whitespace (preserving the
 * separators so re-joining reads naturally), then walks the LCS table to emit
 * a `(equal | added | removed)` token stream.
 */
export function wordDiff(a: string, b: string): DiffPart[] {
  // Split keeping whitespace tokens so re-joining reproduces original spacing.
  const tokenize = (s: string): string[] => s.split(/(\s+)/).filter((t) => t.length > 0);
  const A = tokenize(a);
  const B = tokenize(b);

  // Build LCS length table.
  const m = A.length;
  const n = B.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (A[i] === B[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  // Backtrack into a parts list, coalescing adjacent same-type tokens.
  const parts: DiffPart[] = [];
  const push = (type: DiffPart['type'], text: string) => {
    const last = parts[parts.length - 1];
    if (last && last.type === type) last.text += text;
    else parts.push({ type, text });
  };
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (A[i] === B[j]) {
      push('eq', A[i]);
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push('del', A[i]);
      i++;
    } else {
      push('add', B[j]);
      j++;
    }
  }
  while (i < m) { push('del', A[i++]); }
  while (j < n) { push('add', B[j++]); }
  return parts;
}

// ---------------------------------------------------------------------------
// Step row construction
// ---------------------------------------------------------------------------

interface CompareRow {
  nodeId: string;
  name: string;
  a: StepExecution | undefined;
  b: StepExecution | undefined;
  /** ms delta (B - A); undefined if either side missing duration. */
  durationDelta: number | undefined;
  /** Both steps run AND statuses differ. */
  statusDiffers: boolean;
  /** Both completed successfully but durationDelta is large (>50%). */
  durationLarge: boolean;
  /** Condition step where the routed branch differs between runs. */
  branchDiffers: boolean;
  /** True if either side has llm data. */
  isLlm: boolean;
  /** True if either side is a condition node. */
  isCondition: boolean;
  /** "true" / "false" routed branch, derived from output.result for condition nodes. */
  branchA?: string;
  branchB?: string;
  /**
   * Base nodeId with any arm-suffix stripped (e.g. nodeId='crop:2' → baseNodeId='crop').
   * Equal to nodeId for normal (non-fan-out) steps.
   */
  baseNodeId: string;
  /**
   * 1-based arm index for scatter-arm rows (e.g. nodeId='crop:2' → armIndex=2).
   * Undefined for non-arm rows. Dotted (nested-scatter) suffixes excluded — those
   * belong to a nested scatter's own enumeration.
   */
  armIndex?: number;
  /** Count of produced image artifacts on each side (length of step.images[]). */
  imageCountA: number;
  imageCountB: number;
}

/**
 * Split a synthesized stepId into its base nodeId and arm index. The
 * executor mints arm stepIds as `${nodeId}:${armIndex}` (1-based). Nested
 * scatters produce dotted suffixes (`crop:2.1` — outer arm 2, inner arm 1);
 * those rows are NOT treated as direct arms here — they belong to the
 * inner scatter's own row enumeration.
 */
export function parseStepIdArm(stepId: string): { baseNodeId: string; armIndex?: number } {
  const colon = stepId.indexOf(':');
  if (colon === -1) return { baseNodeId: stepId };
  const suffix = stepId.slice(colon + 1);
  if (suffix.includes('.')) return { baseNodeId: stepId };
  const n = Number.parseInt(suffix, 10);
  if (!Number.isFinite(n) || n <= 0 || String(n) !== suffix) {
    return { baseNodeId: stepId };
  }
  return { baseNodeId: stepId.slice(0, colon), armIndex: n };
}

function isConditionNode(def: PipelineDefinition | null, nodeId: string): boolean {
  if (!def) return false;
  const node = def.nodes.find((n) => n.id === nodeId);
  return !!node && node.data.type === 'condition';
}

function conditionBranch(step: StepExecution | undefined): string | undefined {
  if (!step) return undefined;
  const out = step.output as { result?: unknown } | undefined;
  if (out && typeof out === 'object' && 'result' in out) {
    return out.result ? 'true' : 'false';
  }
  return undefined;
}

function buildRows(
  runA: PipelineRun,
  runB: PipelineRun,
  def: PipelineDefinition | null,
): CompareRow[] {
  // Preserve a stable order: nodes from definition first (in their listed
  // order), then any nodeIds that exist in either run but not the definition.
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

  return ordered.map<CompareRow>((nodeId) => {
    const a = runA.steps[nodeId];
    const b = runB.steps[nodeId];
    const aDur = a?.durationMs;
    const bDur = b?.durationMs;
    const durationDelta = aDur != null && bDur != null ? bDur - aDur : undefined;
    const statusDiffers = !!a && !!b && a.status !== b.status;

    let durationLarge = false;
    if (aDur != null && bDur != null && aDur > 0) {
      const ratio = Math.abs(bDur - aDur) / aDur;
      durationLarge = ratio > 0.5;
    }

    // Scatter-arm grouping: nodeId may be 'crop:2' (arm 2 of the crop node).
    // Use the base nodeId to look up the canonical name and to identify
    // the underlying node type via the definition. The arm index renders
    // as a chip in the row label.
    const { baseNodeId, armIndex } = parseStepIdArm(nodeId);
    const isCondition = isConditionNode(def, baseNodeId);
    const branchA = isCondition ? conditionBranch(a) : undefined;
    const branchB = isCondition ? conditionBranch(b) : undefined;
    const branchDiffers = isCondition
      && branchA !== undefined
      && branchB !== undefined
      && branchA !== branchB;

    return {
      nodeId,
      name: lookupNodeName(def, baseNodeId),
      a, b,
      durationDelta,
      statusDiffers,
      durationLarge,
      branchDiffers,
      isLlm: !!(a?.llm || b?.llm),
      isCondition,
      branchA, branchB,
      baseNodeId,
      ...(armIndex !== undefined ? { armIndex } : {}),
      imageCountA: a?.images?.length ?? 0,
      imageCountB: b?.images?.length ?? 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Row highlight — tone class per row, mirrors PipelineRunDiff.tsx's
// DIFF_TYPE_CLASSES pattern (design tokens via Tailwind classes, no literal
// colour). Precedence: status > branch > duration, same order the old
// `rowHighlight()` used.
// ---------------------------------------------------------------------------

function rowHighlightClass(row: CompareRow): string | undefined {
  if (row.statusDiffers) return 'bg-danger-bg';
  if (row.branchDiffers) return 'bg-info-bg';
  if (row.durationLarge) return 'bg-warning-bg';
  return undefined;
}

// ---------------------------------------------------------------------------
// LLM diff cell (collapsible)
// ---------------------------------------------------------------------------

const WORD_DIFF_CLASSES: Record<'add' | 'del', string> = {
  add: 'bg-success-bg text-success-fg',
  del: 'bg-danger-bg text-danger-fg line-through',
};

function LlmDiff({ a, b }: { a: string; b: string }) {
  const parts = useMemo(() => wordDiff(a, b), [a, b]);

  return (
    <div
      className="whitespace-pre-wrap break-words rounded-md border border-border bg-surface-panel p-2.5 font-mono text-xs leading-relaxed"
      data-testid="llm-word-diff"
    >
      {parts.map((p, i) => {
        if (p.type === 'eq') return <span key={i}>{p.text}</span>;
        return (
          <span key={i} data-diff={p.type} className={WORD_DIFF_CLASSES[p.type]}>
            {p.text}
          </span>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function PipelineRunComparePage() {
  const { pipelineId, runIdA, runIdB } = useParams<{
    pipelineId: string;
    runIdA: string;
    runIdB: string;
  }>();
  const navigate = useNavigateWithIdentity();

  const { loading, def, runA, runB } = useCompareRuns(pipelineId, runIdA, runIdB);

  const modelMap = useMemo(() => modelByNodeIdMap(def), [def]);

  const rows = useMemo(() => {
    if (!runA || !runB) return [] as CompareRow[];
    return buildRows(runA, runB, def);
  }, [runA, runB, def]);

  if (!pipelineId || !runIdA || !runIdB) {
    return <Navigate to="/pipelines" replace />;
  }

  // Hold the empty states until the fetch settles — a "not found" flashed at
  // someone whose data is still in flight is the same lie in a smaller window.
  if (loading) {
    return (
      <div className="p-8" data-testid="run-compare-loading">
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
      <div className="p-8" data-testid="run-compare-missing">
        <EmptyState
          icon="🔍"
          title="Run not found"
          body="One or both runs are unavailable — they may have been trimmed from history."
          actionLabel="Back to runs"
          onAction={() => navigate(`/pipelines/${pipelineId}/runs`)}
        />
      </div>
    );
  }

  const totalDelta = (runB.durationMs ?? 0) - (runA.durationMs ?? 0);
  const costA = runCostLabel(runA, modelMap);
  const costB = runCostLabel(runB, modelMap);

  return (
    <div className="flex flex-col gap-4 p-6 text-text-primary" data-testid="run-compare">
      {/* ── Breadcrumb ──────────────────────────────────────────────── */}
      <Inline align="center" gap="md">
        <Button
          type="button"
          variant="link"
          onClick={() => navigate(`/pipelines/${pipelineId}/runs`)}
          className="h-auto p-0 text-[13px]"
        >
          ← {def.name}
        </Button>
        <span className="text-text-tertiary">/</span>
        <span className="text-lg font-bold text-text-primary">Compare runs</span>
        <span
          className="ml-auto text-xs text-text-tertiary"
          data-testid="run-compare-cost-delta"
        >
          {costA} → {costB}
        </span>
      </Inline>

      {/* ── Run A / Run B summary cards ────────────────────────────── */}
      <div className="grid grid-cols-2 gap-3">
        <RunSummary
          label="Run A"
          run={runA}
          cost={costA}
          testIdPrefix="run-a"
        />
        <RunSummary
          label="Run B"
          run={runB}
          cost={costB}
          testIdPrefix="run-b"
        />
      </div>

      {/* ── Total delta strip ──────────────────────────────────────── */}
      <Inline
        align="center"
        gap="lg"
        className="rounded-lg bg-surface p-3.5 [border:1px_solid_var(--color-border)]"
        data-testid="run-compare-delta"
      >
        <SectionLabel as="span">Δ duration</SectionLabel>
        <span className="font-mono text-[13px]">{formatDelta(totalDelta)}</span>
        <span className="flex-1" />
        <SectionLabel as="span">{rows.length} step{rows.length === 1 ? '' : 's'} compared</SectionLabel>
      </Inline>

      {/* ── Step diff table ────────────────────────────────────────── */}
      <Table
        className="overflow-hidden rounded-lg border border-border bg-surface text-[13px]"
        data-testid="run-compare-table"
      >
        <TableHead>
          <TableRow>
            <TableTh>Step</TableTh>
            <TableTh>Run A</TableTh>
            <TableTh>Run B</TableTh>
            <TableTh>Δ</TableTh>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <CompareTableRow key={row.nodeId} row={row} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function RunSummary({
  label,
  run,
  cost,
  testIdPrefix,
}: {
  label: string;
  run: PipelineRun;
  cost: string;
  testIdPrefix: string;
}) {
  const variant = runStatusVariant(run.status);
  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3.5 text-xs"
      data-testid={`${testIdPrefix}-summary`}
    >
      <SectionLabel as="span">{label}</SectionLabel>
      <Inline align="center" gap="sm">
        <span className="font-mono text-xs text-text-tertiary">
          {run.id.slice(0, 8)}
        </span>
        <span className="text-text-tertiary">·</span>
        <span className="text-text-secondary">{formatDate(run.startedAt)}</span>
      </Inline>
      <Inline align="center" gap="sm">
        <StatusPill state={variant} label={run.status} size="sm" />
        <span className="text-text-tertiary">·</span>
        <span className="font-mono">{formatDuration(run.durationMs)}</span>
        <span className="text-text-tertiary">·</span>
        <span className="font-mono" data-testid={`${testIdPrefix}-cost`}>
          {cost}
        </span>
      </Inline>
    </div>
  );
}

function CompareTableRow({ row }: { row: CompareRow }) {
  const aLlm = row.a?.llm;
  const bLlm = row.b?.llm;
  const tokenDelta =
    aLlm && bLlm ? (bLlm.tokensIn + bLlm.tokensOut) - (aLlm.tokensIn + aLlm.tokensOut) : undefined;
  const imagesDiffer = row.imageCountA !== row.imageCountB;

  const highlightClass = rowHighlightClass(row);

  return (
    <>
      <TableRow data-testid={`run-compare-row-${row.nodeId}`} className={highlightClass}>
        <TableTd className="align-top">
          <Inline align="center" gap="sm">
            <span className="font-semibold text-text-primary">{row.name}</span>
            {row.armIndex !== undefined && (
              <Chip
                size="xs"
                tone="accent"
                mono
                data-testid={`arm-chip-${row.nodeId}`}
              >
                arm {row.armIndex}
              </Chip>
            )}
            {(row.imageCountA > 0 || row.imageCountB > 0) && (
              <Chip
                size="xs"
                tone={imagesDiffer ? 'warning' : 'success'}
                data-testid={`image-count-${row.nodeId}`}
                title={`${row.imageCountA} image(s) in A · ${row.imageCountB} image(s) in B`}
              >
                🖼 {row.imageCountA} / {row.imageCountB}
              </Chip>
            )}
          </Inline>
          <div className="font-mono text-[11px] text-text-tertiary">
            {row.nodeId}
          </div>
        </TableTd>
        <TableTd className="align-top">
          <StepCell step={row.a} branch={row.branchA} isCondition={row.isCondition} />
        </TableTd>
        <TableTd className="align-top">
          <StepCell step={row.b} branch={row.branchB} isCondition={row.isCondition} />
        </TableTd>
        <TableTd className="align-top font-mono" data-testid={`run-compare-delta-${row.nodeId}`}>
          {row.branchDiffers ? (
            <span className="font-semibold text-info-fg">different branch!</span>
          ) : row.statusDiffers ? (
            <span className="font-semibold text-danger-fg">status differs</span>
          ) : row.durationDelta != null ? (
            <span className={row.durationLarge ? 'text-warning-fg' : 'text-text-secondary'}>
              {formatDelta(row.durationDelta)}
            </span>
          ) : (
            <span className="text-text-tertiary">—</span>
          )}
          {tokenDelta != null && tokenDelta !== 0 ? (
            <div className="mt-0.5 text-[11px] text-text-tertiary">
              {tokenDelta > 0 ? '+' : ''}
              {tokenDelta}tok
            </div>
          ) : null}
        </TableTd>
      </TableRow>

      {row.isLlm && (aLlm || bLlm) ? <LlmDiffToggleRow row={row} aLlm={aLlm} bLlm={bLlm} /> : null}
    </>
  );
}

/**
 * Per-row LLM response diff, disclosed behind `Disclosure` — which wraps a
 * native `<details>` itself, so the load-bearing behaviour
 * runCompare.test.tsx asserts on still holds: the body stays in the DOM
 * whether open or closed, so the test can find the response text without
 * first simulating a click. A controlled toggle button that conditionally
 * renders its body — the pattern PipelineRunDiff.tsx's StepOutputDiff uses —
 * would unmount that content and break the test's
 * `findByTestId('run-compare-llm-a-...')` assertion.
 */
function LlmDiffToggleRow({
  row,
  aLlm,
  bLlm,
}: {
  row: CompareRow;
  aLlm: StepExecution['llm'];
  bLlm: StepExecution['llm'];
}) {
  return (
    <TableRow>
      <TableTd className="p-0" colSpan={4}>
        <Disclosure
          data-testid={`run-compare-llm-toggle-${row.nodeId}`}
          className="rounded-none border-none"
          summaryClassName="bg-surface-panel px-3.5 py-2.5 text-xs font-semibold text-text-secondary hover:bg-surface-panel"
          bodyClassName="border-t-0 bg-surface-panel px-3.5 py-2.5"
          summary="LLM response diff"
        >
          <div className="grid grid-cols-2 gap-2">
            <div>
              <SectionLabel as="span">Run A</SectionLabel>
              <pre
                data-testid={`run-compare-llm-a-${row.nodeId}`}
                className="m-0 mt-1 whitespace-pre-wrap break-words rounded-md border border-border bg-surface p-2.5 text-xs"
              >
                {aLlm?.response ?? '(no response)'}
              </pre>
            </div>
            <div>
              <SectionLabel as="span">Run B</SectionLabel>
              <pre
                data-testid={`run-compare-llm-b-${row.nodeId}`}
                className="m-0 mt-1 whitespace-pre-wrap break-words rounded-md border border-border bg-surface p-2.5 text-xs"
              >
                {bLlm?.response ?? '(no response)'}
              </pre>
            </div>
          </div>
          <div className="mt-2.5">
            <SectionLabel as="span">Word-level diff</SectionLabel>
            <div className="mt-1.5">
              <LlmDiff
                a={aLlm?.response ?? ''}
                b={bLlm?.response ?? ''}
              />
            </div>
          </div>
        </Disclosure>
      </TableTd>
    </TableRow>
  );
}

function StepCell({
  step,
  branch,
  isCondition,
}: {
  step: StepExecution | undefined;
  branch: string | undefined;
  isCondition: boolean;
}) {
  if (!step) {
    return <span className="text-text-tertiary">(not run)</span>;
  }
  const variant = statusVariant(step.status);
  return (
    <div className="flex flex-col gap-0.5">
      <Inline align="center" gap="sm">
        <StatusPill state={variant} label={step.status} size="sm" />
        <span className="font-mono text-text-secondary">
          {formatDuration(step.durationMs)}
        </span>
        {isCondition && branch ? (
          <span className="font-mono text-[11px] text-text-tertiary">
            ({branch === 'true' ? 'T' : 'F'})
          </span>
        ) : null}
      </Inline>
      {step.llm ? (
        <div className="font-mono text-[11px] text-text-tertiary">
          {step.llm.tokensIn}→{step.llm.tokensOut}tok
        </div>
      ) : null}
      {step.error ? (
        <div className="text-[11px] text-danger-fg" title={step.error}>
          {step.error.length > 60 ? `${step.error.slice(0, 60)}…` : step.error}
        </div>
      ) : null}
    </div>
  );
}
