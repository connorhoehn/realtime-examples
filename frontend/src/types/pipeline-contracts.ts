// Pipeline HTTP contracts — frontend copy of
// platform-api/src/pipeline/http/contracts.ts. The two are kept in lockstep
// so a backend wire change becomes a frontend compile error. When the
// pipeline subsystem relocates into distributed-core, both copies are
// replaced by a single import from the published types-only package
// (see .planning/HANDOFF-distributed-core-platform-api-absorption.md).
//
// IMPORTANT — module-shaped artifact:
//   This file is the public request/response shape for every pipeline HTTP
//   route. It is the design seam for the eventual relocation of the
//   PipelineModule into distributed-core. The frontend imports its types
//   from here (or a sibling copy with the same shape) so a backend change
//   that breaks the wire contract becomes a frontend compile error.
//
//   Constraints:
//     - Zero framework imports (no Express, no platform-api middleware, no
//       distributed-core internals). Plain TypeScript interfaces only.
//     - Zero runtime side effects.
//     - When PipelineModule moves into distributed-core, this file moves
//       with it via `git mv`. Anything that depends on it via type-only
//       imports continues to compile across the relocation.
//
// Refs:
//   - .planning/HANDOFF-distributed-core-platform-api-absorption.md
//     §"What 'module-shaped' actually means"

// ---------------------------------------------------------------------------
// Auth context — host-supplied per request.
// ---------------------------------------------------------------------------

/**
 * Identity attached to every request handled by the pipeline router. The
 * host (platform-api today, distributed-core later) populates this from its
 * own auth middleware and injects a getter into the router factory; the
 * route handlers themselves never speak to Cognito / IAM / etc.
 *
 * `userId` is a stable opaque identifier — no assumption about format.
 * `scopes` is an optional capability list; routes that need fine-grained
 * authorization should check membership rather than guess from `userId`.
 */
export interface AuthContext {
  userId: string;
  scopes?: readonly string[];
}

// ---------------------------------------------------------------------------
// Trigger — POST /api/pipelines/:pipelineId/runs
// ---------------------------------------------------------------------------

/**
 * Inline pipeline definition shipped on a trigger request. Optional: when
 * absent, the server resolves the definition from its persistent store.
 *
 * Carrying the full definition is keyed by `id`; everything else is
 * adapter-/version-specific and stays opaque from the contracts layer.
 */
export interface InlinePipelineDefinition {
  id: string;
  [key: string]: unknown;
}

export interface PipelineTriggerRequest {
  /** Optional inline definition. When absent, server reads from store. */
  definition?: InlinePipelineDefinition;
  /** Free-form key/value passed to the trigger node's evaluation context. */
  triggerPayload?: Record<string, unknown>;
  /** Node IDs at which the run should pause for step-by-step debugging. */
  breakpoints?: readonly string[];
}

export interface PipelineTriggerResponse {
  runId: string;
  pipelineId: string;
  triggeredBy: {
    userId: string;
    triggerType: string;
  };
  /** ISO 8601 timestamp the server stamped the trigger acknowledgement. */
  at: string;
}

// ---------------------------------------------------------------------------
// Approvals — POST /api/pipelines/:runId/approvals
// ---------------------------------------------------------------------------

export interface PipelineApprovalResolveRequest {
  stepId: string;
  decision: 'approve' | 'reject';
  /** Optional free-form note recorded alongside the decision. */
  comment?: string;
}

/** 204 No Content on success. No structured response body. */
export type PipelineApprovalResolveResponse = void;

// ---------------------------------------------------------------------------
// Listings — GET /api/pipelines/:pipelineId/runs
// ---------------------------------------------------------------------------

export interface PipelineRunsListQuery {
  /** Page size, clamped server-side to [1, 100]. */
  limit?: number;
  /** Opaque cursor returned by a prior page. */
  cursor?: string;
}

