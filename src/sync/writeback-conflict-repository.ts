// src/sync/writeback-conflict-repository.ts
//
// DDB persistence for write-back conflicts that the operator must
// resolve. Driver returns a `conflict` push result → dispatcher writes
// a row here so the Conflicts UI can render a dual-pane diff.
//
// Table: pipeline-writeback-conflicts
//   PK: conflictId (S)
//   GSI status-index    : status (S, HASH) + detectedAt (S, RANGE)
//                         — supports list-open conflicts oldest-first.
//   GSI documentId-index: documentId (S, HASH) + detectedAt (S, RANGE)
//                         — supports per-document conflict timeline.

import { randomUUID } from 'crypto';
import {
  PutItemCommand,
  GetItemCommand,
  UpdateItemCommand,
  QueryCommand,
  DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import { createDynamoClient } from '../utils/dynamo-client';
import { tableName } from '../lib/ddb-table-name';
import { marshallItem, unmarshallItem } from './writeback-event-repository';
import type { WriteBackConflictRow } from './writeback-types';

const TABLE = () => tableName('pipeline-writeback-conflicts');
const TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days — operator review window for conflicts

export class WriteBackConflictRepository {
  client: DynamoDBClient;
  logger: Console;

  constructor(opts: { client?: DynamoDBClient; logger?: Console } = {}) {
    this.client = opts.client || createDynamoClient();
    this.logger = opts.logger || console;
  }

  /**
   * Record a conflict surfaced by a WriteBackDriver.push() call.
   */
  async recordConflict(input: {
    eventId: string;
    documentId: string;
    sourceId: string;
    sourcePath: string;
    expectedRevision: string | null;
    remoteRevision: string;
    localPayload: unknown;
    remotePayload?: unknown;
  }): Promise<WriteBackConflictRow> {
    const conflictId = randomUUID();
    const detectedAt = new Date().toISOString();
    const row: WriteBackConflictRow = {
      conflictId,
      eventId: input.eventId,
      documentId: input.documentId,
      sourceId: input.sourceId,
      sourcePath: input.sourcePath,
      expectedRevision: input.expectedRevision ?? null,
      remoteRevision: input.remoteRevision,
      localPayload: input.localPayload,
      remotePayload: input.remotePayload ?? null,
      detectedAt,
      status: 'open',
      resolvedBy: null,
      resolvedAt: null,
      resolution: null,
      ttl: Math.floor(Date.now() / 1000) + TTL_SECONDS,
    };
    await this.client.send(new PutItemCommand({
      TableName: TABLE(),
      Item: marshallItem(row as unknown as Record<string, unknown>),
    }));
    return row;
  }

  async get(conflictId: string): Promise<WriteBackConflictRow | null> {
    const result = await this.client.send(new GetItemCommand({
      TableName: TABLE(),
      Key: { conflictId: { S: conflictId } },
    }));
    return unmarshallItem(result.Item) as WriteBackConflictRow | null;
  }

  /**
   * Operator action: mark a conflict resolved with a chosen side.
   */
  async resolve(
    conflictId: string,
    resolution: 'keep-local' | 'keep-remote' | 'manual-merge',
    resolvedBy: string,
  ): Promise<void> {
    await this.client.send(new UpdateItemCommand({
      TableName: TABLE(),
      Key: { conflictId: { S: conflictId } },
      UpdateExpression:
        'SET #status = :status, resolution = :res, resolvedBy = :user, resolvedAt = :now',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: {
        ':status': { S: 'resolved' },
        ':res': { S: resolution },
        ':user': { S: resolvedBy },
        ':now': { S: new Date().toISOString() },
      },
    }));
  }

  /**
   * GSI: status-index — list-open is the operator queue.
   */
  async listOpen(opts: { limit?: number } = {}): Promise<Array<Record<string, unknown> | null>> {
    const limit = Math.min(opts.limit || 50, 200);
    const result = await this.client.send(new QueryCommand({
      TableName: TABLE(),
      IndexName: 'status-index',
      KeyConditionExpression: '#status = :status',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':status': { S: 'open' } },
      ScanIndexForward: true,
      Limit: limit,
    }));
    return (result.Items || []).map(unmarshallItem);
  }

  /**
   * GSI: documentId-index.
   */
  async listByDocument(documentId: string, opts: { limit?: number } = {}): Promise<Array<Record<string, unknown> | null>> {
    const limit = Math.min(opts.limit || 50, 200);
    const result = await this.client.send(new QueryCommand({
      TableName: TABLE(),
      IndexName: 'documentId-index',
      KeyConditionExpression: 'documentId = :docId',
      ExpressionAttributeValues: { ':docId': { S: documentId } },
      ScanIndexForward: false,
      Limit: limit,
    }));
    return (result.Items || []).map(unmarshallItem);
  }
}
