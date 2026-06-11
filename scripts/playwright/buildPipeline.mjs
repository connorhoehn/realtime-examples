// scripts/playwright/buildPipeline.mjs
//
// Build a pipeline definition programmatically with PROPER connectors and a
// clean layout, then persist it via the platform-api REST endpoint.
//
// WHY THIS EXISTS
// ---------------
// Driving the React Flow canvas with synthetic Playwright events to "draw" a
// pipeline does not work reliably:
//   * Dragging palette items drops ISOLATED nodes at the cursor — they overlap
//     and there are no edges between them.
//   * Synthetic handle-to-handle drags don't engage xyflow's d3-drag connection
//     system, so no edges are created (this is what scripts/playwright/
//     rfConnect.js tried to hack around — prefer this builder instead).
//
// The robust approach is to NOT simulate the UI at all: construct the
// definition object (nodes + edges + positions) and PUT it, exactly like the
// built-in templates do (frontend/src/components/pipelines/templates/). The
// canvas then renders correct connectors and a tidy layout on load.
//
// LAYOUT
// ------
// Positions are computed with the same BFS-layered algorithm the in-app
// "auto-arrange" toolbar button uses (frontend/.../canvas/autoArrange.ts):
// depth 0 = trigger, each depth is a column to the right, siblings stack
// vertically. Orphan (unconnected) nodes get their own column on the far
// right so they're findable rather than piled on top of the graph.
//
// EDGES
// -----
// Pipeline edges use sourceHandle:'out' / targetHandle:'in' (confirmed against
// live definitions). Every edge needs a stable id.
//
// USAGE (inside an MCP Playwright run, or any Playwright `page`)
// -------------------------------------------------------------
//   import { buildPipelineInPage } from './scripts/playwright/buildPipeline.mjs';
//   await buildPipelineInPage(page, {
//     name: 'Generate → Upscale → Sharpen',
//     nodes: [
//       { type: 'trigger' },
//       { type: 'image:generate', data: { prompt: 'a red sailboat', width: 512, height: 512 } },
//       { type: 'image:upscale',  data: { maxEdge: 1024 } },
//       { type: 'image:sharpen',  data: { sigma: 1 } },
//     ],
//     // linear:true wires node[i] -> node[i+1]. Or pass explicit edges:[[0,1],[1,2]].
//     linear: true,
//   });
//
// The page must already be authenticated against platform-api (the local-dev
// SKIP_AUTH=true cookie session is enough — navigate to the app first).

// Minimal valid `data` per node type. Some node renderers read required
// string fields and crash on undefined (e.g. the trigger calls
// `triggerType.startsWith('document.')`), so passing bare `{type}` is NOT
// safe. These mirror frontend defaultNodeData() for the commonly-scripted
// types; the caller's `data` is shallow-merged on top. For a type not listed
// here, pass complete `data` in the spec.
// Source of truth: frontend/src/components/pipelines/context/PipelineEditorContext.tsx
export const NODE_DATA_DEFAULTS = {
  trigger: { triggerType: 'manual' },
  transform: { transformType: 'jsonpath', expression: '' },
  condition: { expression: '' },
  llm: {
    provider: 'bedrock',
    model: 'claude-sonnet-4-6',
    systemPrompt: 'You are a helpful assistant.',
    userPromptTemplate: '{{context.input}}',
    temperature: 0.7,
    maxTokens: 4096,
    streaming: true,
  },
  'image:generate': {
    prompt: '',
    model: 'amazon.titan-image-generator-v2:0',
    width: 512,
    height: 512,
    numImages: 1,
  },
  'image:upscale': { maxEdge: 1024 },
  'image:dimensions': { maxEdge: 1024 },
  'image:resize': { width: 512, fit: 'cover', withoutEnlargement: false },
  'image:sharpen': { sigma: 1 },
  'image:format-convert': { format: 'jpeg', quality: 80, stripMetadata: false },
  'image:transform': { operations: [{ op: 'rotate', degrees: 90 }] },
  'image:adjust-bw': { algorithm: 'luminosity', contrast: 1 },
  'image-source': {},
};

/**
 * Compute BFS-layered positions. Mirrors frontend autoArrange.ts so canvas
 * load and this builder agree.
 */
