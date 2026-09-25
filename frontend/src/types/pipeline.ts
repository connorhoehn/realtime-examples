// frontend/src/types/pipeline.ts
//
// Data model for pipelines — the visual workflow builder that replaces
// the old workflow system. Definitions are templates (nodes + edges);
// runs are per-execution state snapshots. See PIPELINES_PLAN.md §5/§6/§17.
//
// Type-only module — no runtime code. Shared with backend via
// type-only imports when distributed-core integration begins (Phase 3).

// Type-only import, erased at build time — used solely by the run-status
// compatibility guard further down.
import type { PipelineRunSummary } from './pipeline-contracts';
import type {
  WorkType as PipelineWorkType,
  PipelineKind,
  PipelineOrigin,
  InferredField as PipelineInferredField,
  PipelineRunRollup,
} from '@connorhoehn/realtime-modules/client';

// ---------------------------------------------------------------------------
// Node types and per-type config (discriminated union keyed on `type`)
// ---------------------------------------------------------------------------

export type NodeType =
  | 'trigger'
  | 'llm'
  // Agentic step — a real Claude agent loop (multi-turn, tool use) run via
  // `claude -p`. Distinct from `llm`, which is a single completion. See the
  // shared agent-step contract v1 (AgentNodeData / AgentStepOutput below).
  | 'agent'
  | 'transform'
  | 'condition'
  | 'action'
  | 'fork'
  | 'join'
  | 'approval'
  // MCP tool — emitted as a standalone palette type by ui-components even
  // though the local `action` node also has an `mcp-tool` subtype. Kept in
  // the union so palette/quick-insert paths typecheck end-to-end.
  | 'mcp-tool'
  | 'image:vision-analyze'
  | 'scatter'
  | 'image:crop'
  | 'image:adjust-bw'
  | 'image:adjust-layer'
  | 'image:save'
  // Sharp transforms
  | 'image:resize'
  | 'image:transform'
  | 'image:format-convert'
  | 'image:sharpen'
  | 'image:watermark'
  // Generative AI
  | 'image:generate'
  | 'image:variation'
  | 'image:edit-prompt'
  | 'image:upscale'
  // Dimensions inspection (transform — data out, not image)
  | 'image:dimensions'
  // Chained vision
  | 'image:vision-classify'
  | 'image:vision-describe'
  | 'image:vision-tag'
  | 'image:vision-extract-text'
  // Source
  | 'image-source'
  // ---------------------------------------------------------------------
  // Agent-loop step kinds (platform-api registered; see the block near
  // `DeckNodeData` below). These are NOT distributed-core canonical types —
  // they are custom step handlers the platform registers at bootstrap — but
  // they are first-class HERE: the editor owns a config panel, a node face
  // and a run-output card for each, the same treatment `agent` gets.
  //
  // The kind strings are the registered handler keys, verbatim
  // (`GET /api/pipelines/step-kinds`). Note that the planner's *plan-step*
  // kinds are the shorter `'deck' | 'meeting' | 'agenda'` and live on
  // `data.loop.kind`; only `deck` spells the same in both roles.
  // ---------------------------------------------------------------------
  | 'deck'
  | 'meeting:create'
  | 'agenda:write';

export type TriggerType =
  | 'manual'
  /**
   * Started by the platform rather than by a person, a schedule or an inbound
   * webhook: a chat command (`/doc`, `/diagram`), an action somewhere in the
   * app (accepting a suggestion, turning captions on), or a preceding pipeline
   * handing off.
   *
   * Eight of the system pipelines work this way. Before this existed they
   * carried `manual` as the nearest placeholder and put the real answer in the
   * node's label, which left the config pane explaining that "nothing starts
   * it on its own" beside a label reading "Suggestion reviewed".
   *
   * The label still carries the specifics — this type only says who starts it.
   * It takes no configuration: what starts a platform pipeline lives in the
   * code that starts it, not in the definition.
   */
  | 'platform'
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

// ---------------------------------------------------------------------------
// Agent step — shared contract v1.
//
// Mirrors `agent-step-contract.md`, which platform-api (backend) and
// distributed-core (executor) also code against. Keep the three in sync;
// changing a field here without changing the contract file is drift.
// ---------------------------------------------------------------------------

/** Turn ceiling applied when the author leaves `maxTurns` unset. */
export const AGENT_DEFAULT_MAX_TURNS = 8;
/** Wall-clock ceiling applied when the author leaves `timeoutMs` unset. */
export const AGENT_DEFAULT_TIMEOUT_MS = 120_000;

