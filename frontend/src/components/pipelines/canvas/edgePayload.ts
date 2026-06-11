// frontend/src/components/pipelines/canvas/edgePayload.ts
//
// Derives the AnimatedEdge `payload` channel ('image' | 'text' | 'data' |
// 'control') from the SOURCE node type + sourceHandle of an edge. Mirrors
// the port-payload conventions in ui-components' NODE_HANDLES.md /
// nodes/shared/ports.ts: an edge carries whatever its source out-port
// advertises.
//
// IMPORTANT: payload is derived at render-decoration time (PipelineCanvas)
// and never written into the persisted PipelineDefinition — existing saved
// pipelines pick it up for free and serialization is unchanged.

import type { EdgePayload } from '@connorhoehn/ui-components/pipelines';

/** Node types whose happy-path `out` port emits an image artifact. */
const IMAGE_OUT_TYPES: ReadonlySet<string> = new Set([
  'image-source',
  // Sharp transforms — image in, image out.
  'image:resize',
  'image:transform',
  'image:format-convert',
  'image:sharpen',
  'image:watermark',
  'image:crop',
  'image:adjust-bw',
  'image:adjust-layer',
  // Generative — produce image(s).
  'image:generate',
  'image:variation',
  'image:edit-prompt',
  // Upscale — image in, higher-res image out.
  'image:upscale',
  // Save passes the (persisted) image through.
  'image:save',
]);

/** Nodes that take an image and emit structured data (not a new image). */
const VISION_TYPES: ReadonlySet<string> = new Set([
  'image:vision-analyze',
  'image:vision-classify',
  'image:vision-describe',
  'image:vision-tag',
  'image:vision-extract-text',
  // Dimensions — image in, dimensions (data) out.
  'image:dimensions',
]);

/**
 * Node types whose source handles are branch/gate signals (control).
 * Matches portCls('control') usage in ui-components nodes: condition
 * true/false, fork branch-N, scatter arm out, guardrail pass/block,
 * policy allow/deny. (guardrail/policy aren't registered in the gateway
 * editor yet — included for forward-compat with the shared palette.)
 */
const CONTROL_SOURCE_TYPES: ReadonlySet<string> = new Set([
  'condition',
  'fork',
  'scatter',
  'guardrail',
  'policy',
]);

/**
 * Payload for an edge given its source node type + source handle.
 *
 * Falls back to 'data' when the source type is unknown — same neutral
 * rendering as a payload-less edge.
 */
export function payloadForEdge(
  sourceType: string | undefined,
  sourceHandle: string | null | undefined,
): EdgePayload {
  // Error outputs are control-ish signals regardless of source type
  // (EdgePayload has no 'error' member; ports render them red, edges
  // render them as control: thin + dotted when idle).
  if (sourceHandle === 'error') return 'control';

  if (!sourceType) return 'data';
  if (CONTROL_SOURCE_TYPES.has(sourceType)) return 'control';
  if (IMAGE_OUT_TYPES.has(sourceType)) return 'image';
  if (VISION_TYPES.has(sourceType)) return 'data';
  if (sourceType === 'llm') return 'text';
  // trigger / transform / action / join / approval / agent / mcp-tool /
  // memory / knowledge-base / graph-query — structured payloads.
  return 'data';
}
