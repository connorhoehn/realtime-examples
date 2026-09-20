import type {
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphActionResponse,
  WorkGraphCapability,
  WorkGraphSelection,
} from './contracts';

export type WorkGraphDrilldownDestination =
  | { kind: 'route'; path: string }
  | { kind: 'source-session'; path: string; sessionId: string; expiresAt: string };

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

function isExactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Reflect.ownKeys(value);
  return actual.length === keys.length
    && actual.every((key) => typeof key === 'string' && keys.includes(key));
}

/** Root-relative only: protocol-relative URLs, browser-normalized backslashes, query strings, and fragments are rejected. */
export function isSafeWorkGraphActionPath(value: unknown): value is string {
  return typeof value === 'string'
    && value.startsWith('/')
    && !value.startsWith('//')
    && !value.includes('\\')
    && !value.includes('?')
    && !value.includes('#');
}

/** Validate the action exchange at the trust boundary before navigation. */
export function parseWorkGraphActionResponse(
  value: unknown,
  requestedCapability: WorkGraphCapability,
): WorkGraphActionResponse | null {
  if (isExactRecord(value, ['kind', 'capability', 'path'])) {
    return value.kind === 'route'
      && value.capability === requestedCapability
      && isSafeWorkGraphActionPath(value.path)
      ? value as WorkGraphActionResponse
      : null;
  }
  if (isExactRecord(value, ['kind', 'capability', 'sessionId', 'connectPath', 'expiresAt'])) {
    return value.kind === 'source-session'
      && value.capability === requestedCapability
      && (requestedCapability === 'observe-terminal' || requestedCapability === 'control-terminal')
      && typeof value.sessionId === 'string'
      && value.sessionId.length > 0
      && isSafeWorkGraphActionPath(value.connectPath)
      && typeof value.expiresAt === 'string'
      && value.expiresAt.length > 0
      ? value as WorkGraphActionResponse
      : null;
  }
  return null;
}

/** Turns a verified exchange response into the host router's navigation input. */
export function workGraphDrilldownDestination(
  action: WorkGraphActionResponse,
  explicitlyRequestedCapability?: WorkGraphCapability,
): WorkGraphDrilldownDestination | null {
  if (action.capability === 'control-terminal' && explicitlyRequestedCapability !== 'control-terminal') return null;
  if (action.kind === 'route') return { kind: 'route', path: action.path };
  if (action.capability !== 'observe-terminal' && action.capability !== 'control-terminal') return null;
  return {
    kind: 'source-session',
    path: action.connectPath,
    sessionId: action.sessionId,
    expiresAt: action.expiresAt,
  };
}
