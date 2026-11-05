// usePipelinePresence — who else has a pipeline open in the editor, for the
// editor's byline and for the directory's rows.
//
// Rides the gateway presence service through realtime-modules
// `usePresence(channel, { join: true })`, the way `useDeckPresence` does for
// a deck. Two channels, one socket entry:
//
// - `pipeline:<id>` — the editor is present here while mounted. Its roster is
//   the editor's byline (everyone else on THIS pipeline).
// - `pipelines` — the directory hub. The editor is present here too, and says
//   which pipeline it is on as metadata (`pipelineEditing: { pipelineId }`);
//   the directory only SUBSCRIBES (it is not present — a reader of the list
//   is nobody's business) and groups the roster by that field, one
//   subscription for the whole list instead of one per row.
//
// Nothing is stored; it is live state only.
//
// ## One entry per socket
//
// The gateway keeps ONE presence entry per socket and every `set` replaces it
// whole. The app's chat presence (`general`) and an open deck share it, so
// both channels go through the library's shared entry (`presenceEntry.ts`,
// realtime-modules 0.82.0): each frame carries every joined channel and the
// merged metadata. Leaving the editor clears `pipelineEditing` and takes the
// socket out of both channels (peers are told).
//
// ## Two gateway replicas
//
// The roster a subscriber gets on join is the gateway's merged view (its
// in-memory map unioned with the cluster presence registry,
// `presence-service.ts` `_mergedChannelPresence`, replicated between pods by
// `cluster/presence-registry-sync.ts`), and each later `set`/leave is
// published on `presence:<channel>` through the Redis relay, so a directory
// reader on pod A sees an editor on pod B join, and leave. A socket that dies
// is announced `offline` by the node that held it.

import { useEffect, useMemo } from 'react';
import { usePresence, useGateway, type PresenceEntry } from '@connorhoehn/realtime-modules/client';
import type { PresenceUser } from '@connorhoehn/ui-components/shared';

export interface PipelineEditorViewer extends PresenceUser {
  clientId: string;
  /** The pipeline this person has open, from the hub roster. */
  pipelineId?: string;
}

/** Editors per pipeline id, from the hub roster; others only. */
export type PipelinesDirectoryPresence = Record<string, PipelineEditorViewer[]>;

export const pipelinePresenceChannel = (pipelineId: string) => `pipeline:${pipelineId}`;
/** The directory hub: every open editor is present here and names its pipeline. */
export const PIPELINES_PRESENCE_HUB = 'pipelines';
/** Metadata key an editor sets on the shared entry while a pipeline is open. */
export const PIPELINE_EDITING_KEY = 'pipelineEditing';

export const EMPTY_PIPELINE_PRESENCE: PipelineEditorViewer[] = [];
export const EMPTY_DIRECTORY_PRESENCE: PipelinesDirectoryPresence = {};

interface PipelineEditingMeta { pipelineId?: unknown }

function pipelineIdOf(entry: PresenceEntry): string | undefined {
  const meta = (entry.metadata ?? {})[PIPELINE_EDITING_KEY] as PipelineEditingMeta | undefined;
  return meta && typeof meta.pipelineId === 'string' && meta.pipelineId ? meta.pipelineId : undefined;
}

/**
 * The roster as viewers: others only, one per person, newest entry wins.
 * With `pipelineId` set, only the people whose entry names that pipeline
 * (the editor byline reads its own channel, where every entry does).
 * `ownUserId` is who I am when my own socket has no entry in this roster —
 * the directory only subscribes, so my editor tab would otherwise be "someone".
 */
