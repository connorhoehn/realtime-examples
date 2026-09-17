// frontend/src/components/pipelines/validation/validatePipeline.ts
//
// Pure validation of a PipelineDefinition per PIPELINES_PLAN.md §16. Errors
// block publish (and therefore run); warnings are visual indicators only.
// No side effects, no React — callable from hooks or tests.

import type {
  AgentNodeData,
  ApprovalNodeData,
  ActionNodeData,
  ConditionNodeData,
  ForkNodeData,
  ImageAdjustBwNodeData,
  ImageAdjustLayerNodeData,
  ImageCropNodeData,
  ImageFormatConvertNodeData,
  ImageGenerateNodeData,
  ImageVisionClassifyNodeData,
  ImageVisionDescribeNodeData,
  ImageVisionTagNodeData,
  ImageWatermarkNodeData,
  JoinNodeData,
  LLMNodeData,
  PipelineDefinition,
  PipelineEdge,
  PipelineNode,
  ScatterNodeData,
  TransformNodeData,
  ValidationIssue,
  ValidationResult,
} from '../../../types/pipeline';
import { detectCycles } from './detectCycles';
import { isValidHandleConnection } from './handleCompatibility';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Validates a pipeline definition; errors block publish, warnings are advisory. */
export function validatePipeline(def: PipelineDefinition): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const { nodes, edges } = def;
  const nodeById = new Map<string, PipelineNode>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
  }

  // Nodes with a missing/malformed `data` payload are a VALIDATION ERROR,
  // not a crash. Every check below that dereferences `node.data` runs on the
  // well-formed subset only; structural checks (trigger count, cycles, edge
  // handles) still see every node because they only read top-level fields.
  const wellFormed = nodes.filter((n) => isWellFormedNode(n));
  const wellFormedDef: PipelineDefinition = { ...def, nodes: wellFormed };

  // --- Errors ------------------------------------------------------------
  checkMalformedNodes(nodes, errors);
  checkTriggerCount(nodes, errors);
  checkCycles(nodes, edges, errors);
  checkEdgeHandles(edges, nodeById, errors);
  checkNodeConfigs(wellFormed, errors);
  checkJoinInputs(nodes, edges, errors);

  // --- Warnings ----------------------------------------------------------
  checkOrphans(nodes, edges, warnings);
  checkDeadEnds(wellFormed, edges, warnings);
  checkUnusedForkBranches(wellFormed, edges, warnings);
  checkUnusedConditionBranches(wellFormed, edges, warnings);

  // --- Advisory lints (design-quality, non-blocking) ---------------------
  warnings.push(...lintNoErrorHandler(wellFormedDef));
  warnings.push(...lintLLMNoMaxTokens(wellFormedDef));
  warnings.push(...lintUnguardedApprovalTimeout(wellFormedDef));
  warnings.push(...lintLargeFork(wellFormedDef));
  warnings.push(...lintDeepChain(wellFormedDef));
  warnings.push(...lintDuplicateNodeName(wellFormedDef));
  warnings.push(...lintLowTemperatureNonDeterministicPrompt(wellFormedDef));
  warnings.push(...lintScheduledDraft(wellFormedDef));
  warnings.push(...lintUnreachableAfterConditionFalse(wellFormedDef));
  warnings.push(...lintForkWithoutMatchingJoin(wellFormedDef));
  warnings.push(...lintAgentNoTools(wellFormedDef));

  return {
    errors,
    warnings,
    isValid: errors.length === 0,
    canPublish: errors.length === 0,
  };
}

// ---------------------------------------------------------------------------
// Error checks
// ---------------------------------------------------------------------------

/**
 * A node is well-formed when `data` is an object carrying a string `type`
 * discriminator. Anything else (undefined data from an unknown palette type,
 * a hand-edited import, a stale stored definition) must degrade to a
 * MALFORMED_NODE error instead of a TypeError.
 */
function isWellFormedNode(node: PipelineNode): boolean {
  const data = node.data as unknown;
  return (
    !!data &&
    typeof data === 'object' &&
    typeof (data as { type?: unknown }).type === 'string'
  );
}

function checkMalformedNodes(nodes: PipelineNode[], errors: ValidationIssue[]): void {
  for (const node of nodes) {
    if (isWellFormedNode(node)) continue;
    errors.push({
      code: 'MALFORMED_NODE',
      severity: 'error',
      message: `Node '${node.type ?? node.id}' has no configuration data — remove it and re-insert a supported node type.`,
      nodeId: node.id,
    });
  }
}

function checkTriggerCount(nodes: PipelineNode[], errors: ValidationIssue[]): void {
  const triggers = nodes.filter((n) => n.type === 'trigger');
  if (triggers.length === 0) {
    errors.push({
      code: 'NO_TRIGGER',
      severity: 'error',
      message: 'Pipeline must have exactly one Trigger node.',
    });
    return;
  }
  if (triggers.length > 1) {
    for (const trigger of triggers) {
      errors.push({
        code: 'MULTIPLE_TRIGGERS',
        severity: 'error',
        message: 'Pipeline must have exactly one Trigger node.',
        nodeId: trigger.id,
      });
    }
  }
}

function checkCycles(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  errors: ValidationIssue[],
): void {
  const cycleEdgeId = detectCycles(nodes, edges);
  if (cycleEdgeId !== null) {
    errors.push({
      code: 'CYCLE_DETECTED',
      severity: 'error',
      message: 'Pipeline contains a cycle.',
      edgeId: cycleEdgeId,
    });
  }
}

