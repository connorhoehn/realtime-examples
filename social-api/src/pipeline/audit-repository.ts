// social-api/src/pipeline/audit-repository.ts
//
// Append-only audit trail for pipeline operations (trigger, approve, reject,
// cancel, webhook, definition mutations) AND executor lifecycle events
// (step started/completed/failed/breakpoint, run checkpoint/completed/failed).
//
// Wave 2 (hub#2224) wired this in two places:
//   - Route handlers in routes/pipeline*.ts call `auditRepo.record(...)` on
//     mutation success AND error paths.
//   - The `executor-audit-subscriber.ts` subscribes to PipelineModule's
//     EventBus and persists step/run lifecycle rows so operators can answer
//     "what happened to run X 6 hours ago" without trawling Pino logs.
//
// Storage shape (table `pipeline-audit`):
//   PK: auditId (S) — caller-generated ULID, lexicographically time-sortable
//   GSI `actor-time-index`:
//     PK: actorUserId (S)
//     SK: timestamp (S, ISO 8601)
//     Projection: ALL
//   GSI `pipeline-time-index`:
//     PK: pipelineId (S)
//     SK: timestamp (S, ISO 8601)
//     Projection: ALL
//   GSI `runId-time-index` (added Wave 2 — most operator queries are
//     "show me the audit trail for run X"; without a runId GSI we'd be
//     scanning the whole pipeline timeline and filtering client-side):
//     PK: runId (S)
//     SK: timestamp (S, ISO 8601)
//     Projection: ALL
//   TTL attribute: `ttlEpoch` (N, unix-seconds) — DDB drops rows older
//     than the configured retention window (default 30 days). Set at
//     write time so reads never have to filter.
//
// `record` is intentionally fire-and-forget at the persistence layer (no
// transactional guarantees) — pipeline state changes happen in their own
// repositories and we do NOT want a DynamoDB hiccup on the audit table to
// fail the user's request. Callers that need atomic "state + audit" writes
// should switch to `outbox-publisher.ts` style transactions later.

import {
  DynamoDBDocumentClient,
  QueryCommand,
  ScanCommand,
  DeleteCommand,
} from '@aws-sdk/lib-dynamodb';
import { ulid } from 'ulid';
import { BaseRepository } from '../repositories/BaseRepository';
import { docClient } from '../lib/aws-clients';
import { tableName } from '../lib/ddb-table-name';

const PIPELINE_AUDIT_TABLE = tableName('pipeline-audit');
const ACTOR_TIME_INDEX = 'actor-time-index';
const PIPELINE_TIME_INDEX = 'pipeline-time-index';
const RUN_TIME_INDEX = 'runId-time-index';

/** Default retention window for audit rows. Native DDB TTL drops them. */
const DEFAULT_TTL_DAYS = 30;
const SECONDS_PER_DAY = 24 * 60 * 60;

/** Logical action types recorded in the audit log. */
export type AuditAction =
  // Route-driven mutations.
  | 'pipeline.trigger'
  | 'pipeline.approve'
  | 'pipeline.reject'
  | 'pipeline.cancel'
  | 'pipeline.webhook'
  | 'pipeline.breakpoint.resolve'
  | 'pipeline.step.context.patched'
  | 'pipeline.step.context.patch-reverted'
  | 'pipeline.retry'
  | 'pipeline.replay'
  | 'pipeline.run.resumed-from-step'
  | 'pipeline.force_fail'
  | 'pipeline.definition.put'
  | 'pipeline.definition.delete'
  | 'pipeline.definition.publish'
  // Executor lifecycle (Wave 2 — emitted by executor-audit-subscriber).
  | 'pipeline.step.started'
  | 'pipeline.step.completed'
  | 'pipeline.step.failed'
  | 'pipeline.step.breakpoint.hit'
  | 'pipeline.run.checkpoint'
  | 'pipeline.run.completed'
  | 'pipeline.run.failed';

/** Optional decision tag attached to the event. */
export type AuditDecision =
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'failed'
  | 'completed'
  | 'success'
  | 'error';

/** Caller-supplied input to `record`. The repository fills in id + timestamp. */
export type AuditEvent = {
  action: AuditAction;
  actorUserId: string;
  pipelineId: string;
  runId?: string;
  decision?: AuditDecision;
  details?: Record<string, unknown>;
  /** Snapshot of state BEFORE the operation (route audits). */
  before?: Record<string, unknown>;
  /** Snapshot of state AFTER the operation (route audits). */
  after?: Record<string, unknown>;
  /** Key event payload data (executor lifecycle). */
  trace?: Record<string, unknown>;
  /** Outcome bucket — kept distinct from `decision` so executor events that
   *  don't fit the approve/reject vocabulary still carry success/error. */
  outcome?: 'success' | 'error' | 'rejected';
};

/** Fully-persisted shape (what queries return). */
export interface StoredAuditEvent extends AuditEvent {
  auditId: string;
  timestamp: string;
  /** Unix-seconds. DynamoDB native TTL drops rows older than this. */
  ttlEpoch: number;
}

export interface AuditRepositoryOptions {
  /** Retention window in days. Defaults to 30. */
  ttlDays?: number;
  /** Override the wall clock for tests. Returns ms-since-epoch. */
  now?: () => number;
}

export class AuditRepository {
  private store: BaseRepository;
  private ttlSeconds: number;
  private now: () => number;

