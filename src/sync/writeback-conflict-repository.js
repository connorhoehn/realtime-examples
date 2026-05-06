// src/sync/writeback-conflict-repository.js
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

const { randomUUID } = require('crypto');
const {
  PutItemCommand,
  GetItemCommand,
  UpdateItemCommand,
  QueryCommand,
} = require('@aws-sdk/client-dynamodb');
const { createDynamoClient } = require('../utils/dynamo-client');
const { tableName } = require('../lib/ddb-table-name');
const { __test__: { marshallItem, unmarshallItem } } = require('./writeback-event-repository');

const TABLE = () => tableName('pipeline-writeback-conflicts');
const TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days — operator review window for conflicts

class WriteBackConflictRepository {
  /**
   * @param {object} [opts]
   * @param {import('@aws-sdk/client-dynamodb').DynamoDBClient} [opts.client]
   * @param {Console} [opts.logger]
   */
  constructor(opts = {}) {
    this.client = opts.client || createDynamoClient();
    this.logger = opts.logger || console;
  }

  /**
   * Record a conflict surfaced by a WriteBackDriver.push() call.
   *
   * @param {object} input
   * @param {string} input.eventId
   * @param {string} input.documentId
   * @param {string} input.sourceId
   * @param {string} input.sourcePath
   * @param {string | null} input.expectedRevision
   * @param {string} input.remoteRevision
   * @param {unknown} input.localPayload
   * @param {unknown} [input.remotePayload]
   * @returns {Promise<import('./writeback-types').WriteBackConflictRow>}
   */
  async recordConflict(input) {
    const conflictId = randomUUID();
    const detectedAt = new Date().toISOString();
    const row = {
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
      Item: marshallItem(row),
    }));
    return row;
  }

  /**
   * @param {string} conflictId
   */
  async get(conflictId) {
    const result = await this.client.send(new GetItemCommand({
      TableName: TABLE(),
      Key: { conflictId: { S: conflictId } },
    }));
    return /** @type {any} */ (unmarshallItem(result.Item));
  }

  /**
   * Operator action: mark a conflict resolved with a chosen side.
   *
   * @param {string} conflictId
   * @param {'keep-local' | 'keep-remote' | 'manual-merge'} resolution
   * @param {string} resolvedBy
   */
  async resolve(conflictId, resolution, resolvedBy) {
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
   * @param {object} [opts]
   * @param {number} [opts.limit]
   */
  async listOpen(opts = {}) {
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
   * @param {string} documentId
   * @param {object} [opts]
   * @param {number} [opts.limit]
   */
  async listByDocument(documentId, opts = {}) {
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

module.exports = {
  WriteBackConflictRepository,
};
