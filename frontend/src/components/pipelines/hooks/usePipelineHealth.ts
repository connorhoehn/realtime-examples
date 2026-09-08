// frontend/src/components/pipelines/hooks/usePipelineHealth.ts
//
// Last-run health for a set of pipelines, for the `/pipelines` list.
//
// WHY THIS EXISTS. The list used to show status (draft/published/archived),
// trigger and node count — three facts about the *definition* and nothing at
// all about whether the thing works. "Which of my pipelines is broken?" could
// only be answered by opening all of them, one at a time. That is the single
// biggest gap on the surface, and it is what this hook fills.
//
// WHY IT IS BOUNDED. platform-api has no cross-pipeline run-history endpoint
// (`GET /api/pipelines/runs/active` covers active runs only; the status /
// triggeredBy GSIs are repository-internal), so health has to be assembled
// per pipeline. An unbounded fan-out over ~95 pipelines is exactly what once
// blew the 200-GET/min read budget and 429-stormed every other pipeline
// surface — the "pipeline e2e flakiness" that was never flakiness. So:
//
//   - only `MAX_PROBED` ids are fetched, in the order the caller passes them
//     (the caller passes the visible, sorted rows, so the ones on screen win),
//   - requests go out in small sequential batches,
//   - the first 429 stops all further fetching for this pass
//     (`listPipelineRuns` consults the shared rate-limit gate),
//   - everything not fetched — and everything the fetch could not answer —
//     falls back to the free localStorage run history, and
//   - answers are memoised for `TTL_MS` in a module-level cache, so paging
//     back to the list does not re-spend the budget.
//
// The UI must therefore distinguish "no runs" from "not measured": `never`
// means the sources agreed there is no run, `unknown` means nobody looked.
// Rendering the two the same way is how a list starts lying.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PipelineRun, RunStatus } from '../../../types/pipeline';
import { listPipelineRuns } from '../../../api/pipelineRuns';
import { isRateLimited } from '../../../api/rateLimitGate';
import { listRuns } from '../persistence/runHistory';

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

/** Most pipelines probed against the API in one pass. See the header. */
export const MAX_PROBED = 20;
/** Parallel requests per batch. */
const BATCH_SIZE = 4;
/** Runs pulled per pipeline — enough to read a trend, cheap enough to ask for. */
const RUNS_PER_PIPELINE = 5;
/** How long a probed answer stays good. */
const TTL_MS = 60_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * `unknown` is NOT `never`. `unknown` means this pipeline was outside the
 * probe budget (or the budget ran out mid-pass) and nothing has looked at it;
 * `never` means a source answered and the answer was "no runs".
 */
export type HealthState =
  | 'unknown'
  | 'never'
  | 'running'
  | 'failed'
  | 'ok'
  | 'attention';

export interface PipelineHealth {
  state: HealthState;
  /** Newest run, whatever its status. */
  lastRun?: PipelineRun;
  /** Failures among the runs we can see (at most RUNS_PER_PIPELINE). */
  recentFailures: number;
  /** How many runs we can see. 0 with state `never`, 0 with state `unknown`. */
  recentTotal: number;
  /** True when the answer came from localStorage rather than the API. */
  cached: boolean;
}

export interface PipelineHealthResult {
  health: Record<string, PipelineHealth>;
  /** Ids the API was actually asked about this pass. */
  probedIds: string[];
  /** True when a 429 cut the pass short — the UI should say so. */
  degraded: boolean;
  /** True until the first pass settles. */
  loading: boolean;
}

const UNKNOWN: PipelineHealth = {
  state: 'unknown',
  recentFailures: 0,
  recentTotal: 0,
  cached: false,
};

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const FAILURE_STATUSES: ReadonlySet<string> = new Set<RunStatus>([
  'failed',
  'rejected',
]);

const IN_FLIGHT_STATUSES: ReadonlySet<string> = new Set<RunStatus>([
  'pending',
  'running',
  'awaiting_approval',
  'paused_at_breakpoint',
]);

/**
 * Fold a run list (newest first) into one health verdict.
 *
 * `attention` is the interesting one: the latest run succeeded but earlier
 * ones did not. A pipeline that fails one run in three is not healthy, and
 * showing only the newest run hides exactly that.
 */