  constructor(
    private docClient: DynamoDBDocumentClient,
    options: AuditRepositoryOptions = {},
  ) {
    this.store = new BaseRepository(PIPELINE_AUDIT_TABLE, docClient);
    this.ttlSeconds = (options.ttlDays ?? DEFAULT_TTL_DAYS) * SECONDS_PER_DAY;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Append an event to the audit log. Generates a fresh ULID `auditId`,
   * an ISO 8601 `timestamp`, and a `ttlEpoch` (unix-seconds, now + 30d).
   * Returns void — callers that need the id should generate it themselves
   * and use a different API.
   */
  async record(event: AuditEvent): Promise<void> {
    const auditId = ulid();
    const nowMs = this.now();
    const timestamp = new Date(nowMs).toISOString();
    const ttlEpoch = Math.floor(nowMs / 1000) + this.ttlSeconds;

    const item: StoredAuditEvent = {
      auditId,
      timestamp,
      ttlEpoch,
      action: event.action,
      actorUserId: event.actorUserId,
      pipelineId: event.pipelineId,
      ...(event.runId ? { runId: event.runId } : {}),
      ...(event.decision ? { decision: event.decision } : {}),
      ...(event.outcome ? { outcome: event.outcome } : {}),
      ...(event.details ? { details: event.details } : {}),
      ...(event.before ? { before: event.before } : {}),
      ...(event.after ? { after: event.after } : {}),
      ...(event.trace ? { trace: event.trace } : {}),
    };

    return this.store.putItem(item as unknown as Record<string, unknown>);
  }

  /**
   * List audit events authored by `userId`, newest first. `limit` caps the
   * page size (default 100). Pagination tokens are not exposed yet — Wave 2
   * route handlers will add them when the UI needs them.
   */
  async listByActor(
    userId: string,
    limit = 100,
  ): Promise<StoredAuditEvent[]> {
    const result = await this.docClient.send(
      new QueryCommand({
        TableName: PIPELINE_AUDIT_TABLE,
        IndexName: ACTOR_TIME_INDEX,
        KeyConditionExpression: 'actorUserId = :uid',
        ExpressionAttributeValues: { ':uid': userId },
        ScanIndexForward: false, // newest first
        Limit: limit,
      }),
    );
    return (result.Items ?? []) as StoredAuditEvent[];
  }

  /**
   * List audit events for a given pipeline, newest first. Used to render
   * the per-pipeline activity timeline in the UI.
   */
  async listByPipeline(
    pipelineId: string,
    limit = 100,
  ): Promise<StoredAuditEvent[]> {
    const result = await this.docClient.send(
      new QueryCommand({
        TableName: PIPELINE_AUDIT_TABLE,
        IndexName: PIPELINE_TIME_INDEX,
        KeyConditionExpression: 'pipelineId = :pid',
        ExpressionAttributeValues: { ':pid': pipelineId },
        ScanIndexForward: false, // newest first
        Limit: limit,
      }),
    );
    return (result.Items ?? []) as StoredAuditEvent[];
  }

  /**
   * List audit events for a single run, newest first. The most common
   * operator query — "show me the audit trail for run X" — and the only one
   * the UI's run-detail viewer needs.
   */
  async listByRun(
    runId: string,
    limit = 100,
  ): Promise<StoredAuditEvent[]> {
    const result = await this.docClient.send(
      new QueryCommand({
        TableName: PIPELINE_AUDIT_TABLE,
        IndexName: RUN_TIME_INDEX,
        KeyConditionExpression: 'runId = :rid',
        ExpressionAttributeValues: { ':rid': runId },
        ScanIndexForward: false, // newest first
        Limit: limit,
      }),
    );
    return (result.Items ?? []) as StoredAuditEvent[];
  }

  /**
   * Belt-and-suspenders sweeper for environments where DDB native TTL is
   * disabled (DDB-local does not honor TTL — only AWS DynamoDB does). Scans
   * the table for rows whose `ttlEpoch` is in the past, deletes them, and
   * returns the count.
   *
   * Bounded by `maxItems` so a runaway sweep can't stall the event loop
   * against a backlog. Operators tune this via env (see bootstrap.ts).
   */
  async sweepExpired(maxItems = 1000): Promise<number> {
    const nowEpoch = Math.floor(this.now() / 1000);
    let deleted = 0;
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const result = await this.docClient.send(
        new ScanCommand({
          TableName: PIPELINE_AUDIT_TABLE,
          FilterExpression: 'ttlEpoch < :now',
          ExpressionAttributeValues: { ':now': nowEpoch },
          // Only need the PK to issue the delete.
          ProjectionExpression: 'auditId',
          Limit: Math.min(100, maxItems - deleted),
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }),
      );
      const items = (result.Items ?? []) as Array<{ auditId: string }>;
      for (const it of items) {
        await this.docClient.send(
          new DeleteCommand({
            TableName: PIPELINE_AUDIT_TABLE,
            Key: { auditId: it.auditId },
          }),
        );
        deleted += 1;
        if (deleted >= maxItems) break;
      }
      exclusiveStartKey = result.LastEvaluatedKey as
        | Record<string, unknown>
        | undefined;
    } while (exclusiveStartKey && deleted < maxItems);
    return deleted;
  }
}

/** Singleton instance — shares the same docClient as the other repositories. */
export const auditRepo = new AuditRepository(docClient);
