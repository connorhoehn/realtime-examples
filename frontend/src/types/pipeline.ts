// frontend/src/types/pipeline.ts
//
// Data model for pipelines — the visual workflow builder that replaces
// the old workflow system. Definitions are templates (nodes + edges);
// runs are per-execution state snapshots. See PIPELINES_PLAN.md §5/§6/§17.
//
// Type-only module — no runtime code. Shared with backend via
// type-only imports when distributed-core integration begins (Phase 3).

// ---------------------------------------------------------------------------
// Node types and per-type config (discriminated union keyed on `type`)
// ---------------------------------------------------------------------------

export type NodeType =
  | 'trigger'
  | 'llm'
  | 'transform'
  | 'condition'
  | 'action'
  | 'fork'
  | 'join'
  | 'approval'
  | 'image:vision-analyze'
  | 'scatter'
  | 'image:crop'
  | 'image:adjust-bw'
  | 'image:adjust-layer'
  | 'image:save';

export type TriggerType =
  | 'manual'
  | 'document.finalize'
  | 'document.comment'
  | 'document.submit'
  | 'schedule'
  | 'webhook';

export interface TriggerNodeData {
  type: 'trigger';
  triggerType: TriggerType;
  /** Required for `document.*` triggers. */
  documentTypeId?: string;
  /** Cron expression; required when `triggerType === 'schedule'`. */
  schedule?: string;
  /** Required when `triggerType === 'webhook'`. */
  webhookPath?: string;
}

export type LLMProvider = 'anthropic' | 'bedrock' | 'claude-code';

export interface LLMNodeData {
  type: 'llm';
  provider: LLMProvider;
  /** Model identifier, e.g. 'claude-sonnet-4-6'. */
  model: string;
  systemPrompt: string;
  /** Supports `{{context.foo}}` substitution. */
  userPromptTemplate: string;
  temperature?: number;
  maxTokens?: number;
  streaming: boolean;
  retryPolicy?: RetryPolicy;
}

export type TransformType = 'jsonpath' | 'template' | 'javascript';

export interface TransformNodeData {
  type: 'transform';
  transformType: TransformType;
  expression: string;
  /** Where in context to write the result; defaults to merging into root. */
  outputKey?: string;
  /** Marks this node as an intentional terminal/sink — silences DEAD_END lint. */
  terminal?: boolean;
  retryPolicy?: RetryPolicy;
}

export interface ConditionNodeData {
  type: 'condition';
  /** JSONPath or boolean expression evaluated over context. */
  expression: string;
  /** UI label shown on the node. */
  label?: string;
}

export type ActionType =
  | 'update-document'
  | 'post-comment'
  | 'notify'
  | 'webhook'
  | 'mcp-tool'
  | 'sync-back';

export interface ActionNodeData {
  type: 'action';
  actionType: ActionType;
  /** Shape varies per `actionType`; refined in Phase 2. */
  config: Record<string, unknown>;
  idempotent?: boolean;
  /**
   * Dedup scope when `idempotent: true`.
   * - `per-step` (default): fire at most once per step across all retries.
   * - `per-attempt`: fire once per attempt; retries get a fresh dedup window.
   */
  idempotencyMode?: 'per-attempt' | 'per-step';
  onError?: 'route-error' | 'fail-run';
  retryPolicy?: RetryPolicy;
}

export interface ForkNodeData {
  type: 'fork';
  /** Number of parallel output branches (2..8). */
  branchCount: number;
  branchLabels?: string[];
}

export type JoinMode = 'all' | 'any' | 'n_of_m';
export type JoinMergeStrategy = 'deep-merge' | 'array-collect' | 'last-writer-wins';

export interface JoinNodeData {
  type: 'join';
  mode: JoinMode;
  /** Required when `mode === 'n_of_m'`. */
  n?: number;
  mergeStrategy: JoinMergeStrategy;
}

export interface Approver {
  type: 'user' | 'role';
  value: string;
}

export type ApprovalTimeoutAction = 'reject' | 'approve' | 'escalate';

