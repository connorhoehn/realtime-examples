// The adopter quickstart creates its tables with k8s/scripts/init-dynamodb.sh.
// The script had no chat tables, so the gateway came up healthy and refused
// every chat message ("Message could not be stored").
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const script = readFileSync(join(root, 'k8s/scripts/init-dynamodb.sh'), 'utf8');
const { tables } = require('../infra/dynamodb-schemas.json');

const declared = (name) => {
  const block = script.split(/^create_table /m).find((part) => part.startsWith(`${name} `));
  if (!block) return null;
  const [table, indexes = ''] = block.split('--global-secondary-indexes');
  return {
    hash: /AttributeName=(\w+),KeyType=HASH/.exec(table)?.[1],
    range: /AttributeName=(\w+),KeyType=RANGE/.exec(table)?.[1],
    indexes: [...indexes.matchAll(/"IndexName":"([^"]+)"/g)].map((m) => m[1]),
  };
};

describe('init-dynamodb.sh', () => {
  test.each(tables.filter((t) => t.tableName.startsWith('chat-')).map((t) => [t.tableName, t]))(
    'creates %s with the keys in the table manifest',
    (name, table) => {
      expect(declared(name)).toEqual({
        hash: table.hashKey.name,
        range: table.rangeKey.name,
        indexes: (table.gsi ?? []).map((g) => g.indexName),
      });
    },
  );

  test('the copy packaged in the Helm chart is the same file', () => {
    expect(readFileSync(join(root, 'k8s/helm/realtime-examples/files/init-dynamodb.sh'), 'utf8')).toBe(script);
  });
});