export interface AgentNodeData {
  type: 'agent';
  /** The task. Supports the same {{ context.x }} interpolation as `llm`. */
  prompt: string;
  systemPrompt?: string;
  /** Friendly alias ('sonnet' | 'opus' | 'haiku') or explicit id. */
  model?: string;
  /**
   * Tools the agent may use. DEFAULT-DENY: absent or empty means the agent
   * runs with NO tools and is equivalent to a plain `llm` step. Never widen
   * this implicitly — the UI has to make the empty case legible, because a
   * toolless agent step is just an expensive completion.
   */
  allowedTools?: string[];
  /** Hard ceiling on agent turns. Default AGENT_DEFAULT_MAX_TURNS. */
  maxTurns?: number;
  /** Wall-clock ceiling for the whole step. Default AGENT_DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
  /**
   * Which agent runtime executes the step.
   *
   *   'local'  (default) — ClaudeCodeAgentClient: `claude -p` in this pod.
   *   'devbox'           — DevboxAgentClient: an agent-core microVM session
   *                        reached through the middleware's internal HMAC
   *                        router, shared by every devbox step of the run.
   *
   * Absent means 'local', so every definition written before the devbox
   * runtime existed keeps running exactly as it did. Mirrors
   * `platform-api/src/pipeline/agent/types.ts`'s `AgentNodeData.runtime`.
   */
  runtime?: 'local' | 'devbox';
  /**
   * Devbox only. The loop stops with `stopReason: 'budget'` once the
   * session's reported context reaches this many tokens. Without one the
   * loop is bounded only by maxTurns and timeoutMs. Mirrors
   * `platform-api/src/pipeline/agent/types.ts`'s `AgentNodeData.contextBudgetTokens`.
   */
  contextBudgetTokens?: number;
}

/** One tool invocation inside an agent loop, as persisted on the step output. */
export interface AgentToolCall {
  name: string;
  input?: unknown;
  output?: unknown;
  ok: boolean;
  /** ISO timestamp. */
  startedAt: string;
  /** ISO timestamp; absent while the call is still in flight. */
  endedAt?: string;
  /** Present when `ok === false`. */
  error?: string;
}

export type AgentStopReason =
  | 'complete'
  | 'max_turns'
  | 'timeout'
  | 'error'
  | 'cancelled'
  /** The devbox session's context reached `contextBudgetTokens`. */
  | 'budget';

/** `step.output` shape for an `agent` node. */
export interface AgentStepOutput {
  /** Final assistant text. */
  text: string;
  turns: number;
  toolCalls: AgentToolCall[];
  model: string;
  tokensIn: number;
  tokensOut: number;
  stopReason: AgentStopReason;
  /** True when the step ran with no tools allowed (see `allowedTools`). */
  toolless: boolean;
  /** Which runtime ran the step. Mirrors `AgentNodeData.runtime`, resolved. */
  runtime: 'local' | 'devbox';
  /** The ceiling `contextTokens` was compared against, when there was one (devbox only). */
  contextBudgetTokens?: number;
}

// ---------------------------------------------------------------------------
// Agent-loop step kinds — deck / meeting:create / agenda:write.
//
// These three mirror platform-api's registered custom step handlers:
//
//   `deck`          → src/deck/DeckStepHandler.ts     (DECK_STEP_KIND)
//   `meeting:create`→ src/loop/meetingStepHandler.ts  (MEETING_STEP_KIND)
//   `agenda:write`  → src/loop/agendaStepHandler.ts   (AGENDA_STEP_KIND)
//
// Field names are copied from those handlers rather than from the design
// brief, because the brief has drifted from the code in three places and the
// code is what runs: BRIEF §10a says the deck emits `pptxBytes` (it emits
// `pptxSizeBytes`), and §13 names the node types `meeting` and `agenda` (they
// are `meeting:create` and `agenda:write`). Anything below that the handler
// does not read or write is a bug here, not a feature.
//
// Every node field is optional on all three. That is the handlers' own shape,
// not laziness: each one resolves its real input from `<x>From` (a context
// path), then an inline literal, then a list of fallback context paths — so a
// node that configures nothing still runs, reading what the steps before it
// left in context. The config panels say so rather than marking fields
// required and refusing to save a node the server would have accepted.
// ---------------------------------------------------------------------------

/**
 * One slide, in the projection three different platform responses share: the
 * `deck` step output, `GET …/revisions`, and `POST …/revisions`.
 */
export interface DeckSlideSummary {
  id: string;
  /** 1-based position within the revision. */
  index: number;
  title: string;
  /** `<documentId>.<revisionId>.<slideId>`. */
  previewHandle?: string;
}

/** What a deck revision cited. */
export interface DeckRevisionSource {
  documentId: string;
  title: string;
  kind?: 'document' | 'transcript';
}