function checkEdgeHandles(
  edges: PipelineEdge[],
  nodeById: Map<string, PipelineNode>,
  errors: ValidationIssue[],
): void {
  for (const edge of edges) {
    const source = nodeById.get(edge.source);
    const target = nodeById.get(edge.target);
    if (!source || !target) {
      errors.push({
        code: 'INVALID_HANDLE',
        severity: 'error',
        message: 'Edge references a node that does not exist.',
        edgeId: edge.id,
      });
      continue;
    }
    const ok = isValidHandleConnection(
      source.type,
      edge.sourceHandle,
      target.type,
      edge.targetHandle,
    );
    if (!ok) {
      errors.push({
        code: 'INVALID_HANDLE',
        severity: 'error',
        message: `Invalid connection: ${source.type}.${edge.sourceHandle} → ${target.type}.${edge.targetHandle}.`,
        edgeId: edge.id,
      });
    }
  }
}

function checkNodeConfigs(nodes: PipelineNode[], errors: ValidationIssue[]): void {
  for (const node of nodes) {
    // Defense in depth: `validatePipeline` pre-filters malformed nodes, but
    // this function must never throw even when called directly with one —
    // `node.data.type` on undefined data used to crash the whole editor.
    if (!isWellFormedNode(node)) {
      checkMalformedNodes([node], errors);
      continue;
    }
    switch (node.data.type) {
      case 'llm':
        checkLLM(node.id, node.data, errors);
        break;
      case 'agent':
        checkAgent(node.id, node.data, errors);
        break;
      case 'transform':
        checkTransform(node.id, node.data, errors);
        break;
      case 'condition':
        checkCondition(node.id, node.data, errors);
        break;
      case 'action':
        checkAction(node.id, node.data, errors);
        break;
      case 'fork':
        checkFork(node.id, node.data, errors);
        break;
      case 'join':
        checkJoin(node.id, node.data, errors);
        break;
      case 'approval':
        checkApproval(node.id, node.data, errors);
        break;
      case 'trigger':
        // Trigger-specific config checks are handled elsewhere (trigger binding).
        break;
      case 'scatter':
        checkScatter(node.id, node.data, errors);
        break;
      case 'image:crop':
        checkImageCrop(node.id, node.data, errors);
        break;
      case 'image:adjust-bw':
        checkImageAdjustBw(node.id, node.data, errors);
        break;
      case 'image:adjust-layer':
        checkImageAdjustLayer(node.id, node.data, errors);
        break;
      case 'image:save':
        // All fields are optional — server-side defaults cover missing values.
        break;
      // Sharp transforms
      case 'image:resize':
        // width/height are optional together; validated at runtime.
        break;
      case 'image:transform':
        checkImageTransform(node.id, node.data as { operations?: unknown[] }, errors);
        break;
      case 'image:format-convert':
        checkImageFormatConvert(node.id, node.data, errors);
        break;
      case 'image:sharpen':
        // all optional
        break;
      case 'image:watermark':
        checkImageWatermark(node.id, node.data, errors);
        break;
      // Generative AI
      case 'image:generate':
        checkImageGenerate(node.id, node.data, errors);
        break;
      case 'image:variation':
        // sourceImagePath is optional (resolved from context)
        break;
      case 'image:edit-prompt':
        checkImageEditPrompt(node.id, node.data as { prompt?: string }, errors);
        break;
      case 'image:upscale':
        // sourceImagePath/prompt/maxEdge all optional — resolved at runtime.
        break;
      case 'image:dimensions':
        // sourceImagePath/maxEdge optional — resolved at runtime.
        break;
      // Chained vision
      case 'image:vision-classify':
        checkImageVisionClassify(node.id, node.data, errors);
        break;
      case 'image:vision-describe':
        checkImageVisionDescribe(node.id, node.data, errors);
        break;
      case 'image:vision-tag':
        checkImageVisionTag(node.id, node.data, errors);
        break;
      case 'image:vision-extract-text':
        checkImageVisionExtractText(node.id, node.data, errors);
        break;
      case 'image:vision-analyze':
        // vision-analyze is handled at the platform level; userPrompt + imageRefPath required
        checkImageVisionAnalyze(node.id, node.data as { userPrompt?: string; imageRefPath?: string }, errors);
        break;
      case 'image-source':
        // imageId can be wired at runtime — all optional at editor time
        break;
    }
  }
}

function checkLLM(nodeId: string, data: LLMNodeData, errors: ValidationIssue[]): void {
  if (!data.provider) missingConfig(errors, nodeId, 'provider');
  if (!data.model || !data.model.trim()) missingConfig(errors, nodeId, 'model');
  if (!data.systemPrompt || !data.systemPrompt.trim()) {
    missingConfig(errors, nodeId, 'systemPrompt');
  }
  if (!data.userPromptTemplate || !data.userPromptTemplate.trim()) {
    missingConfig(errors, nodeId, 'userPromptTemplate');
  }
}

/**
 * Agent nodes. `prompt` is the only required field — everything else has a
 * server-side default (see the agent-step contract). An empty prompt raises
 * MISSING_CONFIG exactly the way an empty LLM userPromptTemplate does.
 *
 * `allowedTools` is deliberately NOT required: absent/empty is a legal,
 * default-deny configuration. It draws a warning instead (checkTooless-
 * AgentStep, below) because the step still runs — just without tools.
 */
