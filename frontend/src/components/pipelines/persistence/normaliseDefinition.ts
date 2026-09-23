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

import type { PipelineDefinition, PipelineNode, NodeData, PipelineKind } from '../../../types/pipeline';
import { KIND_WORK_TYPE, isPipelineKind, isWorkType } from '@connorhoehn/realtime-modules/client';
import { topologicalNodeOrder } from '../canvas/topologicalNodeOrder';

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
  const meta = inferDirectoryMetadata(changed ? { ...def, nodes } : def);
  if (meta) changed = true;
  return changed ? { ...def, nodes, ...meta } : def;
}

// ---------------------------------------------------------------------------
// Directory metadata fallback (PLAN §2.3) — the client half.
//
// platform-api decorates every listed definition with `workType`, `kind` and
// `route` (`decorateDefinition`). A definition that arrived from the local
// cache, an import, or a platform that predates the fields has none, and the
// pipelines page would then file it under "Other" with a generic mark. The
// same inference here — explicit field wins, else by node types, else
// `workflow` — keeps an offline list grouped the way the live one is.
// ---------------------------------------------------------------------------

/** `kind` by node types, the rules platform-api uses; `workflow` when nothing matches. */
export function inferPipelineKind(def: Pick<PipelineDefinition, 'nodes' | 'kind'>): PipelineKind {
  if (isPipelineKind(def.kind)) return def.kind;
  const types = new Set<string>();
  for (const node of def.nodes ?? []) {
    const data = node.data as { type?: unknown; kind?: unknown } | undefined;
    if (typeof node.type === 'string') types.add(node.type);
    if (data && typeof data.type === 'string') types.add(data.type);
    if (data && typeof data.kind === 'string') types.add(data.kind);
  }
  const has = (re: RegExp) => [...types].some((t) => re.test(t));
  if (has(/^deck[.:]|presentation/i)) return 'presentation';
  if (has(/diagram/i)) return 'diagram';
  if (has(/^document[.:]|^doc[.:]|document-/i)) return 'document';
  if (has(/^agent$|devbox|agent[.:-]/i)) return 'agent';
  if (has(/recording|transcribe|captions/i)) return 'recording';
  if (has(/^call[.:]|^call$/i)) return 'call';
  if (has(/chat:read-history|summari[sz]e/i)) return 'conversation';
  if (has(/^media[.:]|^image[.:]|^media$|^image$/i)) return 'media';
  return 'workflow';
}

/**
 * Short step labels in topological order from the trigger: the node's
 * `shortLabel`, else `label`, else its type; a trigger shortens to its command
 * form; approval nodes read "Approval"; capped at six with "… +N".
 */
export function inferPipelineRoute(def: PipelineDefinition): string[] {
  const byId = new Map(def.nodes.map((n) => [n.id, n]));
  let order: string[];
  try {
    order = topologicalNodeOrder(def);
  } catch {
    order = def.nodes.map((n) => n.id);
  }
  const labels: string[] = [];
  for (const id of order) {
    const node = byId.get(id);
    if (!node) continue;
    const data = node.data as { type?: string; shortLabel?: string; label?: string; command?: string; triggerType?: string } | undefined;
    const type = data?.type ?? node.type;
    let label: string | undefined = data?.shortLabel || data?.label;
    if (type === 'trigger') {
      const command = data?.command ?? (label && label.startsWith('/') ? label.split(/\s+/)[0] : undefined);
      label = command ?? (data?.triggerType ? data.triggerType[0].toUpperCase() + data.triggerType.slice(1) : 'Trigger');
    } else if (type === 'approval') {
      label = 'Approval';
    } else if (!label) {
      label = String(type ?? 'Step').replace(/[._:-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
    }
    labels.push(label);
  }
  const MAX = 6;
  return labels.length > MAX ? [...labels.slice(0, MAX), `… +${labels.length - MAX}`] : labels;
}

/** The fields to add, or `null` when the definition already carries all three. */
function inferDirectoryMetadata(
  def: PipelineDefinition,
): Pick<PipelineDefinition, 'workType' | 'kind' | 'route'> | null {
  const needsKind = !isPipelineKind(def.kind);
  const needsWorkType = !isWorkType(def.workType);
  const needsRoute = !Array.isArray(def.route);
  if (!needsKind && !needsWorkType && !needsRoute) return null;
  const kind = inferPipelineKind(def);
  return {
    kind,
    workType: needsWorkType ? KIND_WORK_TYPE[kind] : def.workType,
    route: needsRoute ? inferPipelineRoute(def) : def.route,
  };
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