export interface DeckNodeData {
  type: 'deck';
  /**
   * Where the DeckSpec is: a context path (`$.steps.agent:s4.text`) or a
   * `{{ context.x }}` template. Whatever it resolves to may be the spec object
   * itself or the JSON text a model answered with — the handler parses both.
   *
   * This is what the generated `chat-agent-loop` pipeline sets, pointing at
   * the agent step that drafts the deck.
   */
  specFrom?: string;
  /**
   * The spec inline, for a pipeline that already knows its deck. The `[deck-fixture]`
   * path writes a pinned spec here so the renderer can be exercised with no
   * model in the loop. Kept as `unknown` rather than re-declaring `DeckSpec`:
   * the library owns that type (`@connorhoehn/ui-components/doc-editor`) and a
   * local copy would drift the first time a layout is added.
   */
  spec?: unknown;
  /**
   * The presentation document to add a revision to. Absent, the handler
   * creates a new presentation for the requester — which is what the planner
   * does, so this is normally unset.
   */
  documentId?: string;
  /** Overrides the document's title. Defaults to the deck's own `spec.title`. */
  title?: string;
  label?: string;
  retryPolicy?: RetryPolicy;
}

/** `step.output` for a `deck` node. */
export interface DeckStepOutput {
  documentId: string;
  revisionId: string;
  slideCount: number;
  /** One `<documentId>.<revisionId>.<slideId>` per slide, Sources slide included. */
  previewHandles: string[];
  title: string;
  /** Present only when non-empty — things the run did that it should say out loud. */
  notices?: string[];
  /** The document the deck was asked to revise but could not (wrong type). */
  displacedDocument?: { documentId: string; title: string; type: string };
  /** Only alongside `displacedDocument`: whether the deck nonetheless cites it. */
  citesDisplacedDocument?: boolean;
  pptxSizeBytes: number;
  slides: DeckSlideSummary[];
  artifacts: Array<{
    artifactId: string;
    kind: 'presentation';
    revisionId: string;
    slideCount: number;
    title: string;
    sources: DeckRevisionSource[];
  }>;
  /** The run-result convention: what "Open" on the card opens. */
  result: { kind: 'document'; documentId: string };
}

/**
 * `step.output` for a `deck:revise-write` node — the `write` step of the
 * `deck-revise` pipeline a composer edit runs as (REVIEW.md "Composer edits run
 * as pipelines"). Unlike a `deck` step it carries no `slides[]`: the card reads
 * the revision it wrote from `/api/documents/<id>/revisions`.
 */
export interface DeckRevisionStepOutput {
  documentId: string;
  /** False when the answer changed nothing — then no revision was written and `revisionId` is null. */
  written: boolean;
  revisionId: string | null;
  /** The revision the edit started from (null = the deck had none). */
  baseRevisionId: string | null;
  changedSlideIds: string[];
  summary?: string;
  warnings?: string[];
  /** Set when a slide/field-scoped edit was re-applied onto a revision saved meanwhile. */
  rebasedOnto?: string;
  /** The check step's measurements, before the edit → after it: "Title: 3 → 2 words". */
  facts?: string[];
  /** What the edit changed, named plainly: "slide 1 subtitle", "slide 3 bullets". */
  changes?: string[];
  /** True when the model was asked a second time to meet what the instruction counted. */
  retried?: boolean;
  artifacts?: Array<{ artifactId: string; kind: 'presentation'; revisionId: string; slideCount: number; title: string }>;
  result?: { kind: 'document'; documentId: string };
}

/**
 * `step.output` for a `deck:revise-check` node — the `check` step of the
 * `deck-revise` pipeline. It measured the proposal against the countable parts
 * of the instruction ("one word shorter", "three bullets"); a miss got the
 * model one more try, and a second miss failed the run with the numbers
 * (`constraint-not-met`) — then there is no output, only the step's error.
 */
export interface DeckCheckStepOutput {
  documentId: string;
  /** "Title: 3 → 2 words" — before the edit → after it. */
  facts: string[];
  /** What the edit changed, named plainly, for an instruction with nothing to count. */
  changes?: string[];
  /** What the instruction asked in countable terms, as parsed. */
  constraints: Array<{ kind: string; subject: string; metric: string; n?: number; phrase: string }>;
  retried: boolean;
  /** The model's claim reconciled with the measurements. */
  summary?: string;
  changedSlideIds?: string[];
  warnings?: string[];
  changed?: boolean;
}

export interface MeetingNodeData {
  type: 'meeting:create';
  /** The team to invite, when the planner already knows it. Else read from the title. */
  team?: string;
  /** Defaults to the step label, then the run's instruction. Truncated to 120 chars. */
  title?: string;
  /** How far ahead the PROPOSED time is, in minutes. Default 1440 (the next day). */
  proposeInMinutes?: number;
  /** An explicit ISO start, when something already decided when. Beats `proposeInMinutes`. */
  startsAt?: string;
  /** Default 30. */
  durationMinutes?: number;
  label?: string;
  retryPolicy?: RetryPolicy;
}