function checkAgent(nodeId: string, data: AgentNodeData, errors: ValidationIssue[]): void {
  if (!data.prompt || !data.prompt.trim()) {
    missingConfig(errors, nodeId, 'prompt');
  }
  if (data.maxTurns != null && (!Number.isInteger(data.maxTurns) || data.maxTurns < 1)) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: 'maxTurns must be a whole number of at least 1.',
      nodeId,
      field: 'maxTurns',
    });
  }
  if (data.timeoutMs != null && (!Number.isFinite(data.timeoutMs) || data.timeoutMs < 1000)) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: 'timeoutMs must be at least 1000ms.',
      nodeId,
      field: 'timeoutMs',
    });
  }
}

function checkTransform(
  nodeId: string,
  data: TransformNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.transformType) missingConfig(errors, nodeId, 'transformType');
  if (!data.expression || !data.expression.trim()) {
    missingConfig(errors, nodeId, 'expression');
  }
}

/**
 * The executor's condition grammar, mirrored VERBATIM from
 * distributed-core src/applications/pipeline/PipelineExecutor.ts
 * (`evaluateCondition`, §8.4). The executor deliberately fails a step
 * loudly when an expression falls outside this grammar instead of
 * guessing — so the editor must reject the same expressions at AUTHOR
 * time. If the executor regex ever changes, change this one to match
 * (drift here re-opens the "publishes fine, fails at run time" trap).
 */
export const EXECUTOR_CONDITION_EXPRESSION_PATTERN =
  /^\s*context\.([a-zA-Z0-9_.]+)\s*===\s*(?:'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?)|(true|false))\s*$/;

/** Teaching message shown wherever an unsupported expression is flagged. */
export const CONDITION_GRAMMAR_HELP =
  'Supported grammar: context.<path> === <string|number|boolean literal> — ' +
  'e.g. context.kind === "approved", context.count === 3, context.ok === true. ' +
  'Only strict equality (===) against a single literal is evaluated.';

/** True when the executor can evaluate `expression` (see pattern above). */
export function isSupportedConditionExpression(expression: string): boolean {
  return EXECUTOR_CONDITION_EXPRESSION_PATTERN.test(expression);
}

function checkCondition(
  nodeId: string,
  data: ConditionNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.expression || !data.expression.trim()) {
    missingConfig(errors, nodeId, 'expression');
    return;
  }
  if (!isSupportedConditionExpression(data.expression)) {
    errors.push({
      code: 'UNSUPPORTED_CONDITION_EXPRESSION',
      severity: 'error',
      message:
        `Condition expression ${JSON.stringify(data.expression)} is not supported by the executor. ` +
        CONDITION_GRAMMAR_HELP,
      nodeId,
      field: 'expression',
    });
  }
}

function checkAction(
  nodeId: string,
  data: ActionNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.actionType) missingConfig(errors, nodeId, 'actionType');
}

function checkFork(nodeId: string, data: ForkNodeData, errors: ValidationIssue[]): void {
  if (typeof data.branchCount !== 'number' || data.branchCount < 2) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: 'Fork requires branchCount ≥ 2.',
      nodeId,
      field: 'branchCount',
    });
  }
}

function checkJoin(nodeId: string, data: JoinNodeData, errors: ValidationIssue[]): void {
  if (!data.mode) missingConfig(errors, nodeId, 'mode');
  if (!data.mergeStrategy) missingConfig(errors, nodeId, 'mergeStrategy');
  if (data.mode === 'n_of_m' && (typeof data.n !== 'number' || data.n < 1)) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: "Join mode 'n_of_m' requires a numeric n ≥ 1.",
      nodeId,
      field: 'n',
    });
  }
}

function checkApproval(
  nodeId: string,
  data: ApprovalNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.approvers || data.approvers.length === 0) {
    errors.push({
      code: 'APPROVAL_NO_APPROVERS',
      severity: 'error',
      message: 'Approval node must have at least one approver.',
      nodeId,
      field: 'approvers',
    });
  }
  if (typeof data.requiredCount !== 'number' || data.requiredCount < 1) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: 'Approval requires requiredCount ≥ 1.',
      nodeId,
      field: 'requiredCount',
    });
  }
}

function checkScatter(
  nodeId: string,
  data: ScatterNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.itemsPath || !data.itemsPath.trim()) {
    missingConfig(errors, nodeId, 'itemsPath');
  } else if (!data.itemsPath.startsWith('$.')) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: "Scatter 'itemsPath' must be a valid JSONPath starting with '$.'.",
      nodeId,
      field: 'itemsPath',
    });
  }
  if (
    data.maxConcurrency !== undefined &&
    (typeof data.maxConcurrency !== 'number' || data.maxConcurrency < 1)
  ) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: "Scatter 'maxConcurrency' must be a positive integer when set.",
      nodeId,
      field: 'maxConcurrency',
    });
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function checkImageCrop(_nodeId: string, _data: ImageCropNodeData, _errors: ValidationIssue[]): void {
  // All fields are optional — server-side defaults cover missing paths.
  // The platform-api CropStepHandler validates at runtime; no required
  // fields to enforce at the editor level for v1.
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function checkImageAdjustBw(_nodeId: string, _data: ImageAdjustBwNodeData, _errors: ValidationIssue[]): void {
  // All fields are optional — algorithm defaults to 'luminosity', contrast to 1.
  // Server-side handler validates at runtime.
}

function checkImageAdjustLayer(
  nodeId: string,
  data: ImageAdjustLayerNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.layers || data.layers.length === 0) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: "Adjust Layer node requires at least one layer in 'layers'.",
      nodeId,
      field: 'layers',
    });
  }
}

