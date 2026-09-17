import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { listPipelines } from './persistence/pipelineStorage';
import { listRuns } from './persistence/runHistory';
import { listPipelineRuns } from '../../api/pipelineRuns';
import { isRateLimited } from '../../api/rateLimitGate';
import { usePipelineRuns } from './context/PipelineRunsContext';
import { formatCostUsd } from './cost/llmPricing';
import EmptyState from '../shared/EmptyState';
import RunsFilterBar from './RunsFilterBar';
import Chip from '../shared/Chip';
import { colors, pageContainerStyle, tableCellStyle } from '../../constants/styles';
import type { PipelineRun } from '../../types/pipeline';
import { formatDuration } from './utils/formatTime';
import { statusChipVariant } from './utils/statusColors';
import {
  filterRuns,
  parseFilterParams,
  type StatusKey,
  type TriggerKindKey,
  type DateRangeKey,
} from './runsUtils';

interface RunWithMeta extends PipelineRun {
  pipelineName: string;
  triggerType?: string;
}

function relativeTime(iso: string): string {
  const d = Date.now() - new Date(iso).getTime();
  if (d < 60_000) return 'just now';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)}h ago`;
  if (d < 259_200_000) return `${Math.floor(d / 86_400_000)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export default function AllRunsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [storedRuns, setStoredRuns] = useState<RunWithMeta[]>([]);
  // True when the load hit the API rate limit and finished from cache.
  const [degraded, setDegraded] = useState(false);
  const { runs: liveRunsMap } = usePipelineRuns();

  useEffect(() => {
    // Authoritative source is the backend (DDB pipeline-runs). localStorage
    // is only a fallback for pipelines whose API call returns nothing — that
    // way stale rows from prior DDB recreations don't surface as clickable
    // entries that 404 on the run-detail page.
    //
    // BOUNDED fan-out. There is no cross-pipeline run-history endpoint on
    // platform-api (GET /api/pipelines/runs/active covers active runs only;
    // the status/triggeredBy GSIs are repository-internal), so this page has
    // to query per pipeline — but an unbounded `Promise.all` over ~95
    // pipelines fired ~95 parallel GETs, blew the 200-GET/min read budget,
    // and 429-stormed every other pipeline surface. Instead:
    //   - only the RUN_FETCH_PIPELINE_LIMIT most-recently-updated pipelines
    //     are queried (older pipelines fall back to localStorage runs),
    //   - requests go out in small sequential batches, and
    //   - the first 429 stops all further fetching for this load
    //     (listPipelineRuns consults the shared rate-limit gate).
    const RUN_FETCH_PIPELINE_LIMIT = 25;
    const BATCH_SIZE = 5;
    let cancelled = false;
    (async () => {
      const pipelines = [...listPipelines()].sort((a, b) =>
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
      );
      const remoteEligible = pipelines.slice(0, RUN_FETCH_PIPELINE_LIMIT);
      const localOnly = pipelines.slice(RUN_FETCH_PIPELINE_LIMIT);
      const collected: RunWithMeta[] = [];
      let sawBackoff = false;

      const collectLocal = (p: { id: string; name: string }) => {
        for (const r of listRuns(p.id)) {
          if (!r.id) continue;
          collected.push({ ...r, pipelineName: p.name });
        }
      };

      for (let i = 0; i < remoteEligible.length && !cancelled; i += BATCH_SIZE) {
        const batch = remoteEligible.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map(async (p) => {
            try {
              const { runs } = await listPipelineRuns(p.id, { limit: 50 });
              if (runs.length > 0) {
                for (const r of runs) {
                  if (!r.id) continue;
                  collected.push({ ...r, pipelineName: p.name });
                }
                return;
              }
            } catch {
              // fall through to localStorage
            }
            collectLocal(p);
          }),
        );
        if (isRateLimited()) {
          sawBackoff = true;
          // Budget exhausted — serve the remaining pipelines from cache
          // instead of piling more 429s onto every other page.
          for (const p of remoteEligible.slice(i + BATCH_SIZE)) collectLocal(p);
          break;
        }
      }
      for (const p of localOnly) collectLocal(p);

      if (cancelled) return;
      collected.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      setStoredRuns(collected);
      setDegraded(sawBackoff);
    })();
    return () => { cancelled = true; };
  }, []);

  const allRuns = useMemo(() => {
    const pipelineNames = new Map(listPipelines().map((p) => [p.id, p.name]));
    const storedIds = new Set(storedRuns.map((r) => r.id));
    const liveOnly: RunWithMeta[] = [];
    for (const [id, run] of Object.entries(liveRunsMap)) {
      if (storedIds.has(id)) continue;
      if (!run.pipelineId) continue;
      liveOnly.push({
        ...run,
        pipelineName: pipelineNames.get(run.pipelineId) ?? `Pipeline ${run.pipelineId.slice(0, 8)}`,
      });
    }
    if (liveOnly.length === 0) return storedRuns;
    return [...liveOnly, ...storedRuns].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }, [storedRuns, liveRunsMap]);

  const { query, statuses, triggerKinds, range } = useMemo(
    () => parseFilterParams(searchParams),
    [searchParams],
  );

  const updateParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (!value) next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };

  const toggleStatus = (s: StatusKey) => {
    const next = new Set(statuses);
    if (next.has(s)) next.delete(s);
    else next.add(s);
    updateParam('status', next.size === 0 ? null : Array.from(next).join(','));
  };

  const toggleTriggerKind = (k: TriggerKindKey) => {
    const next = new Set(triggerKinds);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    updateParam('trigger', next.size === 0 ? null : Array.from(next).join(','));
  };

  const setRange = (r: DateRangeKey) => {
    updateParam('range', r === '7d' ? null : r);
  };

  const setQuery = (q: string) => {
    updateParam('q', q.length === 0 ? null : q);
  };

  const filtered = useMemo(
    () => filterRuns(allRuns, { query, statuses, triggerKinds, range }),
    [allRuns, query, statuses, triggerKinds, range],
  );

  // The server already knows what a run cost: runPersistence accumulates token
  // usage per model and prices it, and the run carries `estimatedCostUsd`.
  //
  // This used to re-derive it in the browser from raw token counts with
  // `model: undefined` for every step — which cannot price anything, so the
  // column was a dash for all 55 runs on this page. Pricing is not something
  // the client can do anyway: the step records tokens but not which model
  // produced them, so the browser had to guess from a definition it may never
  // have loaded.
  const costByRunId = useMemo(() => {
    const out: Record<string, string> = {};
    for (const r of filtered) {
      if (typeof r.estimatedCostUsd === 'number' && r.estimatedCostUsd > 0) {
        out[r.id] = formatCostUsd(r.estimatedCostUsd);
      }
    }
    return out;
  }, [filtered]);

  return (
    <div data-testid="all-runs-page" style={pageContainerStyle}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: colors.textPrimary }}>
          Runs
        </h2>
        <span style={{ fontSize: 13, color: colors.textTertiary }}>
          {filtered.length} run{filtered.length !== 1 ? 's' : ''}
        </span>
      </div>

      {degraded && (
        <div
          role="status"
          data-testid="runs-degraded-notice"
          style={{
            marginBottom: 12,
            padding: '8px 12px',
            fontSize: 13,
            borderRadius: 6,
            border: `1px solid ${colors.border}`,
            color: colors.textTertiary,
          }}
        >
          The run-history API is rate limiting requests — showing cached run
          history for some pipelines. Reload in a minute for fresh data.
        </div>
      )}

      <RunsFilterBar
        query={query}
        onQueryChange={setQuery}
        statuses={statuses}
        onStatusToggle={toggleStatus}
        triggerKinds={triggerKinds}
        onTriggerToggle={toggleTriggerKind}
        range={range}
        onRangeChange={setRange}
        onClearFilters={() => setSearchParams(new URLSearchParams(), { replace: true })}
      />

      {filtered.length === 0 ? (
        <EmptyState
          icon="📋"
          title="No runs yet"
          body="Run a pipeline to see execution history here."
        />
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${colors.border}` }}>
                <th style={{ ...tableCellStyle, fontWeight: 600, textAlign: 'left' }}>Pipeline</th>
                <th style={{ ...tableCellStyle, fontWeight: 600, textAlign: 'left' }}>Run ID</th>
                <th style={{ ...tableCellStyle, fontWeight: 600, textAlign: 'left' }}>Status</th>
                <th style={{ ...tableCellStyle, fontWeight: 600, textAlign: 'left' }}>Trigger</th>
                <th style={{ ...tableCellStyle, fontWeight: 600, textAlign: 'left' }}>Started</th>
                <th style={{ ...tableCellStyle, fontWeight: 600, textAlign: 'right' }}>Duration</th>
                <th style={{ ...tableCellStyle, fontWeight: 600, textAlign: 'right' }}>Cost</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((run) => (
                <tr
                  key={run.id}
                  onClick={() => navigate(`/pipelines/${run.pipelineId}/runs/${run.id}`)}
                  style={{ borderBottom: `1px solid ${colors.border}`, cursor: 'pointer' }}
                  onMouseEnter={e => (e.currentTarget.style.background = colors.surfaceHover ?? '#f8fafc')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                >
                  <td style={{ ...tableCellStyle, fontWeight: 500 }}>
                    {(run as RunWithMeta).pipelineName}
                  </td>
                  <td style={{ ...tableCellStyle, fontFamily: 'monospace', fontSize: 12 }}>
                    {run.id.slice(0, 11)}
                  </td>
                  <td style={tableCellStyle}>
                    <Chip tone={statusChipVariant(run.status).tone} size="sm">{run.status}</Chip>
                  </td>
                  <td style={tableCellStyle}>{(run as RunWithMeta).triggerType ?? '—'}</td>
                  <td style={tableCellStyle}>{relativeTime(run.startedAt)}</td>
                  <td style={{ ...tableCellStyle, textAlign: 'right', fontFamily: 'monospace', fontSize: 12 }}>
                    {run.completedAt ? formatDuration(new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime()) : '—'}
                  </td>
                  <td style={{ ...tableCellStyle, textAlign: 'right', fontFamily: 'monospace', fontSize: 12 }}>
                    {costByRunId[run.id] ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