/** `step.output` for a `meeting:create` node. */
export interface MeetingStepOutput {
  /** The hangout roomId. */
  meetingId: string;
  slug: string;
  title: string;
  /**
   * The userIds actually added — a flat string array, NOT the `{ userId, role }`
   * objects the handler uses internally. Empty when the team matched nobody,
   * which is a real answer and comes with a notice saying so.
   */
  attendees: string[];
  attendeeCount: number;
  /** ISO. */
  startsAt: string;
  durationMinutes: number;
  /** `given` — decided elsewhere. `proposed` — this step picked it. */
  timeSource: 'given' | 'proposed';
  /**
   * Always the literal `'none'`: no calendar is wired to this deployment, so
   * the time is a proposal and nobody was invited. The card has to say this —
   * a meeting card that stays quiet about it reads as a booked meeting.
   */
  calendar: 'none';
  team?: { teamId: string; name: string };
  notices?: string[];
  createdByRunId: string;
  artifacts: Array<{
    artifactId: string;
    kind: 'meeting';
    title: string;
    startsAt: string;
    durationMinutes: number;
  }>;
  result: { kind: 'room'; roomId: string; slug: string };
}

export interface AgendaItem {
  text: string;
  owner?: string;
  minutes?: number;
}

export interface Agenda {
  title: string;
  items: AgendaItem[];
  owners: string[];
}

export interface AgendaNodeData {
  type: 'agenda:write';
  /** Where the drafted agenda is: a context path, or a `{{ context.x }}` template. */
  agendaFrom?: string;
  /** The agenda inline — how the fixture path runs with no model in the loop. */
  agenda?: Agenda | string;
  /** The page's title. Defaults to the agenda's own. Truncated to 120 chars. */
  title?: string;
  label?: string;
  retryPolicy?: RetryPolicy;
}