// ---------- New node type validators ----------------------------------------

function checkImageTransform(
  nodeId: string,
  data: { operations?: unknown[] },
  errors: ValidationIssue[],
): void {
  if (!data.operations || data.operations.length === 0) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: "Transform node requires at least one operation in 'operations'.",
      nodeId,
      field: 'operations',
    });
  }
}

function checkImageFormatConvert(
  nodeId: string,
  data: ImageFormatConvertNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.format) {
    missingConfig(errors, nodeId, 'format');
  }
}

function checkImageWatermark(
  nodeId: string,
  data: ImageWatermarkNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.overlayImageId || !data.overlayImageId.trim()) {
    missingConfig(errors, nodeId, 'overlayImageId');
  }
}

function checkImageGenerate(
  nodeId: string,
  data: ImageGenerateNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.prompt || !data.prompt.trim()) {
    missingConfig(errors, nodeId, 'prompt');
  }
}

function checkImageEditPrompt(
  nodeId: string,
  data: { prompt?: string },
  errors: ValidationIssue[],
): void {
  if (!data.prompt || !(data.prompt as string).trim()) {
    missingConfig(errors, nodeId, 'prompt');
  }
}

function checkImageVisionClassify(
  nodeId: string,
  data: ImageVisionClassifyNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.imageRefPath || !data.imageRefPath.trim()) {
    missingConfig(errors, nodeId, 'imageRefPath');
  }
  if (!data.labels || data.labels.length < 2) {
    errors.push({
      code: 'MISSING_CONFIG',
      severity: 'error',
      message: "Vision Classify requires at least 2 labels.",
      nodeId,
      field: 'labels',
    });
  }
}

function checkImageVisionDescribe(
  nodeId: string,
  data: ImageVisionDescribeNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.imageRefPath || !data.imageRefPath.trim()) {
    missingConfig(errors, nodeId, 'imageRefPath');
  }
  if (!data.userPrompt || !data.userPrompt.trim()) {
    missingConfig(errors, nodeId, 'userPrompt');
  }
}

function checkImageVisionTag(
  nodeId: string,
  data: ImageVisionTagNodeData,
  errors: ValidationIssue[],
): void {
  if (!data.imageRefPath || !data.imageRefPath.trim()) {
    missingConfig(errors, nodeId, 'imageRefPath');
  }
}

function checkImageVisionExtractText(
  nodeId: string,
  data: { imageRefPath?: string },
  errors: ValidationIssue[],
): void {
  if (!data.imageRefPath || !(data.imageRefPath as string).trim()) {
    missingConfig(errors, nodeId, 'imageRefPath');
  }
}

function checkImageVisionAnalyze(
  nodeId: string,
  data: { userPrompt?: string; imageRefPath?: string },
  errors: ValidationIssue[],
): void {
  if (!data.userPrompt || !data.userPrompt.trim()) {
    missingConfig(errors, nodeId, 'userPrompt');
  }
  if (!data.imageRefPath || !data.imageRefPath.trim()) {
    missingConfig(errors, nodeId, 'imageRefPath');
  }
}

function checkJoinInputs(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  errors: ValidationIssue[],
): void {
  const incomingCount = new Map<string, number>();
  for (const edge of edges) {
    incomingCount.set(edge.target, (incomingCount.get(edge.target) ?? 0) + 1);
  }
  for (const node of nodes) {
    if (node.type !== 'join') continue;
    const count = incomingCount.get(node.id) ?? 0;
    if (count < 2) {
      errors.push({
        code: 'JOIN_INSUFFICIENT_INPUTS',
        severity: 'error',
        message: 'Join node requires at least 2 incoming edges.',
        nodeId: node.id,
      });
    }
  }
}

function missingConfig(
  errors: ValidationIssue[],
  nodeId: string,
  field: string,
): void {
  errors.push({
    code: 'MISSING_CONFIG',
    severity: 'error',
    message: `Missing required field '${field}'.`,
    nodeId,
    field,
  });
}

// ---------------------------------------------------------------------------
// Warning checks
// ---------------------------------------------------------------------------

function checkOrphans(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  warnings: ValidationIssue[],
): void {
  const triggers = nodes.filter((n) => n.type === 'trigger');
  if (triggers.length !== 1) return; // orphan check meaningless without a single trigger

  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of edges) {
    // Both Condition branches count as reachable — either may fire at runtime.
    adjacency.get(edge.source)?.push(edge.target);
  }

  const reachable = new Set<string>();
  const queue: string[] = [triggers[0].id];
  reachable.add(triggers[0].id);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of adjacency.get(current) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }

  for (const node of nodes) {
    if (!reachable.has(node.id)) {
      warnings.push({
        code: 'ORPHAN_NODE',
        severity: 'warning',
        message: 'Node is unreachable from the Trigger.',
        nodeId: node.id,
      });
    }
  }
}

/**
 * Steps that exist only to send work onward.
 *
 * A condition evaluates a predicate, a fork copies, a scatter unrolls, a join
 * merges, an approval asks a person. None of them PRODUCE anything — their
 * entire output is which edge comes next. Ending a pipeline on one throws away
 * the only thing it did, so that is a real defect worth reporting.
 *
 * Every other kind of step — an action, an llm, an `image:save`, a
 * `catalog:upsert`, a server-registered `*:publish` — does its work and is a
 * perfectly good last step.
 */
