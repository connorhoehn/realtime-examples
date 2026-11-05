// WorkNodeViewers — who else has this Active Now node open (NFR #153).
//
// The node pane joins a presence channel scoped to the node and to the rule
// that lets someone see it; the gateway decides every subscribe, get and
// announce on that rule (`src/realtime-fanout/work-node-presence-access.ts`):
//
//   wgnode:<nodeId>:doc:<documentId>   document or deck  → document:read
//   wgnode:<nodeId>:run:<runId>        run / agent loop  → the run rule (#142)
//   wgnode:<nodeId>:graph:<personId>   anything else     → the work-graph grant
//
// The document and run ids come from the authorized `view-document` /
// `view-run` exchanges (the same ones Open makes), so a viewer who may not
// open the thing never learns its id — and never joins. A placeholder
// (restricted) node joins nothing.
//
// State is the gateway presence entry (realtime-modules `usePresence`, one
// entry per socket shared with chat presence); nothing is stored.

import { useEffect, useMemo, useState } from 'react';
import { useGatewayOptional, usePresence, type PresenceEntry } from '@connorhoehn/realtime-modules/client';
import { PresenceAvatars, type PresenceUser } from '@connorhoehn/ui-components/shared';
import type { WorkGraphApiClient } from './api';
import { isComputeNode } from './compute';
import type { ViewerWorkNode } from './contracts';
import { workGraphRunIdOfRoute } from './drilldowns';
import { documentIdFromPath } from './sourceDocuments';
import { exchangeNodeRoute } from './nodeRoutes';

const ID = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

/** The node's presence channel, or null when it cannot have one. */
export function workNodePresenceChannel(
  nodeId: string,
  rule: { documentId: string } | { runId: string } | { personId: string },
): string | null {
  const [kind, id] = 'documentId' in rule ? ['doc', rule.documentId] : 'runId' in rule ? ['run', rule.runId] : ['graph', rule.personId];
  return ID.test(nodeId) && ID.test(id) ? `wgnode:${nodeId}:${kind}:${id}` : null;
}

/** Everyone else on the channel, one per person (their newest entry). */
export function nodeViewersOf(roster: readonly PresenceEntry[], ownClientId: string | null): PresenceUser[] {
  const own = roster.find((entry) => entry.clientId === ownClientId);
  const ownUserId = typeof own?.metadata?.userId === 'string' ? own.metadata.userId : null;
  const byPerson = new Map<string, { at: string; viewer: PresenceUser }>();
  for (const entry of roster) {
    if (entry.clientId === ownClientId || entry.status === 'offline') continue;
    const meta = entry.metadata ?? {};
    const userId = typeof meta.userId === 'string' && meta.userId ? meta.userId : null;
    if (userId && userId === ownUserId) continue; // my other tab
    const id = userId ?? entry.clientId;
    const viewer: PresenceUser = {
      id,
      name: typeof meta.displayName === 'string' && meta.displayName ? meta.displayName : 'Someone',
      ...(typeof meta.avatarUrl === 'string' && meta.avatarUrl ? { avatarUrl: meta.avatarUrl } : {}),
      ...(entry.status === 'away' ? { idle: true } : {}),
      detail: 'viewing this',
    };
    const at = String(entry.lastSeen ?? entry.timestamp ?? '');
    const seen = byPerson.get(id);
    if (!seen || at > seen.at) byPerson.set(id, { at, viewer });
  }
  return [...byPerson.values()].map(({ viewer }) => viewer).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Which channel the open node's pane joins. A document's id and a run's id
 * come from the authorized exchange for that capability; anything else is
 * decided by the graph's own grant.
 */
export function useWorkNodePresenceChannel(options: {
  api: Pick<WorkGraphApiClient, 'exchangeAction'>;
  node: ViewerWorkNode | undefined;
  personId: string;
  /** The reader's bearer: the exchange is held per viewer, across panel mounts. */
  viewer?: string | null;
}): string | null {
  const { api, node, personId, viewer } = options;
  const nodeId = node?.id;
  const placeholder = !node || node.id.startsWith('wg_placeholder_');
  const isDocument = !placeholder && node.kind === 'document';
  const compute = !placeholder && isComputeNode(node);
  const capability = isDocument && node.capabilities.includes('view-document') ? 'view-document' : compute ? 'view-run' : null;
  const [resolved, setResolved] = useState<{ nodeId: string; id: string | null } | null>(null);

  useEffect(() => {
    if (!capability || !nodeId) return undefined;
    let live = true;
    // Shared with the deck pane and the source rows: a reopen asks nothing.
    exchangeNodeRoute(api, nodeId, capability, viewer)
      .then((path) => (!path ? null
        : capability === 'view-document' ? documentIdFromPath(path) : workGraphRunIdOfRoute(path)))
      .catch(() => null)
      .then((id) => { if (live) setResolved({ nodeId, id }); });
    return () => { live = false; };
  }, [api, nodeId, capability, viewer]);

  if (placeholder || !nodeId) return null;
  if (isDocument || compute) {
    const id = resolved?.nodeId === nodeId ? resolved.id : null;
    if (!id) return null;
    return workNodePresenceChannel(nodeId, isDocument ? { documentId: id } : { runId: id });
  }
  return workNodePresenceChannel(nodeId, { personId });
}

function Viewers({ channel }: { channel: string }) {
  const gateway = useGatewayOptional();
  const { roster } = usePresence(channel, { join: true });
  const viewers = useMemo(() => nodeViewersOf(roster, gateway?.clientId ?? null), [roster, gateway?.clientId]);
  if (viewers.length === 0) return null;
  return <PresenceAvatars users={viewers} maxVisible={3} size={24} />;
}

/**
 * The pane header's "who else is here". Mounts the presence subscription only
 * with a gateway and a channel; keyed by channel so a node change leaves the
 * old node's roster (peers are told) before joining the new one.
 */
export function WorkNodeViewers({ channel }: { channel: string | null }) {
  const gateway = useGatewayOptional();
  if (!gateway || !channel) return null;
  return <Viewers key={channel} channel={channel} />;
}
