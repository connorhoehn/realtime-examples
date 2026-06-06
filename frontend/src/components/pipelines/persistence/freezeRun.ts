// frontend/src/components/pipelines/persistence/freezeRun.ts
//
// Pure function that "freezes" a completed pipeline run into a sibling
// PipelineDefinition. In a frozen definition every Scatter arm becomes a
// separate, hardcoded CropNode whose bbox is baked from the run's recorded
// step output — making re-runs deterministic without re-analyzing the image.
//
// Contract:
//   • Scatter nodes are removed from the output graph.
//   • Template nodes wired after each scatter are cloned N times, once per arm,
//     and the CropNode in each clone gets `data.bbox` set to the arm's recorded
//     bbox (and `data.bboxPath` cleared so the handler knows to use the literal).
//   • Non-scatter, non-template nodes (trigger, image-source, vision) are copied
//     verbatim.
//   • The frozen definition carries `frozenFromRunId` so it can be traced back.
//   • The original definition is NOT mutated.
//
// Platform-api followup: ImageCropStepHandler needs a small update to read
// `data.bbox` when present, before falling back to context resolution via
// `data.bboxPath`. That work lives in platform-api and is NOT done here.
//
// Unit-testable — no side effects, no fetch.

import type {
  BBox,
  ImageCropNodeData,
  PipelineDefinition,
  PipelineEdge,
  PipelineNode,
  PipelineRun,
} from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function genId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `frz-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Extract the bbox from a run's step record for arm index `armIdx` (1-based)
 * under template node `nodeId`. Checks the `images[0].bbox` field first
 * (written by CropStepHandler), then falls back to `output.bbox`.
 */
function extractArmBbox(
  run: PipelineRun,
  nodeId: string,
  armIdx: number,
): BBox | null {
  const armKey = `${nodeId}:${armIdx}`;
  const step = run.steps[armKey];
  if (!step) return null;

  // Prefer bbox from the produced image record (DC Phase 0 shape).
  const firstImage = step.images?.[0];
  if (firstImage?.bbox) {
    const { x, y, width, height } = firstImage.bbox;
    if (
      typeof x === 'number' &&
      typeof y === 'number' &&
      typeof width === 'number' &&
      typeof height === 'number'
    ) {
      return { x, y, width, height };
    }
  }

  // Fall back to step output.
  const out = step.output as { bbox?: BBox } | undefined;
  if (out?.bbox) {
    const { x, y, width, height } = out.bbox;
    if (
      typeof x === 'number' &&
      typeof y === 'number' &&
      typeof width === 'number' &&
      typeof height === 'number'
    ) {
      return { x, y, width, height };
    }
  }

  return null;
}

/**
 * Count the number of scatter arms recorded in a run for a given scatter node
 * and its template subgraph.
 *
 * The executor records per-arm step keys as `<nodeId>:N` — this may appear on
 * the scatter node itself (if the executor emits `scatter:1`, `scatter:2`, etc.)
 * OR on the downstream template nodes (`crop:1`, `crop:2`, etc.). We take the
 * maximum N across all candidate node ids.
 */
function countScatterArms(
  run: PipelineRun,
  scatterNodeId: string,
  templateNodeIds: string[],
): number {
  const candidateIds = new Set([scatterNodeId, ...templateNodeIds]);
  let count = 0;
  for (const key of Object.keys(run.steps)) {
    const match = /^(.+):(\d+)$/.exec(key);
    if (match && candidateIds.has(match[1])) {
      const suffix = match[2];
      // Fix 4 (nested-scatter): reject dotted arm suffixes (e.g. "2.1") —
      // those belong to a nested scatter's own freeze pass, not this one.
      // Counting them here would inflate armCount and cause double-counting.
      if (suffix.includes('.')) continue;
      count = Math.max(count, parseInt(suffix, 10));
    }
  }
  return count;
}

/**
 * Given a scatter node, collect all template node ids that are reachable
 * from the scatter's output handle (via BFS on the edge graph). These are
 * the nodes that need to be cloned per arm.
 *
 * Stops at any node whose type is NOT in the set of scatter-arm node types
 * (trigger, image-source). In practice we gather everything downstream of
 * the scatter until no more edges exist. We use edges only — no type filtering
 * needed; the scatter output is the natural boundary.
 */
function collectTemplateSubgraph(
  scatterNodeId: string,
  nodes: PipelineNode[],
  edges: PipelineEdge[],
): { templateNodes: PipelineNode[]; templateEdges: PipelineEdge[] } {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // BFS from scatter output.
  const visited = new Set<string>();
  const queue: string[] = [];

  for (const edge of edges) {
    if (edge.source === scatterNodeId) {
      const target = edge.target;
      if (!visited.has(target)) {
        visited.add(target);
        queue.push(target);
      }
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.source === current) {
        const target = edge.target;
        if (!visited.has(target)) {
          visited.add(target);
          queue.push(target);
        }
      }
    }
  }

  const templateNodes = nodes.filter((n) => visited.has(n.id));
  const templateEdges = edges.filter(
    (e) => visited.has(e.source) && visited.has(e.target),
  );

  return { templateNodes, templateEdges };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Mint a new PipelineDefinition from `currentDef` that replaces each Scatter
 * with N parallel, deterministic arm branches. Each arm's CropNode receives
 * a hardcoded `bbox` field from the corresponding step record in `latestRun`.
 *
 * Returns a fresh definition object. `currentDef` is not mutated.
 */
export function freezeRunIntoDefinition(
  currentDef: PipelineDefinition,
  latestRun: PipelineRun,
  warnings?: string[],
): PipelineDefinition {
  const scatterNodes = currentDef.nodes.filter((n) => n.type === 'scatter');

  // If there are no scatter nodes, produce a shallow copy with `frozenFromRunId`
  // as a convenience marker but otherwise unchanged.
  if (scatterNodes.length === 0) {
    return {
      ...currentDef,
      id: genId(),
      name: `${currentDef.name} (frozen)`,
      version: 1,
      status: 'draft',
      publishedVersion: undefined,
      publishedSnapshot: undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      frozenFromRunId: latestRun.id,
    } as PipelineDefinition & { frozenFromRunId: string };
  }

  // IDs of all scatter nodes and their template subgraphs.
  const scatterIds = new Set(scatterNodes.map((n) => n.id));

  // Collect all template node ids (downstream of any scatter).
  const allTemplateNodeIds = new Set<string>();
  for (const scatter of scatterNodes) {
    const { templateNodes } = collectTemplateSubgraph(
      scatter.id,
      currentDef.nodes,
      currentDef.edges,
    );
    for (const n of templateNodes) allTemplateNodeIds.add(n.id);
  }

  // Non-scatter, non-template nodes are copied verbatim.
  const baseNodes: PipelineNode[] = currentDef.nodes.filter(
    (n) => !scatterIds.has(n.id) && !allTemplateNodeIds.has(n.id),
  );

  // Base edges: those that connect only base nodes.
  const baseNodeIds = new Set(baseNodes.map((n) => n.id));
  const baseEdges: PipelineEdge[] = currentDef.edges.filter(
    (e) => baseNodeIds.has(e.source) && baseNodeIds.has(e.target),
  );

  // For each scatter, expand into N parallel arm copies.
  const expandedNodes: PipelineNode[] = [];
  const expandedEdges: PipelineEdge[] = [];

  for (const scatter of scatterNodes) {
    const { templateNodes, templateEdges } = collectTemplateSubgraph(
      scatter.id,
      currentDef.nodes,
      currentDef.edges,
    );

    const armCount = countScatterArms(
      latestRun,
      scatter.id,
      templateNodes.map((n) => n.id),
    );
    if (armCount === 0) continue;

    // Find the scatter's upstream parent(s) so we can wire the clones directly.
    const upstreamEdges = currentDef.edges.filter((e) => e.target === scatter.id);

    // Horizontal spread: each arm is offset by armSpacingX from the scatter position.
    const scatterX = scatter.position.x;
    const scatterY = scatter.position.y;
    const armSpacingX = 240;
    const armSpacingY = 200;

    for (let armIdx = 1; armIdx <= armCount; armIdx++) {
      // Fix 3 (missing-arm guard): pre-check all crop nodes in this arm.
      // If any image:crop template node is missing its step record or has a
      // malformed bbox, skip the entire arm — emitting a CropNode without
      // bbox/bboxPath would cause ImageCropStepHandler to fail at runtime.
      let armHasMissingBbox = false;
      for (const n of templateNodes) {
        if (n.type === 'image:crop') {
          const armBbox = extractArmBbox(latestRun, n.id, armIdx);
          if (armBbox === null) {
            const msg = `[freezeRun] arm ${armIdx} skipped — bbox missing for node "${n.id}:${armIdx}"`;
            // eslint-disable-next-line no-console
            console.warn(msg);
            if (warnings) warnings.push(msg);
            armHasMissingBbox = true;
            break;
          }
        }
      }
      if (armHasMissingBbox) continue;

      // Build an idMap for this arm: old node id → new node id.
      const idMap = new Map<string, string>();
      for (const n of templateNodes) {
        idMap.set(n.id, genId());
      }

      // Clone template nodes, adjusting positions.
      const armOffsetX = (armIdx - 1) * armSpacingX;
      const armOffsetY = (armIdx - 1) * armSpacingY;

      for (const n of templateNodes) {
        const newId = idMap.get(n.id)!;
        const bbox = n.type === 'image:crop'
          ? extractArmBbox(latestRun, n.id, armIdx)
          : null;

        let newData = { ...n.data };
        if (n.type === 'image:crop' && bbox) {
          // Bake the bbox and clear bboxPath so the handler uses the literal.
          const cropData = newData as ImageCropNodeData;
          newData = {
            ...cropData,
            bbox,
            bboxPath: undefined,
          } as ImageCropNodeData;
        }

        expandedNodes.push({
          ...n,
          id: newId,
          position: {
            x: n.position.x + armOffsetX,
            y: n.position.y + armOffsetY,
          },
          data: newData,
        });
      }

      // Clone internal template edges (both ends are inside the template).
      for (const e of templateEdges) {
        expandedEdges.push({
          ...e,
          id: genId(),
          source: idMap.get(e.source) ?? e.source,
          target: idMap.get(e.target) ?? e.target,
        });
      }

      // Wire the scatter's upstream parents directly to the first template node
      // in each arm (the node the scatter's out handle originally connected to).
      const scatterOutEdges = currentDef.edges.filter(
        (e) => e.source === scatter.id,
      );
      for (const se of scatterOutEdges) {
        // The scatter had one out edge pointing to the first template node.
        const firstTemplateNewId = idMap.get(se.target);
        if (!firstTemplateNewId) continue;
        for (const ue of upstreamEdges) {
          expandedEdges.push({
            id: genId(),
            source: ue.source,
            sourceHandle: ue.sourceHandle,
            target: firstTemplateNewId,
            targetHandle: se.targetHandle,
          });
        }
      }

      // Adjust arm y-position by armSpacingY — place scatterX+armSpacingX
      // as starting point so they spread to the right of the scatter.
      void scatterX;
      void scatterY;
    }
  }

  const frozenId = genId();
  const now = new Date().toISOString();

  return {
    ...currentDef,
    id: frozenId,
    name: `${currentDef.name} (frozen)`,
    version: 1,
    status: 'draft',
    publishedVersion: undefined,
    publishedSnapshot: undefined,
    nodes: [...baseNodes, ...expandedNodes],
    edges: [...baseEdges, ...expandedEdges],
    createdAt: now,
    updatedAt: now,
    // `frozenFromRunId` is stored as an opaque extra field — the server
    // accepts `{ id: string; [key: string]: unknown }` so this survives round-trips.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    frozenFromRunId: latestRun.id,
  } as PipelineDefinition & { frozenFromRunId: string };
}