export interface ApprovalNodeData {
  type: 'approval';
  approvers: Approver[];
  /** n-of-m — how many approvals required to pass. */
  requiredCount: number;
  timeoutMs?: number;
  timeoutAction?: ApprovalTimeoutAction;
  /** Message shown to the approver. */
  message?: string;
}

/**
 * Custom step type dispatched by platform-api's `VisionStepHandler`
 * (DC-21 customStepHandlers). Mirror of `ImageVisionAnalyzeStepConfig`
 * in `platform-api/src/pipeline/image/types.ts` — keep both in sync.
 */
export interface ImageVisionAnalyzeNodeData {
  type: 'image:vision-analyze';
  /** Anthropic model id. Defaults server-side to claude-sonnet-4-6. */
  model?: string;
  /** Optional override of the canned vision system prompt. */
  systemPrompt?: string;
  /** User prompt; supports `{{context.…}}` substitution. */
  userPrompt: string;
  /**
   * JSONPath into pipeline context. Whatever the path resolves to must
   * be a string (imageId) or an `{ imageId }` object. Examples:
   *   `$.trigger.imageRef`
   *   `$.steps.upload.output.imageId`
   */
  imageRefPath: string;
  /**
   * Optional JSON Schema. When supplied, the step runs in extract mode
   * and the result carries a parsed `extracted` object; omit for
   * caption-only mode.
   */
  outputSchema?: Record<string, unknown>;
  /** Max output tokens. Defaults server-side to 2048. */
  maxOutputTokens?: number;
}

/**
 * Scatter node — fans out execution over an array pulled from context,
 * spawning one arm per item. Phase 0 of the vision-pipeline node-editor.
 * Dispatched server-side by platform-api's ScatterStepHandler.
 *
 * At runtime the executor emits `pipeline:step:fanout` and per-arm
 * `StepExecution` records keyed as `<nodeId>:1`, `<nodeId>:2`, etc.
 */
export interface ScatterNodeData {
  type: 'scatter';
  /**
   * JSONPath into context to find the array to scatter over.
   * Example: '$.steps.visionAnalyze.output.extracted.regions'
   */
  itemsPath: string;
  /**
   * Per-arm key written to context that holds the current item.
   * Defaults to 'item' on the server side.
   */
  itemAlias?: string;
  /**
   * Maximum number of arms that execute concurrently.
   * Defaults to 4 on the server side.
   */
  maxConcurrency?: number;
}

/**
 * Image crop node — crops a region from a source image using bbox coords
 * pulled from context. Typically placed directly after a Scatter node to
 * process each detected region. Phase 0 of the vision-pipeline node-editor.
 *
 * Per-arm step ids are `<nodeId>:1`, `<nodeId>:2`, etc. (see Phase 2
 * virtual-children work for full arm-aware UI).
 */
/** Axis-aligned bounding box in pixel coordinates. */
export interface BBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageCropNodeData {
  type: 'image:crop';
  /**
   * JSONPath to the source imageId in context.
   * Default on the server side: '$.scatter.parentImageId'
   */
  sourceImagePath?: string;
  /**
   * JSONPath to the bounding-box object in context.
   * Default on the server side: '$.scatter.item.bbox'
   * The bbox must be `{ x, y, width, height }` in pixels.
   */
  bboxPath?: string;
  /**
   * Hardcoded bounding box. When present, the platform-api crop handler
   * should prefer this over context resolution via `bboxPath`. Written by
   * the Freeze Run action to bake arm bboxes from a completed run into a
   * deterministic sibling pipeline definition.
   *
   * NOTE: The platform-api ImageCropStepHandler needs a follow-up update to
   * read `data.bbox` when present (before falling back to `bboxPath` context
   * resolution). This frontend field is forward-compatible — it carries the
   * value today without breaking existing handler behaviour.
   */
  bbox?: BBox;
  /**
   * Whether the cropped output image is persisted to the ImageBlobStore.
   * Defaults to true on the server side. Set false for ephemeral in-memory
   * crops (e.g. when the result is immediately re-fed into another step).
   */
  materialize?: boolean;
}

/**
 * Greyscale conversion node — converts a source image to black and white.
 * Dispatched server-side by platform-api's AdjustBwStepHandler.
 */
