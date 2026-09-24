// frontend/src/work-graph/nodeRoutes.ts
//
// The route an authorized `view-document` / `view-run` exchange answers for a
// node, asked once per signed-in viewer and shared by
// every caller: the pane's presence channel, the deck pane's document reads
// and the SOURCES USED rows all need the same answer, and reopening a pane
// used to ask again every time (NFR #207: a warm reopen cost one exchange).
//
// Held per signed-in viewer (the bearer, when the caller has it), so a
// panel that re-creates its API client on mount still finds what it asked.
//
// A refusal (403/404, or an answer that is not a route) is remembered as
// `null` — asking again changes nothing until the graph itself changes. A
// failure (network, 5xx) is not remembered, so the next caller asks again.

import { WorkGraphApiError, type WorkGraphApiClient } from './api';

type ExchangeApi = Pick<WorkGraphApiClient, 'exchangeAction'>;
export type RouteCapability = 'view-document' | 'view-run';

const byApi = new WeakMap<ExchangeApi, Map<string, Promise<string | null>>>();
const byViewer = new Map<string, Map<string, Promise<string | null>>>();
/** Viewers held at once; the oldest is dropped past this (a sign-out/sign-in cycle). */
const MAX_VIEWERS = 4;

function heldFor(api: ExchangeApi, viewer: string | null | undefined): Map<string, Promise<string | null>> {
  if (!viewer) {
    let held = byApi.get(api);
    if (!held) { held = new Map(); byApi.set(api, held); }
    return held;
  }
  let held = byViewer.get(viewer);
  if (!held) {
    held = new Map();
    byViewer.set(viewer, held);
    while (byViewer.size > MAX_VIEWERS) byViewer.delete(byViewer.keys().next().value as string);
  }
  return held;
}

/** The exchanged route's path, or `null` when the viewer is refused. */
export function exchangeNodeRoute(
  api: ExchangeApi,
  nodeId: string,
  capability: RouteCapability,
  viewer?: string | null,
): Promise<string | null> {
  const held = heldFor(api, viewer);
  const key = `${capability}\u0000${nodeId}`;
  const cached = held.get(key);
  if (cached) return cached;
  const asked = api.exchangeAction({ target: { kind: 'node', id: nodeId }, capability })
    .then((action) => (action.kind === 'route' ? action.path : null))
    .catch((error: unknown) => {
      if (error instanceof WorkGraphApiError && (error.status === 403 || error.status === 404)) return null;
      held.delete(key);
      throw error;
    });
  held.set(key, asked);
  return asked;
}
