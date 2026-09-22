// frontend/src/components/pipelines/validation/handleCompatibility.ts
//
// Handle-compatibility check used by React Flow's `isValidConnection` and by
// pipeline validation. Encodes the handle table from PIPELINES_PLAN.md §5.
// Pure — no side effects, no React.

import type { NodeType } from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Per-type handle sets
// ---------------------------------------------------------------------------

/** Valid output handle ids for each node type. */
const OUTPUT_HANDLES: Record<NodeType, readonly string[] | 'fork'> = {
  trigger: ['out'],
  llm: ['out', 'error'],
  // Agent steps fail like LLM steps do — bounded-breach (max_turns/timeout)
  // and hard errors both take the `error` path.
  agent: ['out', 'error'],
  transform: ['out'],
  condition: ['true', 'false'],
  action: ['out', 'error'],
  // MCP-tool palette entry uses the same handles as Action — success on `out`,
  // failure on `error`. Distinct row keeps the Record<NodeType, …> exhaustive.
  'mcp-tool': ['out', 'error'],
  // Agent-loop step kinds. All three route success on `out` and every
  // refusal on `error` — a deck whose spec will not validate, a meeting with
  // no resolvable organization, an agenda with no usable item.
  deck: ['out', 'error'],
  'meeting:create': ['out', 'error'],
  'agenda:write': ['out', 'error'],
  fork: 'fork', // dynamic: 'branch-0'..'branch-(N-1)'
  join: ['out'],
  approval: ['approved', 'rejected'],
  'image:vision-analyze': ['out'],
  scatter: ['out'],
  'image:crop': ['out'],
  'image:adjust-bw': ['out', 'error'],
  'image:adjust-layer': ['out', 'error'],
  'image:save': ['out', 'error'],
  // Sharp transforms
  'image:resize':         ['out', 'error'],
  'image:transform':      ['out', 'error'],
  'image:format-convert': ['out', 'error'],
  'image:sharpen':        ['out', 'error'],
  'image:watermark':      ['out', 'error'],
  // Generative AI
  'image:generate':       ['out', 'error'],
  'image:variation':      ['out', 'error'],
  'image:edit-prompt':    ['out', 'error'],
  'image:upscale':        ['out', 'error'],
  // Dimensions (data out)
  'image:dimensions':     ['out', 'error'],
  // Chained vision
  'image:vision-classify':     ['out', 'error'],
  'image:vision-describe':     ['out', 'error'],
  'image:vision-tag':          ['out', 'error'],
  'image:vision-extract-text': ['out', 'error'],
  // Source
  'image-source': ['out'],
};

