import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { Vpc, SecurityGroup } from 'aws-cdk-lib/aws-ec2';
import { Table, AttributeType } from 'aws-cdk-lib/aws-dynamodb';
import { Repository } from 'aws-cdk-lib/aws-ecr';
import { AccessPoint, FileSystem } from 'aws-cdk-lib/aws-efs';
import { Cluster, CpuArchitecture } from 'aws-cdk-lib/aws-ecs';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { PrivateDnsNamespace } from 'aws-cdk-lib/aws-servicediscovery';
import { DocumentWorkspaceServices, ApplicationTables, DocumentWorkspaceServicesProps } from '../lib/document-workspace-services';

function fixture() {
  const stack = new Stack(new App(), 'Test', { env: { account: '111111111111', region: 'us-east-1' } });
  const vpc = new Vpc(stack, 'Vpc');
  const cluster = new Cluster(stack, 'Cluster', { vpc });
  const namespace = new PrivateDnsNamespace(stack, 'Dns', { vpc, name: 'documents.local' });
  const image = { repository: Repository.fromRepositoryName(stack, 'Repo', 'documents'), digest: 'sha256:' + 'a'.repeat(64) };
  const secret = new Secret(stack, 'Secret');
  const tables = new ApplicationTables(stack, 'Tables', { tablePrefix: 'assessment-' });
  const fileSystem = new FileSystem(stack, 'Assets', { vpc });
  const accessPoint = new AccessPoint(stack, 'AssetsPoint', { fileSystem, path: '/documents', posixUser: { uid: '1000', gid: '1000' }, createAcl: { ownerUid: '1000', ownerGid: '1000', permissions: '750' } });
  const props: DocumentWorkspaceServicesProps = {
    vpc, cluster, namespace, servicePrefix: 'assessment', cpuArchitecture: CpuArchitecture.ARM64,
    images: { gateway: image, platform: image, catalog: image, mq: image },
    tables, tablePrefix: 'assessment-', gatewayTableNames: ['crdt-snapshots', 'crdt-documents', 'file-uploads'], platformTableNames: [...tables.tables.keys()],
    messageQueueTable: new Table(stack, 'Queue', { partitionKey: { name: 'pk', type: AttributeType.STRING }, sortKey: { name: 'sk', type: AttributeType.STRING }, timeToLiveAttribute: 'ttl' }),
    redis: { host: 'redis.documents.local', securityGroup: new SecurityGroup(stack, 'Redis', { vpc }) },
    uploads: { accessPoint, securityGroup: fileSystem.connections.securityGroups[0]! },
    tenantId: 'assessment', grantIssuer: 'assessment-bff', grantKeyId: 'v1', grantPublicKey: secret,
    sessionEpochUrl: 'http://bff.documents.local:3001/internal/document-grants/session', documentPolicySecret: secret,
    mqAuthSecret: secret, catalogAuthSecret: secret, gatewayServiceAuthSecret: secret, videoWebhookSecret: secret, videoAdminSecret: secret,
    cognito: { region: 'us-east-1', userPoolId: 'us-east-1_pool' },
  };
  return { stack, props };
}

test('packages private, immutable, authenticated single-writer services with durable assets', () => {
  const { stack, props } = fixture();
  const services = new DocumentWorkspaceServices(stack, 'Documents', props);
  const template = Template.fromStack(stack);
  const ecs = Object.values(template.findResources('AWS::ECS::Service')) as any[];
  expect(ecs).toHaveLength(4);
  for (const service of ecs) {
    expect(service.Properties.DesiredCount).toBe(1);
    expect(service.Properties.DeploymentConfiguration.MinimumHealthyPercent).toBe(0);
    expect(service.Properties.DeploymentConfiguration.MaximumPercent).toBe(100);
    expect(service.Properties.NetworkConfiguration.AwsvpcConfiguration.AssignPublicIp).toBe('DISABLED');
  }
  const tasks = Object.values(template.findResources('AWS::ECS::TaskDefinition')) as any[];
  for (const task of tasks) {
    expect(task.Properties.RuntimePlatform.CpuArchitecture).toBe('ARM64');
    for (const container of task.Properties.ContainerDefinitions) {
      expect(JSON.stringify(container.Image)).toContain('@sha256:');
      expect(container.Environment).toContainEqual({ Name: 'NODE_ENV', Value: 'production' });
      expect(container.Environment.some((entry: any) => entry.Name === 'SKIP_AUTH')).toBe(false);
    }
  }
  const gateway = tasks.find(t => t.Properties.ContainerDefinitions[0].Name === 'gateway');
  expect(gateway.Properties.Volumes[0].EFSVolumeConfiguration.TransitEncryption).toBe('ENABLED');
  expect(gateway.Properties.Volumes[0].EFSVolumeConfiguration.AuthorizationConfig.IAM).toBe('ENABLED');
  const platform = tasks.find(t => t.Properties.ContainerDefinitions[0].Name === 'platform');
  expect(platform.Properties.ContainerDefinitions[0].Secrets.map((s: any) => s.Name)).toEqual(expect.arrayContaining(['DOCUMENT_GRANT_PUBLIC_KEY', 'DOCUMENT_POLICY_SECRET', 'MQ_SERVICE_AUTH_SECRET']));
  const policies = JSON.stringify(template.findResources('AWS::IAM::Policy'));
  expect(policies).toContain('elasticfilesystem:ClientWrite');
  expect(policies).not.toContain('dynamodb:CreateTable');
  expect(services.platformUrl).toBe('http://assessment-platform.documents.local:3001');
  expect(services.gatewayUrl).toBe('http://assessment-gateway.documents.local:8080');
});

test('refuses mutable image tags before creating services', () => {
  const { stack, props } = fixture();
  expect(() => new DocumentWorkspaceServices(stack, 'Documents', { ...props, images: { ...props.images, gateway: { ...props.images.gateway, digest: 'latest' } } })).toThrow('immutable');
});

test('refuses missing upload metadata grant', () => {
  const { stack, props } = fixture();
  expect(() => new DocumentWorkspaceServices(stack, 'Documents', { ...props, gatewayTableNames: ['crdt-snapshots', 'crdt-documents'] })).toThrow('file-uploads');
});