/** `step.output` for an `agenda:write` node. The document type written is `page`. */
export interface AgendaStepOutput {
  documentId: string;
  /** The AGENDA's title, which is not necessarily the node's `title`. */
  title: string;
  itemCount: number;
  owners: string[];
  /**
   * `document` — the body reached the page. `row-only` — the document row
   * exists but the body write failed, and `notices` says why. The card must
   * distinguish these: a row-only agenda opens to an empty page.
   */
  written: 'document' | 'row-only';
  /** Document ops applied; 0 when `written` is `row-only`. */
  applied: number;
  notices?: string[];
  agendaDocument: { documentId: string; title: string };
  artifacts: Array<{ artifactId: string; kind: 'page'; title: string }>;
  result: { kind: 'document'; documentId: string };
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

/**
 * A single composable image adjustment layer. The first five are the
 * original filter kinds (value = multiplier, 1 = none); the rest are the
 * media photo editor's (docs/design/media-photo-editor/PLAN.md §2), rendered
 * per-pixel with the editor preview's math. `maskId` (resolved through the
 * node's `masks`) or `maskImageId` confines a layer to a mask.
 */
export type AdjustLayer = (
  | { kind: 'brightness'; value: number }
  | { kind: 'contrast'; value: number }
  | { kind: 'saturation'; value: number }
  | { kind: 'hue'; degrees: number }
  | { kind: 'blur'; radiusPx: number }
  | { kind: 'exposure'; stops: number }
  | { kind: 'highlights' | 'shadows' | 'whites' | 'blacks' | 'vibrance' | 'tint' | 'vignette'; amount: number }
  | { kind: 'temperature'; kelvin: number }
  | { kind: 'curve'; channel: 'rgb' | 'r' | 'g' | 'b'; points: Array<[number, number]> }
  | { kind: 'sharpen'; amount: number }
  | { kind: 'noise-reduction'; amount: number }
) & { maskId?: string; maskImageId?: string };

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
  /** maskId → imageId of its 8-bit mask, for layers that name a `maskId`. */
  masks?: Record<string, string>;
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
// Sharp transform node data interfaces (new — 5 types)
// ---------------------------------------------------------------------------

export type ResizeFit = 'cover' | 'contain' | 'fill' | 'inside' | 'outside';

/**
 * Resize node — calls sharp.resize(). All fields optional; server-side
 * defaults apply when omitted.
 */
export interface ImageResizeNodeData {
  type: 'image:resize';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** Target width in pixels. */
  width?: number;
  /** Target height in pixels. */
  height?: number;
  /** How the image should be fit into the given dimensions. Default: 'cover'. */
  fit?: ResizeFit;
  /** Do not enlarge the image if it is already smaller than target. Default: false. */
  withoutEnlargement?: boolean;
  /** Background colour (hex, e.g. '#ffffff') used when fit requires padding. */
  background?: string;
}

export type GeometricOpRotate = {
  op: 'rotate';
  degrees: number;
  background?: string;
  trimAfter?: boolean;
};
export type GeometricOpFlip  = { op: 'flip' };
export type GeometricOpFlop  = { op: 'flop' };
export type GeometricOp = GeometricOpRotate | GeometricOpFlip | GeometricOpFlop;

/**
 * Transform node — applies a chain of geometric operations.
 */
export interface ImageTransformNodeData {
  type: 'image:transform';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** Ordered list of geometric ops applied top-to-bottom. */
  operations: GeometricOp[];
}

export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'avif';

/**
 * Format-convert node — converts image to the specified format/quality.
 */
export interface ImageFormatConvertNodeData {
  type: 'image:format-convert';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** Target format. Required. */
  format: ImageFormat;
  /** Quality 1–100 (lossy formats). Default: 80. */
  quality?: number;
  /** Lossless encoding (webp/avif only). */
  lossless?: boolean;
  /** Strip EXIF and other metadata from the output. Default: false. */
  stripMetadata?: boolean;
}

/**
 * Sharpen node — applies an unsharp-mask sharpening pass via sharp.
 */
export interface ImageSharpenNodeData {
  type: 'image:sharpen';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** Sigma of the Gaussian mask. Defaults server-side to 1. */
  sigma?: number;
  /** Level of sharpening to apply to 'flat' areas. */
  m1?: number;
  /** Level of sharpening to apply to 'jagged' areas. */
  m2?: number;
}

export type WatermarkGravity =
  | 'northwest' | 'north' | 'northeast'
  | 'west'      | 'center' | 'east'
  | 'southwest' | 'south' | 'southeast';

/**
 * Watermark node — composites an overlay image atop the source image.
 */
export interface ImageWatermarkNodeData {
  type: 'image:watermark';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** imageId of the watermark/overlay image. Required. */
  overlayImageId: string;
  /** Gravity (placement). Default: 'southeast'. */
  gravity?: WatermarkGravity;
  /** Opacity 0.0–1.0 applied to the overlay before compositing. Default: 1.0. */
  opacity?: number;
  /** Horizontal pixel offset from the gravity anchor. */
  offsetX?: number;
  /** Vertical pixel offset from the gravity anchor. */
  offsetY?: number;
}

// ---------------------------------------------------------------------------
// Generative AI node data interfaces (new — 3 types)
// ---------------------------------------------------------------------------

/**
 * Generate node — calls Amazon Bedrock Titan Image Generator.
 * When numImages > 1 the step fans out, producing one imageId per image.
 */
export interface ImageGenerateNodeData {
  type: 'image:generate';
  /** Text prompt for image generation. Required. */
  prompt: string;
  /** Bedrock model id. Defaults server-side to amazon.titan-image-generator-v2:0. */
  model?: string;
  /** Width of the generated image in pixels. Default: 512. */
  width?: number;
  /** Height of the generated image in pixels. Default: 512. */
  height?: number;
  /** Random seed for reproducibility. */
  seed?: number;
  /** Number of images to generate (fan-out when > 1). Default: 1. */
  numImages?: number;
}

/**
 * Variation node — generates variations of a source image via Nova Canvas.
 * Always fans out, producing one arm per variation.
 */
export interface ImageVariationNodeData {
  type: 'image:variation';
  /** JSONPath to the source imageId in context. If omitted, server-side resolves from scatter context. */
  sourceImagePath?: string;
  /** Number of variations to generate. Default: 1. */
  numVariations?: number;
  /** Similarity 0.0 (very different) – 1.0 (very similar). Default: 0.7. */
  similarity?: number;
  /** Nova Canvas model id. Defaults server-side to amazon.nova-canvas-v1:0. */
  model?: string;
}

/**
 * Edit-prompt node — inpaint/outpaint a region of a source image via Nova Canvas.
 */
export interface ImageEditPromptNodeData {
  type: 'image:edit-prompt';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** JSONPath to the mask imageId in context (white = edit region). */
  maskImagePath?: string;
  /** Text prompt describing the desired edit. Required. */
  prompt: string;
  /** Nova Canvas model id. Defaults server-side to amazon.nova-canvas-v1:0. */
  model?: string;
}

/**
 * Dimensions node — inspects a source image and outputs its dimensions
 * (width/height/aspect) as structured DATA rather than a new image.
 * Optional `maxEdge` hints downstream how the image was/should be bounded.
 */
export interface ImageDimensionsNodeData {
  type: 'image:dimensions';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** Longest-edge bound used when reporting/normalising dimensions. */
  maxEdge?: number;
}

/**
 * Upscale node — produces a higher-resolution image from a source image,
 * optionally guided by a text prompt. Image in, image out.
 */
export interface ImageUpscaleNodeData {
  type: 'image:upscale';
  /** JSONPath to the source imageId in context. */
  sourceImagePath?: string;
  /** Optional text prompt guiding the upscale. */
  prompt?: string;
  /** Target longest-edge in pixels for the upscaled output. */
  maxEdge?: number;
}

// ---------------------------------------------------------------------------
// Chained vision node data interfaces (new — 4 types)
// ---------------------------------------------------------------------------

/**
 * Vision-classify node — classifies the image into one of the provided labels.
 * Returns `{ label, confidence }` in `output.extracted`.
 */
export interface ImageVisionClassifyNodeData {
  type: 'image:vision-classify';
  /** Anthropic model id. Defaults server-side to claude-haiku-4-5. */
  model?: string;
  /** JSONPath to the imageId in context. Required. */
  imageRefPath: string;
  /** Candidate label strings (at least 2). Required. */
  labels: string[];
  /** Override the canned classify system prompt. */
  systemPrompt?: string;
  /** Max output tokens. Default: 256. */
  maxOutputTokens?: number;
}

/**
 * Vision-describe node — generates a natural-language caption of the image.
 * Returns `{ caption }` in `output.extracted`.
 */
export interface ImageVisionDescribeNodeData {
  type: 'image:vision-describe';
  /** Anthropic model id. Defaults server-side to claude-haiku-4-5. */
  model?: string;
  /** JSONPath to the imageId in context. Required. */
  imageRefPath: string;
  /** User prompt. Required. */
  userPrompt: string;
  /** Override the canned describe system prompt. */
  systemPrompt?: string;
  /** Max output tokens. Default: 512. */
  maxOutputTokens?: number;
}

/**
 * Vision-tag node — extracts a ranked tag set from the image.
 * Returns `{ tags: string[] }` in `output.extracted`.
 */
export interface ImageVisionTagNodeData {
  type: 'image:vision-tag';
  /** Anthropic model id. Defaults server-side to claude-haiku-4-5. */
  model?: string;
  /** JSONPath to the imageId in context. Required. */
  imageRefPath: string;
  /** Limit tagging to this candidate list (open-vocab if omitted). */
  candidateTags?: string[];
  /** Return at most N tags. Default: 10. */
  maxTags?: number;
  /** Override the canned tagging system prompt. */
  systemPrompt?: string;
  /** Max output tokens. Default: 256. */
  maxOutputTokens?: number;
}

/**
 * Vision-extract-text node — OCR / text extraction from the image.
 * Returns `{ text: string, lines: string[] }` in `output.extracted`.
 * Defaults to Sonnet (more accurate) rather than Haiku.
 */
export interface ImageVisionExtractTextNodeData {
  type: 'image:vision-extract-text';
  /** Anthropic model id. Defaults server-side to claude-sonnet-4-6. */
  model?: string;
  /** JSONPath to the imageId in context. Required. */
  imageRefPath: string;
  /** Override the canned OCR system prompt. */
  systemPrompt?: string;
  /** Max output tokens. Default: 1024. */
  maxOutputTokens?: number;
}

// ---------------------------------------------------------------------------
// Retry policy — optional per-node resilience config (Phase 50 durability)
// ---------------------------------------------------------------------------

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffMultiplier: number;
  /**
   * Whether a failure the executor cannot classify is retried. Defaults to
   * true — only an explicit `false` makes it retry transient failures alone.
   *
   * Real definitions already set this (platform-api's document steps use
   * `retryUnknown: true`), and distributed-core reads it as
   * `retryPolicy.retryUnknown !== false`. It was simply missing from this
   * type, so the editor could neither show nor preserve it.
   */
  retryUnknown?: boolean;
}

