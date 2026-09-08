// frontend/src/components/pipelines/hooks/useCompareRuns.ts
//
// Loads the two runs (and the definition) that the run-comparison views put
// side by side.
//
// WHY THIS EXISTS (2026-09-08): both comparison pages —
// `PipelineRunComparePage` (/pipelines/:id/runs/compare/:a/:b) and
// `PipelineRunDiff` (/pipelines/:id/compare?a=&b=) — read the pipeline and
// both runs straight out of localStorage via `persistence/pipelineStorage` +
// `persistence/runHistory`. Everything that LINKS to them moved to the API
// long ago: the pipeline list, the run-history table and the run detail all
// come from platform-api. The result was that clicking Compare on a real,
// server-stored pipeline landed on "Pipeline not found" — a ~1,500-line pair
// of views that could only ever render for a browser whose localStorage
// happened to hold demo-seeded data. Verified in the browser before the fix.
//
// Remote-first, local fallback:
//   - the definition goes through `pipelineStorageRemote.loadPipeline`, which
//     already tries the server and falls back to the local cache on a network
//     error, so an offline browser keeps working;
//   - each run tries `GET /api/v2/pipelines/:id/runs/:runId` and falls back to
//     the localStorage run history. That fallback is what keeps the existing
//     `e2e/pipeline-compare.spec.ts` — which seeds localStorage on purpose —
//     passing unchanged.
//
// `loading` is reported separately so the pages can hold their "not found"
// empty states until the fetch actually resolves. Rendering "Pipeline not
// found" during the in-flight tick is the same lie in a smaller window.

import { useEffect, useState } from 'react';

import { loadPipeline } from '../persistence/pipelineStorageRemote';
import { getRun as getRunLocal } from '../persistence/runHistory';
import { getPipelineRun } from '../../../api/pipelineRuns';
import type { PipelineDefinition, PipelineRun } from '../../../types/pipeline';

export interface CompareRunsState {
  /** True until both the definition and both runs have settled. */
  loading: boolean;
  def: PipelineDefinition | null;
  runA: PipelineRun | null;
  runB: PipelineRun | null;
}

/** Server first, then the local run-history cache. Never throws. */
async function loadRun(pipelineId: string, runId: string): Promise<PipelineRun | null> {
  try {
    const remote = await getPipelineRun(pipelineId, runId);
    if (remote) return remote;
  } catch {
    /* fall through to the cache */
  }
  return getRunLocal(pipelineId, runId);
}

export function useCompareRuns(
  pipelineId: string | undefined,
  runIdA: string | undefined,
  runIdB: string | undefined,
): CompareRunsState {
  const [state, setState] = useState<CompareRunsState>({
    loading: true,
    def: null,
    runA: null,
    runB: null,
  });

  useEffect(() => {
    if (!pipelineId || !runIdA || !runIdB) {
      setState({ loading: false, def: null, runA: null, runB: null });
      return;
    }

    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));

    void (async () => {
      const [def, runA, runB] = await Promise.all([
        loadPipeline(pipelineId).catch(() => null),
        loadRun(pipelineId, runIdA),
        loadRun(pipelineId, runIdB),
      ]);
      if (cancelled) return;
      setState({ loading: false, def, runA, runB });
    })();

    return () => {
      cancelled = true;
    };
  }, [pipelineId, runIdA, runIdB]);

  return state;
}
