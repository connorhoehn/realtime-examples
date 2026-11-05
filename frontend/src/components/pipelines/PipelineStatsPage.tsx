// frontend/src/components/pipelines/PipelineStatsPage.tsx
//
// /pipelines/:pipelineId/stats — per-pipeline execution stats dashboard.
// Rolls up persisted runs from `runHistory` (localStorage, newest-first,
// capped at 50) into a lightweight KPI + charts view.
//
// Layout mirrors PipelineRunsPage (back-breadcrumb + title + last-N selector).
// Charts use the library's <LineChart/>/<BarChart/> composites.
//
// Cost calc uses cost/llmPricing.aggregateCost with the pipeline's LLM node
// model config to produce real per-model USD totals.

import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { useParams, Navigate } from 'react-router';
import { useNavigateWithIdentity } from '../../utils/devIdentityLink';
import {
  BarChart,
  Button,
  Card,
  EmptyState,
  KPIGrid,
  LineChart,
  LoadingState,
  PageHeader,
  SectionLabel,
  SegmentedControl,
  StatCard,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
  type LineSeries,
} from '@connorhoehn/ui-components/shared';
import { loadPipeline } from './persistence/pipelineStorageRemote';
import { loadPipeline as loadPipelineLocal } from './persistence/pipelineStorage';
import { listRuns } from './persistence/runHistory';
import { listPipelineRuns } from '../../api/pipelineRuns';
import {
  aggregateCost,
  costByNode,
  dailyCostTrend,
  type NodeCostRow,
} from './cost/llmPricing';
import { colors } from '../../constants/styles';
import type { PipelineDefinition, PipelineRun, StepExecution } from '../../types/pipeline';
import { formatDuration } from './utils/formatTime';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface TokenTotals {
  tokensIn: number;
  tokensOut: number;
}

function sumTokens(run: PipelineRun): TokenTotals {
  let tokensIn = 0;
  let tokensOut = 0;
  for (const step of Object.values(run.steps ?? {}) as StepExecution[]) {
    if (step.llm) {
      tokensIn += step.llm.tokensIn ?? 0;
      tokensOut += step.llm.tokensOut ?? 0;
    }
  }
  return { tokensIn, tokensOut };
}

/** Build a nodeId → model lookup for a pipeline definition. */
function buildModelMap(def: PipelineDefinition | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!def) return map;
  for (const node of def.nodes) {
    if (node.data.type === 'llm') map.set(node.id, node.data.model);
  }
  return map;
}

/** Compute a run's total USD cost using real vendor pricing. */
function runCost(run: PipelineRun, models: Map<string, string>): number {
  const steps: Array<{ model?: string; tokensIn?: number; tokensOut?: number }> = [];
  for (const step of Object.values(run.steps ?? {}) as StepExecution[]) {
    if (!step.llm) continue;
    steps.push({
      model: models.get(step.nodeId),
      tokensIn: step.llm.tokensIn,
      tokensOut: step.llm.tokensOut,
    });
  }
  return aggregateCost(steps).total.totalCostUsd;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}


