// social-api/src/ingest/bootstrap.ts
//
// Bootstrap for the ingest engine. Wires up distributed-core primitives:
// - InMemoryBatchedQueue (sync tasks) + InMemoryBatchedQueue (ingest items)
// - InMemorySubscriber workers for processing queues
// - InMemoryIdempotentProducer for deduplicating re-syncs
// - DistributedSession for per-source sync locking
// - EventBus for progress events
// - InMemoryDeadLetterQueue for failed items
//
// Follows the composition-layer pattern from pipeline/bootstrap.ts but
// scoped to ingest concerns. Single-node posture (in-memory transport)
// consistent with CONSTITUTION path-(a).

import {
  InMemoryBatchedQueue,
  InMemorySubscriber,
  InMemoryIdempotentProducer,
  DistributedSession,
  EventBus,
  InMemoryDeadLetterQueue,
  wrap,
} from 'distributed-core';

import type {
  BatchedQueue,
  Subscriber,
  IdempotentProducer,
  Envelope,
  DeadLetterQueue,
} from 'distributed-core';

import type { IngestSourceRepository } from './repositories/IngestSourceRepository';
import type { IngestItemRepository } from './repositories/IngestItemRepository';
import type { SyncCursorRepository } from './repositories/SyncCursorRepository';
import type { TypedDocumentRepository } from '../repositories/TypedDocumentRepository';
import type { SyncTask, IngestItem, IngestEvent } from './types';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface IngestBootstrapDeps {
  sourceRepository: IngestSourceRepository;
  itemRepository: IngestItemRepository;
  cursorRepository: SyncCursorRepository;
  documentRepository: TypedDocumentRepository;
}

export interface IngestBootstrapHandle {
  /** Sync task queue — manual trigger enqueues here. */
  syncQueue: BatchedQueue<SyncTask>;
  /** Ingest item queue — sync worker enqueues discovered files. */
  ingestQueue: BatchedQueue<IngestItem>;
  /** Idempotent producer for sync tasks. */
  syncProducer: IdempotentProducer<SyncTask>;
  /** Idempotent producer for ingest items. */
  ingestProducer: IdempotentProducer<IngestItem>;
  /** EventBus for progress events — bridge subscribes to this. */
  eventBus: EventBus;
  /** Dead-letter queue for failed ingestion items. */
  dlq: DeadLetterQueue<IngestItem>;
  /** Creates a DistributedSession for a source (one sync per source). */
  createSession: (sourceId: string) => DistributedSession<{}, void>;
  /** Graceful shutdown — stops workers, closes queues. */
  shutdown: () => Promise<void>;
}

export interface IngestBootstrapOptions {
  /** Sync worker concurrency (default: 2). */
  syncWorkerConcurrency?: number;
  /** Ingest worker concurrency (default: 4). */
  ingestWorkerConcurrency?: number;
  /** Deduplication window for sync tasks (ms, default: 60000). */
  syncDedupWindowMs?: number;
  /** Deduplication window for ingest items (ms, default: 300000). */
  ingestDedupWindowMs?: number;
  /** Visibility timeout for queue items (ms, default: 60000). */
  visibilityTimeoutMs?: number;
  /** Max retry attempts (default: 3). */
  maxRetries?: number;
  /** DLQ capacity (default: 1000). */
  dlqCapacity?: number;
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

/**
 * Wire up distributed-core primitives for the ingest engine. Returns handles
 * for the queues, producers, event bus, and shutdown. Does NOT start worker
 * loops — caller is responsible for subscribing handlers to the queues.
 *
 * Idempotent only at the call site — callers must not bootstrap twice.
 */
export async function bootstrapIngest(
  deps: IngestBootstrapDeps,
  opts: IngestBootstrapOptions = {},
): Promise<IngestBootstrapHandle> {
  const {
    syncWorkerConcurrency = 2,
    ingestWorkerConcurrency = 4,
    syncDedupWindowMs = 60_000,
    ingestDedupWindowMs = 300_000,
    visibilityTimeoutMs = 60_000,
    maxRetries = 3,
    dlqCapacity = 1000,
  } = opts;

  // Dead-letter queue for failed ingest items
  const dlq = new InMemoryDeadLetterQueue<IngestItem>(
    dlqCapacity,
    (dropped) => {
      console.warn(`[ingest] DLQ overflow, dropped item:`, dropped.data.ingestId);
    },
    () => Date.now(), // now function
  );

  // Sync task queue (manual/scheduled sync triggers)
  const syncQueue = new InMemoryBatchedQueue<SyncTask>({
    visibilityTimeoutMs,
    maxRetries,
    onDeadLetter: async (envelope) => {
      console.error(`[ingest] Sync task DLQ:`, envelope.data);
      // Sync failures are logged but not stored in DLQ — source status
      // tracks failure state
    },
  });

  // Ingest item queue (files discovered during sync)
  const ingestQueue = new InMemoryBatchedQueue<IngestItem>({
    visibilityTimeoutMs,
    maxRetries,
    onDeadLetter: async (envelope) => {
      dlq.add(envelope);
      console.warn(`[ingest] Item sent to DLQ:`, envelope.data.ingestId);
    },
  });

  // Idempotent producers (dedup by source or file identity)
  const syncProducer = new InMemoryIdempotentProducer<SyncTask>({
    sink: syncQueue,
    extractKey: (task) => task.sourceId,
    dedupWindowMs: syncDedupWindowMs,
  });

  const ingestProducer = new InMemoryIdempotentProducer<IngestItem>({
    sink: ingestQueue,
    extractKey: (item) => `${item.sourceId}:${item.filePath}:${item.fileHash}`,
    dedupWindowMs: ingestDedupWindowMs,
  });

  // EventBus for progress events (bridged to WebSocket)
  const eventBus = new EventBus({
    wal: undefined, // In-memory only for Phase 1
    compaction: { keepLastNPerType: 100 },
    now: () => Date.now(),
  });

  // DistributedSession factory (one session per source for sync locking)
  const sessions = new Map<string, DistributedSession<{}, void>>();
  const createSession = (sourceId: string): DistributedSession<{}, void> => {
    if (!sessions.has(sourceId)) {
      sessions.set(
        sourceId,
        new DistributedSession<{}, void>(
          `ingest-sync-${sourceId}`,
          {},
          () => Date.now(),
          {
            idleTimeoutMs: 300_000, // 5 min
            onExpired: () => {
              console.warn(`[ingest] Session expired for source ${sourceId}`);
              sessions.delete(sourceId);
            },
          },
        ),
      );
    }
    return sessions.get(sourceId)!;
  };

  // Shutdown orchestration
  const shutdown = async (): Promise<void> => {
    console.log('[ingest] Shutting down...');

    // Stop accepting new work
    syncQueue.close();
    ingestQueue.close();

    // Wait for in-flight items to complete (graceful drain)
    // Workers should check isClosed() and exit cleanly

    // Close sessions
    for (const session of Array.from(sessions.values())) {
      await session.release();
    }
    sessions.clear();

    console.log('[ingest] Shutdown complete');
  };

  return {
    syncQueue,
    ingestQueue,
    syncProducer,
    ingestProducer,
    eventBus,
    dlq,
    createSession,
    shutdown,
  };
}
