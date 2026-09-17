// frontend/src/components/pipelines/hooks/useScatterChildren.ts
//
// Derives "virtual" scatter-child nodes/edges from the live run state and
// merges them into the React Flow node array. The canonical PipelineDefinition
// only carries the scatter-template subgraph (one chain); each run produces
// N concrete arm executions that the executor records under synthesized
// stepIds of the form `${templateNodeId}:${armIndex}` (1-based — matches
// distributed-core's synthStepId helper).
//
// The hook does:
//   1. Find each scatter source node in the definition.
//   2. BFS-walk its downstream subgraph (stopping at terminals / next scatter)
//      to enumerate the template node + edge set.
//   3. Find the latest run touching this scatter and collect the set of arm
//      indices that appear in the run's step keys.
//   4. For each (arm i, template node t) pair, mint a virtual RF node with
//      id `${t.id}:${i}` and data cloned from the template — `useLatestStepForNode`
//      on this id resolves the matching arm step record automatically.
//   5. For each template edge, mint a virtual edge wiring the corresponding
//      arm-suffixed source/target. The edge from the scatter node to the
//      template root is special-cased: source is the bare scatter id.
//
// Positions: each arm gets a horizontal lane below the scatter source.
// Templates flow left-to-right within the lane. This is intentionally simple
// (no graph autolayout) — readable at the typical 2–5 arm count, and the
// user can pan / fit-to-view for larger fan-outs.
//
// Memoization: the set of arm indices changes only when arms start or
// complete; token / image events that update an existing arm's step record
// don't change the set. We compute a stable "arm key" string and memoize
// against it so the canvas doesn't re-render the virtual graph at LLM
// token frequency.

import { useContext, useMemo } from 'react';
import type { Node, Edge } from '@xyflow/react';
import { PipelineRunsContext } from '../context/PipelineRunsContext';
import type {
  PipelineDefinition,
  PipelineEdge,
  PipelineNode,
  PipelineRun,
} from '../../../types/pipeline';

/** Output of {@link useScatterChildren}. */
export interface ScatterChildrenResult {
  /** Virtual RF nodes to merge into ReactFlow's `nodes` state. */
  nodes: Node[];
  /** Virtual RF edges to merge into ReactFlow's `edges` state. */
  edges: Edge[];
  /**
   * Set of virtual node ids — callers should filter these out of
   * `setPositions` / `removeNode` calls in `handleNodesChange` so RF
   * position-drag and delete-key handling doesn't silently corrupt the
   * undo stack with no-op writes to the canonical definition.
   */
  virtualNodeIds: ReadonlySet<string>;
  /** Set of virtual edge ids — same filtering rationale as virtualNodeIds. */
  virtualEdgeIds: ReadonlySet<string>;
  /**
   * Live fan-out arm count per scatter-source node id (scatter /
   * image:generate / image:variation), derived from the latest run touching
   * that scatter's template. Consumed by the canvas edge decoration to set
   * `data.volume` (×N pill + width scaling) on the canonical out-edges.
   * Only populated when a run with ≥1 arm exists.
   */
  armCounts: ReadonlyMap<string, number>;
}

const EMPTY: ScatterChildrenResult = {
  nodes: [],
  edges: [],
  virtualNodeIds: new Set<string>(),
  virtualEdgeIds: new Set<string>(),
  armCounts: new Map<string, number>(),
};

/**
 * A node is a "scatter source" — i.e. it dispatches the downstream subgraph
 * once per item via the executor's fan-out branch — when either:
 *   (a) `data.type === 'scatter'` (the canonical scatter node), OR
 *   (b) The handler returns `StepOutcome.fanOut` from its execute() —
 *       currently `image:generate` (when numImages > 1) and `image:variation`
 *       always-fan-out. These node types are recognised here so the canvas
 *       projects virtual children for them too.
 */
export function isScatterSource(node: PipelineNode): boolean {
  // A definition this editor did not write may have a node with no `data` at
  // all: an agent posting steps and wiring has no reason to send an empty
  // config object, and the API takes it without complaint. This runs inside a
  // `useMemo` during the editor's render, so the throw landed in the error
  // boundary and the whole editor rendered as nothing — no canvas, no message,
  // just the app shell — for one node missing one field.
  const t = node.data?.type;
  return (
    t === 'scatter' ||
    t === 'image:generate' ||
    t === 'image:variation'
  );
}

