#!/usr/bin/env node
// Local schema bootstrap shared by Tilt and the isolated container foundation.
// No table deletion or destructive schema migration. AWS provisioning stays in CDK.
const fs = require('node:fs');
const path = require('node:path');
const {
  DynamoDBClient, ListTablesCommand, DescribeTableCommand, CreateTableCommand,
  UpdateTableCommand, DescribeTimeToLiveCommand, UpdateTimeToLiveCommand,
} = require('@aws-sdk/client-dynamodb');

function tableInput(table, prefix = '') {
  const attrs = new Map();
  const keys = shape => ['hashKey', 'rangeKey'].flatMap((kind, index) => {
    const key = shape[kind];
    if (!key) return [];
    if (!key.name || !['S', 'N', 'B'].includes(key.type)) throw Error(`Invalid key in ${table.tableName}`);
    if (attrs.has(key.name) && attrs.get(key.name) !== key.type) throw Error(`Conflicting key type: ${key.name}`);
    attrs.set(key.name, key.type);
    return [{ AttributeName: key.name, KeyType: index === 0 ? 'HASH' : 'RANGE' }];
  });
  if (!table.hashKey || !table.tableName) throw Error('Table requires a name and hash key');
  const KeySchema = keys(table);
  const GlobalSecondaryIndexes = (table.gsi ?? []).map(g => {
    if (!g.hashKey || !g.indexName || g.projection !== 'ALL') throw Error(`Unsupported index in ${table.tableName}`);
    return { IndexName: g.indexName, KeySchema: keys(g), Projection: { ProjectionType: g.projection } };
  });
  return {
    TableName: prefix + table.tableName, BillingMode: 'PAY_PER_REQUEST', KeySchema,
    AttributeDefinitions: [...attrs].map(([AttributeName, AttributeType]) => ({ AttributeName, AttributeType })),
    ...(GlobalSecondaryIndexes.length ? { GlobalSecondaryIndexes } : {}),
  };
}
const normalizedKeys = keys => (keys ?? []).map(k => [k.KeyType, k.AttributeName]).sort((a, b) => a[0].localeCompare(b[0]));
const sameKeys = (a, b) => JSON.stringify(normalizedKeys(a)) === JSON.stringify(normalizedKeys(b));

function verifyExisting(expected, actual) {
  const fail = detail => { throw Error(`Schema mismatch for ${expected.TableName}: ${detail}`); };
  if (!sameKeys(expected.KeySchema, actual.KeySchema)) fail('primary key');
  const actualAttrs = new Map((actual.AttributeDefinitions ?? []).map(a => [a.AttributeName, a.AttributeType]));
  for (const attr of expected.AttributeDefinitions) {
    if (actualAttrs.has(attr.AttributeName) && actualAttrs.get(attr.AttributeName) !== attr.AttributeType) fail(`type of ${attr.AttributeName}`);
  }
  for (const index of expected.GlobalSecondaryIndexes ?? []) {
    const found = actual.GlobalSecondaryIndexes?.find(g => g.IndexName === index.IndexName);
    if (found && (!sameKeys(index.KeySchema, found.KeySchema) || found.Projection?.ProjectionType !== index.Projection.ProjectionType)) {
      fail(`index ${index.IndexName}`);
    }
  }
}

