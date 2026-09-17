// frontend/src/components/pipelines/validation/payloadTypes.ts
//
// What actually travels down an edge.
//
// `handleCompatibility` answers a structural question: does this handle exist
// on this node type. That is necessary and it is not enough. Both ends of
// `image:vision-tag.out → image:resize.in` are real handles, so the editor drew
// the edge without complaint — and then the run failed at the resizer, which
// had been handed a list of tags where it expected pixels. Same for
// `image:crop.error → image:save.in`: an error object is not an image, but
// `error` is a real output and `in` is a real input, so nothing objected.
//
// That is the "connections are naive" complaint in its concrete form. The
// rules were never wrong, they were only ever about shape.
//
// So every handle also carries a PAYLOAD KIND, and an edge is refused when the
// target cannot take what the source emits. Kept deliberately coarse — image
// vs. data vs. error — because the cost of a false refusal (someone cannot
// build a pipeline that would have worked) is much higher than the cost of a
// miss (the run fails where it would have failed anyway).

import type { NodeType, PipelineNode, PipelineEdge } from '../../../types/pipeline';

/**
 * Coarse payload classes.
 *
 * `any` is both "we do not know" and "we do not mind", and it never refuses.
 * Unknown server-registered kinds land here, which is the point: a kind this
 * editor has never heard of must not have its edges second-guessed.
 */
export type PayloadKind = 'image' | 'data' | 'error' | 'any';

/**
 * What a step kind says it takes in and hands on, from the server.
 *
 * The tables below are this file's own reading of the image family, and a
 * frontend table describing SERVER-registered kinds is a guess by
 * construction — the same guess that had the editor refusing `llm:judge.fail`,
 * a handle a real handler really routes on. Handlers now declare their payload
 * contract and `/api/pipelines/step-kinds` serves it, so a declaration wins
 * wherever there is one and the tables are the fallback for kinds that have
 * not declared yet.
 */
export interface DeclaredPayload {
  consumes?: string;
  produces?: string;
}

export type PayloadLookup = (type: string) => DeclaredPayload | undefined;

/**
 * Steps that hand on whatever they were given.
 *
 * A condition routes, a fork copies, a join merges, a scatter unrolls an array,
 * an approval pauses. None of them change what the payload IS, so typing them
 * as `data` would break every image pipeline that routes through a condition.
 * Their output kind is resolved from what flows in — see `resolveEmitted`.
 */
const PASSTHROUGH: ReadonlySet<string> = new Set([
  'condition',
  'fork',
  'join',
  'scatter',
  'approval',
]);

/** Steps whose success output is an image. */
const EMITS_IMAGE: ReadonlySet<string> = new Set([
  'image-source',
  'image:crop',
  'image:adjust-bw',
  'image:adjust-layer',
  'image:resize',
  'image:transform',
  'image:format-convert',
  'image:sharpen',
  'image:watermark',
  'image:generate',
  'image:variation',
  'image:edit-prompt',
  'image:upscale',
]);

/**
 * Steps that need real pixels on their input.
 *
 * Note who is NOT here. `image:generate` makes an image out of a prompt, so its
 * input is a prompt — wiring an LLM into it is exactly right. `image-source`
 * reads the trigger payload. Putting either in this set would refuse the two
 * most useful image pipelines there are.
 */
const NEEDS_IMAGE: ReadonlySet<string> = new Set([
  'image:crop',
  'image:adjust-bw',
  'image:adjust-layer',
  'image:resize',
  'image:transform',
  'image:format-convert',
  'image:sharpen',
  'image:watermark',
  'image:variation',
  'image:edit-prompt',
  'image:upscale',
  'image:save',
  'image:dimensions',
  'image:vision-analyze',
  'image:vision-classify',
  'image:vision-describe',
  'image:vision-tag',
  'image:vision-extract-text',
]);

/** Steps whose success output is a data object rather than an image. */
const EMITS_DATA: ReadonlySet<string> = new Set([
  'llm',
  'agent',
  'transform',
  'action',
  'mcp-tool',
  'image:save',
  'image:dimensions',
  'image:vision-analyze',
  'image:vision-classify',
  'image:vision-describe',
  'image:vision-tag',
  'image:vision-extract-text',
]);

/**
 * What one handle on one node emits, ignoring the graph around it.
 *
 * `null` means "ask the graph" — a pass-through step, whose answer depends on
 * what reaches it.
 */
