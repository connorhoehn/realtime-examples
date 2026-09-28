// pipeline-bridge/deck-revise-replay.ts
/**
 * NFR #29: last-state replay for a deck's revise channel.
 *
 * `pipeline:run:deck-revise:<documentId>` carried phases live only. A tab
 * that subscribed, reconnected or landed on another gateway replica while
 * a revise was running saw nothing until the next phase event, and one that
 * missed `completed` kept its "Generating…" up until the 60 s stale mark.
 *
 * Every replica hears every revise event (Redis relay or MQ), so each keeps
 * the latest one per document here — locally, and in the cache Redis the
 * replicas share, with a short TTL. A subscribe that is allowed onto the
 * channel gets that event straight after its `subscribed` ack, marked
 * `replay: true`, so the filmstrip shows the right phase at once and clears
 * when the last thing that happened was the end of the revise.
 *
 * Only the four revise kinds are kept (started, phase, completed, failed);
 * `revision-written` is a notice, not a state, and must not overwrite one.
 */

import type { RunMetaKv } from './run-access';

export const DECK_REVISE_RUN_PREFIX = 'deck-revise:';
const EVENT_PREFIX = 'pipeline.deck.revise.';
const KINDS = new Set(['started', 'phase', 'completed', 'failed']);

export interface DeckReviseLastEvent {
  eventType: string;
  payload: Record<string, any>;
  envelope?: { seq?: number; sourceNodeId?: string; emittedAt?: string; eventId?: string };
  /** Epoch ms when this replica heard it. */
  at: number;
}

const key = (documentId: string) => `pipeline:deck-revise:last:${documentId}`;

export function deckReviseDocumentOf(runId: unknown): string | null {
  return typeof runId === 'string' && runId.startsWith(DECK_REVISE_RUN_PREFIX) && runId.length > DECK_REVISE_RUN_PREFIX.length
    ? runId.slice(DECK_REVISE_RUN_PREFIX.length)
    : null;
}

export class DeckReviseLastEventStore {
  private readonly local = new Map<string, DeckReviseLastEvent>();

  constructor(
    private readonly kv: RunMetaKv | null = null,
    /** How long a last event is served for; a revise phase older than this is stale anyway. */
    readonly ttlSec = 60,
    private readonly capacity = 2_000,
    private readonly now: () => number = Date.now,
  ) {}

  get shared(): boolean {
    return !!this.kv;
  }

  /** Keep the event when it is a revise state; returns the document it belongs to. */
  observe(eventType: string, payload: Record<string, any>, envelope?: DeckReviseLastEvent['envelope']): string | null {
    if (typeof eventType !== 'string' || !eventType.startsWith(EVENT_PREFIX)) return null;
    if (!KINDS.has(eventType.slice(EVENT_PREFIX.length))) return null;
    const documentId = deckReviseDocumentOf(payload?.runId);
    if (!documentId) return null;
    const entry: DeckReviseLastEvent = { eventType, payload, ...(envelope ? { envelope } : {}), at: this.now() };
    this.local.delete(documentId);
    this.local.set(documentId, entry);
    if (this.local.size > this.capacity) {
      const oldest = this.local.keys().next().value;
      if (oldest !== undefined) this.local.delete(oldest);
    }
    if (this.kv && this.kv.isReady !== false) {
      this.kv.set(key(documentId), JSON.stringify(entry), { EX: this.ttlSec }).catch(() => {});
    }
    return documentId;
  }

  /** The latest revise event for a document, if one happened within the TTL; local first, then the cache Redis. */
  async get(documentId: string): Promise<DeckReviseLastEvent | null> {
    const hit = this.local.get(documentId);
    if (hit && !this._expired(hit)) return hit;
    if (hit) this.local.delete(documentId);
    if (!this.kv || this.kv.isReady === false) return null;
    try {
      const raw = await this.kv.get(key(documentId));
      if (!raw) return null;
      const entry = JSON.parse(raw) as DeckReviseLastEvent;
      if (!entry || typeof entry.eventType !== 'string' || this._expired(entry)) return null;
      this.local.set(documentId, entry);
      return entry;
    } catch {
      return null;
    }
  }

  private _expired(entry: DeckReviseLastEvent): boolean {
    return typeof entry.at !== 'number' || this.now() - entry.at > this.ttlSec * 1000;
  }
}