/** Valid input handle ids for each node type. `null` means the type has no input. */
const INPUT_HANDLES: Record<NodeType, readonly string[] | 'join' | null> = {
  trigger: null, // Trigger has no inputs — never a target
  llm: ['in'],
  agent: ['in'],
  transform: ['in'],
  condition: ['in'],
  action: ['in'],
  'mcp-tool': ['in'],
  deck: ['in'],
  'meeting:create': ['in'],
  'agenda:write': ['in'],
  fork: ['in'],
  join: 'join', // dynamic: 'in-0'..'in-(N-1)'
  approval: ['in'],
  'image:vision-analyze': ['in'],
  scatter: ['in'],
  'image:crop': ['in'],
  'image:adjust-bw': ['in'],
  'image:adjust-layer': ['in'],
  'image:save': ['in'],
  // Sharp transforms
  'image:resize':         ['in'],
  'image:transform':      ['in'],
  'image:format-convert': ['in'],
  'image:sharpen':        ['in'],
  'image:watermark':      ['in'],
  // Generative AI
  'image:generate':       ['in'],
  'image:variation':      ['in'],
  'image:edit-prompt':    ['in'],
  'image:upscale':        ['in'],
  // Dimensions (image in)
  'image:dimensions':     ['in'],
  // Chained vision
  'image:vision-classify':     ['in'],
  'image:vision-describe':     ['in'],
  'image:vision-tag':          ['in'],
  'image:vision-extract-text': ['in'],
  // image-source runs downstream of the trigger (default mode reads the
  // trigger payload), so it accepts an inbound 'in' edge: trigger →
  // image-source → … . Matches the backend contract + VisionPipelineE2E.
  'image-source': ['in'],
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** True iff (sourceType, sourceHandle) → (targetType, targetHandle) is a valid edge per §5. */
export function isValidHandleConnection(
  sourceType: NodeType,
  sourceHandle: string,
  targetType: NodeType,
  targetHandle: string,
): boolean {
  return explainHandleConnection(sourceType, sourceHandle, targetType, targetHandle).ok;
}

export type ConnectionVerdict =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * The same check, with a sentence saying why when the answer is no.
 *
 * React Flow's `isValidConnection` is a predicate: a rejected drag just springs
 * back and the person is left to guess which of the two ends it objected to.
 * That is most of "there is no mature way to manage connections" — the rules
 * are real and reasonable, they were simply never spoken aloud.
 *
 * Optional `sourceId`/`targetId` enable the self-connection check, which the
 * handle tables alone cannot see: `a.out → a.in` uses two handles that both
 * exist, so it was allowed here and then rejected by the server at publish
 * (EDGE_SELF_LOOP). Catching it at the drag is the same rule, said earlier.
 */
export function explainHandleConnection(
  sourceType: NodeType,
  sourceHandle: string,
  targetType: NodeType,
  targetHandle: string,
  sourceId?: string,
  targetId?: string,
  handlesFor?: HandlesLookup,
): ConnectionVerdict {
  if (sourceId !== undefined && sourceId === targetId) {
    return { ok: false, reason: 'A step cannot connect to itself.' };
  }
  if (!isValidOutputHandle(sourceType, sourceHandle, handlesFor?.(sourceType))) {
    return {
      ok: false,
      reason: `${label(sourceType)} has no "${sourceHandle}" output.`,
    };
  }
  if (!isValidInputHandle(targetType, targetHandle, handlesFor?.(targetType))) {
    // The trigger is the case worth naming: it is not a missing handle, it is
    // that a trigger is where a pipeline begins.
    if (targetType === 'trigger') {
      return {
        ok: false,
        reason: 'A trigger starts the pipeline, so nothing can connect into it.',
      };
    }
    return {
      ok: false,
      reason: `${label(targetType)} has no "${targetHandle}" input.`,
    };
  }
  return { ok: true };
}

/** A node type as it reads in a sentence. */
function label(type: NodeType | string): string {
  if (typeof type !== 'string' || type.length === 0) return 'This step';
  // Server-registered kinds are already namespaced and read fine as-is.
  if (type.includes(':')) return `"${type}"`;
  return type.charAt(0).toUpperCase() + type.slice(1);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

// A node type this table has never heard of.
//
// The tables above are exhaustive over `NodeType`, but a definition does not
// have to be: platform-api registers its own step kinds with the executor and
// writes them straight into `node.type` — `recording:resolve`,
// `transcription:transcribe`, `document:apply` — and ships those definitions
// to this editor. Indexing the table with one of them gave `undefined`, and
// `.includes` on that threw inside `validatePipeline`, which runs on every
// render of the editor frame. So OPENING the built-in recording pipelines
// crashed the whole editor to its error boundary before a single node drew.
//
// A custom step is a plain step: one input, a success and a failure output.
// That is what every consumer-registered kind in platform-api looks like, and
// it is what the executor assumes of them too. A kind that wants more than
// that belongs in `NodeType` and in the tables.
const CUSTOM_KIND_OUTPUTS: readonly string[] = ['out', 'error'];
const CUSTOM_KIND_INPUTS: readonly string[] = ['in'];

/**
 * What a registered kind says its own handles are.
 *
 * The `out`/`error` assumption above is a guess, and it was wrong in a way that
 * cost a real connection: `llm:judge` routes on `fail` when a judgement does
 * not pass — an answer, not an error — so the editor REFUSED a valid
 * `llm:judge.fail → …` edge and there was no way to draw it. Handlers now
 * declare their handles and the server serves them through
 * `/api/pipelines/step-kinds`; when a declaration is available it wins over the
 * guess. Nothing declared still falls back, which is no worse than before.
 */
export interface DeclaredHandles {
  outputs?: readonly string[];
  inputs?: readonly string[];
}

export type HandlesLookup = (type: string) => DeclaredHandles | undefined;

function isValidOutputHandle(
  type: NodeType,
  handle: string,
  declared?: DeclaredHandles,
): boolean {
  const spec = (OUTPUT_HANDLES as Partial<Record<string, readonly string[] | 'fork'>>)[type];
  if (spec === 'fork') return isForkBranchHandle(handle);
  if (spec) return spec.includes(handle);
  // Unknown to the table: prefer what the kind declared over the assumption.
  if (declared?.outputs?.length) return declared.outputs.includes(handle);
  return CUSTOM_KIND_OUTPUTS.includes(handle);
}

function isValidInputHandle(
  type: NodeType,
  handle: string,
  declared?: DeclaredHandles,
): boolean {
  const spec = (INPUT_HANDLES as Partial<Record<string, readonly string[] | 'join' | null>>)[type];
  if (spec === null) return false; // Trigger — no inputs
  if (spec === undefined) {
    if (declared?.inputs?.length) return declared.inputs.includes(handle);
    return CUSTOM_KIND_INPUTS.includes(handle);
  }
  if (spec === 'join') return isJoinInputHandle(handle);
  return spec.includes(handle);
}

function isForkBranchHandle(handle: string): boolean {
  // 'branch-0', 'branch-1', ... 'branch-<non-negative int>'
  const match = /^branch-(\d+)$/.exec(handle);
  return match !== null;
}

function isJoinInputHandle(handle: string): boolean {
  // 'in-0', 'in-1', ... 'in-<non-negative int>'
  const match = /^in-(\d+)$/.exec(handle);
  return match !== null;
}
