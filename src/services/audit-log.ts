// src/services/audit-log.ts
//
// Phase 52 — append-only audit log for sensitive pipeline operations
// (trigger, approval resolution, cancel). Backed by the DDB
// `pipeline-audit` table (already defined in lib/social-stack.ts) when a
// DynamoDB client is supplied; otherwise falls back to an in-process Map
// so the service is usable in tests and offline dev.
//
// Spec alignment:
//   - PK in the spec is `resourceId`. The existing CDK table already uses
//     a ULID-based `auditId` as PK with `pipeline-time-index` /
//     `runId-time-index` / `actor-time-index` GSIs. We adopt the existing
//     schema (no CDK changes needed) and route `list({ resourceId })`
//     through the `pipeline-time-index` GSI when resourceId looks like a
//     pipelineId, falling back to the per-actor GSI otherwise. The
//     auditId remains a ULID prefixed by timestamp so it sorts
//     monotonically per-second.
//   - `append` is intentionally fire-and-forget at the persistence layer
//     (callers never depend on the row being durable to proceed).
//
// `metadata` is stored verbatim — callers should NOT put PII there
// unless the field is already being logged elsewhere; the audit table
// has a 30d TTL (driven by `ttlEpoch`), which lines up with the rest of
// the pipeline-audit retention.

import {
  DynamoDBClient,
  PutItemCommand,
  QueryCommand,
  ScanCommand,
  AttributeValue,
} from '@aws-sdk/client-dynamodb';

export type AuditAction =
  | 'pipeline.trigger'
  | 'pipeline.approval.resolve'
  | 'pipeline.cancel'
  // Wave 8 Phase 3 — server-to-server REST surface (realtime-modules
  // proxy-client). `resourceId` is the channel id; `actorUserId` is the
  // verified `req.serviceContext.service` (e.g. 'orchestrator').
  | 'api.channel.publish'
  | 'api.presence.read'
  | 'api.chat.read'
  | 'api.activity.read';

type AuditDecision = 'approve' | 'reject';

interface AuditEntry {
  actorUserId: string;
  action: AuditAction;
  /** pipelineId for triggers; runId for approvals + cancels. */
  resourceId: string;
  runId?: string;
  decision?: AuditDecision;
  reason?: string;
  /** ms-since-epoch. */
  timestamp: number;
  metadata?: Record<string, unknown>;
}

interface StoredAuditEntry extends AuditEntry {
  /** ULID — lexicographically time-sortable. */
  auditId: string;
  /** ISO 8601 (mirrors timestamp). */
  timestampIso: string;
}

interface ListOptions {
  resourceId?: string;
  actorUserId?: string;
  /** ms-since-epoch inclusive lower bound. */
  from?: number;
  /** ms-since-epoch inclusive upper bound. */
  to?: number;
  limit?: number;
}

const DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const PIPELINE_TIME_INDEX = 'pipeline-time-index';
const RUN_TIME_INDEX = 'runId-time-index';
const ACTOR_TIME_INDEX = 'actor-time-index';

/** Minimal ULID-ish id: 13-char base32 timestamp + 10-char random. Sorts by time. */
function ulidLike(now: number = Date.now()): string {
  const TS_LEN = 10;
  const RAND_LEN = 16;
  const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let ts = now;
  let tsPart = '';
  for (let i = 0; i < TS_LEN; i++) {
    tsPart = ENCODING[ts % 32] + tsPart;
    ts = Math.floor(ts / 32);
  }
  let randPart = '';
  for (let i = 0; i < RAND_LEN; i++) {
    randPart += ENCODING[Math.floor(Math.random() * 32)];
  }
  return tsPart + randPart;
}

function toAttr(val: unknown): AttributeValue | undefined {
  if (val === null || val === undefined) return undefined;
  if (typeof val === 'string') return { S: val };
  if (typeof val === 'number') return { N: String(val) };
  if (typeof val === 'boolean') return { BOOL: val };
  if (Array.isArray(val)) {
    const list = val.map(toAttr).filter((x): x is AttributeValue => x !== undefined);
    return { L: list };
  }
  if (typeof val === 'object') {
    const m: Record<string, AttributeValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const attr = toAttr(v);
      if (attr) m[k] = attr;
    }
    return { M: m };
  }
  return { S: String(val) };
}