export interface ImageAdjustBwNodeData {
  type: 'image:adjust-bw';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /**
   * Greyscale conversion algorithm.
   * - luminosity (default): 0.21R + 0.72G + 0.07B — perceptually accurate.
   * - average: (R+G+B)/3 — fast, flat.
   * - desaturate: (max(R,G,B) + min(R,G,B)) / 2 — Lightness channel.
   */
  algorithm?: 'luminosity' | 'average' | 'desaturate';
  /**
   * Contrast multiplier applied after greyscale conversion.
   * 1 = no change, <1 = lower contrast, >1 = higher contrast.
   */
  contrast?: number;
}

/** A single composable image adjustment layer. */
export type AdjustLayer =
  | { kind: 'brightness'; value: number }
  | { kind: 'contrast'; value: number }
  | { kind: 'saturation'; value: number }
  | { kind: 'hue'; degrees: number }
  | { kind: 'blur'; radiusPx: number };

/**
 * Layered image adjustment node — applies a composable stack of colour/filter
 * operations. Dispatched server-side by platform-api's AdjustLayerStepHandler.
 */
export interface ImageAdjustLayerNodeData {
  type: 'image:adjust-layer';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** Ordered list of adjustment operations applied top-to-bottom. */
  layers: AdjustLayer[];
}

/**
 * Image save node — writes a produced image to a named file in the artifact
 * store. Dispatched server-side by platform-api's SaveStepHandler.
 */
export interface ImageSaveNodeData {
  type: 'image:save';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /**
   * Output filename template. Supports `{{scatter.item.label}}`,
   * `{{scatter.index}}`, and `{{scatter.parentImageId}}` substitutions.
   * Default: 'crop-{{scatter.index}}.png'.
   */
  filenameTemplate?: string;
}

// ---------------------------------------------------------------------------
// Retry policy — optional per-node resilience config (Phase 50 durability)
// ---------------------------------------------------------------------------

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffMultiplier: number;
}

export type NodeData =
  | TriggerNodeData
  | LLMNodeData
  | TransformNodeData
  | ConditionNodeData
  | ActionNodeData
  | ForkNodeData
  | JoinNodeData
  | ApprovalNodeData
  | ImageVisionAnalyzeNodeData
  | ScatterNodeData
  | ImageCropNodeData
  | ImageAdjustBwNodeData
  | ImageAdjustLayerNodeData
  | ImageSaveNodeData;

// ---------------------------------------------------------------------------
// Definition (template) — persisted, versioned, published
// ---------------------------------------------------------------------------

export interface PipelineNode {
  id: string;
  type: NodeType;
  position: { x: number; y: number };
  /** Discriminated union keyed on `data.type`. */
  data: NodeData;
}

export interface PipelineEdge {
  id: string;
  source: string;
  /** 'out', 'true'/'false', 'branch-N', 'approved'/'rejected', 'error'. */
  sourceHandle: string;
  target: string;
  /** 'in' or 'in-N' for Join. */
  targetHandle: string;
}

export interface TriggerBinding {
  event: TriggerType;
  documentTypeId?: string;
  schedule?: string;
  webhookPath?: string;
  /**
   * 32-byte hex secret used to verify HMAC-SHA256 signatures on incoming
   * webhook payloads. Generated server-side by platform-api the first time a
   * webhook trigger binding is saved (see
   * `platform-api/src/routes/pipelineDefinitions.ts`). The frontend never
   * mints this — it only displays it so the user can copy it into the
   * external webhook source's "secret" field. Absent → the route falls
   * back to Phase-1 unsigned-OK behavior.
   */
  webhookSecret?: string;
}

export type PipelineStatus = 'draft' | 'published' | 'archived';