/**
 * Image source node — injects an existing image into the pipeline context
 * via its imageId. Simple source node; no processing.
 */
export interface ImageSourceNodeData {
  type: 'image-source';
  /** imageId to inject. */
  imageId?: string;
  /** Key under which the imageId is written to context. Default: 'imageRef'. */
  outputKey?: string;
}

export type NodeData =
  | TriggerNodeData
  | LLMNodeData
  | AgentNodeData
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
  | ImageSaveNodeData
  // Sharp transforms
  | ImageResizeNodeData
  | ImageTransformNodeData
  | ImageFormatConvertNodeData
  | ImageSharpenNodeData
  | ImageWatermarkNodeData
  // Generative AI
  | ImageGenerateNodeData
  | ImageVariationNodeData
  | ImageEditPromptNodeData
  | ImageUpscaleNodeData
  | ImageDimensionsNodeData
  // Chained vision
  | ImageVisionClassifyNodeData
  | ImageVisionDescribeNodeData
  | ImageVisionTagNodeData
  | ImageVisionExtractTextNodeData
  // Source
  | ImageSourceNodeData
  // Agent-loop step kinds
  | DeckNodeData
  | MeetingNodeData
  | AgendaNodeData;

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

// The directory's vocabulary — work type, kind, origin and the last-run
// rollup — has ONE home, `@connorhoehn/realtime-modules/client` (plan
// docs/design/pipelines-page/PLAN.md §2.5). platform-api mirrors the enum
// with a contract test; this file only re-exports so the host never grows a
// second copy that can drift.
export type {
  WorkType as PipelineWorkType,
  PipelineKind,
  PipelineOrigin,
  InferredField as PipelineInferredField,
  PipelineRunRollup,
  PipelineRunRollupItem,
  RunItemStatus as PipelineRollupRunStatus,
} from '@connorhoehn/realtime-modules/client';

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
  // ── Directory metadata (PLAN §2.1) ────────────────────────────────────────
  // Stored on the definition JSON; platform-api infers the first three for a
  // legacy definition on read (`decorateDefinition`) and the client does the
  // same for a definition that arrived from the local cache or an import
  // (`persistence/normaliseDefinition.ts`), so an offline list still groups.
  /** Group on the pipelines page; inferred from `kind` when absent. */
  workType?: PipelineWorkType;
  /** Row mark; inferred from the node types when absent. */
  kind?: PipelineKind;
  /** Short step labels in order: `['/doc', 'Read', 'Plan', 'Approval', 'Suggestions']`. */
  route?: string[];
  /** Where the definition came from — a system builder, a template, the /agent planner, blank, or an import. */
  origin?: PipelineOrigin;
  /** Which of `workType` / `kind` / `route` the platform inferred rather than read. Never stored. */
  inferred?: PipelineInferredField[];
}

