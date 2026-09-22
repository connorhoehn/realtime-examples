// frontend/src/components/pipelines/PipelineMetrics.tsx
//
// Pipeline Metrics Dashboard — global bridge metrics fetched from
// GET /api/pipelines/metrics. Displays token rate, avg duration,
// first-token latency, run counts, and success rate.
// Polls every 10s for live updates.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import { useNavigate } from 'react-router';
import { BarChart, Bar, ResponsiveContainer, Cell } from 'recharts';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  Inline,
  KPIGrid,
  LoadingState,
  PageHeader,
  SectionLabel,
  StatCard,
  type ChipTone,
} from '@connorhoehn/ui-components';
import { useIdentityContext } from '../../contexts/IdentityContext';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface BridgeMetrics {
  runsStarted: number;
  runsCompleted: number;
  runsFailed: number;
  runsActive: number;
  avgDurationMs: number;
  llmTokensIn: number;
  llmTokensOut: number;
  avgFirstTokenLatencyMs: number;
  estimatedCostUsd?: number | null;
  tokenRate?: number;
  asOf: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

function successRate(started: number, completed: number): number {
  if (started === 0) return 0;
  return Math.round((completed / started) * 100);
}

/** Tailwind token classname for a rate figure — success/warning/danger by
 * magnitude. Returns a `text-*` utility, never a literal colour. */
function rateColorClass(pct: number): string {
  if (pct >= 90) return 'text-success-fg';
  if (pct >= 70) return 'text-warning-fg';
  return 'text-danger-fg';
}

function latencyColorClass(ms: number): string {
  if (ms <= 500) return 'text-success-fg';
  if (ms <= 2000) return 'text-warning-fg';
  return 'text-danger-fg';
}

function formatCostUsd(usd: number | null | undefined): string {
  if (usd == null || usd === 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

function costPerRun(totalCost: number | null | undefined, runsCompleted: number): string {
  if (totalCost == null || totalCost === 0 || runsCompleted === 0) return '$0.00';
  const avg = totalCost / runsCompleted;
  if (avg < 0.001) return '<$0.001';
  if (avg < 0.01) return `$${avg.toFixed(4)}`;
  if (avg < 1) return `$${avg.toFixed(3)}`;
  return `$${avg.toFixed(2)}`;
}

function costValueColorClass(usd: number | null | undefined): string {
  if (usd == null || usd === 0) return 'text-text-tertiary';
  if (usd < 1) return 'text-success-fg';
  if (usd < 10) return 'text-warning-fg';
  if (usd < 100) return 'text-caution-fg';
  return 'text-danger-fg';
}

function failureRateColorClass(started: number, failed: number): string {
  if (started === 0) return 'text-text-tertiary';
  const pct = (failed / started) * 100;
  if (pct <= 5) return 'text-success-fg';
  if (pct <= 20) return 'text-warning-fg';
  return 'text-danger-fg';
}

function relativeTimeAgo(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (d < 5_000) return 'just now';
  if (d < 60_000) return `${Math.floor(d / 1000)}s ago`;
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  return `${Math.floor(d / 3_600_000)}h ago`;
}

// ---------------------------------------------------------------------------
// Mini Bar Chart — token usage
// ---------------------------------------------------------------------------

/** recharts `<Cell fill>` needs a real colour, not a Tailwind class — these
 * mirror the same `--color-{tone}` variables Chip resolves its `tone` prop
 * through (see ui-components `components/shared/tones.ts`), so a chart bar
 * and its legend chip always agree. */
const CHART_TONE_VAR: Record<ChipTone, string> = {
  neutral: 'var(--color-neutral)',
  success: 'var(--color-success)',
  warning: 'var(--color-warning)',
  danger: 'var(--color-danger)',
  info: 'var(--color-info)',
  caution: 'var(--color-caution)',
  accent: 'var(--color-accent)',
  purple: 'var(--color-accent)',
};

function TokenBarChart({ tokensIn, tokensOut }: { tokensIn: number; tokensOut: number }) {
  const data: Array<{ name: string; value: number; tone: ChipTone }> = [
    { name: 'In', value: tokensIn, tone: 'info' },
    { name: 'Out', value: tokensOut, tone: 'success' },
  ];
  return (
    <Card padding="sm" className="flex flex-col gap-2">
      <SectionLabel as="div">Token Usage</SectionLabel>
      <div className="h-20 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
            <Bar dataKey="value" radius={[4, 4, 0, 0]}>
              {data.map((entry) => (
                <Cell key={entry.name} fill={CHART_TONE_VAR[entry.tone]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Inline gap="sm" wrap>
        {data.map((d) => (
          <Chip key={d.name} tone={d.tone} dot="static" size="xs">
            {d.name}: {formatNumber(d.value)}
          </Chip>
        ))}
      </Inline>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Runs Overview Bar Chart
// ---------------------------------------------------------------------------

function RunsBarChart({ started, completed, failed, active }: {
  started: number; completed: number; failed: number; active: number;
}) {
  const data: Array<{ name: string; value: number; tone: ChipTone }> = [
    { name: 'Started', value: started, tone: 'neutral' },
    { name: 'Completed', value: completed, tone: 'success' },
    { name: 'Failed', value: failed, tone: 'danger' },
    { name: 'Active', value: active, tone: 'info' },
  ];
  return (
    <Card padding="sm" className="flex flex-col gap-2">
      <SectionLabel as="div">Run Breakdown</SectionLabel>
      <div className="h-20 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
            <Bar dataKey="value" radius={[4, 4, 0, 0]}>
              {data.map((entry) => (
                <Cell key={entry.name} fill={CHART_TONE_VAR[entry.tone]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Inline gap="sm" wrap>
        {data.map((d) => (
          <Chip key={d.name} tone={d.tone} dot="static" size="xs">
            {d.name}: {d.value}
          </Chip>
        ))}
      </Inline>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const POLL_INTERVAL = 10_000;

export default function PipelineMetrics() {
  const navigate = useNavigate();
  const { idToken } = useIdentityContext();
  const [metrics, setMetrics] = useState<BridgeMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const baseUrl = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';

  const fetchMetrics = useCallback(async () => {
    if (!idToken) {
      setError('Not authenticated');
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`${baseUrl}/api/pipelines/metrics`, {
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json() as BridgeMetrics;
      setMetrics(data);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [idToken, baseUrl]);

  useEffect(() => {
    void fetchMetrics();
    intervalRef.current = setInterval(() => {
      void fetchMetrics();
    }, POLL_INTERVAL);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [fetchMetrics]);

  const back = {
    label: 'Pipelines',
    to: '/pipelines',
    onClick: (e: MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      navigate('/pipelines');
    },
  };

  // Loading state
  if (loading && !metrics) {
    return (
      <div className="flex h-full flex-col overflow-hidden p-6" data-testid="pipeline-metrics">
        <PageHeader title="Pipeline Metrics" back={back} className="mb-4" />
        <LoadingState label="Loading metrics…" testId="metrics-loading" />
      </div>
    );
  }

  // No data state
  if (!metrics && !loading) {
    return (
      <div className="flex flex-col gap-4 p-6" data-testid="pipeline-metrics">
        <PageHeader title="Pipeline Metrics" back={back} />
        <EmptyState
          testId="metrics-empty"
          icon="--"
          title="No data yet"
          description={
            error
              ? `Could not load metrics: ${error}`
              : 'The pipeline module has not started or has not produced any metrics yet.'
          }
        />
      </div>
    );
  }

  // Data available
  const m = metrics!;
  const rate = successRate(m.runsStarted, m.runsCompleted);
  const tokenRateValue = m.tokenRate ?? 0;
  const costPerRunValue = m.estimatedCostUsd != null && m.runsCompleted > 0
    ? (m.estimatedCostUsd ?? 0) / m.runsCompleted
    : null;

  return (
    <div className="flex flex-col gap-4 overflow-auto p-6" data-testid="pipeline-metrics">
      <PageHeader
        title="Pipeline Metrics"
        back={back}
        actions={
          <Inline gap="sm" align="center">
            {error && (
              <span className="text-[11px] text-danger-fg">Fetch error: {error}</span>
            )}
            <span className="text-[11px] text-text-tertiary" data-testid="metrics-last-updated">
              Updated {relativeTimeAgo(m.asOf)}
            </span>
            <Button variant="secondary" size="sm" onClick={() => void fetchMetrics()}>
              Refresh
            </Button>
          </Inline>
        }
      />

      {/* KPI Row - Run Counts */}
      <KPIGrid columns={4} data-testid="metrics-run-cards">
        <StatCard label="Runs Started" value={formatNumber(m.runsStarted)} data-testid="metric-runs-started" />
        <StatCard
          label="Runs Completed"
          value={<span className="text-success-fg">{formatNumber(m.runsCompleted)}</span>}
          data-testid="metric-runs-completed"
        />
        <StatCard
          label="Runs Failed"
          value={<span className={failureRateColorClass(m.runsStarted, m.runsFailed)}>{formatNumber(m.runsFailed)}</span>}
          data-testid="metric-runs-failed"
        />
        <StatCard
          label="Runs Active"
          value={<span className={m.runsActive > 0 ? 'text-info-fg' : 'text-text-tertiary'}>{formatNumber(m.runsActive)}</span>}
          data-testid="metric-runs-active"
        />
      </KPIGrid>

      {/* KPI Row - Rates & Latency */}
      <KPIGrid columns={4} data-testid="metrics-rate-cards">
        <StatCard
          label="Success Rate"
          value={<span className={rateColorClass(rate)}>{rate}%</span>}
          hint={`${m.runsCompleted} / ${m.runsStarted} runs`}
          data-testid="metric-success-rate"
        />
        <StatCard
          label="Token Rate"
          value={`${tokenRateValue.toFixed(1)} tok/s`}
          hint="Current throughput"
          data-testid="metric-token-rate"
        />
        <StatCard
          label="Avg Duration"
          value={<span className={latencyColorClass(m.avgDurationMs)}>{formatMs(m.avgDurationMs)}</span>}
          hint="Per run"
          data-testid="metric-avg-duration"
        />
        <StatCard
          label="Avg First-Token Latency"
          value={<span className={latencyColorClass(m.avgFirstTokenLatencyMs)}>{formatMs(m.avgFirstTokenLatencyMs)}</span>}
          hint="Time to first token"
          data-testid="metric-first-token-latency"
        />
      </KPIGrid>

      {/* Cost KPI Row */}
      <KPIGrid columns={2} data-testid="metrics-cost-cards">
        <StatCard
          label="Total Cost"
          value={<span className={costValueColorClass(m.estimatedCostUsd)}>{formatCostUsd(m.estimatedCostUsd)}</span>}
          hint="Estimated LLM spend"
          data-testid="metric-total-cost"
        />
        <StatCard
          label="Cost per Run"
          value={<span className={costValueColorClass(costPerRunValue)}>{costPerRun(m.estimatedCostUsd, m.runsCompleted)}</span>}
          hint="Average per completed run"
          data-testid="metric-cost-per-run"
        />
      </KPIGrid>

      {/* Token Usage & Run Breakdown */}
      <KPIGrid columns={2} data-testid="metrics-charts">
        <StatCard label="Total Tokens In" value={formatNumber(m.llmTokensIn)} hint="Input tokens consumed" data-testid="metric-tokens-in" />
        <StatCard label="Total Tokens Out" value={formatNumber(m.llmTokensOut)} hint="Output tokens generated" data-testid="metric-tokens-out" />
      </KPIGrid>

      {/* Charts Row */}
      <KPIGrid columns={2}>
        <TokenBarChart tokensIn={m.llmTokensIn} tokensOut={m.llmTokensOut} />
        <RunsBarChart
          started={m.runsStarted}
          completed={m.runsCompleted}
          failed={m.runsFailed}
          active={m.runsActive}
        />
      </KPIGrid>
    </div>
  );
}
