// frontend/src/components/pipelines/validation/detectCycles.ts
//
// Cycle detection for pipeline graphs. Iterative DFS with WHITE/GRAY/BLACK
// coloring — a back-edge to a GRAY node closes a cycle; return that edge's id.
// See PIPELINES_PLAN.md §16.3.

import type { PipelineEdge, PipelineNode } from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Color = 0 | 1 | 2; // 0 = WHITE, 1 = GRAY, 2 = BLACK

interface AdjEntry {
  target: string;
  edgeId: string;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Returns the id of an edge that closes a cycle, or null if the graph is acyclic. O(V+E). */
export function detectCycles(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
): string | null {
  const adjacency = new Map<string, AdjEntry[]>();
  for (const node of nodes) {
    adjacency.set(node.id, []);
  }
  for (const edge of edges) {
    const list = adjacency.get(edge.source);
    if (list) {
      list.push({ target: edge.target, edgeId: edge.id });
    }
  }

  const color = new Map<string, Color>();
  for (const node of nodes) {
    color.set(node.id, 0);
  }

  // Iterative DFS. Each stack frame tracks the node and an index into its
  // adjacency list so we can post-process (BLACK) when we finish all children.
  for (const startNode of nodes) {
    if (color.get(startNode.id) !== 0) continue;

    const stack: { nodeId: string; index: number }[] = [
      { nodeId: startNode.id, index: 0 },
    ];
    color.set(startNode.id, 1);

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const neighbors = adjacency.get(frame.nodeId) ?? [];

      if (frame.index >= neighbors.length) {
        color.set(frame.nodeId, 2);
        stack.pop();
        continue;
      }

      const next = neighbors[frame.index];
      frame.index += 1;
      const nextColor = color.get(next.target);

      if (nextColor === 1) {
        // Back-edge to a node currently on the DFS stack → cycle.
        return next.edgeId;
      }
      if (nextColor === 0) {
        color.set(next.target, 1);
        stack.push({ nodeId: next.target, index: 0 });
      }
      // nextColor === 2 (BLACK) or undefined (edge to unknown node) → skip.
    }
  }

  return null;
}

/**
 * Would adding this edge close a loop?
 *
 * The editor asks before it draws. A pipeline runs once, forwards, so a loop
 * never finishes — which is why the server refuses to publish one
 * (CYCLE_DETECTED). Until this existed the editor drew the loop happily and
 * the news arrived at publish, by which point the shape is something you have
 * to unpick rather than something you have not done yet.
 *
 * Asks a reachability question, not a whole-graph one: adding `source → target`
 * closes a loop exactly when `target` can already reach `source`. The first
 * version ran the full cycle detector over the graph WITH the candidate in it,
 * which answers a subtly different question — "does the result contain a cycle
 * anywhere" — and so refused every new edge on a definition that already
 * contained one. An agent can post such a definition, and the editor was then
 * stuck: the one place you most need to edit your way out is a pipeline that is
 * already wrong.
 */
export function wouldCreateCycle(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
  candidate: { source: string; target: string },
): boolean {
  if (candidate.source === candidate.target) return true;

  const known = new Set(nodes.map((n) => n.id));
  if (!known.has(candidate.source) || !known.has(candidate.target)) return false;

  const succ = new Map<string, string[]>();
  for (const e of edges) {
    if (!known.has(e.source) || !known.has(e.target)) continue;
    const list = succ.get(e.source);
    if (list) list.push(e.target);
    else succ.set(e.source, [e.target]);
  }

  // Walk forwards from the candidate's target. Reaching its source means the
  // new edge would complete a ring. `seen` also bounds the walk on a graph that
  // already loops, so a pre-existing cycle elsewhere is simply walked once and
  // does not affect the answer.
  const seen = new Set<string>([candidate.target]);
  const stack = [candidate.target];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === candidate.source) return true;
    for (const next of succ.get(id) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return false;
}