function formatMoney(v: number): string {
  if (v < 0.01) return `$${v.toFixed(4)}`;
  if (v < 1) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(2)}`;
}

/**
 * Compact USD formatter for chart Y-axes — produces `$0`, `$0.0018`, `$0.5`,
 * `$1`, `$10`. Up to 4 decimals; trailing zeros (and the trailing dot) are
 * trimmed so ticks stay short. Recharts' default tick generator strips the
 * leading `$` on small numbers, so we apply this via `tickFormatter`.
 */
function formatUsdAxis(v: number): string {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return '$0';
  return `$${n.toFixed(4).replace(/\.?0+$/, '')}`;
}

function shortRunId(id: string): string {
  return id.slice(0, 8);
}

function relativeTime(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 259_200_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}

// ---------------------------------------------------------------------------
// Aggregation (pure — easy to unit-test via the component)
// ---------------------------------------------------------------------------

interface FailureRow {
  key: string;
  count: number;
  lastSeenAt: string;
  exampleRunId: string;
}

interface Stats {
  totalCount: number;
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  successRatePct: number;
  medianMs: number;
  p95Ms: number;
  tokensIn: number;
  tokensOut: number;
  tokensPerRun: number;
  totalCost: number;
  costPerRun: number;
  failureBreakdown: FailureRow[];
}

function aggregate(runs: PipelineRun[], models: Map<string, string>): Stats {
  const totalCount = runs.length;
  let completedCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;

  const durations: number[] = [];
  let tokensIn = 0;
  let tokensOut = 0;
  let totalCost = 0;

  const failureMap = new Map<string, { count: number; lastSeenAt: string; exampleRunId: string }>();

  for (const r of runs) {
    if (r.status === 'completed') completedCount++;
    else if (r.status === 'failed') failedCount++;
    else if (r.status === 'cancelled') cancelledCount++;

    if (typeof r.durationMs === 'number' && r.durationMs > 0) {
      durations.push(r.durationMs);
    }

    const tokens = sumTokens(r);
    tokensIn += tokens.tokensIn;
    tokensOut += tokens.tokensOut;
    totalCost += runCost(r, models);

    if (r.error?.message) {
      // Group by first ~48 chars of the error message.
      const key = r.error.message.slice(0, 48);
      const prev = failureMap.get(key);
      if (!prev) {
        failureMap.set(key, { count: 1, lastSeenAt: r.startedAt, exampleRunId: r.id });
      } else {
        prev.count += 1;
        if (r.startedAt > prev.lastSeenAt) {
          prev.lastSeenAt = r.startedAt;
          prev.exampleRunId = r.id;
        }
      }
    }
  }

  durations.sort((a, b) => a - b);
  const medianMs = percentile(durations, 0.5);
  const p95Ms = percentile(durations, 0.95);

  const successRatePct =
    totalCount === 0 ? 0 : Math.round((completedCount / totalCount) * 100);

  const failureBreakdown: FailureRow[] = [...failureMap.entries()]
    .map(([key, v]) => ({ key, count: v.count, lastSeenAt: v.lastSeenAt, exampleRunId: v.exampleRunId }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  return {
    totalCount,
    completedCount,
    failedCount,
    cancelledCount,
    successRatePct,
    medianMs,
    p95Ms,
    tokensIn,
    tokensOut,
    tokensPerRun: totalCount === 0 ? 0 : Math.round((tokensIn + tokensOut) / totalCount),
    totalCost,
    costPerRun: totalCount === 0 ? 0 : totalCost / totalCount,
    failureBreakdown,
  };
}

// ---------------------------------------------------------------------------
// Success-rate token class (≥90 success, ≥70 warning, else danger)
// ---------------------------------------------------------------------------

function successRateColorClass(pct: number): string {
  if (pct >= 90) return 'text-success-fg';
  if (pct >= 70) return 'text-warning-fg';
  return 'text-danger-fg';
}

// ---------------------------------------------------------------------------
// Chart data builders
// ---------------------------------------------------------------------------

function buildRunsOverTime(runs: PipelineRun[]): LineSeries[] {
  // Oldest-first for cumulative stepping.
  const sorted = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const completed: Array<{ x: number; y: number }> = [];
  const failed: Array<{ x: number; y: number }> = [];
  const cancelled: Array<{ x: number; y: number }> = [];

  let cC = 0;
  let cF = 0;
  let cX = 0;

  for (const r of sorted) {
    const t = new Date(r.startedAt).getTime();
    if (r.status === 'completed') cC += 1;
    else if (r.status === 'failed') cF += 1;
    else if (r.status === 'cancelled') cX += 1;
    completed.push({ x: t, y: cC });
    failed.push({ x: t, y: cF });
    cancelled.push({ x: t, y: cX });
  }

  return [
    { label: 'Completed', data: completed, color: colors.state.completed },
    { label: 'Failed', data: failed, color: colors.state.failed },
    { label: 'Cancelled', data: cancelled, color: colors.state.idle },
  ];
}

function buildDurationSeries(runs: PipelineRun[], p50: number): LineSeries[] {
  const sorted = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const points = sorted
    .filter((r) => typeof r.durationMs === 'number' && (r.durationMs as number) > 0)
    .map((r) => ({ x: new Date(r.startedAt).getTime(), y: r.durationMs as number }));

  const p50Line = points.map((p) => ({ x: p.x, y: p50 }));

  return [
    { label: 'Duration (ms)', data: points, color: colors.primary },
    { label: 'p50', data: p50Line, color: colors.textTertiary },
  ];
}

function buildTokenSeries(runs: PipelineRun[]): LineSeries[] {
  const sorted = [...runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const tin: Array<{ x: number; y: number }> = [];
  const tout: Array<{ x: number; y: number }> = [];
  for (const r of sorted) {
    const t = new Date(r.startedAt).getTime();
    const { tokensIn, tokensOut } = sumTokens(r);
    tin.push({ x: t, y: tokensIn });
    tout.push({ x: t, y: tokensOut });
  }
  return [
    { label: 'Tokens in', data: tin, color: colors.primary },
    { label: 'Tokens out', data: tout, color: colors.state.completed },
  ];
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type RangeSel = '10' | '50' | 'all';

const RANGE_OPTIONS: Array<{ label: string; value: RangeSel }> = [
  { label: 'Last 10', value: '10' },
  { label: 'Last 50', value: '50' },
  { label: 'All', value: 'all' },
];

const MAX_RUNS_PER_PIPELINE = Number(import.meta.env.VITE_MAX_RUNS_PER_PIPELINE) || 20;

export default function PipelineStatsPage() {
  const { pipelineId } = useParams<{ pipelineId: string }>();
  const navigate = useNavigateWithIdentity();

  const [def, setDef] = useState<PipelineDefinition | null>(null);
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [range, setRange] = useState<RangeSel>('50');
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'missing'>('loading');

  // Same contract as PipelineRunsPage: the API is the source of truth for
  // BOTH the definition and the runs, and localStorage is only an
  // offline/optimistic fallback. Reading locally first meant a fresh browser
  // — cold cache, data sitting on the server — was told the pipeline did not
  // exist. "Pipeline not found" must mean the server said so.
  useEffect(() => {
    if (!pipelineId) return;
    let cancelled = false;
    setLoadState('loading');

    void (async () => {
      try {
        const remoteDef = await loadPipeline(pipelineId);
        if (cancelled) return;
        if (!remoteDef) {
          setDef(null);
          setRuns([]);
          setLoadState('missing');
          return;
        }
        setDef(remoteDef);

        // listPipelineRuns swallows transport errors and yields []; an empty
        // server answer falls back to the editor's optimistic cache, never
        // the other way round.
        const { runs: remoteRuns } = await listPipelineRuns(pipelineId, {
          limit: MAX_RUNS_PER_PIPELINE,
        });
        if (cancelled) return;
        setRuns(remoteRuns.length > 0 ? remoteRuns : listRuns(pipelineId));
        setLoadState('ready');
      } catch {
        if (cancelled) return;
        // Reachable server that refused (429/4xx), or a dead network with no
        // cache. Show whatever is cached rather than claiming it is gone.
        const cached = loadPipelineLocal(pipelineId);
        setDef(cached);
        setRuns(cached ? listRuns(pipelineId) : []);
        setLoadState(cached ? 'ready' : 'missing');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pipelineId]);

  const visibleRuns = useMemo(() => {
    if (range === 'all') return runs;
    const n = Number(range);
    return runs.slice(0, n);
  }, [runs, range]);

  const models = useMemo(() => buildModelMap(def), [def]);
  const stats = useMemo(() => aggregate(visibleRuns, models), [visibleRuns, models]);

  // Per-node cost: scoped to the visible window so it tracks the range selector.
  const nodeCostRows = useMemo<NodeCostRow[]>(
    () => costByNode(visibleRuns, def).filter((r) => r.totalCostUsd > 0 || r.stepCount > 0),
    [visibleRuns, def],
  );

  // 30-day spend trend: always uses the full persisted history (not gated on
  // the range selector) so the trend is meaningful even when "Last 10" is
  // active.
  const trendPoints = useMemo(() => dailyCostTrend(runs, def, 30), [runs, def]);
  const trendSeries: LineSeries[] = useMemo(
    () => [
      {
        label: 'Daily spend',
        data: trendPoints.map((p) => ({ x: p.ts, y: p.totalCostUsd })),
        color: colors.primary,
      },
    ],
    [trendPoints],
  );

  if (!pipelineId) return <Navigate to="/pipelines" replace />;

  const back = pipelineId
    ? {
        label: def?.name ?? 'Pipeline',
        to: `/pipelines/${pipelineId}`,
        onClick: (e: MouseEvent<HTMLAnchorElement>) => {
          e.preventDefault();
          navigate(`/pipelines/${pipelineId}`);
        },
      }
    : undefined;

  if (loadState === 'loading') {
    return (
      <div className="p-8" data-testid="pipeline-stats-loading">
        <LoadingState label="Loading execution stats…" />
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

  const hasRuns = visibleRuns.length > 0;

  return (
    <div className="flex flex-col gap-4 p-6">
      {/* ─ Top bar ────────────────────────────────────────────────────────── */}
      <PageHeader
        title="Execution stats"
        back={back}
        actions={
          <SegmentedControl
            options={RANGE_OPTIONS}
            value={range}
            onChange={(v) => setRange(v as RangeSel)}
            size="sm"
            aria-label="Runs range"
            data-testid="stats-range"
          />
        }
      />

      {/* ─ Empty state ────────────────────────────────────────────────────── */}
      {!hasRuns ? (
        <EmptyState
          icon="📊"
          title="No runs yet"
          body="No runs yet. Trigger this pipeline to see stats."
        />
      ) : (
        <>
          {/* ─ KPI row ───────────────────────────────────────────────────── */}
          <KPIGrid columns={4} data-testid="stats-kpis">
            <StatCard
              label="Success rate"
              value={
                <span
                  className={successRateColorClass(stats.successRatePct)}
                  data-testid="stats-success-rate"
                >
                  {stats.completedCount}/{stats.totalCount} ({stats.successRatePct}%)
                </span>
              }
              hint={`${stats.failedCount} failed · ${stats.cancelledCount} cancelled`}
            />

            <StatCard
              label="Median duration"
              value={formatDuration(stats.medianMs)}
              hint={`p95 · ${formatDuration(stats.p95Ms)}`}
            />

            <StatCard
              label="Total tokens"
              value={`${stats.tokensIn.toLocaleString()} → ${stats.tokensOut.toLocaleString()}`}
              hint={`${stats.tokensPerRun.toLocaleString()} avg per run`}
            />

            <StatCard
              label="Total cost"
              value={formatMoney(stats.totalCost)}
              hint={`${formatMoney(stats.costPerRun)} avg per run`}
            />
          </KPIGrid>

          {/* ─ Cost charts row ───────────────────────────────────────────── */}
          <KPIGrid columns={2} data-testid="stats-cost-row">
            <Card padding="sm" className="flex flex-col gap-2" data-testid="stats-cost-by-node">
              <SectionLabel as="div">Cost by node</SectionLabel>
              {nodeCostRows.length === 0 ? (
                <div className="py-2 text-xs text-text-tertiary">
                  No per-node cost data in this range.
                </div>
              ) : (
                <BarChart
                  data={nodeCostRows.map((r) => ({
                    label: r.label,
                    cost: Number(r.totalCostUsd.toFixed(6)),
                  }))}
                  xKey="label"
                  yKey="cost"
                  height={200}
                  color={colors.primary}
                  yFormat={formatUsdAxis}
                />
              )}
            </Card>

            <Card padding="sm" className="flex flex-col gap-2" data-testid="stats-cost-trend-30d">
              <SectionLabel as="div">30-day spend trend</SectionLabel>
              <LineChart
                series={trendSeries}
                height={200}
                xFormat={(v) =>
                  new Date(Number(v)).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                  })
                }
                yFormat={formatUsdAxis}
              />
            </Card>
          </KPIGrid>

          {/* ─ Charts grid ───────────────────────────────────────────────── */}
          <KPIGrid columns={2}>
            <Card padding="sm" className="flex flex-col gap-2">
              <SectionLabel as="div">Runs over time (cumulative)</SectionLabel>
              <LineChart
                series={buildRunsOverTime(visibleRuns)}
                height={180}
                xFormat={(v) => new Date(Number(v)).toLocaleDateString()}
              />
            </Card>

            <Card padding="sm" className="flex flex-col gap-2">
              <SectionLabel as="div">Duration over time</SectionLabel>
              <LineChart
                series={buildDurationSeries(visibleRuns, stats.medianMs)}
                height={180}
                xFormat={(v) => new Date(Number(v)).toLocaleDateString()}
                yFormat={(v) => formatDuration(v)}
              />
            </Card>

            <Card padding="sm" className="flex flex-col gap-2">
              <SectionLabel as="div">Token usage over time</SectionLabel>
              <LineChart
                series={buildTokenSeries(visibleRuns)}
                height={180}
                xFormat={(v) => new Date(Number(v)).toLocaleDateString()}
                yFormat={(v) => v.toLocaleString()}
              />
            </Card>

            {/* ─ Failure breakdown ─────────────────────────────────────── */}
            <Card padding="sm" className="flex flex-col gap-2" data-testid="stats-failure-breakdown">
              <SectionLabel as="div">Failure breakdown (top 5)</SectionLabel>
              {stats.failureBreakdown.length === 0 ? (
                <div className="py-2 text-xs text-text-tertiary">No failures in this range.</div>
              ) : (
                <Table>
                  <TableHead>
                    <TableRow>
                      {['Error', 'Count', 'Last seen', 'Example'].map((h) => (
                        <TableTh key={h} className="px-2 py-1.5">
                          {h}
                        </TableTh>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {stats.failureBreakdown.map((row) => (
                      <TableRow key={row.key}>
                        <TableTd
                          className="max-w-[240px] overflow-hidden text-ellipsis whitespace-nowrap px-2 py-1.5"
                          title={row.key}
                        >
                          {row.key}
                        </TableTd>
                        <TableTd className="px-2 py-1.5 font-mono">{row.count}</TableTd>
                        <TableTd className="px-2 py-1.5 text-text-secondary">
                          {relativeTime(row.lastSeenAt)}
                        </TableTd>
                        <TableTd className="px-2 py-1.5">
                          <Button
                            type="button"
                            variant="link"
                            onClick={() =>
                              navigate(`/pipelines/${pipelineId}/runs/${row.exampleRunId}`)
                            }
                            className="h-auto p-0 font-mono text-xs"
                          >
                            {shortRunId(row.exampleRunId)} →
                          </Button>
                        </TableTd>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Card>
          </KPIGrid>
        </>
      )}
    </div>
  );
}