const ARM_LANE_HEIGHT = 140;
const TEMPLATE_DEPTH_WIDTH = 240;
const ARM_FIRST_OFFSET = 240;
const NODE_TYPE_RF: Record<string, string> = {
  // RF picks the renderer from `type`. Mirror the toRFNode mapping —
  // virtual nodes use the same registered node-type strings as their
  // template originals.
};

/**
 * Walk outgoing edges from `rootId` and collect every node reachable
 * through 'out'-handle hops (and other non-error handles), stopping at
 * the next scatter node (its own subgraph is rendered by a separate
 * scatter pass) and at terminals.
 */
function collectTemplateSubgraph(
  rootId: string,
  scatterId: string,
  nodesById: Map<string, PipelineNode>,
  outgoingBySource: Map<string, PipelineEdge[]>,
): { nodes: PipelineNode[]; edges: PipelineEdge[] } {
  const visited = new Set<string>();
  const nodes: PipelineNode[] = [];
  const edges: PipelineEdge[] = [];
  const queue: string[] = [rootId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const node = nodesById.get(current);
    if (!node) continue;
    // Don't pull the parent scatter into its own template walk.
    if (node.id === scatterId) continue;
    nodes.push(node);

    // Don't descend through another scatter — that scatter has its own
    // virtual-children rendering pass keyed on its own arm indices.
    if (isScatterSource(node) && node.id !== rootId) continue;

    const out = outgoingBySource.get(current) ?? [];
    for (const e of out) {
      // 'error' edges aren't part of the happy-path template — they
      // fan out independently and the executor handles them.
      if (e.sourceHandle === 'error') continue;
      edges.push(e);
      if (!visited.has(e.target)) queue.push(e.target);
    }
  }
  return { nodes, edges };
}

/** Pick the most-recent run that has at least one step keyed off a template node. */
function pickLatestRunForTemplate(
  runs: Record<string, PipelineRun>,
  templateNodeIds: ReadonlySet<string>,
): PipelineRun | null {
  let latest: PipelineRun | null = null;
  let latestStartedAt = '';
  for (const run of Object.values(runs)) {
    let touches = false;
    for (const stepKey of Object.keys(run.steps)) {
      const colon = stepKey.indexOf(':');
      const base = colon === -1 ? stepKey : stepKey.slice(0, colon);
      if (templateNodeIds.has(base)) {
        touches = true;
        break;
      }
    }
    if (touches && run.startedAt > latestStartedAt) {
      latest = run;
      latestStartedAt = run.startedAt;
    }
  }
  return latest;
}

/**
 * Extract the set of distinct arm indices from a run's steps. An arm
 * index is the integer suffix after the first `:` for any step key whose
 * base id is in `templateNodeIds`. The base bare-nodeId (no colon) is
 * NOT an arm — it's the template placeholder.
 *
 * Nested scatter produces dotted arm suffixes (`base:outer.inner`).
 * For v1, the virtual-children renderer only recognises shallow arms;
 * the outer scatter's children are rendered, and any inner scatter
 * contained in the subgraph delegates to its own render pass. We
 * extract only the FIRST segment of the suffix here.
 */
function collectArmIndices(
  run: PipelineRun,
  templateNodeIds: ReadonlySet<string>,
): number[] {
  const armSet = new Set<number>();
  for (const stepKey of Object.keys(run.steps)) {
    const colon = stepKey.indexOf(':');
    if (colon === -1) continue;
    const base = stepKey.slice(0, colon);
    if (!templateNodeIds.has(base)) continue;
    const suffix = stepKey.slice(colon + 1);
    const firstSeg = suffix.split('.')[0];
    const n = Number.parseInt(firstSeg, 10);
    if (Number.isFinite(n) && n > 0) armSet.add(n);
  }
  return Array.from(armSet).sort((a, b) => a - b);
}

/**
 * Stable-key fingerprint of the virtual-children-relevant run state so the
 * top-level `useMemo` doesn't re-derive on every token event. The
 * fingerprint changes only when:
 *   - a scatter's arm count changes (start / complete)
 *   - the scatter set itself changes (definition edit)
 *   - the scatter's RF position changes
 * Token / image events that mutate an in-flight arm's step record do not
 * change the fingerprint — the arm's CropNode handles its own re-render
 * via its own `useLatestStepForNode` subscription.
 */
