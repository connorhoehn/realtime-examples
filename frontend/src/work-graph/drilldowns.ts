import type {
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphCapability,
  WorkGraphSelection,
} from './contracts';

const preferredNodeCapability: Partial<Record<ViewerWorkNode['kind'], WorkGraphCapability>> = {
  document: 'view-document',
  conversation: 'join-conversation',
  meeting: 'join-meeting',
  transcript: 'view-transcript',
  run: 'view-run',
  terminal: 'observe-terminal',
};

/**
 * Returns only a capability already approved by the server for this viewer.
 * Terminal selection prefers observe and never escalates to control.
 */
export function authorizedOpenCapability(
  selection: Exclude<WorkGraphSelection, null>,
  nodes: readonly ViewerWorkNode[],
  edges: readonly ViewerWorkEdge[],
): WorkGraphCapability | null {
  if (selection.kind === 'edge') {
    const edge = edges.find((candidate) => candidate.id === selection.id);
    return edge?.capabilities.find((capability) => capability !== 'control-terminal' && capability !== 'dispatch-run') ?? null;
  }
  const node = nodes.find((candidate) => candidate.id === selection.id);
  if (!node) return null;
  const preferred = preferredNodeCapability[node.kind];
  return preferred && node.capabilities.includes(preferred) ? preferred : null;
}