/**
 * A definition as `GET /api/pipelines/defs?include=rollup` lists it: the
 * stored definition plus the derived last-run rollup (its own row, PLAN §2.2)
 * and whether it is a platform-owned pipeline with no stored override.
 */
export interface PipelineCatalogListEntry extends PipelineDefinition {
  /** `null` until the platform has produced a rollup; absent from a platform that predates the field. */
  rollup?: PipelineRunRollup | null;
  /** A system pipeline the reader cannot edit. */
  readOnly?: boolean;
}

// ---------------------------------------------------------------------------
// Runtime (execution)
// ---------------------------------------------------------------------------

/**
 * The status vocabulary every UI comparison site keys off. Canonical — it
 * matches distributed-core's `RunStatus` and the backend's shared
 * `PipelineRunStatus`.
 *
 * Remaining gap: `interrupted` (platform-api's orphan scan / force-fail
 * outcome) is still not modelled here. It is spelled out on the wire union in
 * `pipeline-contracts.ts` instead, because it is a platform-api lifecycle
 * state the executor kernel never produces.
 */
export type RunStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'paused_at_breakpoint'
  | 'completed'
  /**
   * Terminal: an approval gate on the run was rejected. Distinct from
   * `completed` on purpose — a rejected run used to be listed as a success,
   * which made approve and reject look identical in the Runs list.
   */
  | 'rejected'
  | 'failed'
  | 'cancelled'
  /**
   * NOT terminal: the run is still open, it has just stopped reporting
   * progress. `StuckRunDetector` in distributed-core watches every run in
   * `running` / `awaiting_approval` and, after `intervalMs × stuckMultiplier`
   * (30 s by default) with no `pipeline:step:heartbeat` and no
   * `pipeline:llm:token`, publishes `pipeline:run:stuck` carrying the last
   * heartbeat time (`StuckRunDetector.ts`, `scan()`). The kernel does not stop
   * the run — it keeps executing and may still finish by itself — so this
   * means "nobody has heard from this run", not "this run has ended".
   * `PipelineRun.stuckAt` carries the timestamp.
   *
   * Terminal-ness matters here: the `completed` / `failed` / `cancelled` that
   * eventually arrives has to be allowed to overwrite it, and a late heartbeat
   * may simply resume progress. An operator who decides it will never recover
   * uses force-fail, which moves the run to the platform-api-only
   * `interrupted` state.
   *
   * NOTE for future editors: no straight quotes inside this comment. The
   * `unionMembers` reader in `scripts/check-types-sync.mjs` scrapes quoted
   * literals off the raw union text without stripping comments, so a quoted
   * word here is read as a bogus `RunStatus` member. Backticks only.
   */
  | 'stuck';

