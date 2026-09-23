// Shared types, constants, and pure filter utilities for the Runs views.
// PipelineRunsPage re-exports everything here for test backward-compat.

import type { PipelineRun, RunStatus } from '../../types/pipeline';

// Filter chips intentionally exclude the two "waiting on a human, by design"
// states — `awaiting_approval` and `paused_at_breakpoint` are transitional and
// were never offered as chips. Everything else in `RunStatus` MUST be listed in
// `STATUS_KEYS` below; the guard under it makes that a compile error rather
// than a status that silently disappears from the filter bar.
export type StatusKey = Exclude<RunStatus, 'awaiting_approval' | 'paused_at_breakpoint'>;
export type TriggerKindKey = 'manual' | 'scheduled' | 'webhook' | 'document';
export type DateRangeKey = '24h' | '7d' | '30d' | 'all';

export const STATUS_KEYS = [
  'pending',
  'running',
  // Non-terminal, but the whole reason an operator opens this page — a run
  // nobody has heard from has to be findable without scanning every "Running"
  // row. See `RunStatus` in types/pipeline.ts.
  'stuck',
  'completed',
  // Terminal and distinct from `completed` — a rejected approval must be
  // filterable, or the only way to find one is to open every green run.
  'rejected',
  'failed',
  'cancelled',
] as const satisfies readonly StatusKey[];

// Compile-time guard: every `StatusKey` must actually be listed above. Typing
// `STATUS_KEYS` as `readonly StatusKey[]` (what it used to be) type-checks a
// list that is MISSING members, which is exactly how a newly-added `RunStatus`
// gets dropped from every filter without a single error. Tuple-wrapped for the
// same non-distribution reason as `WireCarriesEveryRunStatus`.
type AssertTrue<T extends true> = T;
export type EveryStatusKeyIsFilterable = AssertTrue<
  [StatusKey] extends [(typeof STATUS_KEYS)[number]] ? true : false
>;

export const TRIGGER_KIND_KEYS: readonly TriggerKindKey[] = [
  'manual',
  'scheduled',
  'webhook',
  'document',
] as const;

export const DATE_RANGE_KEYS: readonly DateRangeKey[] = ['24h', '7d', '30d', 'all'] as const;

export const RANGE_MS: Record<Exclude<DateRangeKey, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

/**
 * Map a stored `triggeredBy.triggerType` string onto one of the user-facing
 * UI bins. `document.*` collapses to 'document'; the legacy 'schedule' string
 * surfaces as 'scheduled'. Anything unrecognized falls back to 'manual'.
 */
export function triggerTypeToKind(triggerType: string): TriggerKindKey {
  if (triggerType.startsWith('document.')) return 'document';
  if (triggerType === 'document') return 'document';
  if (triggerType === 'schedule' || triggerType === 'scheduled') return 'scheduled';
  if (triggerType === 'webhook') return 'webhook';
  return 'manual';
}

/**
 * Hub#1287: sum of retries across all steps in a run.
 * One step with `attempts.length === 3` contributes 2 retries.
 */
export function countTotalRetries(run: PipelineRun): number {
  let retries = 0;
  for (const step of Object.values(run.steps ?? {})) {
    const n = step.attempts?.length ?? 0;
    if (n > 1) retries += n - 1;
  }
  return retries;
}

export interface RunFilterCriteria {
  query: string;
  statuses: ReadonlySet<StatusKey>;
  triggerKinds: ReadonlySet<TriggerKindKey>;
  range: DateRangeKey;
  /** ms since epoch. Defaults to Date.now() — exposed for deterministic tests. */
  now?: number;
}

/**
 * Pure filter applied to a list of runs. Empty status/trigger sets mean
 * "match all" (so the unfiltered default doesn't accidentally hide everything).
 */
export function filterRuns(runs: PipelineRun[], c: RunFilterCriteria): PipelineRun[] {
  const now = c.now ?? Date.now();
  const cutoff = c.range === 'all' ? null : now - RANGE_MS[c.range];
  const q = c.query.trim().toLowerCase();
  return runs.filter((r) => {
    if (c.statuses.size > 0 && !c.statuses.has(r.status as StatusKey)) return false;
    if (c.triggerKinds.size > 0) {
      const kind = triggerTypeToKind(r.triggeredBy.triggerType);
      if (!c.triggerKinds.has(kind)) return false;
    }
    if (cutoff != null) {
      const t = new Date(r.startedAt).getTime();
      if (Number.isFinite(t) && t < cutoff) return false;
    }
    if (q.length > 0) {
      const idMatch = r.id.toLowerCase().includes(q);
      const pidMatch = r.pipelineId.toLowerCase().includes(q);
      if (!idMatch && !pidMatch) return false;
    }
    return true;
  });
}