const ROUTING_ONLY: ReadonlySet<string> = new Set([
  'condition',
  'fork',
  'scatter',
  'join',
  'approval',
]);

/** Why ending here is a mistake, per kind. Named so the reader can act on it. */
const DEAD_END_REASON: Record<string, string> = {
  condition:
    'This condition is the last step, so both branches are discarded and the check has no effect.',
  fork: 'This fork is the last step, so the branches it makes are never run.',
  scatter: 'This scatter is the last step, so the items it unrolls are never processed.',
  join: 'This join is the last step, so the results it merges are discarded.',
  approval:
    'This approval is the last step, so the decision a person makes is never acted on.',
  trigger: 'This trigger goes nowhere, so the pipeline does nothing when it fires.',
};

/**
 * Report steps that lead nowhere AND should not.
 *
 * This rule used to warn on every node without an outgoing edge, which is to
 * say on the last step of every pipeline: all 17 definitions on the system
 * carried one, flagging `document:apply`, `catalog:upsert`, `transcript:publish`
 * and a pile of plain `action` nodes — every one of them the correct ending for
 * its pipeline. A warning that is wrong every time it fires is worse than no
 * warning, because it is the reason the warnings panel goes unread.
 *
 * A pipeline HAS to stop somewhere. So the question is not "does this node lead
 * onward" but "does this node still have something to do".
 */
function checkDeadEnds(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  warnings: ValidationIssue[],
): void {
  const hasOutgoing = new Set<string>();
  for (const edge of edges) hasOutgoing.add(edge.source);
  for (const node of nodes) {
    if (hasOutgoing.has(node.id)) continue;
    // Opt-in marker: nodes whose data sets `terminal: true` are intentional
    // sinks and skip this lint. Now only reachable for routing steps, which is
    // the one case where someone might genuinely mean to stop.
    if ((node.data as { terminal?: boolean }).terminal === true) continue;
    if (node.type !== 'trigger' && !ROUTING_ONLY.has(node.type)) continue;
    warnings.push({
      code: 'DEAD_END',
      severity: 'warning',
      message: DEAD_END_REASON[node.type] ?? 'This step leads nowhere.',
      nodeId: node.id,
    });
  }
}

function checkUnusedForkBranches(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  warnings: ValidationIssue[],
): void {
  const usedBySource = new Map<string, Set<string>>();
  for (const edge of edges) {
    const set = usedBySource.get(edge.source) ?? new Set<string>();
    set.add(edge.sourceHandle);
    usedBySource.set(edge.source, set);
  }

  for (const node of nodes) {
    if (node.data.type !== 'fork') continue;
    const branchCount = node.data.branchCount;
    const used = usedBySource.get(node.id) ?? new Set<string>();
    for (let i = 0; i < branchCount; i += 1) {
      const handle = `branch-${i}`;
      if (!used.has(handle)) {
        warnings.push({
          code: 'UNUSED_FORK_BRANCH',
          severity: 'warning',
          message: `Fork branch '${handle}' has no connected edge.`,
          nodeId: node.id,
          field: handle,
        });
      }
    }
  }
}