export function emitsLocally(
  type: NodeType | string,
  handle: string,
  declared?: DeclaredPayload,
): PayloadKind | null {
  // Every failure path carries an error, whatever the step does on success.
  if (handle === 'error') return 'error';
  if (PASSTHROUGH.has(type)) return null;
  // What the kind says about itself beats what this file guessed about it.
  if (declared?.produces === 'image' || declared?.produces === 'data') return declared.produces;
  // A trigger's payload is whatever fired it: a document, an upload, a webhook
  // body. Claiming a kind here would refuse half of the legitimate first edges.
  if (type === 'trigger') return 'any';
  if (EMITS_IMAGE.has(type)) return 'image';
  if (EMITS_DATA.has(type)) return 'data';
  return 'any';
}

/** What a node's input will accept. */
export function accepts(type: NodeType | string, declared?: DeclaredPayload): PayloadKind {
  if (declared) return declared.consumes === 'image' ? 'image' : 'any';
  return NEEDS_IMAGE.has(type) ? 'image' : 'any';
}

/**
 * What a handle emits given the graph it sits in.
 *
 * Walks back through pass-through steps to find the kind that actually reaches
 * them, so `image-source → condition → image:resize` stays legal while
 * `image:vision-tag → condition → image:resize` does not. A pass-through fed by
 * two different kinds, or by nothing at all, resolves to `any` — an honest
 * "cannot tell", which refuses nothing.
 */
export function resolveEmitted(
  nodeId: string,
  handle: string,
  nodes: readonly PipelineNode[],
  edges: readonly PipelineEdge[],
  seen: ReadonlySet<string> = new Set(),
  payloadFor?: PayloadLookup,
): PayloadKind {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) return 'any';

  const local = emitsLocally(node.type, handle, payloadFor?.(node.type));
  if (local !== null) return local;

  // Pass-through. A node already on the path means the definition has a cycle;
  // this resolver is not the place to report that, so it stops and says
  // nothing. `wouldCreateCycle` owns that rule.
  if (seen.has(nodeId)) return 'any';
  const nextSeen = new Set(seen).add(nodeId);

  const inbound = edges.filter((e) => e.target === nodeId);
  if (inbound.length === 0) return 'any';

  let resolved: PayloadKind | null = null;
  for (const edge of inbound) {
    const upstream = resolveEmitted(
      edge.source,
      edge.sourceHandle ?? 'out',
      nodes,
      edges,
      nextSeen,
      payloadFor,
    );
    if (upstream === 'any') return 'any';
    if (resolved === null) resolved = upstream;
    else if (resolved !== upstream) return 'any'; // mixed feed — cannot tell
  }
  return resolved ?? 'any';
}

export type PayloadVerdict = { ok: true } | { ok: false; reason: string };

/** How a kind reads mid-sentence. */
const KIND_NOUN: Record<PayloadKind, string> = {
  image: 'an image',
  data: 'a data object',
  error: 'an error',
  any: 'a payload',
};

/**
 * Whether what the source emits is something the target can take.
 *
 * Only ever refuses on a definite mismatch: both sides have to be known, and
 * `any` on either end is a pass. The message names the payload rather than the
 * rule, because the person is looking at two boxes and needs to know which end
 * is wrong.
 */
export function explainPayloadConnection(
  sourceId: string,
  sourceHandle: string,
  targetId: string,
  nodes: readonly PipelineNode[],
  edges: readonly PipelineEdge[],
  payloadFor?: PayloadLookup,
): PayloadVerdict {
  const target = nodes.find((n) => n.id === targetId);
  if (!target) return { ok: true };

  const wanted = accepts(target.type, payloadFor?.(target.type));
  if (wanted === 'any') return { ok: true };

  const got = resolveEmitted(sourceId, sourceHandle, nodes, edges, new Set(), payloadFor);
  if (got === 'any' || got === wanted) return { ok: true };

  // `data` is a discriminated union and only some members declare `label`, so
  // read it structurally rather than narrowing every variant for one string.
  const targetLabel = (target.data as { label?: string } | undefined)?.label ?? target.type;
  if (got === 'error') {
    return {
      ok: false,
      reason: `${targetLabel} needs an image, and the error output carries an error instead. Send the error to a step that handles failures.`,
    };
  }
  return {
    ok: false,
    reason: `${targetLabel} needs an image, but that output produces ${KIND_NOUN[got]}.`,
  };
}
