// useDeckPresence — who else has this presentation open, and which slide each
// of them is on.
//
// Rides the gateway presence service through realtime-modules
// `usePresence('doc:<documentId>', { join: true })`: this tab is present on the
// document channel while the editor is mounted, and its selected slide is
// presence metadata (`deckSlide: { documentId, slideId }`). Nothing is stored;
// it is live state only.
//
// ## One entry per socket
//
// The gateway keeps ONE presence entry per socket and every `set` replaces it
// whole. The app's chat presence (`general`) shares it, so both go through the
// library's shared entry (`presenceEntry.ts`, realtime-modules 0.82.0): each
// frame carries both channels and the merged metadata. Leaving the editor
// clears `deckSlide` and takes the socket out of `doc:<id>` (peers are told).
//
// ## Two gateway replicas
//
// The roster a subscriber gets on join is the gateway's merged view (its
// in-memory map unioned with the cluster presence registry,
// `presence-service.ts` `_mergedChannelPresence`), and each later `set`/leave
// is published on `presence:doc:<id>` through the Redis relay, so a viewer on
// the other replica sees joins, slide moves and leaves. A socket that dies is
// announced `offline` by the node that held it.

import { useEffect, useMemo } from 'react';
import { usePresence, useGateway, type PresenceEntry } from '@connorhoehn/realtime-modules/client';
import type { PresenceUser } from '@connorhoehn/ui-components/shared';

export interface DeckPresenceViewer extends PresenceUser {
  /** The slide this person has selected, when they said. */
  slideId?: string;
  /** They have unsaved edits to this deck open in the editor (NFR #7). */
  editing?: boolean;
  clientId: string;
}

export interface DeckPresence {
  /** Everyone else on the deck, one per person (their most recent tab). */
  viewers: DeckPresenceViewer[];
  /** Slide id → the people on it, for the filmstrip. */
  slideViewers: Record<string, DeckPresenceViewer[]>;
  /** I have unsaved edits to this deck in another tab (only the owner edits a deck today). */
  editingElsewhere?: boolean;
}

export const deckPresenceChannel = (documentId: string) => `doc:${documentId}`;

interface DeckSlideMeta { documentId?: unknown; slideId?: unknown }
interface DeckEditingMeta { documentId?: unknown }

/** The roster as viewers: others only, one per person, newest entry wins. */
export function deckViewersOf(
  roster: readonly PresenceEntry[],
  documentId: string,
  ownClientId: string | null,
  slideTitle: (slideId: string) => string | undefined = () => undefined,
): DeckPresenceViewer[] {
  const own = roster.find((entry) => entry.clientId === ownClientId);
  const ownUserId = typeof own?.metadata?.userId === 'string' ? own.metadata.userId : null;
  const byPerson = new Map<string, { entry: PresenceEntry; viewer: DeckPresenceViewer }>();
  for (const entry of roster) {
    if (entry.clientId === ownClientId || entry.status === 'offline') continue;
    const meta = entry.metadata ?? {};
    const userId = typeof meta.userId === 'string' && meta.userId ? meta.userId : null;
    if (userId && userId === ownUserId) continue; // my other tab
    const id = userId ?? entry.clientId;
    const deck = meta.deckSlide as DeckSlideMeta | undefined;
    const slideId = deck && deck.documentId === documentId && typeof deck.slideId === 'string' ? deck.slideId : undefined;
    const title = slideId ? slideTitle(slideId) : undefined;
    const editing = (meta.deckEditing as DeckEditingMeta | undefined)?.documentId === documentId;
    const viewer: DeckPresenceViewer = {
      id,
      clientId: entry.clientId,
      name: typeof meta.displayName === 'string' && meta.displayName ? meta.displayName : 'Someone',
      ...(typeof meta.avatarUrl === 'string' && meta.avatarUrl ? { avatarUrl: meta.avatarUrl } : {}),
      ...(entry.status === 'away' ? { idle: true } : {}),
      detail: editing ? 'editing this deck' : slideId ? 'on this deck' : 'viewing this deck',
      ...(title ? { location: title } : {}),
      ...(slideId ? { slideId } : {}),
      ...(editing ? { editing: true } : {}),
    };
    const seen = byPerson.get(id);
    if (!seen || String(entry.lastSeen ?? entry.timestamp) > String(seen.entry.lastSeen ?? seen.entry.timestamp)) {
      byPerson.set(id, { entry, viewer });
    }
  }
  return [...byPerson.values()].map(({ viewer }) => viewer).sort((a, b) => a.name.localeCompare(b.name));
}

/** My other tabs (same user, another socket) with unsaved edits to this deck. */
export function editingInMyOtherTab(roster: readonly PresenceEntry[], documentId: string, ownClientId: string | null): boolean {
  const own = roster.find((entry) => entry.clientId === ownClientId);
  const ownUserId = typeof own?.metadata?.userId === 'string' ? own.metadata.userId : null;
  if (!ownUserId) return false;
  return roster.some((entry) => entry.clientId !== ownClientId && entry.status !== 'offline'
    && entry.metadata?.userId === ownUserId
    && (entry.metadata?.deckEditing as DeckEditingMeta | undefined)?.documentId === documentId);
}

export function useDeckPresence(options: {
  documentId: string;
  selectedSlideId: string | null;
  /** "Slide 3 · Delivery", for the byline card. */
  slideTitle?: (slideId: string) => string | undefined;
  /** This tab has unsaved edits — peers' Save warns while it does. */
  editing?: boolean;
}): DeckPresence {
  const { documentId, selectedSlideId, slideTitle, editing = false } = options;
  const { clientId } = useGateway();
  const { roster, updateMetadata } = usePresence(deckPresenceChannel(documentId), { join: true });

  // Say which slide is on this tab's stage; take it back when the editor goes.
  useEffect(() => {
    updateMetadata({ deckSlide: selectedSlideId ? { documentId, slideId: selectedSlideId } : null });
  }, [documentId, selectedSlideId, updateMetadata]);
  useEffect(() => {
    updateMetadata({ deckEditing: editing ? { documentId } : null });
  }, [documentId, editing, updateMetadata]);
  useEffect(() => () => updateMetadata({ deckSlide: null, deckEditing: null }), [updateMetadata]);

  return useMemo(() => {
    const viewers = deckViewersOf(roster, documentId, clientId ?? null, slideTitle);
    const slideViewers: Record<string, DeckPresenceViewer[]> = {};
    for (const viewer of viewers) {
      if (viewer.slideId) (slideViewers[viewer.slideId] ??= []).push(viewer);
    }
    return { viewers, slideViewers, ...(editingInMyOtherTab(roster, documentId, clientId ?? null) ? { editingElsewhere: true } : {}) };
  }, [roster, documentId, clientId, slideTitle]);
}

/**
 * `useDeckPresence` as a render-nothing component, so a page can mount it only
 * where a gateway exists (tests and embeds have none) and receive the result.
 */
export function DeckPresenceSource(props: {
  documentId: string;
  selectedSlideId: string | null;
  slideTitle?: (slideId: string) => string | undefined;
  editing?: boolean;
  onChange: (presence: DeckPresence) => void;
}): null {
  const presence = useDeckPresence(props);
  const { onChange } = props;
  useEffect(() => { onChange(presence); }, [presence, onChange]);
  useEffect(() => () => onChange(EMPTY_DECK_PRESENCE), [onChange]);
  return null;
}

export const EMPTY_DECK_PRESENCE: DeckPresence = { viewers: [], slideViewers: {} };