export function pipelineEditorsOf(
  roster: readonly PresenceEntry[],
  ownClientId: string | null,
  pipelineId?: string,
  ownUserId: string | null = null,
): PipelineEditorViewer[] {
  const own = roster.find((entry) => entry.clientId === ownClientId);
  const ownUser = (typeof own?.metadata?.userId === 'string' && own.metadata.userId) || ownUserId || null;
  const byPerson = new Map<string, { entry: PresenceEntry; viewer: PipelineEditorViewer }>();
  for (const entry of roster) {
    if (entry.clientId === ownClientId || entry.status === 'offline') continue;
    const meta = entry.metadata ?? {};
    const userId = typeof meta.userId === 'string' && meta.userId ? meta.userId : null;
    if (userId && userId === ownUser) continue; // my other tab
    const onPipeline = pipelineIdOf(entry);
    if (pipelineId && onPipeline !== undefined && onPipeline !== pipelineId) continue;
    const id = userId ?? entry.clientId;
    const viewer: PipelineEditorViewer = {
      id,
      clientId: entry.clientId,
      name: typeof meta.displayName === 'string' && meta.displayName ? meta.displayName : 'Someone',
      ...(typeof meta.avatarUrl === 'string' && meta.avatarUrl ? { avatarUrl: meta.avatarUrl } : {}),
      ...(entry.status === 'away' ? { idle: true } : {}),
      detail: 'editing this pipeline',
      ...(onPipeline ? { pipelineId: onPipeline } : {}),
    };
    const seen = byPerson.get(id);
    if (!seen || String(entry.lastSeen ?? entry.timestamp) > String(seen.entry.lastSeen ?? seen.entry.timestamp)) {
      byPerson.set(id, { entry, viewer });
    }
  }
  return [...byPerson.values()].map(({ viewer }) => viewer).sort((a, b) => a.name.localeCompare(b.name));
}

/** The hub roster grouped by the pipeline each person has open. */
export function directoryPresenceOf(
  roster: readonly PresenceEntry[],
  ownClientId: string | null,
  ownUserId: string | null = null,
): PipelinesDirectoryPresence {
  const out: PipelinesDirectoryPresence = {};
  for (const viewer of pipelineEditorsOf(roster, ownClientId, undefined, ownUserId)) {
    if (viewer.pipelineId) (out[viewer.pipelineId] ??= []).push(viewer);
  }
  return out;
}

/** In the editor: be present on the pipeline and on the hub; read the byline. */
export function usePipelinePresence(pipelineId: string, ownUserId: string | null = null): PipelineEditorViewer[] {
  const { clientId } = useGateway();
  const { roster } = usePresence(pipelinePresenceChannel(pipelineId), { join: true });
  const hub = usePresence(PIPELINES_PRESENCE_HUB, { join: true });
  const { updateMetadata } = hub;

  // Say which pipeline is open on this tab; take it back when the editor goes.
  useEffect(() => {
    updateMetadata({ [PIPELINE_EDITING_KEY]: { pipelineId } });
  }, [pipelineId, updateMetadata]);
  useEffect(() => () => updateMetadata({ [PIPELINE_EDITING_KEY]: null }), [updateMetadata]);

  return useMemo(() => pipelineEditorsOf(roster, clientId ?? null, pipelineId, ownUserId), [roster, clientId, pipelineId, ownUserId]);
}

/** In the directory: subscribe to the hub (not present); editors by pipeline. */
export function usePipelinesDirectoryPresence(ownUserId: string | null = null): PipelinesDirectoryPresence {
  const { clientId } = useGateway();
  const { roster } = usePresence(PIPELINES_PRESENCE_HUB);
  return useMemo(() => directoryPresenceOf(roster, clientId ?? null, ownUserId), [roster, clientId, ownUserId]);
}

/**
 * `usePipelinePresence` as a render-nothing component, so a page can mount it
 * only where a gateway exists (tests and embeds have none) and receive the result.
 */
export function PipelinePresenceSource(props: {
  pipelineId: string;
  /** My user id, so my own other tabs are never "someone else". */
  ownUserId?: string | null;
  onChange: (viewers: PipelineEditorViewer[]) => void;
}): null {
  const viewers = usePipelinePresence(props.pipelineId, props.ownUserId ?? null);
  const { onChange } = props;
  useEffect(() => { onChange(viewers); }, [viewers, onChange]);
  useEffect(() => () => onChange(EMPTY_PIPELINE_PRESENCE), [onChange]);
  return null;
}

/** `usePipelinesDirectoryPresence` as a render-nothing component, same reason. */
export function PipelinesDirectoryPresenceSource(props: {
  /** My user id: the directory is not present in the hub, so the roster cannot say who I am. */
  ownUserId?: string | null;
  onChange: (presence: PipelinesDirectoryPresence) => void;
}): null {
  const presence = usePipelinesDirectoryPresence(props.ownUserId ?? null);
  const { onChange } = props;
  useEffect(() => { onChange(presence); }, [presence, onChange]);
  useEffect(() => () => onChange(EMPTY_DIRECTORY_PRESENCE), [onChange]);
  return null;
}