// Compile-time guard: the wire union in `pipeline-contracts.ts` must be able
// to carry every `RunStatus`. This is what makes a repeat of the
// succeeded/completed split a build error rather than a silent UI bug — the
// API client casts the wire shape onto `PipelineRun` without translating
// status, so the two unions have to stay compatible.
//
// Type-only, so this file stays free of runtime code: if the wire union stops
// covering some `RunStatus`, the alias resolves to `false`, which does not
// satisfy the `extends true` constraint, and `tsc` errors here.
//
// The operands are wrapped in tuples deliberately. A bare
// `RunStatus extends ... ? true : false` distributes over the union and
// collapses to `never` when every member fails — and `never extends true` is
// vacuously satisfied, so the guard would silently pass. Tuple-wrapping turns
// off distribution and compares the unions as whole types.
type AssertTrue<T extends true> = T;
export type WireCarriesEveryRunStatus = AssertTrue<
  [RunStatus] extends [PipelineRunSummary['status']] ? true : false
>;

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
  // Agent-specific (agent step). Live-accumulating tool-call trace folded
  // from `pipeline.step.agent.tool` events — the streaming counterpart of
  // the persisted `AgentStepOutput.toolCalls[]`, mirroring how `vision`
  // accumulates token deltas. Sparse-by-callIndex is normalised at fold
  // time; entries never carry tool input/output (events don't either).
  // Once the step completes, the persisted output (`step.output`) is the
  // source of truth and this slot is only a fallback.
  agentLive?: {
    toolCalls: AgentToolCall[];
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
  | 'Refused'
  /** The model could not sign in (missing or expired credentials): terminal until an operator refreshes them. */
  | 'ModelAuth'
  | 'UnknownError';

/** Whether the platform would retry this failure on its own; a `Refused` run is `terminal`. */
export type ErrorRetryability = 'retryable' | 'terminal' | 'unknown';

export interface PipelineRunError {
  nodeId: string;
  message: string;
  stack?: string;
  errorCategory?: ErrorCategory;
  retryability?: ErrorRetryability;
}

export interface TokenUsageByModel {
  tokensIn: number;
  tokensOut: number;
}

/** Why a run ended in `status: 'rejected'`. Mirrors distributed-core. */
export interface RunRejection {
  /** Node id of the approval gate that was rejected. */
  stepId: string;
  /** Who rejected. `system:timeout` for a `timeoutAction: 'reject'` expiry. */
  userId: string;
  /** Free-text reason supplied with the decision, when present. */
  comment?: string;
  /** ISO timestamp of the deciding record. */
  at: string;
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
  /**
   * Present iff `status === 'rejected'` — which approval gate was rejected,
   * by whom, when, and why. Populated by the executor and persisted onto the
   * run row, so the Runs list can explain a rejection without opening the run.
   */
  rejection?: RunRejection;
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
    /**
     * Terminal status the run actually settled on. Absent (⇒ `'completed'`)
     * on ordinary success; `'rejected'` when an approval gate was rejected.
     * The event name stays `completed` because the traversal finished without
     * throwing — only the outcome differs.
     */
    status?: 'completed' | 'rejected';
    /** Present iff `status === 'rejected'`. */
    rejection?: RunRejection;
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

  // Agent tool-loop progress (platform-api AgentStepHandler, colon-form
  // `pipeline:step:agent:tool` on the bus; the gateway bridge canonicalises
  // to this dot-form on the wire). One event per tool-call phase transition.
  // Tool input/output are deliberately NOT on the event — they can be large
  // and belong in the persisted AgentStepOutput only. `callIndex` is the
  // correlation key against `AgentStepOutput.toolCalls[]`.
  'pipeline.step.agent.tool': {
    runId: string;
    stepId: string;
    callIndex: number;
    name: string;
    phase: 'start' | 'end';
    /** Present on phase 'end' only. */
    ok?: boolean;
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
  /**
   * The BusEvent id, when the gateway forwards one. Unique across platform
   * restarts — `seq` is not: a fresh pod's counter restarts at 0 (NFR #60).
   */
  eventId?: string;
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
  /**
   * A node whose `data` payload is missing or has no `type` discriminator.
   * Historically this crashed `checkNodeConfigs` (TypeError on
   * `node.data.type`) and took the whole editor down via the ErrorBoundary.
   * A malformed node is a VALIDATION ERROR, never a crash.
   */
  | 'MALFORMED_NODE'
  /**
   * A condition expression the executor cannot evaluate. The executor's
   * grammar is deliberately narrow (`context.<path> === <literal>`) and it
   * fails the step loudly at run time rather than guessing — so anything
   * outside that grammar must be a blocking error at AUTHOR time, not a
   * runtime surprise.
   */
  | 'UNSUPPORTED_CONDITION_EXPRESSION'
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
  | 'FORK_WITHOUT_MATCHING_JOIN'
  /**
   * An `agent` node with no `allowedTools`. Legal (default-deny is the
   * contract) but worth saying out loud: with no tools the agent loop
   * degenerates to a single expensive completion, so `llm` is cheaper.
   */
  | 'AGENT_NO_TOOLS';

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