export interface PipelineRunSummary {
  runId: string;
  pipelineId: string;
  /**
   * Canonical run status — the same vocabulary as `RunStatus` in
   * `./pipeline.ts`, which every comparison site in the app already uses.
   *
   * This used to read `'running' | 'succeeded' | 'failed' | 'canceled' |
   * 'interrupted'`, a second dialect that no component ever compared against.
   * The runs list endpoint really did serve `succeeded` while the detail
   * endpoint served `completed` for the same run, and because
   * `pipelineRuns.ts` casts the wire shape straight to `PipelineRun` without
   * translating status, that alias reached the UI — where the status filter
   * (`runsUtils.ts`) silently dropped it and the stats page never counted it.
   * Backend now serves canonical spellings from both endpoints.
   *
   * `interrupted` is a platform-api-only lifecycle state (orphan scan /
   * force-fail outcome) that is not part of `RunStatus`, so it stays spelled
   * out here.
   *
   * `stuck` IS part of `RunStatus` (distributed-core's StuckRunDetector emits
   * `pipeline:run:stuck` for a run that has gone quiet); it must appear here
   * too or `WireCarriesEveryRunStatus` in `pipeline.ts` fails to compile.
   */
  status:
    | 'pending'
    | 'running'
    | 'awaiting_approval'
    | 'paused_at_breakpoint'
    | 'completed'
    | 'rejected'
    | 'failed'
    | 'cancelled'
    | 'stuck'
    | 'interrupted';
  startedAt: string;
  completedAt?: string;
  triggeredBy: {
    userId?: string;
    triggerType: string;
    payload?: Record<string, unknown>;
  };
  triggerType?: string;
  /** Per-step state map. Keyed by node ID; shape evolves with the framework. */
  steps?: Record<string, unknown>;
  /** Structured terminal-error envelope. Absent on non-failed runs. */
  error?: {
    nodeId: string;
    message: string;
    errorCategory?: string;
    retryability?: string;
    [key: string]: unknown;
  };
}

export interface PipelineRunsListResponse {
  runs: readonly PipelineRunSummary[];
  /** Present when more pages exist; pass to the next call as `cursor`. */
  nextCursor?: string;
}

// ---------------------------------------------------------------------------
// Run detail — GET /api/pipelines/:pipelineId/runs/:runId
// ---------------------------------------------------------------------------

/**
 * Full run snapshot. Same shape as `PipelineRunSummary` today; kept as a
 * distinct alias because the detail endpoint may grow fields that aren't
 * meaningful in list responses (full step input/output, attempt history,
 * audit trail) without churning the list shape.
 */
export type PipelineRunDetailResponse = PipelineRunSummary;

// ---------------------------------------------------------------------------
// Pending approvals — GET /api/pipelines/approvals
// ---------------------------------------------------------------------------

export interface PipelinePendingApprover {
  type: 'role' | 'user';
  value: string;
}

export interface PipelinePendingApproval {
  runId: string;
  pipelineId: string;
  stepId: string;
  approvers: readonly PipelinePendingApprover[];
  /** Display message authored on the approval node. */
  message?: string;
  /** ISO 8601 of the first request. */
  requestedAt: string;
  /** Number of approvals required to advance the step. Default 1. */
  requiredCount?: number;
  /** Approvals already recorded against the step. */
  recordedCount?: number;
}

export interface PipelinePendingApprovalsResponse {
  approvals: readonly PipelinePendingApproval[];
}

// ---------------------------------------------------------------------------
// Cancel — POST /api/pipelines/:runId/cancel
// ---------------------------------------------------------------------------

export interface PipelineCancelRequest {
  /** Optional reason recorded in the audit log. */
  reason?: string;
}

/** 204 No Content on success. */
export type PipelineCancelResponse = void;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Structured error body returned on bridge / framework failures. */
export interface PipelineErrorBody {
  error: string;
  /** Logical action attempted ("trigger", "cancel", "resolveApproval", ...). */
  action: string;
}

// ---------------------------------------------------------------------------
// Definitions list + generate (pipelines page rebuild, PLAN §2.2 / §2.4)
// ---------------------------------------------------------------------------

/**
 * `GET /api/pipelines/defs?include=rollup`. Each entry is the stored
 * definition decorated with `workType` / `kind` / `route` (inferred when the
 * row predates them), `readOnly` for a platform-owned pipeline with no stored
 * override, and `rollup` — the derived last-run read model, `null` until the
 * platform has produced one. Without `include=rollup` the field is absent.
 */
export interface PipelineDefinitionsListResponse {
  pipelines: import('./pipeline').PipelineCatalogListEntry[];
}

/**
 * `POST /api/pipelines/defs/generate` — the `/agent` planner on the page.
 * `mode: 'draft'` stores a draft the caller owns; `mode: 'run'` also
 * publishes it and triggers the first run. `requestId` is the idempotency
 * key (`newPipelineDraftRequestId()` from realtime-modules).
 */
export interface PipelineGenerateRequest {
  instruction: string;
  mode: 'draft' | 'run';
  requestId: string;
  hints?: string[];
  model?: string;
  contextBudgetTokens?: number;
  context?: { scope: 'all-pipelines' | 'pipeline'; pipelineId?: string };
}

export interface PipelineGenerateResponse {
  pipeline: import('./pipeline').PipelineDefinition;
  runId?: string;
  planner: { source: 'model' | 'fallback'; steps: number };
}
