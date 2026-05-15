// src/sync/writeback-event-repository.ts
//
// DDB persistence for the bidirectional sync event log.
//
// Table: pipeline-writeback-events
//   PK: eventId (S)
//   GSI status-index    : status (S, HASH) + statusUpdatedAt (S, RANGE)
//                         — supports list-pending and list-by-status
//   GSI documentId-index: documentId (S, HASH) + at (S, RANGE)
//                         — supports list-by-document (Conflicts page)
//
// Schema is added by scripts/setup-dynamodb.sh.

import { randomUUID } from 'crypto';
import {
  PutItemCommand,
  GetItemCommand,
  UpdateItemCommand,
  QueryCommand,
  DynamoDBClient,
  AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { createDynamoClient } from '../utils/dynamo-client';
import { tableName } from '../lib/ddb-table-name';
import type { WriteBackChange, WriteBackEventRow, WriteBackEventStatus } from './writeback-types';

const TABLE = () => tableName('pipeline-writeback-events');

const TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days — operator review window

// Minimal attribute marshaller —
// avoid pulling in @aws-sdk/util-dynamodb for parity with the rest of src/.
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
  if ((attr as any).S != null) return (attr as any).S;
  if ((attr as any).N != null) return Number((attr as any).N);
  if ((attr as any).BOOL != null) return (attr as any).BOOL;
  if ((attr as any).NULL) return null;
  if ((attr as any).L) return (attr as any).L.map(fromAttr);
  if ((attr as any).M) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries((attr as any).M)) o[k] = fromAttr(v as AttributeValue);
    return o;
  }
  return undefined;
}

export function marshallItem(obj: Record<string, unknown>): Record<string, AttributeValue> {
  const item: Record<string, AttributeValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    const attr = toAttr(v);
    if (attr) item[k] = attr;
  }
  return item;
}

export function unmarshallItem(item: Record<string, AttributeValue> | undefined): Record<string, unknown> | null {
  if (!item) return null;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) o[k] = fromAttr(v);
  return o;
}

export class WriteBackEventRepository {
  client: DynamoDBClient;
  logger: Console;

  constructor(opts: { client?: DynamoDBClient; logger?: Console } = {}) {
    this.client = opts.client || createDynamoClient();
    this.logger = opts.logger || console;
  }

  /**
   * Persist a fresh write-back event in `pending` state.
   * Returns the generated eventId.
   */
  async createPending(change: WriteBackChange, extra: { driverKind?: string } = {}): Promise<WriteBackEventRow> {
    const eventId = randomUUID();
    const now = new Date().toISOString();
    const row: WriteBackEventRow = {
      eventId,
      documentId: change.documentId,
      sourceId: change.sourceId,
      sourcePath: change.sourcePath,
      changeKind: change.changeKind,
      payload: change.payload,
      baseRevision: change.baseRevision,
      at: change.at,
      status: 'pending',
      statusUpdatedAt: now,
      attempts: 0,
      lastError: null,
      driverKind: extra.driverKind || null,
      ttl: Math.floor(Date.now() / 1000) + TTL_SECONDS,
    };
    await this.client.send(new PutItemCommand({
      TableName: TABLE(),
      Item: marshallItem(row as unknown as Record<string, unknown>),
    }));
    return row;
  }

  async get(eventId: string): Promise<WriteBackEventRow | null> {
    const result = await this.client.send(new GetItemCommand({
      TableName: TABLE(),
      Key: { eventId: { S: eventId } },
    }));
    return unmarshallItem(result.Item) as WriteBackEventRow | null;
  }

  /**
   * Transition status + bump attempts. Used by the dispatcher when a
   * driver call begins / completes.
   */
  async updateStatus(eventId: string, update: {
    status: WriteBackEventStatus;
    incrementAttempts?: number;
    lastError?: string | null;
    driverKind?: string;
  }): Promise<void> {
    const now = new Date().toISOString();
    const sets: string[] = ['#status = :status', 'statusUpdatedAt = :now'];
    const names: Record<string, string> = { '#status': 'status' };
    const values: Record<string, AttributeValue> = {
      ':status': { S: update.status },
      ':now': { S: now },
    };

    if (update.incrementAttempts) {
      sets.push('attempts = if_not_exists(attempts, :zero) + :inc');
      values[':zero'] = { N: '0' };
      values[':inc'] = { N: String(update.incrementAttempts) };
    }
    if (Object.prototype.hasOwnProperty.call(update, 'lastError')) {
      sets.push('lastError = :err');
      values[':err'] = update.lastError == null
        ? { NULL: true }
        : { S: String(update.lastError).slice(0, 1000) };
    }
    if (update.driverKind) {
      sets.push('driverKind = :driverKind');
      values[':driverKind'] = { S: update.driverKind };
    }

    await this.client.send(new UpdateItemCommand({
      TableName: TABLE(),
      Key: { eventId: { S: eventId } },
      UpdateExpression: `SET ${sets.join(', ')}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }));
  }

  /**
   * GSI: status-index — list events by lifecycle status, oldest-first
   * (so retry workers drain the backlog FIFO).
   */
  async listByStatus(status: WriteBackEventStatus, opts: { limit?: number } = {}): Promise<Array<Record<string, unknown> | null>> {
    const limit = Math.min(opts.limit || 50, 200);
    const result = await this.client.send(new QueryCommand({
      TableName: TABLE(),
      IndexName: 'status-index',
      KeyConditionExpression: '#status = :status',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':status': { S: status } },
      ScanIndexForward: true,
      Limit: limit,
    }));
    return (result.Items || []).map(unmarshallItem);
  }

  /**
   * GSI: documentId-index — used by the operator UI Conflicts page +
   * the per-document timeline.
   */
  async listByDocument(documentId: string, opts: { limit?: number } = {}): Promise<Array<Record<string, unknown> | null>> {
    const limit = Math.min(opts.limit || 50, 200);
    const result = await this.client.send(new QueryCommand({
      TableName: TABLE(),
      IndexName: 'documentId-index',
      KeyConditionExpression: 'documentId = :docId',
      ExpressionAttributeValues: { ':docId': { S: documentId } },
      ScanIndexForward: false, // newest first
      Limit: limit,
    }));
    return (result.Items || []).map(unmarshallItem);
  }
}

// Exported for tests of the marshaller.
export const __test__ = { marshallItem, unmarshallItem };