export interface PipelineDefinition {
  id: string;
  name: string;
  description?: string;
  /** Free-form labels for filtering / grouping in the list view. Stored normalized (lowercase, trimmed). */
  tags?: string[];
  icon?: string;
  /** Bumped on each save. */
  version: number;
  status: PipelineStatus;
  /** Snapshot of `version` at last publish; runs trigger on this version. */
  publishedVersion?: number;
  /**
   * Deep clone of the definition as it existed at the last `publishPipeline`
   * call (minus this field, to avoid recursion). Enables the VersionDiffModal
   * to show real per-node/edge differences between the current draft and the
   * last-published state. Populated by `publishPipeline`.
   */
  publishedSnapshot?: Omit<PipelineDefinition, 'publishedSnapshot'>;
  /** Cached for fast lookup by trigger dispatch. */
  triggerBinding?: TriggerBinding;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

// ---------------------------------------------------------------------------
// Runtime (execution)
// ---------------------------------------------------------------------------

export type RunStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'paused_at_breakpoint'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type StepStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'cancelled'
  | 'awaiting';

export interface ApprovalRecord {
  userId: string;
  decision: 'approve' | 'reject';
  comment?: string;
  at: string;
}

/**
 * One execution attempt of a step. Hub task #1280.
 *
 * `StepExecution` retains its top-level `status`/`error`/`output`/timing fields
 * — they always reflect the LATEST attempt, so existing single-attempt readers
 * are unaffected. `attempts[]` carries the full history for retry-aware UI
 * (history view, compare-attempts diff). See ADR-DURABLE-PIPELINE-EXECUTION.
 */
export interface StepAttempt {
  attemptNumber: number;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  error?: string;
  errorCategory?: ErrorCategory;
  /** Backoff delay applied before the next attempt; only set on retryable failures. */
  retryAfterMs?: number;
  /** `${runId}:${nodeId}:${attemptNumber}` (per-attempt) or `${runId}:${nodeId}` (per-step idempotent). */
  idempotencyKey: string;
}

export interface StepExecution {
  nodeId: string;
  status: StepStatus;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  error?: string;
  /** Full per-attempt history. Absent on rows persisted before hub#1280. */
  attempts?: StepAttempt[];
  // LLM-specific
  llm?: {
    prompt: string;
    response: string;
    tokensIn: number;
    tokensOut: number;
    /** True between `pipeline.llm.stream.opened` and the first token; cleared when tokensOut > 0. */
    streamOpened?: boolean;
    /** Wall-clock ms from stream open to first token (DC v0.3.7+). */
    firstTokenLatencyMs?: number;
  };
  // Vision-specific (image:vision-analyze step). Mirrors the LLM shape
  // closely so the same streaming visual treatment applies — the
  // PipelineRunsContext reducer folds pipeline:image:vision:* events
  // into this slot.
  vision?: {
    imageId: string;
    visionModel: string;
    hasSchema: boolean;
    /** Live-accumulating model response — populated by the token stream. */
    response: string;
    /** Number of token deltas seen so far (helps the UI detect drops). */
    tokensSeen: number;
    tokensIn?: number;
    tokensOut?: number;
    /** True once `pipeline:image:vision:analyzed` lands. */
    analyzed?: boolean;
    /** Final VisionResult payload (caption + extracted JSON + cost/usage). */
    result?: unknown;
    /** Cost surfaced on the analyzed event (model rate × tokens). */
    costUsd?: number;
    /** Set on `pipeline:image:vision:failed`. */
    failure?: { reason: string; error: string };
  };
  /**
   * Image previews produced by steps that emit `pipeline:step:image:produced`
   * events (e.g. CropNode). Each entry carries an imageId that resolves
   * through `imageDisplayUrl`. Added in DC Phase 0 (commit 6475ad3c).
   */
  images?: Array<{
    imageId: string;
    width: number;
    height: number;
    mimeType: string;
    bbox?: { x: number; y: number; width: number; height: number };
  }>;
  // Approval-specific
  approvals?: ApprovalRecord[];
  /**
   * hub#2226: edit-and-continue patch history applied while the run was
   * paused at this step's breakpoint. Append-only at apply time;
   * `revertedAt` is set when a patch is undone via `revertContextPatch`.
   * Empty/undefined for steps that were never paused-and-patched.
   */
  patches?: PatchEntry[];
}

/**
 * hub#2226 — single entry in `StepExecution.patches`. Mirrors the
 * distributed-core `PatchEntry` shape but stays decoupled from the
 * type pin (consumers care about `patchId`, `appliedAt`, `revertedAt`,
 * `unvalidated`; `beforeContext`/`patch` are optional bookkeeping the
 * frontend doesn't need today).
 */
export interface PatchEntry {
  patchId: string;
  appliedAt: string;
  appliedBy?: string;
  /** Mirror of `ContextPatch['mode']`. */
  mode?: 'merge' | 'jsonPatch';
  /** Set on a successful revert. */
  revertedAt?: string;
  /** True when no validator was registered for the paused step's node type. */
  unvalidated?: boolean;
}

export interface PipelineRunTrigger {
  userId?: string;
  triggerType: string;
  payload: Record<string, unknown>;
}

export type ErrorCategory =
  | 'NetworkError'
  | 'TimeoutError'
  | 'ValidationError'
  | 'LLMError'
  | 'RegistryConflict'
  | 'UnknownError';

export interface PipelineRunError {
  nodeId: string;
  message: string;
  stack?: string;
  errorCategory?: ErrorCategory;
}

export interface TokenUsageByModel {
  tokensIn: number;
  tokensOut: number;
}

export interface PipelineRun {
  id: string;
  pipelineId: string;
  pipelineVersion: number;
  status: RunStatus;
  triggeredBy: PipelineRunTrigger;
  /** Distributed-core ResourceRouter owner. */
  ownerNodeId: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  /** Active frontier — can be > 1 with Fork. */
  currentStepIds: string[];
  steps: Record<string, StepExecution>;
  /** Accumulated as the run progresses. */
  context: Record<string, unknown>;
  error?: PipelineRunError;
  /** Per-model token usage accumulated during the run. */
  tokenUsage?: Record<string, TokenUsageByModel>;
  /** Estimated total cost in USD for this run. */
  estimatedCostUsd?: number;
  /** ISO timestamp set by StuckRunDetector when the run hasn't emitted events past the threshold. */
  stuckAt?: string;
  /**
   * hub#2223: monotonic count of `resumeFromStep` invocations against this
   * run. Defaults to undefined / 0 on a fresh run; the executor increments
   * it each time the run is restarted from a specific step. Surfaces in the
   * run-detail page so operators can see at a glance that a run was replayed.
   */
  replayAttempts?: number;
  /**
   * hub#2223: history of resume-from-step invocations on this run. Populated
   * by the `pipeline:run:resumed-from-step` event handler in
   * PipelineRunsContext so the run-detail banner can render an at-a-glance
   * timeline of replays.
   */
  resumeHistory?: ResumeFromStepEntry[];
}

/** A single resume-from-step entry on a PipelineRun (hub#2223). */
export interface ResumeFromStepEntry {
  fromNodeId: string;
  /** The step that originally failed when this resumption was triggered, if known. */
  originalFailedStepId?: string;
  at: string;
}

// ---------------------------------------------------------------------------
// Event map — the executor contract (Phase 1 mock and Phase 3 distributed
// implementation both emit this exact shape; see §17)
// ---------------------------------------------------------------------------

export type PipelineEventMap = {
  // Run lifecycle
  'pipeline.run.started': {
    runId: string;
    pipelineId: string;
    triggeredBy: PipelineRunTrigger;
    at: string;
  };
  'pipeline.run.completed': {
    runId: string;
    durationMs: number;
    at: string;
  };
  'pipeline.run.failed': {
    runId: string;
    error: PipelineRunError;
    at: string;
  };
  'pipeline.run.cancelled': {
    runId: string;
    at: string;
  };

  // Distribution events (from ResourceRouter)
  'pipeline.run.orphaned': {
    runId: string;
    previousOwner: string;
    at: string;
  };
  'pipeline.run.reassigned': {
    runId: string;
    from: string;
    to: string;
    at: string;
  };

  // Step lifecycle
  'pipeline.step.started': {
    runId: string;
    stepId: string;
    nodeType: NodeType;
    at: string;
  };
  'pipeline.step.completed': {
    runId: string;
    stepId: string;
    durationMs: number;
    output?: unknown;
    at: string;
  };
  'pipeline.step.failed': {
    runId: string;
    stepId: string;
    error: string;
    at: string;
  };
  'pipeline.step.skipped': {
    runId: string;
    stepId: string;
    reason: string;
    at: string;
  };
  'pipeline.step.cancelled': {
    runId: string;
    stepId: string;
    at: string;
  };

  // Scatter / fan-out (DC d0639fe5+)
  /** Fires once on the scatter source when the executor dispatches its arms. */
  'pipeline.step.fanout': {
    runId: string;
    stepId: string;
    count: number;
    at: string;
  };

  // Per-step image output (DC d0639fe5+)
  /**
   * Fires per produced image artifact (crop, adjust, save). The reducer
   * appends one ImagePreview to `step.images[]` so node bodies render
   * thumbnails inline before the step's terminal `step.completed` arrives.
   */
  'pipeline.step.image.produced': {
    runId: string;
    stepId: string;
    imageId: string;
    width: number;
    height: number;
    mimeType: string;
    bbox?: { x: number; y: number; width: number; height: number };
    at: string;
  };

  // Debug breakpoint
  'pipeline.step.breakpoint': {
    runId: string;
    stepId: string;
    at: string;
  };

  // hub#2226 — edit-and-continue (paused-context patching).
  // Three events emitted by the executor when a paused-run patch is applied
  // / applied without validation / reverted. Same `runId` + `stepId` shape;
  // the executor's `mode` mirrors the ContextPatch discriminator.
  /** Patch was applied AND validated by a registered ContextValidator. */
  'pipeline.step.context.patched': {
    runId: string;
    stepId: string;
    patchId: string;
    /** Mirror of `ContextPatch['mode']`. */
    mode: 'merge' | 'jsonPatch';
    at: string;
  };
  /** Patch was applied but no validator was registered for this step's node type. */
  'pipeline.step.context.patched-unvalidated': {
    runId: string;
    stepId: string;
    patchId: string;
    mode: 'merge' | 'jsonPatch';
    at: string;
  };
  /** A previously-applied patch was reverted while still paused at the same step. */
  'pipeline.step.context.patch-reverted': {
    runId: string;
    stepId: string;
    patchId: string;
    at: string;
  };

  // LLM streaming
  'pipeline.llm.prompt': {
    runId: string;
    stepId: string;
    model: string;
    prompt: string;
    at: string;
  };
  // DC-14: emitted when the LLM stream opens, before any tokens arrive. Pairs
  // with `pipeline.llm.token` — the time between this event and the first
  // token is the per-step `firstTokenLatencyMs`.
  'pipeline.llm.stream.opened': {
    runId: string;
    stepId: string;
    model: string;
    openedAt: string;
  };
  'pipeline.llm.token': {
    runId: string;
    stepId: string;
    token: string;
    at: string;
  };
  'pipeline.llm.response': {
    runId: string;
    stepId: string;
    response: string;
    tokensIn: number;
    tokensOut: number;
    at: string;
  };

  // Approval
  'pipeline.approval.requested': {
    runId: string;
    stepId: string;
    approvers: ApprovalNodeData['approvers'];
    at: string;
  };
  'pipeline.approval.recorded': {
    runId: string;
    stepId: string;
    userId: string;
    decision: 'approve' | 'reject';
    at: string;
  };

  // Pause / resume / retry (Phase 3+, with manual retry available in Phase 1)
  'pipeline.run.paused': {
    runId: string;
    atStepIds: string[];
    at: string;
  };
  'pipeline.run.resumed': {
    runId: string;
    at: string;
  };
  /**
   * hub#2223: emitted by the executor when a previously-failed run is
   * restarted from `fromNodeId` via `PipelineModule.resumeFromStep`. The
   * canonical wire name is `pipeline:run:resumed-from-step` (DC source);
   * after the gateway's `:` → `.` mapping that becomes
   * `pipeline.run.resumed-from-step`. The legacy alias
   * `pipeline.run.resumeFromStep` (camelCase) was a placeholder for the
   * pre-producer Phase 5 stub and has no producer; the past-tense kebab
   * form is the one consumers should key on.
   */
  'pipeline.run.resumed-from-step': {
    runId: string;
    fromNodeId: string;
    /** The stepId that originally failed and triggered this resumption, if known. */
    originalFailedStepId?: string;
    at: string;
  };
  /**
   * Canonical colon-form request event emitted by the gateway's local fallback
   * when no PipelineModule is wired. Wire name: `pipeline:run:resumeFromStep`.
   * The past-tense `pipeline.run.resumed-from-step` (DC-sourced) is the
   * producer-backed form; this key covers the gateway-local stub path.
   */
  'pipeline:run:resumeFromStep': {
    runId: string;
    fromNodeId: string;
    at: string;
  };
  'pipeline.run.retry': {
    newRunId: string;
    previousRunId: string;
    at: string;
  };

  // External webhook arrived at /hooks/pipeline/:path. Phase 4 will deliver
  // these from the gateway bridge to the frontend so `useWebhookTriggers` can
  // match and fire a run; Phase 1 the event type exists but no producer is
  // wired (the platform-api route only logs + 202s).
  'pipeline.webhook.triggered': {
    webhookPath: string;
    body: unknown;
    headers: Record<string, string>;
    at: string;
  };

  // Join bookkeeping (observability / debugging)
  'pipeline.join.waiting': {
    runId: string;
    stepId: string;
    received: number;
    required: number;
    at: string;
  };
  'pipeline.join.fired': {
    runId: string;
    stepId: string;
    inputs: string[];
    at: string;
  };
};

/**
 * Wire envelope that wraps every PipelineEventMap event as it crosses the
 * network boundary (mock adapter in Phase 1, WebSocket in Phase 4+). Carries
 * ordering metadata that lets the frontend dedupe replayed events after a
 * ResourceRouter-orphaned run is resumed on a new owner.
 */
export interface PipelineWireEvent<K extends keyof PipelineEventMap = keyof PipelineEventMap> {
  eventType: K;
  payload: PipelineEventMap[K];
  /** Monotonic per-run sequence — starts at 0, increments on each emit. Stable across replays. */
  seq: number;
  /** Node id that emitted the event. For observability + debugging. */
  sourceNodeId: string;
  /** Wall-clock emission time (ms). Re-stamped on replay — NEVER use for dedupe. */
  emittedAt: number;
}

// ---------------------------------------------------------------------------
// Validation (§16) — pure function `validatePipeline` produces a ValidationResult
// ---------------------------------------------------------------------------

export type ValidationCode =
  | 'NO_TRIGGER'
  | 'MULTIPLE_TRIGGERS'
  | 'CYCLE_DETECTED'
  | 'INVALID_HANDLE'
  | 'MISSING_CONFIG'
  | 'APPROVAL_NO_APPROVERS'
  | 'JOIN_INSUFFICIENT_INPUTS'
  | 'ORPHAN_NODE'
  | 'DEAD_END'
  | 'UNUSED_FORK_BRANCH'
  | 'UNUSED_CONDITION_BRANCH'
  // Advisory design-quality lints (warnings only)
  | 'NO_ERROR_HANDLER'
  | 'LLM_NO_MAX_TOKENS'
  | 'UNGUARDED_APPROVAL_TIMEOUT'
  | 'LARGE_FORK'
  | 'DEEP_CHAIN'
  | 'DUPLICATE_NODE_NAME'
  | 'LOW_TEMPERATURE_NON_DETERMINISTIC_PROMPT'
  | 'NO_PUBLISHED_VERSION_BUT_TRIGGER_SCHEDULED'
  | 'UNREACHABLE_AFTER_CONDITION_FALSE'
  | 'FORK_WITHOUT_MATCHING_JOIN';

export interface ValidationIssue {
  code: ValidationCode;
  message: string;
  severity: 'error' | 'warning';
  nodeId?: string;
  edgeId?: string;
  /** For config errors — which field on the node is at fault. */
  field?: string;
}

export interface ValidationResult {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** `errors.length === 0`. */
  isValid: boolean;
  /** `errors.length === 0` — blocks publish (and therefore run), not save. */
  canPublish: boolean;
}