function checkUnusedConditionBranches(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  warnings: ValidationIssue[],
): void {
  const usedBySource = new Map<string, Set<string>>();
  for (const edge of edges) {
    const set = usedBySource.get(edge.source) ?? new Set<string>();
    set.add(edge.sourceHandle);
    usedBySource.set(edge.source, set);
  }

  for (const node of nodes) {
    if (node.type !== 'condition') continue;
    const used = usedBySource.get(node.id) ?? new Set<string>();
    for (const handle of ['true', 'false'] as const) {
      if (!used.has(handle)) {
        warnings.push({
          code: 'UNUSED_CONDITION_BRANCH',
          severity: 'warning',
          message: `Condition branch '${handle}' has no connected edge.`,
          nodeId: node.id,
          field: handle,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Advisory design-quality lints (warnings only, non-blocking)
// ---------------------------------------------------------------------------

/**
 * Derives a human-readable display name for a node. Preference order:
 *   1. `data.label` if present (currently Condition only, but we read defensively).
 *   2. Type-specific discriminators (LLM model, Trigger triggerType, Action
 *      actionType, Transform transformType, Join mode).
 *   3. Fallback to the node `type` (e.g. 'fork', 'join').
 */
function nodeLabel(node: PipelineNode): string {
  const labelField = (node.data as { label?: unknown }).label;
  if (typeof labelField === 'string' && labelField.trim()) return labelField.trim();
  switch (node.data.type) {
    case 'llm':
      return node.data.model || 'llm';
    case 'agent':
      return node.data.model || 'agent';
    case 'trigger':
      return node.data.triggerType || 'trigger';
    case 'action':
      return node.data.actionType || 'action';
    case 'transform':
      return node.data.transformType || 'transform';
    case 'join':
      return node.data.mode ? `join:${node.data.mode}` : 'join';
    default:
      return node.type;
  }
}

/**
 * NO_ERROR_HANDLER warns when an llm/action node has no `error` outgoing edge.
 *
 * Structural exemption — fork-branch nodes feeding a downstream Join:
 *   When a node sits on a path from a Fork to a Join (i.e. has a Fork ancestor
 *   AND a Join descendant reached via its success path), wiring an `error` edge
 *   would actively BREAK runtime semantics. The executor's fork-failure handler
 *   (see PipelineExecutor's fork branch handling and PIPELINES_PLAN.md
 *   §17.1–17.2) walks downstream from a failed branch to the nearest Join and
 *   delivers a `failed` JoinArrival so the Join can gate per its mode (`all`
 *   requires every arrival; one missing arrival hangs the run). If the node
 *   has an `error` edge wired, the executor instead routes failures to the
 *   error handler and never delivers the failed JoinArrival, so a Join in
 *   `mode: 'all'` waits forever for a sibling that will never arrive.
 *
 *   The exemption predicate is intentionally narrow:
 *     (1) the node has a Fork in its upstream ancestors (predecessor BFS), AND
 *     (2) the node has a Join in its forward-success descendants (BFS via
 *         non-error outgoing edges).
 *   Both conditions must hold — neither alone is sufficient. A node downstream
 *   of a Fork that does NOT reach a Join still warns (its failure would die
 *   silently in the branch, so authors should wire an error handler). A node
 *   that points at a Join but is not under a Fork still warns (the runtime
 *   has no fork-failure path to deliver a failed arrival; the missing error
 *   handler is a real defect).
 */
function lintNoErrorHandler(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // Build adjacency once for the structural exemption check.
  const successorsByNonError = new Map<string, string[]>();
  const predecessors = new Map<string, string[]>();
  for (const node of def.nodes) {
    successorsByNonError.set(node.id, []);
    predecessors.set(node.id, []);
  }
  for (const edge of def.edges) {
    // For the forward walk we follow only "success-path" edges — `error`
    // edges deliberately route AWAY from the Join, so they should not count
    // as a path that reaches one.
    if (edge.sourceHandle !== 'error') {
      successorsByNonError.get(edge.source)?.push(edge.target);
    }
    predecessors.get(edge.target)?.push(edge.source);
  }
  const nodeById = new Map<string, PipelineNode>();
  for (const node of def.nodes) nodeById.set(node.id, node);

  /** Forward (success-edges only) BFS from `start`; returns true iff a Join is reached. */
  function reachesJoinForward(start: string): boolean {
    const visited = new Set<string>([start]);
    const queue: string[] = [];
    for (const next of successorsByNonError.get(start) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
    while (queue.length > 0) {
      const current = queue.shift()!;
      const currentNode = nodeById.get(current);
      if (currentNode?.type === 'join') return true;
      for (const succ of successorsByNonError.get(current) ?? []) {
        if (visited.has(succ)) continue;
        visited.add(succ);
        queue.push(succ);
      }
    }
    return false;
  }

  /** Backward BFS from `start`; returns true iff a Fork is in the ancestor set. */
  function hasForkAncestor(start: string): boolean {
    const visited = new Set<string>([start]);
    const queue: string[] = [];
    for (const prev of predecessors.get(start) ?? []) {
      if (!visited.has(prev)) {
        visited.add(prev);
        queue.push(prev);
      }
    }
    while (queue.length > 0) {
      const current = queue.shift()!;
      const currentNode = nodeById.get(current);
      if (currentNode?.type === 'fork') return true;
      for (const prev of predecessors.get(current) ?? []) {
        if (visited.has(prev)) continue;
        visited.add(prev);
        queue.push(prev);
      }
    }
    return false;
  }

  for (const node of def.nodes) {
    if (node.data.type !== 'llm' && node.data.type !== 'action' && node.data.type !== 'agent') continue;
    const hasErrorEdge = def.edges.some(
      (e) => e.source === node.id && e.sourceHandle === 'error',
    );
    if (hasErrorEdge) continue;

    // Structural exemption: under a Fork AND feeding a Join. Wiring an error
    // edge here would suppress the executor's failed-JoinArrival delivery
    // and hang `mode: 'all'` joins. See block comment above.
    if (hasForkAncestor(node.id) && reachesJoinForward(node.id)) continue;

    issues.push({
      code: 'NO_ERROR_HANDLER',
      severity: 'warning',
      message: `${node.data.type} node '${nodeLabel(node)}' has no error handler — failures will terminate the run.`,
      nodeId: node.id,
    });
  }
  return issues;
}

function lintLLMNoMaxTokens(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const node of def.nodes) {
    if (node.data.type !== 'llm') continue;
    if (typeof node.data.maxTokens !== 'number' || node.data.maxTokens <= 0) {
      issues.push({
        code: 'LLM_NO_MAX_TOKENS',
        severity: 'warning',
        message: `LLM node '${nodeLabel(node)}' has no maxTokens — responses could run long / expensive.`,
        nodeId: node.id,
        field: 'maxTokens',
      });
    }
  }
  return issues;
}

/**
 * AGENT_NO_TOOLS — an agent node whose allowlist is absent or empty.
 *
 * This is NOT an error: default-deny is the contract, and an author may
 * legitimately want a bounded multi-turn loop with no tool access. But it
 * is the single most likely way to accidentally pay agent prices for llm
 * behaviour, so the editor says it out loud.
 */
function lintAgentNoTools(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const node of def.nodes) {
    if (node.data.type !== 'agent') continue;
    const tools = node.data.allowedTools;
    if (!Array.isArray(tools) || tools.length === 0) {
      issues.push({
        code: 'AGENT_NO_TOOLS',
        severity: 'warning',
        message: `Agent '${nodeLabel(node)}' has no tools selected — it will run as a plain completion (toolless: true), which is just an expensive LLM step.`,
        nodeId: node.id,
        field: 'allowedTools',
      });
    }
  }
  return issues;
}

function lintUnguardedApprovalTimeout(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const node of def.nodes) {
    if (node.data.type !== 'approval') continue;
    if (typeof node.data.timeoutMs !== 'number' || node.data.timeoutMs <= 0) {
      issues.push({
        code: 'UNGUARDED_APPROVAL_TIMEOUT',
        severity: 'warning',
        message: `Approval '${nodeLabel(node)}' has no timeout — the run could block indefinitely.`,
        nodeId: node.id,
        field: 'timeoutMs',
      });
    }
  }
  return issues;
}

function lintLargeFork(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const node of def.nodes) {
    if (node.data.type !== 'fork') continue;
    if (typeof node.data.branchCount === 'number' && node.data.branchCount > 5) {
      issues.push({
        code: 'LARGE_FORK',
        severity: 'warning',
        message: `Fork with ${node.data.branchCount} branches; consider splitting into multiple joins for readability.`,
        nodeId: node.id,
        field: 'branchCount',
      });
    }
  }
  return issues;
}

/**
 * Reports when the longest path from Trigger to a terminal (no-outgoing-edges)
 * node exceeds 12 hops. Uses a memoized DFS: depth(trigger) = 1, depth(n) =
 * 1 + max(depth(predecessors)). Only terminal nodes count for the "deepest
 * leaf" metric so that long straight-line pipelines are caught even without
 * explicit fan-out.
 */
function lintDeepChain(def: PipelineDefinition): ValidationIssue[] {
  const MAX_DEPTH = 12;
  const triggers = def.nodes.filter((n) => n.type === 'trigger');
  if (triggers.length !== 1) return [];

  // Build successor adjacency.
  const next = new Map<string, string[]>();
  for (const node of def.nodes) next.set(node.id, []);
  for (const edge of def.edges) next.get(edge.source)?.push(edge.target);

  // BFS depth from trigger. If the graph has cycles we bail — cycles are
  // reported as errors elsewhere and would cause an infinite walk here.
  const depth = new Map<string, number>();
  const queue: string[] = [triggers[0].id];
  depth.set(triggers[0].id, 1);
  const guard = def.nodes.length * def.nodes.length + 1;
  let steps = 0;
  while (queue.length > 0) {
    if (steps++ > guard) return []; // cycle fallback
    const current = queue.shift()!;
    const currentDepth = depth.get(current)!;
    for (const successor of next.get(current) ?? []) {
      const existing = depth.get(successor);
      if (existing === undefined || currentDepth + 1 > existing) {
        depth.set(successor, currentDepth + 1);
        queue.push(successor);
      }
    }
  }

  let maxDepth = 0;
  for (const d of depth.values()) if (d > maxDepth) maxDepth = d;

  if (maxDepth > MAX_DEPTH) {
    return [
      {
        code: 'DEEP_CHAIN',
        severity: 'warning',
        message: `Pipeline is very deep (${maxDepth} levels); consider modularizing.`,
      },
    ];
  }
  return [];
}

function lintDuplicateNodeName(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const byName = new Map<string, PipelineNode[]>();
  for (const node of def.nodes) {
    const name = nodeLabel(node);
    const bucket = byName.get(name) ?? [];
    bucket.push(node);
    byName.set(name, bucket);
  }
  for (const [name, bucket] of byName) {
    if (bucket.length < 2) continue;
    for (const node of bucket) {
      issues.push({
        code: 'DUPLICATE_NODE_NAME',
        severity: 'warning',
        message: `Multiple nodes named '${name}'; consider disambiguating.`,
        nodeId: node.id,
      });
    }
  }
  return issues;
}

function lintLowTemperatureNonDeterministicPrompt(
  def: PipelineDefinition,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const templatePattern = /\{\{[^}]+\}\}/;
  for (const node of def.nodes) {
    if (node.data.type !== 'llm') continue;
    const { temperature, userPromptTemplate } = node.data;
    if (typeof temperature !== 'number' || temperature <= 0.8) continue;
    if (!userPromptTemplate || !templatePattern.test(userPromptTemplate)) continue;
    issues.push({
      code: 'LOW_TEMPERATURE_NON_DETERMINISTIC_PROMPT',
      severity: 'warning',
      message: `LLM '${nodeLabel(node)}' uses high temperature with templated inputs — outputs will be non-deterministic, pair with a retry or validation downstream.`,
      nodeId: node.id,
    });
  }
  return issues;
}

function lintScheduledDraft(def: PipelineDefinition): ValidationIssue[] {
  if (def.triggerBinding?.event !== 'schedule') return [];
  if (def.status !== 'draft') return [];
  return [
    {
      code: 'NO_PUBLISHED_VERSION_BUT_TRIGGER_SCHEDULED',
      severity: 'warning',
      message:
        "Scheduled trigger on a draft pipeline — schedules won't fire until published.",
    },
  ];
}

/**
 * Fires once per Condition whose `false` handle has no outgoing edge BUT whose
 * `true` handle does. The asymmetry is the signal: the author wired one branch
 * and forgot the other, so any node that should have lived on the false path
 * is unreachable at runtime. When BOTH handles are unwired we leave it to
 * `UNUSED_CONDITION_BRANCH` (the dual fires are noise). Severity: warning.
 */
function lintUnreachableAfterConditionFalse(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const handlesBySource = new Map<string, Set<string>>();
  for (const edge of def.edges) {
    const set = handlesBySource.get(edge.source) ?? new Set<string>();
    set.add(edge.sourceHandle);
    handlesBySource.set(edge.source, set);
  }
  for (const node of def.nodes) {
    if (node.type !== 'condition') continue;
    const used = handlesBySource.get(node.id) ?? new Set<string>();
    const hasTrue = used.has('true');
    const hasFalse = used.has('false');
    if (hasTrue && !hasFalse) {
      issues.push({
        code: 'UNREACHABLE_AFTER_CONDITION_FALSE',
        severity: 'warning',
        message: `Condition '${nodeLabel(node)}' has no edge from its 'false' handle — any node intended for the false branch is unreachable.`,
        nodeId: node.id,
        field: 'false',
      });
    }
  }
  return issues;
}

/**
 * Fires when a Fork's parallel branches never converge in a Join, OR when a
 * Join can't be traced back to a single common Fork ancestor. The check is
 * intentionally local — for each Fork we forward-traverse from every branch
 * handle and require that every branch reach the SAME Join node. For each
 * Join we backward-traverse from every input handle and require a common
 * Fork ancestor. Cycles in the graph (already an error elsewhere) are
 * guarded against with a visited-set bound.
 *
 * Punted edge cases:
 *   - Nested Fork/Join pairs: a branch that re-forks before joining is
 *     accepted as long as the OUTER branches still all eventually converge
 *     on the outer Join. We pick the FIRST Join reached on each branch
 *     (BFS), which is the natural "innermost matching" definition; if the
 *     author intentionally wires asymmetric nested structures the lint may
 *     produce a false positive — acceptable for a warning.
 *   - Conditions inside a fork branch are walked through transparently
 *     (both `true` and `false` are treated as forward edges), since either
 *     side could carry the run to the Join at runtime.
 */
function lintForkWithoutMatchingJoin(def: PipelineDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  const successors = new Map<string, { target: string; sourceHandle: string }[]>();
  const predecessors = new Map<string, string[]>();
  for (const node of def.nodes) {
    successors.set(node.id, []);
    predecessors.set(node.id, []);
  }
  for (const edge of def.edges) {
    successors.get(edge.source)?.push({ target: edge.target, sourceHandle: edge.sourceHandle });
    predecessors.get(edge.target)?.push(edge.source);
  }

  const nodeById = new Map<string, PipelineNode>();
  for (const node of def.nodes) nodeById.set(node.id, node);

  /** BFS forward from `start`; returns the id of the first Join encountered, or null. */
  function firstJoinForward(start: string): string | null {
    const visited = new Set<string>([start]);
    const queue: string[] = [start];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const currentNode = nodeById.get(current);
      if (currentNode && currentNode.type === 'join' && current !== start) return current;
      for (const { target } of successors.get(current) ?? []) {
        if (visited.has(target)) continue;
        visited.add(target);
        queue.push(target);
      }
    }
    return null;
  }

  /** BFS backward from `start`; returns the id of the first Fork encountered, or null. */
  function firstForkBackward(start: string): string | null {
    const visited = new Set<string>([start]);
    const queue: string[] = [start];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const currentNode = nodeById.get(current);
      if (currentNode && currentNode.type === 'fork' && current !== start) return current;
      for (const upstream of predecessors.get(current) ?? []) {
        if (visited.has(upstream)) continue;
        visited.add(upstream);
        queue.push(upstream);
      }
    }
    return null;
  }

  // -- Fork side: every wired branch must reach the same Join -----------
  for (const node of def.nodes) {
    if (node.data.type !== 'fork') continue;
    const out = successors.get(node.id) ?? [];
    if (out.length === 0) continue; // unwired entirely — UNUSED_FORK_BRANCH covers it
    const reachedJoins = new Set<string | null>();
    for (const { target } of out) {
      reachedJoins.add(firstJoinForward(target));
    }
    // If any branch reaches no Join at all, or branches reach different Joins, warn.
    const hasNullReach = reachedJoins.has(null);
    const distinctJoins = [...reachedJoins].filter(j => j !== null);
    if (hasNullReach || distinctJoins.length !== 1) {
      issues.push({
        code: 'FORK_WITHOUT_MATCHING_JOIN',
        severity: 'warning',
        message: `Fork '${nodeLabel(node)}' branches do not converge in a single Join — parallel branches may diverge or terminate without merging.`,
        nodeId: node.id,
      });
    }
  }

  // -- Join side: every Join must trace back to a common Fork ancestor ---
  for (const node of def.nodes) {
    if (node.data.type !== 'join') continue;
    const ins = predecessors.get(node.id) ?? [];
    if (ins.length === 0) continue; // covered by JOIN_INSUFFICIENT_INPUTS
    const reachedForks = new Set<string | null>();
    for (const upstream of ins) {
      reachedForks.add(firstForkBackward(upstream));
    }
    const hasNullReach = reachedForks.has(null);
    const distinctForks = [...reachedForks].filter(f => f !== null);
    if (hasNullReach || distinctForks.length !== 1) {
      issues.push({
        code: 'FORK_WITHOUT_MATCHING_JOIN',
        severity: 'warning',
        message: `Join '${nodeLabel(node)}' has no matching upstream Fork — its incoming branches don't share a common Fork ancestor.`,
        nodeId: node.id,
      });
    }
  }

  return issues;
}
