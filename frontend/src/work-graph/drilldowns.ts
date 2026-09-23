import type {
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphActionResponse,
  WorkGraphCapability,
  WorkGraphSelection,
} from './contracts';
import { documentIdFromPath } from './sourceDocuments';

export type WorkGraphDrilldownDestination =
  | { kind: 'route'; path: string }
  | { kind: 'source-session'; path: string; sessionId: string; expiresAt: string };

/**
 * The exchange's target is the NODE, and only the node.
 *
 * `POST /api/work-graph/actions` validates its target as exactly `{kind, id}`
 * and rejects anything else with 400 — so sending the pane's selection
 * verbatim, revision and anchor included, failed every open from the artifact
 * pane. Which revision the reader is looking at is a client-side detail of
 * where to land, not part of the authorization question, so it is stripped
 * here and put back on the route by `workGraphDrilldownPath`.
 */
export function workGraphActionTarget(
  selection: Exclude<WorkGraphSelection, null>,
): { kind: 'node' | 'edge'; id: string } {
  return { kind: selection.kind, id: selection.id };
}

/**
 * The authorized route, deep-linked to the revision and anchor the reader had
 * open. The server's path is used exactly as validated (it can carry neither a
 * query nor a fragment); these are appended after that check, never before it.
 *
 * `asParam` is the current tab's `?as=` dev-identity override, when the
 * caller is on one. It is carried onto the destination for the same reason
 * every other in-app navigation does: identity here is per-tab sessionStorage
 * (`useAuth`'s `getDevIdentity`), not a server session, so a route reached
 * without it renders as whichever identity that tab already had — a
 * different, unrelated person if this navigation happens to land in a fresh
 * tab. Omitted when the caller has none, and never invented.
 */
export function workGraphDrilldownPath(
  path: string,
  selection: Exclude<WorkGraphSelection, null>,
  asParam?: string | null,
): string {
  const params = new URLSearchParams();
  if (selection.kind === 'node' && selection.revisionId) params.set('revision', selection.revisionId);
  if (selection.kind === 'node' && selection.anchorId) params.set('anchor', selection.anchorId);
  if (asParam) params.set('as', asParam);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * A `view-document` exchange has to land ON the document. `/documents` (the
 * bare explorer, no id) has been observed as this route's answer for a
 * document-kind node — a valid `isSafeWorkGraphActionPath` shape, so nothing
 * upstream rejects it — and taking it at face value opens the wrong page
 * with no visible error: the reader clicked "Open presentation", or a chat
 * message's work-graph reference card, and landed on an unrelated list.
 * Every other capability's route is trusted as returned; this only tightens
 * the one shape the host means to land on `/documents/<id>`.
 */
export function requireDocumentRoute(capability: WorkGraphCapability, path: string): void {
  if (capability === 'view-document' && !documentIdFromPath(path)) {
    throw new Error('That could not be opened.');
  }
}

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

/**
 * The run a `view-run` route names — `/pipelines/<pipelineId>/runs/<runId>`
 * — so a pane action that stops the run can call the run's own route without
 * the host ever reading a node id (they are opaque). Null for any other path.
 */
export function workGraphRunIdOfRoute(path: string): string | null {
  const match = /^\/pipelines\/[^/?#]+\/runs\/([^/?#]+)(?:[/?#]|$)/.exec(path);
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch { return null; }
}
