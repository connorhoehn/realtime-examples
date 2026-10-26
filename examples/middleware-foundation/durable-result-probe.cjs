#!/usr/bin/env node
// Drive and inspect platform-api's own compiled work-graph path from inside its
// container: source publisher -> transactional outbox -> MQ -> work-graph
// consumer -> conditional projection commit (+ its own outbox row) -> projection
// changed event and Redis signal. The probe only injects source records and
// reads authoritative rows; every write in between is application code running
// in the platform-api process.
//
//   node durable-result-probe.cjs seed
//   node durable-result-probe.cjs publish <runId> <status>
//   node durable-result-probe.cjs replay <eventJson>       (same eventId again)
//   node durable-result-probe.cjs count
//   node durable-result-probe.cjs stale <runId>
const { QueryCommand, ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient } = require('./dist/lib/aws-clients');
const { tableName } = require('./dist/lib/ddb-table-name');
const { publishDurable } = require('./dist/lib/event-catalog');
const { workSourceAccountRepo } = require('./dist/repositories');
const { platformWorkGraphSourcePublisher } = require('./dist/work-graph/sources/platformPublisher');

const ORG = 'org-c9';
const ACTOR = 'person-c9';
const SUBJECT = 'subject-c9';
const DAY = '2026-10-26';
const PK = `WG#${ORG}#${ACTOR}#${DAY}`;
const WORK_GRAPH = tableName('work-graph');
const OUTBOX = tableName('social-outbox');

async function queryAll(input) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await docClient.send(new QueryCommand({ ...input, ExclusiveStartKey }));
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function scanAll(input) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await docClient.send(new ScanCommand({ ...input, ExclusiveStartKey }));
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

const commands = {
  async seed() {
    const existing = await workSourceAccountRepo.resolve('pipeline', 'platform-api', ORG, SUBJECT);
    if (!existing) {
      await workSourceAccountRepo.put({
        source: 'pipeline', producerServiceId: 'platform-api', producerOrganizationId: ORG,
        sourceSubject: SUBJECT, organizationId: ORG, actorId: ACTOR, revision: 1,
        updatedAt: new Date().toISOString(),
      }, null);
    }
    return { seeded: true };
  },
  async publish(runId, status) {
    const result = await platformWorkGraphSourcePublisher.pipeline({
      kind: 'pipeline-run',
      run: { runId, pipelineId: 'pipeline-c9', status, startedAt: `${DAY}T12:00:00.000Z` },
      attributedSubject: SUBJECT,
      occurredAt: `${DAY}T12:${String(Math.floor(Math.random() * 59)).padStart(2, '0')}:00.000Z`,
    }, { organizationId: ORG, sourceSubject: SUBJECT });
    if (!result.published) throw new Error(`not published: ${result.reason}`);
    return { eventId: result.event.eventId, event: result.event };
  },
  async replay(eventJson) {
    // A second outbox row carrying the identical event: what a redelivery
    // after a lost ACK looks like to the consumer.
    const event = JSON.parse(eventJson);
    await publishDurable(`work-graph.${event.source}.lifecycle.v1`, event);
    return { replayed: event.eventId };
  },
  async count() {
    const rows = await queryAll({ TableName: WORK_GRAPH, KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: { ':pk': PK }, ConsistentRead: true });
    const events = rows.filter((row) => row.itemKind === 'event');
    const deltas = rows.filter((row) => row.itemKind === 'delta');
    const watermarks = deltas.map((row) => Number(row.watermark)).sort((a, b) => a - b);
    const outbox = await scanAll({ TableName: OUTBOX, ConsistentRead: true });
    const pending = outbox.filter((row) => row.status !== 'PROCESSED' && String(row.eventType).startsWith('work-graph.'));
    return {
      events: events.length,
      distinctEventIds: new Set(events.map((row) => row.eventId)).size,
      deltas: deltas.length,
      revision: watermarks.at(-1) ?? 0,
      watermarksContiguous: watermarks.every((value, index) => value === index + 1),
      sourceOutboxPending: pending.length,
    };
  },
  async stale(runId) {
    // A completion carrying an old expected revision must be refused by the
    // conditional commit and leave the authoritative rows untouched.
    const { workGraphRepository } = require('./dist/work-graph/runtime');
    const before = await commands.count();
    const { event } = await commands.publishLocal(runId);
    const current = await workGraphRepository.loadProjection(ORG, ACTOR, DAY);
    if (!current || current.revision < 1) throw new Error('stale check needs a committed projection');
    let refused = null;
    try {
      await workGraphRepository.commitEvent(event, current.revision - 1, null);
    } catch (error) {
      refused = error.name;
    }
    const after = await commands.count();
    return { refused, unchanged: JSON.stringify(before) === JSON.stringify(after), before, after };
  },
  async publishLocal(runId) {
    // Build an authentic event without enqueueing it (used only by `stale`).
    const { mapPipeline } = require('./dist/work-graph/sources/mapPipeline');
    const mapped = mapPipeline({
      kind: 'pipeline-run', run: { runId, pipelineId: 'pipeline-c9', status: 'completed', startedAt: `${DAY}T12:00:00.000Z` },
      attributedSubject: SUBJECT, occurredAt: `${DAY}T13:00:00.000Z`,
    }, {
      actor: { actorId: ACTOR, organizationId: ORG, sourceSubject: SUBJECT },
      producer: { serviceId: 'platform-api', organizationId: ORG, credentialId: 'platform-api-runtime' },
      receivedAt: new Date().toISOString(),
    });
    if (!mapped.supported) throw new Error(mapped.reason);
    return { event: mapped.event };
  },
};

const [command, ...args] = process.argv.slice(2);
if (!commands[command]) {
  console.error(`unknown command ${command}`);
  process.exit(2);
}
commands[command](...args).then((result) => {
  console.log(JSON.stringify(result));
  process.exit(0);
}, (error) => {
  console.error(error);
  process.exit(1);
});
