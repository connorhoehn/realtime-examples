// src/pipeline-bridge/run-persistence-gateway.js
//
// Lightweight run persistence for the gateway process. Subscribes to the
// pipelineEventSource EventEmitter and writes run state to DynamoDB so the
// social-api's GET /api/pipelines/:id/runs endpoint can serve historical data.
//
// This bridges the architectural gap where the gateway's PipelineModule
// executes runs but the social-api (separate process, isolated EventBus) owns
// the REST API for run history.

const { PutItemCommand } = require('@aws-sdk/client-dynamodb');
const { createDynamoClient } = require('../utils/dynamo-client');
const { tableName } = require('../lib/ddb-table-name');

const TABLE = tableName('pipeline-runs');
const TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days

// Minimal DynamoDB attribute marshaller (avoids @aws-sdk/util-dynamodb dep).
function toAttr(val) {
  if (val === null || val === undefined) return undefined;
  if (typeof val === 'string') return { S: val };
  if (typeof val === 'number') return { N: String(val) };
  if (typeof val === 'boolean') return { BOOL: val };
  if (Array.isArray(val)) return { L: val.map(toAttr).filter(Boolean) };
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

function marshallItem(obj) {
  const item = {};
  for (const [k, v] of Object.entries(obj)) {
    const attr = toAttr(v);
    if (attr) item[k] = attr;
  }
  return item;
}

function isBusEvent(o) {
  return !!(o && typeof o === 'object' && typeof o.type === 'string' && o.version != null && o.timestamp != null);
}

function normalizeEventType(evt) {
  if (evt.eventType) return evt.eventType;
  if (isBusEvent(evt)) return evt.type.replace(/:/g, '.');
  return null;
}

function normalizePayload(evt) {
  if (evt.payload && typeof evt.payload === 'object') return evt.payload;
  return {};
}

class GatewayRunPersistence {
  constructor({ eventSource, logger }) {
    this.eventSource = eventSource;
    this.logger = logger || console;
    this.client = createDynamoClient();
    this.runCache = new Map();
    this._started = false;
  }

  start() {
    if (this._started) return;
    this._started = true;
    this.eventSource.on('event', (evt) => this._handleEvent(evt));
    this.logger.info('[GatewayRunPersistence] started');
  }

  stop() {
    this._started = false;
  }

  _handleEvent(evt) {
    if (!evt || typeof evt !== 'object') return;

    const eventType = normalizeEventType(evt);
    if (!eventType) return;

    const payload = normalizePayload(evt);
    const runId = payload.runId;
    if (!runId) return;

    switch (eventType) {
      case 'pipeline.run.started':
        this._onRunStarted(payload);
        break;
      case 'pipeline.step.started':
        this._onStepStarted(payload);
        break;
      case 'pipeline.step.completed':
        this._onStepCompleted(payload);
        break;
      case 'pipeline.step.failed':
        this._onStepFailed(payload);
        break;
      case 'pipeline.llm.response':
        this._onLlmResponse(payload);
        break;
      case 'pipeline.run.completed':
        this._onRunCompleted(payload);
        break;
      case 'pipeline.run.failed':
        this._onRunFailed(payload);
        break;
      case 'pipeline.run.cancelled':
        this._onRunCancelled(payload);
        break;
      default:
        break;
    }
  }

  _onRunStarted(payload) {
    const { runId, pipelineId, triggeredBy, at } = payload;
    const state = {
      pipelineId: pipelineId || 'unknown',
      runId,
      status: 'running',
      triggeredBy: triggeredBy?.userId || (typeof triggeredBy === 'string' ? triggeredBy : 'unknown'),
      triggerType: triggeredBy?.triggerType || 'manual',
      startedAt: at || new Date().toISOString(),
      stepsSummary: {},
      tokenUsage: {},
      estimatedCostUsd: 0,
      lastEventAt: new Date().toISOString(),
    };
    this.runCache.set(runId, state);
    this._persist(state);
  }

  _onStepStarted(payload) {
    const state = this.runCache.get(payload.runId);
    if (!state) return;
    const stepId = payload.stepId || payload.nodeId;
    if (!stepId) return;
    state.stepsSummary[stepId] = {
      status: 'running',
      startedAt: payload.at || new Date().toISOString(),
    };
    state.lastEventAt = new Date().toISOString();
  }

  _onStepCompleted(payload) {
    const state = this.runCache.get(payload.runId);
    if (!state) return;
    const stepId = payload.stepId || payload.nodeId;
    if (!stepId) return;
    const step = state.stepsSummary[stepId] || {};
    step.status = 'completed';
    step.completedAt = payload.at || new Date().toISOString();
    if (payload.durationMs != null) step.durationMs = payload.durationMs;
    if (payload.output !== undefined) {
      const outputStr = JSON.stringify(payload.output);
      step.output = outputStr.length > 100000 ? '[truncated]' : payload.output;
    }
    state.stepsSummary[stepId] = step;
    state.lastEventAt = new Date().toISOString();
  }

  _onStepFailed(payload) {
    const state = this.runCache.get(payload.runId);
    if (!state) return;
    const stepId = payload.stepId || payload.nodeId;
    if (!stepId) return;
    const step = state.stepsSummary[stepId] || {};
    step.status = 'failed';
    step.error = payload.error?.message || payload.error || 'unknown error';
    state.stepsSummary[stepId] = step;
    state.lastEventAt = new Date().toISOString();
  }

  _onLlmResponse(payload) {
    const state = this.runCache.get(payload.runId);
    if (!state) return;
    const model = payload.model || 'unknown';
    const usage = state.tokenUsage[model] || { tokensIn: 0, tokensOut: 0 };
    usage.tokensIn += payload.tokensIn || payload.inputTokens || 0;
    usage.tokensOut += payload.tokensOut || payload.outputTokens || 0;
    state.tokenUsage[model] = usage;
    state.lastEventAt = new Date().toISOString();
  }

  _onRunCompleted(payload) {
    const state = this.runCache.get(payload.runId);
    if (!state) return;
    state.status = 'succeeded';
    state.completedAt = payload.at || new Date().toISOString();
    state.lastEventAt = new Date().toISOString();
    this._persist(state);
    this.runCache.delete(payload.runId);
  }

  _onRunFailed(payload) {
    const state = this.runCache.get(payload.runId);
    if (!state) return;
    state.status = 'failed';
    state.completedAt = payload.at || new Date().toISOString();
    state.error = payload.error?.message || payload.error || 'unknown error';
    state.lastEventAt = new Date().toISOString();
    this._persist(state);
    this.runCache.delete(payload.runId);
  }

  _onRunCancelled(payload) {
    const state = this.runCache.get(payload.runId);
    if (!state) return;
    state.status = 'canceled';
    state.completedAt = payload.at || new Date().toISOString();
    state.lastEventAt = new Date().toISOString();
    this._persist(state);
    this.runCache.delete(payload.runId);
  }

  async _persist(state) {
    const item = {
      pipelineId: state.pipelineId,
      runId: state.runId,
      status: state.status,
      triggeredBy: state.triggeredBy,
      triggerType: state.triggerType,
      startedAt: state.startedAt,
      lastEventAt: state.lastEventAt,
      ttl: Math.floor(Date.now() / 1000) + TTL_SECONDS,
    };
    if (state.completedAt) item.completedAt = state.completedAt;
    if (state.error) item.error = state.error;
    if (Object.keys(state.stepsSummary).length > 0) item.stepsSummary = state.stepsSummary;
    if (Object.keys(state.tokenUsage).length > 0) item.tokenUsage = state.tokenUsage;
    if (state.estimatedCostUsd > 0) item.estimatedCostUsd = state.estimatedCostUsd;

    try {
      await this.client.send(new PutItemCommand({
        TableName: TABLE,
        Item: marshallItem(item),
      }));
      this.logger.info('[GatewayRunPersistence] persisted', { runId: state.runId, status: state.status });
    } catch (err) {
      this.logger.error('[GatewayRunPersistence] DDB write failed', {
        runId: state.runId,
        error: err?.message || err,
      });
    }
  }
}

module.exports = { GatewayRunPersistence };
