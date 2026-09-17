// frontend/src/components/pipelines/canvas/topologicalNodeOrder.ts
//
// Execution order for a pipeline's nodes: Kahn's algorithm, with ties broken by
// id so the result is deterministic, and any cycle remainder appended at the end
// rather than dropped.
//
// This lived in PipelineCanvas, which made it unreachable from anything that
// should not pull React Flow in with it — and, because the editor's tests mock
// PipelineCanvas wholesale, unusable from any sibling the editor also renders.
// It is a pure graph function with no React in it, so it lives on its own.

import type { PipelineDefinition } from '../../../types/pipeline';

export function topologicalNodeOrder(def: PipelineDefinition): string[] {
  if (def.nodes.length === 0) return [];

  const adj = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const n of def.nodes) {
    adj.set(n.id, []);
    indegree.set(n.id, 0);
  }
  for (const e of def.edges) {
    if (!adj.has(e.source) || !indegree.has(e.target)) continue;
    (adj.get(e.source) as string[]).push(e.target);
    indegree.set(e.target, (indegree.get(e.target) ?? 0) + 1);
  }

  const result: string[] = [];
  const ready: string[] = def.nodes
    .filter((n) => (indegree.get(n.id) ?? 0) === 0)
    .map((n) => n.id)
    .sort();
  while (ready.length > 0) {
    const id = ready.shift() as string;
    result.push(id);
    const neighbors = (adj.get(id) ?? []).slice().sort();
    for (const next of neighbors) {
      const deg = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, deg);
      if (deg === 0) ready.push(next);
    }
  }
  if (result.length < def.nodes.length) {
    const seen = new Set(result);
    const stragglers = def.nodes
      .filter((n) => !seen.has(n.id))
      .map((n) => n.id)
      .sort();
    result.push(...stragglers);
  }
  return result;
}
