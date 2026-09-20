const { test } = require('node:test');
const assert = require('node:assert/strict');
const { tableInput, initialize } = require('../../scripts/init-dynamodb.cjs');
const schema = { tables: [{ tableName: 'documents', hashKey: { name: 'id', type: 'S' }, billing: 'PAY_PER_REQUEST',
  gsi: [{ indexName: 'owner-index', hashKey: { name: 'owner', type: 'S' }, projection: 'ALL' }] }] };
const opts = { log() {}, pollMs: 0, timeoutMs: 50 };
function fake(initial) {
  let table = initial ? { ...initial, GlobalSecondaryIndexes: initial.GlobalSecondaryIndexes?.map(g => ({ IndexStatus: 'ACTIVE', ...g })) } : undefined;
  const calls = [];
  const client = { async send(command) {
    const name = command.constructor.name;
    calls.push(name);
    if (name === 'ListTablesCommand') return {};
    if (name === 'DescribeTableCommand') {
      if (!table) throw Object.assign(Error('missing'), { name: 'ResourceNotFoundException' });
      return { Table: table };
    }
    if (name === 'CreateTableCommand') {
      table = { ...structuredClone(command.input), TableStatus: 'ACTIVE',
        GlobalSecondaryIndexes: command.input.GlobalSecondaryIndexes?.map(g => ({ ...g, IndexStatus: 'ACTIVE' })) };
      return {};
    }
    if (name === 'UpdateTableCommand') {
      table.GlobalSecondaryIndexes ??= [];
      table.GlobalSecondaryIndexes.push({ ...command.input.GlobalSecondaryIndexUpdates[0].Create, IndexStatus: 'ACTIVE' });
      return {};
    }
    throw Error(`Unexpected ${name}`);
  } };
  return { client, calls };
}
test('fresh bootstrap creates once and second bootstrap is read-only', async () => {
  const { client, calls } = fake();
  assert.deepEqual(await initialize(client, schema, opts), { tables: 1 });
  calls.length = 0;
  await initialize(client, schema, opts);
  assert(!calls.some(c => /Create|Update/.test(c)));
});
test('adds a missing index without recreating the existing table', async () => {
  const input = tableInput(schema.tables[0]);
  const { client, calls } = fake({ ...input, TableStatus: 'ACTIVE', GlobalSecondaryIndexes: [] });
  await initialize(client, schema, opts);
  assert(calls.includes('UpdateTableCommand'));
  assert(!calls.includes('CreateTableCommand'));
});
test('rejects wrong primary key and never mutates it', async () => {
  const { client, calls } = fake({ ...tableInput(schema.tables[0]), TableStatus: 'ACTIVE', KeySchema: [{ AttributeName: 'wrong', KeyType: 'HASH' }] });
  await assert.rejects(initialize(client, schema, opts), /Schema mismatch.*primary key/);
  assert(!calls.some(c => /Create|Update/.test(c)));
});
test('rejects wrong GSI definition instead of treating its name as success', async () => {
  const input = tableInput(schema.tables[0]);
  input.GlobalSecondaryIndexes[0].KeySchema[0].AttributeName = 'wrong';
  input.GlobalSecondaryIndexes[0].IndexStatus = 'ACTIVE';
  const { client } = fake({ ...input, TableStatus: 'ACTIVE' });
  await assert.rejects(initialize(client, schema, opts), /Schema mismatch.*index/);
});
test('authorization failure propagates immediately', async () => {
  let calls = 0;
  const client = { async send() { calls++; throw Object.assign(Error('denied'), { name: 'AccessDeniedException' }); } };
  await assert.rejects(initialize(client, schema, opts), /denied/);
  assert.equal(calls, 1);
});
test('unavailable database has a bounded readiness deadline', async () => {
  const client = { async send() { throw Object.assign(Error('offline'), { code: 'ECONNREFUSED' }); } };
  await assert.rejects(initialize(client, schema, { ...opts, timeoutMs: 2 }), /Timed out/);
});
test('manifest includes every historical shell table and current migration indexes', () => {
  const manifest = require('../../infra/dynamodb-schemas.json');
  assert.equal(manifest.tables.length, 51);
  const hangouts = tableInput(manifest.tables.find(t => t.tableName === 'hangout-rooms'));
  assert(hangouts.GlobalSecondaryIndexes.some(g => g.IndexName === 'teamId-index'));
  const dlq = tableInput(manifest.tables.find(t => t.tableName === 'pipeline-dlq'));
  assert.equal(dlq.GlobalSecondaryIndexes[0].KeySchema[0].AttributeName, 'partitionKey');
});
