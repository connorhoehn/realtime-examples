// frontend/src/components/pipelines/persistence/normaliseDefinition.ts
//
// Make a definition that arrived from outside match the type we claim it has.
//
// `PipelineDefinition` declares `node.data` as required, and every reader in
// this directory believes it: fifty-nine sites across twelve files do
// `node.data.type` with no guard, in run pages, cost estimation, the mermaid
// export, the version diff and the approvals hook. Not one of them is wrong to
// — the type says `data` is there.
//
// What was wrong is how a definition gets in. Both load paths ended in a bare
// `as PipelineDefinition` on a parsed JSON body, which asserts the shape
// without checking it. An agent posting steps and wiring has no reason to send
// an empty config object, and platform-api takes such a definition without
// complaint — PUT 200, publish 200, no validation errors. So a node with no
// `data` reached a `useMemo` on the editor's render path, threw, and the error
// boundary rendered the whole editor as nothing: app shell, no canvas, no
// message. One node missing one field.
//
// Guarding fifty-nine call sites would be churn that the next reader has to
// repeat for every new one. Repairing the value once, where it enters, is the
// fix that matches what the type already promises.

import type { PipelineDefinition, PipelineNode, NodeData } from '../../../types/pipeline';

/**
 * Give a node the `data` its type claims it has.
 *
 * The fallback carries `type` and nothing else, which is the honest minimum:
 * it says what kind of step this is and admits it has no configuration. The
 * node then renders, and `validatePipeline` reports whatever that step
 * actually requires — an llm with no prompt is a better message than a blank
 * page, and it names the step.
 *
 * `data.type` is repaired the same way. A `data` object that omits it breaks
 * every `switch (node.data.type)` just as thoroughly as no `data` at all.
 */
function normaliseNode(node: PipelineNode): PipelineNode {
  const data = node.data as NodeData | undefined;
  if (data && typeof data === 'object' && typeof (data as { type?: unknown }).type === 'string') {
    return node;
  }
  return {
    ...node,
    data: { ...(data ?? {}), type: node.type } as NodeData,
  };
}

/**
 * Repair a definition on its way in from the API or from localStorage.
 *
 * Returns the SAME object when nothing needed repairing, so the common path
 * allocates nothing and referential equality still holds for callers that
 * memoise on the definition.
 */
export function normaliseDefinition(def: PipelineDefinition): PipelineDefinition;
export function normaliseDefinition(def: null): null;
export function normaliseDefinition(def: PipelineDefinition | null): PipelineDefinition | null;
export function normaliseDefinition(def: PipelineDefinition | null): PipelineDefinition | null {
  if (!def || !Array.isArray(def.nodes)) return def;
  let changed = false;
  const nodes = def.nodes.map((node) => {
    const next = normaliseNode(node);
    if (next !== node) changed = true;
    return next;
  });
  return changed ? { ...def, nodes } : def;
}

/** The same, for a list. */
export function normaliseDefinitions(defs: PipelineDefinition[]): PipelineDefinition[] {
  let changed = false;
  const out = defs.map((def) => {
    const next = normaliseDefinition(def);
    if (next !== def) changed = true;
    return next;
  });
  return changed ? out : defs;
}
