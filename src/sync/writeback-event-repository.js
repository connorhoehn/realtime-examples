// src/sync/writeback-event-repository.js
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

const { randomUUID } = require('crypto');
const {
  PutItemCommand,
  GetItemCommand,
  UpdateItemCommand,
  QueryCommand,
} = require('@aws-sdk/client-dynamodb');
const { createDynamoClient } = require('../utils/dynamo-client');
const { tableName } = require('../lib/ddb-table-name');

const TABLE = () => tableName('pipeline-writeback-events');

const TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days — operator review window

// Minimal attribute marshaller — same approach as run-persistence-gateway.js
// (avoid pulling in @aws-sdk/util-dynamodb for parity with the rest of src/).
function toAttr(val) {
  if (val === null || val === undefined) return undefined;
  if (typeof val === 'string') return { S: val };
  if (typeof val === 'number') return { N: String(val) };
  if (typeof val === 'boolean') return { BOOL: val };
  if (Array.isArray(val)) {
    const list = val.map(toAttr).filter(Boolean);
    return { L: list };
  }
  if (typeof val === 'object') {
    const m = {};
    for (const [k, v] of Object.entries(val)) {
      const attr = toAttr(v);
      if (attr) m[k] = attr;
    }
    return { M: m };
  }
  return { S: String(val) };
}

function fromAttr(attr) {
  if (!attr) return undefined;
  if (attr.S != null) return attr.S;
  if (attr.N != null) return Number(attr.N);
  if (attr.BOOL != null) return attr.BOOL;
  if (attr.NULL) return null;
  if (attr.L) return attr.L.map(fromAttr);
  if (attr.M) {
    const o = {};
    for (const [k, v] of Object.entries(attr.M)) o[k] = fromAttr(v);
    return o;
  }
  return undefined;
}

function marshallItem(obj) {
  const item = {};
  for (const [k, v] of Object.entries(obj)) {
    const attr = toAttr(v);
    if (attr) item[k] = attr;
  }
  return item;
}

function unmarshallItem(item) {
  if (!item) return null;
  const o = {};
  for (const [k, v] of Object.entries(item)) o[k] = fromAttr(v);
  return o;
}

class WriteBackEventRepository {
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
   * Persist a fresh write-back event in `pending` state.
   * Returns the generated eventId.
   *
   * @param {import('./writeback-types').WriteBackChange} change
   * @param {object} [extra]
   * @param {string} [extra.driverKind]
   * @returns {Promise<import('./writeback-types').WriteBackEventRow>}
   */
  async createPending(change, extra = {}) {
    const eventId = randomUUID();
    const now = new Date().toISOString();
    const row = {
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
      Item: marshallItem(row),
    }));
    return row;
  }

  /**
   * @param {string} eventId
   * @returns {Promise<import('./writeback-types').WriteBackEventRow | null>}
   */
  async get(eventId) {
    const result = await this.client.send(new GetItemCommand({
      TableName: TABLE(),
      Key: { eventId: { S: eventId } },
    }));
    return /** @type {any} */ (unmarshallItem(result.Item));
  }

  /**
   * Transition status + bump attempts. Used by the dispatcher when a
   * driver call begins / completes.
   *
   * @param {string} eventId
   * @param {object} update
   * @param {import('./writeback-types').WriteBackEventStatus} update.status
   * @param {number} [update.incrementAttempts]
   * @param {string | null} [update.lastError]
   * @param {string} [update.driverKind]
   */
  async updateStatus(eventId, update) {
    const now = new Date().toISOString();
    const sets = ['#status = :status', 'statusUpdatedAt = :now'];
    const names = { '#status': 'status' };
    const values = {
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
   *
   * @param {import('./writeback-types').WriteBackEventStatus} status
   * @param {object} [opts]
   * @param {number} [opts.limit]
   */
  async listByStatus(status, opts = {}) {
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
   *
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
      ScanIndexForward: false, // newest first
      Limit: limit,
    }));
    return (result.Items || []).map(unmarshallItem);
  }
}

module.exports = {
  WriteBackEventRepository,
  // Exported for tests of the marshaller, mirroring run-persistence-gateway.
  __test__: { marshallItem, unmarshallItem },
};