export function summarizeRuns(runs: PipelineRun[], cached: boolean): PipelineHealth {
  if (runs.length === 0) {
    return { state: 'never', recentFailures: 0, recentTotal: 0, cached };
  }
  const ordered = [...runs].sort((a, b) =>
    (b.startedAt ?? '').localeCompare(a.startedAt ?? ''),
  );
  const lastRun = ordered[0];
  const recentFailures = ordered.filter((r) => FAILURE_STATUSES.has(r.status)).length;
  const recentTotal = ordered.length;

  let state: HealthState;
  if (IN_FLIGHT_STATUSES.has(lastRun.status)) state = 'running';
  else if (FAILURE_STATUSES.has(lastRun.status)) state = 'failed';
  else if (lastRun.status === 'stuck') state = 'attention';
  else if (recentFailures > 0) state = 'attention';
  else state = 'ok';

  return { state, lastRun, recentFailures, recentTotal, cached };
}

/** Sort weight — broken first. Used by the list's "Last run" column sort. */
export function healthRank(state: HealthState): number {
  switch (state) {
    case 'failed': return 0;
    case 'attention': return 1;
    case 'running': return 2;
    case 'ok': return 3;
    case 'never': return 4;
    default: return 5;
  }
}

// ---------------------------------------------------------------------------
// TTL cache (module-level, deliberately)
// ---------------------------------------------------------------------------

interface CacheEntry { at: number; value: PipelineHealth }
const cache = new Map<string, CacheEntry>();

/** Test seam — vitest needs a way back to a cold cache between cases. */
export function __resetPipelineHealthCache(): void {
  cache.clear();
}

function cached(id: string): PipelineHealth | undefined {
  const hit = cache.get(id);
  if (!hit) return undefined;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(id);
    return undefined;
  }
  return hit.value;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * @param ids           pipeline ids, most-important-first. Only the first
 *                      `MAX_PROBED` are fetched; the rest fall back to local
 *                      run history.
 * @param options.limit override the probe cap (tests use this).
 */
export function usePipelineHealth(
  ids: string[],
  options?: { limit?: number },
): PipelineHealthResult {
  const limit = options?.limit ?? MAX_PROBED;
  // Identity of the request, not of the array. Re-ordering the same ids must
  // not refire the pass; the cache would absorb it, but the state churn
  // re-renders every row for nothing.
  const key = useMemo(() => [...ids].sort().join('|'), [ids]);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  const [health, setHealth] = useState<Record<string, PipelineHealth>>({});
  const [probedIds, setProbedIds] = useState<string[]>([]);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(ids.length > 0);

  useEffect(() => {
    const current = idsRef.current;
    if (current.length === 0) {
      setHealth({});
      setProbedIds([]);
      setDegraded(false);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const collected: Record<string, PipelineHealth> = {};
    // Serve every cache hit immediately so a revisit paints instantly instead
    // of flashing "—" across the column.
    const misses: string[] = [];
    for (const id of current) {
      const hit = cached(id);
      if (hit) collected[id] = hit;
      else misses.push(id);
    }
    if (Object.keys(collected).length > 0) setHealth({ ...collected });

    const localFallback = (id: string): PipelineHealth => {
      const local = listRuns(id);
      // No API answer AND no local history is genuinely unknown, not "never
      // run" — localStorage is a per-browser cache, so its silence proves
      // nothing about the server.
      return local.length > 0 ? summarizeRuns(local, true) : UNKNOWN;
    };

    (async () => {
      const toProbe = misses.slice(0, limit);
      const unprobed = misses.slice(limit);
      let sawBackoff = false;

      for (let i = 0; i < toProbe.length && !cancelled; i += BATCH_SIZE) {
        const batch = toProbe.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map(async (id) => {
            try {
              const { runs } = await listPipelineRuns(id, { limit: RUNS_PER_PIPELINE });
              if (runs.length > 0) {
                const value = summarizeRuns(runs, false);
                cache.set(id, { at: Date.now(), value });
                collected[id] = value;
                return;
              }
              // An empty API answer is authoritative only when the request
              // actually went out; behind the rate-limit gate it is a stub.
              if (!isRateLimited()) {
                const value = summarizeRuns([], false);
                cache.set(id, { at: Date.now(), value });
                collected[id] = value;
                return;
              }
            } catch {
              // fall through
            }
            collected[id] = localFallback(id);
          }),
        );
        if (!cancelled) setHealth({ ...collected });
        if (isRateLimited()) {
          sawBackoff = true;
          for (const id of toProbe.slice(i + BATCH_SIZE)) collected[id] = localFallback(id);
          break;
        }
      }

      for (const id of unprobed) collected[id] = localFallback(id);

      if (cancelled) return;
      setHealth({ ...collected });
      setProbedIds(toProbe);
      setDegraded(sawBackoff);
      setLoading(false);
    })();

    return () => { cancelled = true; };
  }, [key, limit]);

  return { health, probedIds, degraded, loading };
}

export default usePipelineHealth;