async function initialize(client, schema, { prefix = '', timeoutMs = 180000, pollMs = 250, log = console.log } = {}) {
  // Validate the complete manifest before making any mutations.
  const inputs = schema.tables.map(t => tableInput(t, prefix));
  if (new Set(inputs.map(t => t.TableName)).size !== inputs.length) throw Error('Duplicate table names in schema');
  const deadline = Date.now() + timeoutMs;
  const pause = async () => {
    if (Date.now() >= deadline) throw Error('Timed out waiting for database schema readiness');
    await new Promise(resolve => setTimeout(resolve, pollMs));
  };
  // The SDK has bounded request timeouts in the CLI. Retry connection startup,
  // but do not turn denied credentials or invalid configuration into readiness.
  while (true) {
    try { await client.send(new ListTablesCommand({ Limit: 1 })); break; }
    catch (error) {
      if (!['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'TimeoutError', 'ServiceUnavailable', 'InternalServerError'].includes(error.code ?? error.name)) throw error;
      await pause();
    }
  }
  async function active(name) {
    while (true) {
      let Table;
      try { ({ Table } = await client.send(new DescribeTableCommand({ TableName: name }))); }
      catch (error) {
        if (error.name !== 'ResourceNotFoundException') throw error;
        await pause();
        continue;
      }
      if (Table?.TableStatus === 'ACTIVE' && (Table.GlobalSecondaryIndexes ?? []).every(g => g.IndexStatus === 'ACTIVE')) return Table;
      await pause();
    }
  }
  for (let i = 0; i < inputs.length; i++) {
    const expected = inputs[i];
    let actual;
    try { actual = (await client.send(new DescribeTableCommand({ TableName: expected.TableName }))).Table; }
    catch (error) {
      if (error.name !== 'ResourceNotFoundException') throw error;
      try { await client.send(new CreateTableCommand(expected)); }
      catch (createError) { if (createError.name !== 'ResourceInUseException') throw createError; }
    }
    actual = await active(expected.TableName);
    verifyExisting(expected, actual);
    for (const index of expected.GlobalSecondaryIndexes ?? []) {
      if (actual.GlobalSecondaryIndexes?.some(g => g.IndexName === index.IndexName)) continue;
      const names = new Set(index.KeySchema.map(k => k.AttributeName));
      await client.send(new UpdateTableCommand({
        TableName: expected.TableName,
        AttributeDefinitions: expected.AttributeDefinitions.filter(a => names.has(a.AttributeName)),
        GlobalSecondaryIndexUpdates: [{ Create: index }],
      }));
      actual = await active(expected.TableName);
      verifyExisting(expected, actual);
      if (!actual.GlobalSecondaryIndexes?.some(g => g.IndexName === index.IndexName)) throw Error(`Index missing after update: ${index.IndexName}`);
    }
    const ttl = schema.tables[i].ttlAttribute;
    if (ttl) {
      const { TimeToLiveDescription: current } = await client.send(new DescribeTimeToLiveCommand({ TableName: expected.TableName }));
      if (['ENABLED', 'ENABLING'].includes(current?.TimeToLiveStatus)) {
        if (current.AttributeName !== ttl) throw Error(`Schema mismatch for ${expected.TableName}: TTL attribute`);
      } else {
        await client.send(new UpdateTimeToLiveCommand({ TableName: expected.TableName, TimeToLiveSpecification: { Enabled: true, AttributeName: ttl } }));
      }
    }
    log(`ready ${expected.TableName}`);
  }
  return { tables: inputs.length };
}

async function main() {
  const endpoints = (process.env.DYNAMODB_ENDPOINTS || process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000').split(',').map(s => s.trim()).filter(Boolean);
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../infra/dynamodb-schemas.json'), 'utf8'));
  for (const endpoint of endpoints) {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || /(^|\.)amazonaws\.com(?:\.cn)?$/.test(url.hostname)) throw Error('This initializer is for explicit local endpoints; use CDK for AWS tables');
    const client = new DynamoDBClient({ endpoint, region: process.env.AWS_REGION || 'us-east-1',
      // DynamoDB Local accepts only alphanumeric access key IDs.
      credentials: { accessKeyId: 'localbootstrap', secretAccessKey: 'localbootstrap' }, maxAttempts: 2,
      requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 } });
    try { await initialize(client, schema, { prefix: process.env.DDB_TABLE_PREFIX || '' }); }
    finally { client.destroy(); }
  }
}
module.exports = { tableInput, verifyExisting, initialize };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