function parseCsvSet<T extends string>(raw: string | null, allowed: readonly T[]): Set<T> {
  if (!raw) return new Set<T>();
  const allowSet = new Set<string>(allowed);
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => allowSet.has(s)) as T[],
  );
}

export function parseFilterParams(params: URLSearchParams): {
  query: string;
  statuses: Set<StatusKey>;
  triggerKinds: Set<TriggerKindKey>;
  range: DateRangeKey;
} {
  const range = (params.get('range') ?? '7d') as DateRangeKey;
  const safeRange: DateRangeKey = (DATE_RANGE_KEYS as readonly string[]).includes(range)
    ? range
    : '7d';
  return {
    query: params.get('q') ?? '',
    statuses: parseCsvSet<StatusKey>(params.get('status'), STATUS_KEYS),
    triggerKinds: parseCsvSet<TriggerKindKey>(params.get('trigger'), TRIGGER_KIND_KEYS),
    range: safeRange,
  };
}

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What a run page calls its pipeline: the definition's own name when there
 * is one, otherwise something readable made from the id. Rows seeded before
 * the definition shape existed (and runs of a pipeline the viewer does not
 * own) arrive with no definition, and the raw id — `active-now-presentation-
 * agent`, or a uuid — is not a name. A slug reads as words
 * ("Active now presentation agent"); a uuid as "Pipeline 1a2b3c4d".
 */
export function pipelineDisplayName(name: string | null | undefined, pipelineId: string): string {
  const own = typeof name === 'string' ? name.trim() : '';
  if (own) return own;
  const id = pipelineId.trim();
  if (!id) return 'Pipeline';
  if (UUID_LIKE.test(id) || !/[a-z]/i.test(id)) return `Pipeline ${id.slice(0, 8)}`;
  const words = id.replace(/[-_.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Who started a run, as a person reads it: the trigger's `requestedByName`
 * when it is a real name (not the id echoed back), else the people
 * directory's display name for `userId` — the same fallback the editor byline
 * uses — else the id, else the trigger type. Live 2026-09-23 the run header
 * said "by dev-frank" for a deck edit Frank Davis asked for.
 */
export function runRequesterLabel(
  trigger: Pick<PipelineRun['triggeredBy'], 'userId' | 'triggerType' | 'payload'>,
  directory: ReadonlyArray<{ userId: string; displayName: string }> = [],
): string {
  const userId = trigger.userId?.trim();
  const named = trigger.payload && typeof trigger.payload.requestedByName === 'string'
    ? trigger.payload.requestedByName.trim() : '';
  if (named && named !== userId) return named;
  if (userId) {
    const listed = directory.find((person) => person.userId === userId)?.displayName?.trim();
    return listed || userId;
  }
  return trigger.triggerType || 'manual';
}

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set(['completed', 'rejected', 'failed', 'cancelled']);

/** A run that has finished: it never goes back to running on its own. */
export function isTerminalRunStatus(status: string | undefined): boolean {
  return status !== undefined && TERMINAL_RUN_STATUSES.has(status);
}

type RunLevel = Pick<PipelineRun, 'status' | 'currentStepIds' | 'completedAt' | 'durationMs' | 'error'>;

/**
 * The run-level fields of the run page, from its two sources: `fetched` (the
 * server's run record) and `live` (the event-folded runs context, which on a
 * reload is seeded from the runs LIST and can be stale). Finished wins: a
 * stale "running" from either side never un-finishes a run. The one way back
 * is a resume that happened after the recorded finish (resume-from-step).
 */
export function mergeRunLevel(fetched: PipelineRun, live: PipelineRun): RunLevel {
  const fromLive: RunLevel = {
    status: live.status,
    currentStepIds: live.currentStepIds,
    ...(live.completedAt ? { completedAt: live.completedAt } : fetched.completedAt ? { completedAt: fetched.completedAt } : {}),
    ...(live.durationMs != null ? { durationMs: live.durationMs } : fetched.durationMs != null ? { durationMs: fetched.durationMs } : {}),
    ...(live.error ? { error: live.error } : fetched.error ? { error: fetched.error } : {}),
  };
  if (!isTerminalRunStatus(fetched.status) || isTerminalRunStatus(live.status)) return fromLive;
  const finishedAt = fetched.completedAt ?? '';
  const resumedAfter = (live.resumeHistory ?? []).some((entry) => entry.at > finishedAt);
  if (resumedAfter) return fromLive;
  return {
    status: fetched.status,
    currentStepIds: [],
    ...(fetched.completedAt ? { completedAt: fetched.completedAt } : {}),
    ...(fetched.durationMs != null ? { durationMs: fetched.durationMs } : {}),
    ...(fetched.error ? { error: fetched.error } : {}),
  };
}
