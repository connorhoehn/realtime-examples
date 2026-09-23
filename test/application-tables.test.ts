import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Table } from 'aws-cdk-lib/aws-dynamodb';
import { Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { ApplicationTables } from '../lib/application-tables';
const schema = require('../infra/dynamodb-schemas.json');
function stack() { return new Stack(new App(), 'Test', { env: { account: '111111111111', region: 'us-east-1' } }); }

test('synthesizes the shared application schema with retention, PITR, TTLs and GSIs', () => {
  const s = stack();
  new ApplicationTables(s, 'Tables', { tablePrefix: 'test-realtime-' });
  const template = Template.fromStack(s);
  template.resourceCountIs('AWS::DynamoDB::Table', 53);
  const resources = Object.values(template.findResources('AWS::DynamoDB::Table')) as any[];
  for (const spec of schema.tables) {
    const resource = resources.find(r => r.Properties.TableName === 'test-realtime-' + spec.tableName);
    expect(resource.DeletionPolicy).toBe('Retain');
    expect(resource.UpdateReplacePolicy).toBe('Retain');
    expect(resource.Properties.DeletionProtectionEnabled).toBe(true);
    expect(resource.Properties.PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled).toBe(true);
    const keys = [{ AttributeName: spec.hashKey.name, KeyType: 'HASH' }];
    if (spec.rangeKey) keys.push({ AttributeName: spec.rangeKey.name, KeyType: 'RANGE' });
    expect(resource.Properties.KeySchema).toEqual(keys);
    for (const gsi of spec.gsi ?? []) {
      const indexKeys = [{ AttributeName: gsi.hashKey.name, KeyType: 'HASH' }];
      if (gsi.rangeKey) indexKeys.push({ AttributeName: gsi.rangeKey.name, KeyType: 'RANGE' });
      expect(resource.Properties.GlobalSecondaryIndexes).toContainEqual(expect.objectContaining({
        IndexName: gsi.indexName, KeySchema: indexKeys, Projection: { ProjectionType: gsi.projection },
      }));
    }
    if (spec.ttlAttribute) expect(resource.Properties.TimeToLiveSpecification).toEqual({ AttributeName: spec.ttlAttribute, Enabled: true });
  }
});

test('injects an existing table without provisioning or modifying it and scopes task grants', () => {
  const s = stack();
  const existing = Table.fromTableName(s, 'Existing', 'existing-snapshots');
  const tables = new ApplicationTables(s, 'Tables', { tablePrefix: 'test-',
    tableNames: ['crdt-snapshots', 'social-profiles'], existingTables: { 'crdt-snapshots': existing } });
  const role = new Role(s, 'Task', { assumedBy: new ServicePrincipal('ecs-tasks.amazonaws.com') });
  tables.grantReadWriteData(role, ['crdt-snapshots']);
  const template = Template.fromStack(s);
  template.resourceCountIs('AWS::DynamoDB::Table', 1);
  template.hasResourceProperties('AWS::DynamoDB::Table', { TableName: 'test-social-profiles' });
  template.hasResourceProperties('AWS::IAM::Policy', { PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({
    Resource: Match.anyValue(), Action: Match.arrayWith(['dynamodb:PutItem']),
  })]) } });
  expect(JSON.stringify(template.findResources('AWS::IAM::Policy'))).toContain('existing-snapshots');
  expect(JSON.stringify(template.findResources('AWS::IAM::Policy'))).not.toContain('social-profiles');
  expect(tables.get('crdt-snapshots')).toBe(existing);
  expect(() => tables.get('not-selected')).toThrow('not selected');
});

test.each([
  { tablePrefix: '' },
  { tablePrefix: 'test-', tableNames: ['unknown'] },
  { tablePrefix: 'test-', tableNames: ['crdt-snapshots', 'crdt-snapshots'] },
])('rejects unsafe or unknown schema selection %#', props => {
  expect(() => new ApplicationTables(stack(), 'Tables', props)).toThrow();
});