export function arrange(nodes, edges, opts = {}) {
  const layerSpacingX = opts.layerSpacingX ?? 280;
  const nodeSpacingY = opts.nodeSpacingY ?? 120;
  const startX = opts.startX ?? 40;
  const startY = opts.startY ?? 160;

  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (adj.has(e.source) && adj.has(e.target)) adj.get(e.source).push(e.target);
  }
  const triggerId = nodes
    .filter((n) => n.type === 'trigger')
    .map((n) => n.id)
    .sort()[0];

  const depth = new Map();
  if (triggerId !== undefined) {
    const q = [triggerId];
    depth.set(triggerId, 0);
    while (q.length) {
      const id = q.shift();
      const d = depth.get(id);
      for (const nx of adj.get(id) || []) {
        if (!depth.has(nx)) {
          depth.set(nx, d + 1);
          q.push(nx);
        }
      }
    }
  }

  const layers = new Map();
  let maxD = -1;
  for (const n of nodes) {
    const d = depth.get(n.id);
    if (d === undefined) continue;
    if (!layers.has(d)) layers.set(d, []);
    layers.get(d).push(n.id);
    if (d > maxD) maxD = d;
  }
  const orphans = nodes
    .filter((n) => !depth.has(n.id))
    .map((n) => n.id)
    .sort();
  if (orphans.length) layers.set(maxD >= 0 ? maxD + 1 : 0, orphans);

  const posById = new Map();
  for (const [d, ids] of [...layers.entries()].sort((a, b) => a[0] - b[0])) {
    ids.sort();
    const size = ids.length;
    const x = startX + d * layerSpacingX;
    ids.forEach((id, i) => posById.set(id, { x, y: startY + (i - size / 2) * nodeSpacingY }));
  }
  return posById;
}

/**
 * Assemble a complete PipelineDefinition from a node/edge spec.
 * Returns the definition object (not yet persisted).
 */
export function assembleDefinition(spec, idgen) {
  const newId = idgen ?? (() => globalThis.crypto.randomUUID());
  const nodes = spec.nodes.map((n) => ({
    id: n.id ?? newId(),
    type: n.type,
    position: { x: 0, y: 0 }, // overwritten by arrange()
    data: { type: n.type, ...(NODE_DATA_DEFAULTS[n.type] ?? {}), ...(n.data ?? {}) },
  }));

  let edgePairs = [];
  if (spec.linear) {
    for (let i = 0; i < nodes.length - 1; i++) edgePairs.push([i, i + 1]);
  } else if (Array.isArray(spec.edges)) {
    edgePairs = spec.edges;
  }
  const edges = edgePairs.map(([s, t]) => ({
    id: newId(),
    source: nodes[s].id,
    target: nodes[t].id,
    sourceHandle: 'out',
    targetHandle: 'in',
  }));

  const posById = arrange(nodes, edges);
  for (const n of nodes) {
    const p = posById.get(n.id);
    if (p) n.position = p;
  }

  const now = new Date().toISOString();
  return {
    id: spec.id ?? newId(),
    name: spec.name ?? 'Untitled pipeline',
    description: spec.description,
    tags: spec.tags ?? [],
    icon: spec.icon ?? '🎨',
    version: 1,
    status: 'draft',
    nodes,
    edges,
    createdAt: now,
    updatedAt: now,
    createdBy: spec.createdBy ?? 'builder',
  };
}

/**
 * Build + persist a pipeline by running the assembly inside the page context
 * (so it uses the page's authenticated fetch + same-origin base URL). Returns
 * the saved definition summary.
 *
 * @param {import('playwright').Page} page  An authenticated page on the app.
 * @param {object} spec  { id?, name, icon?, nodes:[{type,data?}], linear?|edges? }
 */
export async function buildPipelineInPage(page, spec) {
  // Pass the pure helpers' source into the page so there's a single source of
  // truth; the page evaluates them against its own crypto + fetch.
  const fnSource = [
    `const NODE_DATA_DEFAULTS = ${JSON.stringify(NODE_DATA_DEFAULTS)};`,
    arrange.toString(),
    assembleDefinition.toString(),
  ].join('\n');
  return page.evaluate(
    async ({ fnSource, spec }) => {
      // eslint-disable-next-line no-eval
      eval(fnSource); // defines arrange + assembleDefinition in this scope
      // eslint-disable-next-line no-undef
      const def = assembleDefinition(spec);
      const res = await fetch(`/api/pipelines/defs/${def.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(def),
      });
      if (!res.ok) return { error: res.status, id: def.id };
      const saved = await res.json();
      return {
        id: saved.id,
        name: saved.name,
        version: saved.version,
        nodeCount: saved.nodes.length,
        edgeCount: saved.edges.length,
      };
    },
    { fnSource, spec },
  );
}
