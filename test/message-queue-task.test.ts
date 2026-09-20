import { App, Stack } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { Table } from 'aws-cdk-lib/aws-dynamodb';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { CpuArchitecture } from 'aws-cdk-lib/aws-ecs';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { MessageQueueTask } from '../lib/message-queue-task';

function fixtures() {
  const stack = new Stack(new App(), 'Test', { env: { account: '111111111111', region: 'us-east-1' } });
  const props = {
    table: Table.fromTableName(stack, 'Data', 'orgiq-mq'),
    repository: Repository.fromRepositoryName(stack, 'Image', 'mq'),
    imageDigest: 'sha256:' + 'a'.repeat(64),
    serviceAuthSecret: Secret.fromSecretCompleteArn(stack, 'Auth', 'arn:aws:secretsmanager:us-east-1:111111111111:secret:mq-auth-abcdef'),
    allowedServices: ['platform-api', 'realtime-examples'], cpuArchitecture: CpuArchitecture.ARM64,
  };
  return { stack, props };
}

test('synthesizes pinned authenticated durable compute without launching an overlapping owner', () => {
  const { stack, props } = fixtures();
  new MessageQueueTask(stack, 'MQ', props);
  const template = Template.fromStack(stack);
  template.resourceCountIs('AWS::ECS::Service', 0);
  template.resourceCountIs('AWS::EC2::VPC', 0);
  template.resourceCountIs('AWS::DynamoDB::Table', 0);
  template.hasResourceProperties('AWS::ECS::TaskDefinition', {
    RuntimePlatform: { CpuArchitecture: 'ARM64', OperatingSystemFamily: 'LINUX' },
    ContainerDefinitions: Match.arrayWith([Match.objectLike({
      Image: Match.anyValue(), ReadonlyRootFilesystem: true, StopTimeout: 60,
      Environment: Match.arrayWith([
        { Name: 'NODE_ENV', Value: 'production' }, { Name: 'MESSAGE_QUEUE_STORE', Value: 'ddb' },
        { Name: 'MESSAGE_QUEUE_TABLE', Value: 'orgiq-mq' },
      ]),
      Secrets: [{ Name: 'MQ_SERVICE_AUTH_SECRET', ValueFrom: props.serviceAuthSecret.secretArn }],
      HealthCheck: Match.objectLike({ Command: Match.arrayWith(['CMD', 'node', '-e']) }),
    })]),
  });
  // CDK exposes untyped CloudFormation JSON; narrow only the fields inspected below.
  const json = template.toJSON();
  const task = Object.values(json.Resources).find((resource: any) => resource.Type === 'AWS::ECS::TaskDefinition') as any;
  const container = task.Properties.ContainerDefinitions[0];
  expect(JSON.stringify(container.Image)).toContain('@' + props.imageDigest);
  expect(container.Environment.some((entry: any) => /SECRET|ACCESS_KEY|ENDPOINT/.test(entry.Name))).toBe(false);
  const policies = Object.values(json.Resources).filter((resource: any) => resource.Type === 'AWS::IAM::Policy') as any[];
  const statements = policies.flatMap(policy => policy.Properties.PolicyDocument.Statement);
  const ddb = statements.filter(statement => JSON.stringify(statement.Action).includes('dynamodb:'));
  expect(ddb.length).toBeGreaterThan(0);
  expect(JSON.stringify(ddb)).toContain('orgiq-mq');
  expect(JSON.stringify(ddb)).not.toContain('dynamodb:CreateTable');
  expect(JSON.stringify(statements)).toContain('secretsmanager:GetSecretValue');
  expect(JSON.stringify(statements)).toContain('ecr:BatchGetImage');
});

test.each(['latest', 'sha256:abc', 'repo:tag'])('rejects mutable/invalid image %s', imageDigest => {
  const { stack, props } = fixtures();
  expect(() => new MessageQueueTask(stack, 'MQ', { ...props, imageDigest })).toThrow('immutable');
});

test('requires an explicit caller allowlist', () => {
  const { stack, props } = fixtures();
  expect(() => new MessageQueueTask(stack, 'MQ', { ...props, allowedServices: [] })).toThrow('service IDs');
});