function fingerprint(parts: ReadonlyArray<string>): string {
  return parts.join('|');
}

export function useScatterChildren(
  definition: PipelineDefinition | null | undefined,
  rfNodes: ReadonlyArray<Node>,
): ScatterChildrenResult {
  const runsCtx = useContext(PipelineRunsContext);

  // Stable lookup tables — recomputed only when definition.nodes/edges change.
  const tables = useMemo(() => {
    if (!definition) return null;
    const nodesById = new Map<string, PipelineNode>();
    for (const n of definition.nodes) nodesById.set(n.id, n);
    const outgoingBySource = new Map<string, PipelineEdge[]>();
    for (const e of definition.edges) {
      const arr = outgoingBySource.get(e.source);
      if (arr) arr.push(e);
      else outgoingBySource.set(e.source, [e]);
    }
    return { nodesById, outgoingBySource };
  }, [definition]);

  // RF position index — virtual children are positioned relative to the
  // scatter node's *current* RF position (so dragging the scatter moves
  // its arms with it).
  const rfPositions = useMemo(() => {
    const out = new Map<string, { x: number; y: number }>();
    for (const n of rfNodes) out.set(n.id, { x: n.position.x, y: n.position.y });
    return out;
  }, [rfNodes]);

  // Compute the fingerprint for memoization.
  const fp = useMemo(() => {
    if (!definition || !tables || !runsCtx) return '';
    const parts: string[] = [];
    for (const node of definition.nodes) {
      if (!isScatterSource(node)) continue;
      const pos = rfPositions.get(node.id) ?? node.position;
      parts.push(`s:${node.id}:${pos.x | 0}:${pos.y | 0}`);
      const { nodes: templateNodes } = collectTemplateSubgraph(
        node.id,
        node.id,
        tables.nodesById,
        tables.outgoingBySource,
      );
      const templateIds = new Set(templateNodes.map((n) => n.id));
      // Don't include the parent scatter itself.
      const run = pickLatestRunForTemplate(runsCtx.runs, templateIds);
      if (!run) {
        parts.push(`r:none`);
        continue;
      }
      const arms = collectArmIndices(run, templateIds);
      // PipelineRun's identifier is `id`, not `runId` — using the wrong
      // field made every run produce the same `r:undefined` fingerprint
      // segment, so the virtual graph never re-derived across runs.
      parts.push(`r:${run.id}:${arms.join(',')}`);
    }
    return fingerprint(parts);
  }, [definition, tables, rfPositions, runsCtx]);

  return useMemo<ScatterChildrenResult>(() => {
    if (!definition || !tables || !runsCtx) return EMPTY;

    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const virtualNodeIds = new Set<string>();
    const virtualEdgeIds = new Set<string>();
    const armCounts = new Map<string, number>();

    for (const scatter of definition.nodes) {
      if (!isScatterSource(scatter)) continue;

      const scatterPos = rfPositions.get(scatter.id) ?? scatter.position;

      // Find the template root(s) — edges out of the scatter (canonical
      // sourceHandle 'out'). Each root anchors a separate template walk.
      const outEdges = (tables.outgoingBySource.get(scatter.id) ?? []).filter(
        (e) => e.sourceHandle !== 'error',
      );
      if (outEdges.length === 0) continue;

      // For each root, collect the template subgraph. Multiple roots → the
      // subgraphs union (in practice scatter has one downstream chain; this
      // handles the rarer case where someone wires fan-out branches manually).
      const templateNodes: PipelineNode[] = [];
      const templateEdges: PipelineEdge[] = [];
      const seenTemplateIds = new Set<string>();
      for (const rootEdge of outEdges) {
        const { nodes: rNodes, edges: rEdges } = collectTemplateSubgraph(
          rootEdge.target,
          scatter.id,
          tables.nodesById,
          tables.outgoingBySource,
        );
        for (const n of rNodes) {
          if (!seenTemplateIds.has(n.id)) {
            templateNodes.push(n);
            seenTemplateIds.add(n.id);
          }
        }
        for (const e of rEdges) templateEdges.push(e);
      }
      if (templateNodes.length === 0) continue;

      const templateIds = new Set(templateNodes.map((n) => n.id));
      const run = pickLatestRunForTemplate(runsCtx.runs, templateIds);
      if (!run) continue;

      const arms = collectArmIndices(run, templateIds);
      if (arms.length === 0) continue;
      armCounts.set(scatter.id, arms.length);

      // Compute template depth (longest path from a root) so each lane
      // can position nodes left-to-right.
      const depthByNodeId = computeDepths(
        outEdges.map((e) => e.target),
        templateNodes,
        templateEdges,
      );

      const totalArms = arms.length;
      const centerOffset = (totalArms - 1) / 2;

      for (const armIdx of arms) {
        const i = arms.indexOf(armIdx);
        const laneY = scatterPos.y + (i - centerOffset) * ARM_LANE_HEIGHT;

        // Virtual edge from scatter source to each template root.
        for (const rootEdge of outEdges) {
          const targetVirtualId = `${rootEdge.target}:${armIdx}`;
          const virtualEdgeId = `virt:${rootEdge.id}:${armIdx}`;
          if (!virtualEdgeIds.has(virtualEdgeId)) {
            edges.push({
              id: virtualEdgeId,
              source: scatter.id,
              sourceHandle: rootEdge.sourceHandle,
              target: targetVirtualId,
              targetHandle: rootEdge.targetHandle,
              type: 'animated',
              data: { state: 'default', virtual: true },
            });
            virtualEdgeIds.add(virtualEdgeId);
          }
        }

        // Virtual nodes: one per template node × this arm.
        for (const tNode of templateNodes) {
          const depth = depthByNodeId.get(tNode.id) ?? 0;
          const virtualId = `${tNode.id}:${armIdx}`;
          const x = scatterPos.x + ARM_FIRST_OFFSET + depth * TEMPLATE_DEPTH_WIDTH;
          const y = laneY;
          nodes.push({
            id: virtualId,
            type: tNode.type,
            position: { x, y },
            data: { ...tNode.data, nodeType: tNode.type, _virtual: true } as Record<string, unknown>,
            // Mark virtual nodes non-draggable / non-selectable so the
            // user can't drag-corrupt undo state. Selecting still works
            // (RF default) — the panel just shows the template's config.
            draggable: false,
            selectable: true,
            deletable: false,
          });
          virtualNodeIds.add(virtualId);
        }

        // Virtual edges between template nodes for this arm.
        for (const tEdge of templateEdges) {
          const sourceVirtualId = `${tEdge.source}:${armIdx}`;
          const targetVirtualId = `${tEdge.target}:${armIdx}`;
          const virtualEdgeId = `virt:${tEdge.id}:${armIdx}`;
          edges.push({
            id: virtualEdgeId,
            source: sourceVirtualId,
            sourceHandle: tEdge.sourceHandle,
            target: targetVirtualId,
            targetHandle: tEdge.targetHandle,
            type: 'animated',
            data: { state: 'default', virtual: true },
          });
          virtualEdgeIds.add(virtualEdgeId);
        }
      }
    }

    return { nodes, edges, virtualNodeIds, virtualEdgeIds, armCounts };
    // The fingerprint guards re-derivation; deps include only stable refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fp]);
}

/**
 * BFS depth from any root in `rootIds`. Used to position template nodes
 * left-to-right within each arm lane.
 */
function computeDepths(
  rootIds: string[],
  templateNodes: PipelineNode[],
  templateEdges: PipelineEdge[],
): Map<string, number> {
  const depth = new Map<string, number>();
  const templateIds = new Set(templateNodes.map((n) => n.id));
  for (const root of rootIds) {
    if (!templateIds.has(root)) continue;
    depth.set(root, 0);
  }
  const outgoing = new Map<string, string[]>();
  for (const e of templateEdges) {
    if (!templateIds.has(e.source) || !templateIds.has(e.target)) continue;
    const arr = outgoing.get(e.source);
    if (arr) arr.push(e.target);
    else outgoing.set(e.source, [e.target]);
  }
  const queue: string[] = [...rootIds].filter((id) => templateIds.has(id));
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = depth.get(cur) ?? 0;
    for (const t of outgoing.get(cur) ?? []) {
      const existing = depth.get(t);
      if (existing === undefined || existing < d + 1) {
        depth.set(t, d + 1);
        queue.push(t);
      }
    }
  }
  return depth;
}

// Silence unused-export warning for the lookup table reserved for a
// future per-type position override (e.g. wide nodes need extra spacing).
void NODE_TYPE_RF;