function fromAttr(attr: AttributeValue | undefined): unknown {
  if (!attr) return undefined;
  const a: any = attr;
  if (a.S != null) return a.S;
  if (a.N != null) return Number(a.N);
  if (a.BOOL != null) return a.BOOL;
  if (a.L) return a.L.map(fromAttr);
  if (a.M) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(a.M)) o[k] = fromAttr(v as AttributeValue);
    return o;
  }
  return undefined;
}

function marshall(entry: StoredAuditEntry): Record<string, AttributeValue> {
  // Compose the row in the shape the existing pipeline-audit table expects
  // (auditId PK; actorUserId, pipelineId, runId, timestamp as GSI keys).
  const isPipelineTrigger = entry.action === 'pipeline.trigger';
  const row: Record<string, unknown> = {
    auditId: entry.auditId,
    actorUserId: entry.actorUserId,
    action: entry.action,
    resourceId: entry.resourceId,
    // Mirror resourceId into pipelineId / runId so GSI queries work
    // against the existing table indexes without a schema change.
    pipelineId: isPipelineTrigger ? entry.resourceId : (entry.runId || entry.resourceId),
    timestamp: entry.timestampIso,
    timestampMs: entry.timestamp,
    ttlEpoch: Math.floor(entry.timestamp / 1000) + DEFAULT_TTL_SECONDS,
  };
  if (entry.runId) row.runId = entry.runId;
  if (entry.decision) row.decision = entry.decision;
  if (entry.reason) row.reason = entry.reason;
  if (entry.metadata && Object.keys(entry.metadata).length > 0) row.metadata = entry.metadata;
  const out: Record<string, AttributeValue> = {};
  for (const [k, v] of Object.entries(row)) {
    const attr = toAttr(v);
    if (attr) out[k] = attr;
  }
  return out;
}

function unmarshall(item: Record<string, AttributeValue>): StoredAuditEntry {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) o[k] = fromAttr(v);
  return {
    auditId: o.auditId as string,
    actorUserId: o.actorUserId as string,
    action: o.action as AuditAction,
    resourceId: (o.resourceId as string) || (o.pipelineId as string),
    runId: o.runId as string | undefined,
    decision: o.decision as AuditDecision | undefined,
    reason: o.reason as string | undefined,
    timestamp: typeof o.timestampMs === 'number'
      ? (o.timestampMs as number)
      : Date.parse((o.timestamp as string) || '') || 0,
    timestampIso: (o.timestamp as string) || new Date(0).toISOString(),
    metadata: o.metadata as Record<string, unknown> | undefined,
  };
}

interface AuditLogOptions {
  /** Override the wall clock for tests. ms-since-epoch. */
  now?: () => number;
  logger?: { warn?: (...args: any[]) => void; error?: (...args: any[]) => void };
}

/**
 * Append-only audit log. DDB-backed when `ddbClient` is supplied;
 * otherwise an in-memory Map keyed by resourceId.
 */
export class AuditLog {
  private ddb: DynamoDBClient | null;
  private tableName: string;
  private memory: Map<string, StoredAuditEntry[]>;
  private now: () => number;
  private logger: AuditLogOptions['logger'];

  constructor(
    ddbClient: DynamoDBClient | null,
    tableName: string,
    options: AuditLogOptions = {},
  ) {
    this.ddb = ddbClient || null;
    this.tableName = tableName;
    this.memory = new Map();
    this.now = options.now || (() => Date.now());
    this.logger = options.logger;
  }

  /**
   * Append a single audit entry. Errors are logged + swallowed — the
   * audit log is observational, never gating.
   */
  async append(entry: AuditEntry): Promise<void> {
    const ts = entry.timestamp || this.now();
    const stored: StoredAuditEntry = {
      ...entry,
      timestamp: ts,
      timestampIso: new Date(ts).toISOString(),
      auditId: ulidLike(ts),
    };

    if (!this.ddb) {
      const bucket = this.memory.get(stored.resourceId) || [];
      bucket.push(stored);
      this.memory.set(stored.resourceId, bucket);
      return;
    }

    try {
      await this.ddb.send(new PutItemCommand({
        TableName: this.tableName,
        Item: marshall(stored),
      }));
    } catch (err: any) {
      // Audit is observational — swallow but log so operators can see.
      this.logger?.error?.('[audit-log] append failed', {
        action: entry.action,
        resourceId: entry.resourceId,
        error: err?.message || String(err),
      });
    }
  }

  /**
   * List audit entries matching the filter, newest first. When
   * `resourceId` is provided, queries the runId-time-index then the
   * pipeline-time-index (so callers don't have to know which one).
   * When `actorUserId` is provided, uses the actor-time-index.
   * Otherwise falls back to a Scan (intentionally not optimized — list
   * is an operator-facing query, not a hot path).
   */
  async list(opts: ListOptions = {}): Promise<StoredAuditEntry[]> {
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 1000));

    if (!this.ddb) {
      return this._listMemory(opts, limit);
    }

    try {
      if (opts.resourceId) {
        // Try runId GSI first (most approval/cancel rows live there),
        // then pipeline GSI (triggers). Concatenate + dedupe by auditId.
        const runRows = await this._queryGsi(RUN_TIME_INDEX, 'runId', opts.resourceId, opts, limit);
        const pipelineRows = await this._queryGsi(PIPELINE_TIME_INDEX, 'pipelineId', opts.resourceId, opts, limit);
        const merged = new Map<string, StoredAuditEntry>();
        for (const r of [...runRows, ...pipelineRows]) merged.set(r.auditId, r);
        let out = Array.from(merged.values());
        if (opts.actorUserId) out = out.filter((e) => e.actorUserId === opts.actorUserId);
        return out.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
      }
      if (opts.actorUserId) {
        return this._queryGsi(ACTOR_TIME_INDEX, 'actorUserId', opts.actorUserId, opts, limit);
      }
      // Fallback — operator scan with optional time filter.
      return this._scan(opts, limit);
    } catch (err: any) {
      this.logger?.error?.('[audit-log] list failed', { error: err?.message || String(err) });
      return [];
    }
  }

  private _listMemory(opts: ListOptions, limit: number): StoredAuditEntry[] {
    let pool: StoredAuditEntry[] = [];
    if (opts.resourceId) {
      pool = this.memory.get(opts.resourceId) || [];
    } else {
      for (const arr of this.memory.values()) pool.push(...arr);
    }
    let filtered = pool;
    if (opts.actorUserId) filtered = filtered.filter((e) => e.actorUserId === opts.actorUserId);
    if (typeof opts.from === 'number') filtered = filtered.filter((e) => e.timestamp >= opts.from!);
    if (typeof opts.to === 'number') filtered = filtered.filter((e) => e.timestamp <= opts.to!);
    return filtered
      .slice()
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limit);
  }

  private async _queryGsi(
    indexName: string,
    keyAttr: string,
    keyValue: string,
    opts: ListOptions,
    limit: number,
  ): Promise<StoredAuditEntry[]> {
    const values: Record<string, AttributeValue> = { ':k': { S: keyValue } };
    const names: Record<string, string> = { '#k': keyAttr };
    let keyCond = '#k = :k';
    if (typeof opts.from === 'number' && typeof opts.to === 'number') {
      keyCond += ' AND #ts BETWEEN :from AND :to';
      values[':from'] = { S: new Date(opts.from).toISOString() };
      values[':to'] = { S: new Date(opts.to).toISOString() };
      names['#ts'] = 'timestamp';
    } else if (typeof opts.from === 'number') {
      keyCond += ' AND #ts >= :from';
      values[':from'] = { S: new Date(opts.from).toISOString() };
      names['#ts'] = 'timestamp';
    } else if (typeof opts.to === 'number') {
      keyCond += ' AND #ts <= :to';
      values[':to'] = { S: new Date(opts.to).toISOString() };
      names['#ts'] = 'timestamp';
    }
    try {
      const res = await this.ddb!.send(new QueryCommand({
        TableName: this.tableName,
        IndexName: indexName,
        KeyConditionExpression: keyCond,
        ExpressionAttributeValues: values,
        ExpressionAttributeNames: names,
        ScanIndexForward: false,
        Limit: limit,
      }));
      return (res.Items || []).map(unmarshall);
    } catch (err: any) {
      // GSI may not exist for `resourceId` lookups on some test tables.
      // Quietly return empty so the caller's fallback path can run.
      this.logger?.warn?.('[audit-log] GSI query returned no rows', {
        indexName,
        keyAttr,
        error: err?.message || String(err),
      });
      return [];
    }
  }

  private async _scan(opts: ListOptions, limit: number): Promise<StoredAuditEntry[]> {
    const res = await this.ddb!.send(new ScanCommand({
      TableName: this.tableName,
      Limit: limit,
    }));
    let rows = (res.Items || []).map(unmarshall);
    if (typeof opts.from === 'number') rows = rows.filter((e) => e.timestamp >= opts.from!);
    if (typeof opts.to === 'number') rows = rows.filter((e) => e.timestamp <= opts.to!);
    return rows.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
  }
}

export default AuditLog;
