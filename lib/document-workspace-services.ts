import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { IVpc, ISecurityGroup, Port, SecurityGroup, SubnetSelection, SubnetType } from 'aws-cdk-lib/aws-ec2';
import { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { IRepository } from 'aws-cdk-lib/aws-ecr';
import { IAccessPoint } from 'aws-cdk-lib/aws-efs';
import { ContainerImage, CpuArchitecture, FargateService, FargateTaskDefinition, ICluster, LogDriver, OperatingSystemFamily, Secret } from 'aws-cdk-lib/aws-ecs';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { ISecret } from 'aws-cdk-lib/aws-secretsmanager';
import { IPrivateDnsNamespace } from 'aws-cdk-lib/aws-servicediscovery';
import { Construct } from 'constructs';
import { ApplicationTables } from './application-tables';
import { MessageQueueTask } from './message-queue-task';

export { ApplicationTables } from './application-tables';
export { MessageQueueTask } from './message-queue-task';
export { RedisService } from './redis-service';
export interface DocumentServiceImage { readonly repository: IRepository; readonly digest: string }
export interface DocumentWorkspaceServicesProps {
  readonly vpc: IVpc;
  readonly cluster: ICluster;
  readonly namespace: IPrivateDnsNamespace;
  readonly subnets?: SubnetSelection;
  readonly servicePrefix: string;
  readonly cpuArchitecture: CpuArchitecture;
  readonly images: Readonly<Record<'gateway' | 'platform' | 'catalog' | 'mq', DocumentServiceImage>>;
  readonly tables: ApplicationTables;
  readonly tablePrefix: string;
  /** Runtime feature selection determines the explicit table grants, not wildcard IAM. */
  readonly gatewayTableNames: readonly string[];
  readonly platformTableNames: readonly string[];
  readonly messageQueueTable: ITable;
  readonly redis: { readonly host: string; readonly port?: number; readonly securityGroup: ISecurityGroup };
  /** Existing filesystem adapter: persist upload bytes on EFS, never task-local disk. */
  readonly uploads: { readonly accessPoint: IAccessPoint; readonly securityGroup: ISecurityGroup };
  readonly tenantId: string;
  readonly grantIssuer: string;
  readonly grantKeyId: string;
  readonly grantPublicKey: ISecret;
  readonly sessionEpochUrl: string;
  readonly documentPolicySecret: ISecret;
  readonly mqAuthSecret: ISecret;
  readonly catalogAuthSecret: ISecret;
  readonly gatewayServiceAuthSecret: ISecret;
  /** Platform currently validates these at startup even when media is unused. */
  readonly videoWebhookSecret: ISecret;
  readonly videoAdminSecret: ISecret;
  readonly cognito: { readonly region: string; readonly userPoolId: string };
}

/** Reuses the deployed gateway binary and REST platform. No ALB, VPC, identity,
 * Redis, schema copy, autoscaling or cloud apply is hidden in this construct.
 * Caller supplies ALB listeners and network access to the BFF epoch endpoint.
 * N=1 stop-before-start deliberately admits a short reconnect during releases. */
export class DocumentWorkspaceServices extends Construct {
  public readonly gateway: FargateService;
  public readonly platform: FargateService;
  public readonly catalog: FargateService;
  public readonly messageQueue: FargateService;
  public readonly gatewaySecurityGroup: SecurityGroup;
  public readonly platformSecurityGroup: SecurityGroup;
  public readonly gatewayUrl: string;
  public readonly platformUrl: string;
  public readonly catalogUrl: string;
  public readonly messageQueueUrl: string;

  constructor(scope: Construct, id: string, props: DocumentWorkspaceServicesProps) {
    super(scope, id);
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(props.servicePrefix)) throw new Error('Invalid servicePrefix');
    if (props.tablePrefix !== props.tables.tablePrefix) throw new Error('Runtime table prefix must match ApplicationTables');
    if (!props.tenantId || !props.grantIssuer || !props.grantKeyId || !props.cognito.userPoolId) throw new Error('Document identity configuration is required');
    const policyUrl = new URL(props.sessionEpochUrl);
    if (!['http:', 'https:'].includes(policyUrl.protocol) || policyUrl.username || policyUrl.password) throw new Error('Invalid session epoch endpoint');
    for (const image of Object.values(props.images)) {
      if (!/^sha256:[a-f0-9]{64}$/.test(image.digest)) throw new Error('Document services require immutable image digests');
    }
    for (const name of ['crdt-snapshots', 'crdt-documents', 'file-uploads']) {
      if (!props.gatewayTableNames.includes(name)) throw new Error(`Gateway table grant required: ${name}`);
      props.tables.get(name);
    }
    const host = (name: string) => `${props.servicePrefix}-${name}.${props.namespace.namespaceName}`;
    this.gatewayUrl = `http://${host('gateway')}:8080`;
    this.platformUrl = `http://${host('platform')}:3001`;
    this.catalogUrl = `http://${host('catalog')}:3010`;
    this.messageQueueUrl = `http://${host('mq')}:3000`;
    const redisPort = props.redis.port ?? 6379;
    const redisUrl = `redis://${props.redis.host}:${redisPort}`;
    const common = {
      NODE_ENV: 'production', AWS_REGION: Stack.of(this).region,
      REDIS_ENDPOINT: props.redis.host, REDIS_PORT: String(redisPort), REDIS_URL: redisUrl,
      MESSAGE_QUEUE_URL: this.messageQueueUrl, EVENT_CATALOG_URL: this.catalogUrl,
      DDB_TABLE_PREFIX: props.tablePrefix, OTEL_SDK_DISABLED: 'true',
    };
    const grant = {
      DOCUMENT_AUTH_MODE: 'grants', DOCUMENT_TENANT_ID: props.tenantId,
      DOCUMENT_GRANT_ISSUER: props.grantIssuer, DOCUMENT_GRANT_KEY_ID: props.grantKeyId,
      DOCUMENT_SESSION_EPOCH_URL: props.sessionEpochUrl,
      COGNITO_REGION: props.cognito.region, COGNITO_USER_POOL_ID: props.cognito.userPoolId,
    };
    const grants = {
      DOCUMENT_GRANT_PUBLIC_KEY: Secret.fromSecretsManager(props.grantPublicKey),
      DOCUMENT_POLICY_SECRET: Secret.fromSecretsManager(props.documentPolicySecret),
    };
    const serviceSecrets = {
      MQ_SERVICE_AUTH_SECRET: Secret.fromSecretsManager(props.mqAuthSecret),
      EVENT_CATALOG_AUTH_TOKEN: Secret.fromSecretsManager(props.catalogAuthSecret),
    };
    const makeService = (name: string, task: FargateTaskDefinition, port: number) => {
      const securityGroup = new SecurityGroup(this, `${name}Network`, { vpc: props.vpc, allowAllOutbound: true });
      const service = new FargateService(this, `${name}Service`, {
        cluster: props.cluster, taskDefinition: task, desiredCount: 1,
        minHealthyPercent: 0, maxHealthyPercent: 100,
        assignPublicIp: false, securityGroups: [securityGroup],
        vpcSubnets: props.subnets ?? { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
        cloudMapOptions: { name: `${props.servicePrefix}-${name}`, cloudMapNamespace: props.namespace, dnsTtl: Duration.seconds(10) },
        circuitBreaker: { rollback: true },
      });
      props.redis.securityGroup.addIngressRule(securityGroup, Port.tcp(redisPort), `${name} Redis access`);
      return { service, securityGroup, port };
    };
    const task = (name: 'gateway' | 'platform' | 'catalog', port: number, environment: Record<string, string>, secrets: Record<string, Secret>) => {
      const def = new FargateTaskDefinition(this, `${name}Task`, {
        cpu: 512, memoryLimitMiB: 1024,
        runtimePlatform: { cpuArchitecture: props.cpuArchitecture, operatingSystemFamily: OperatingSystemFamily.LINUX },
      });
      const logs = new LogGroup(this, `${name}Logs`, { retention: RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.RETAIN });
      def.addContainer(name, {
        image: ContainerImage.fromEcrRepository(props.images[name].repository, props.images[name].digest),
        ...(name === 'platform' ? { command: ['node', 'dist/index.js'] } : {}),
        portMappings: [{ containerPort: port }], environment: { ...environment, PORT: String(port), HOST: '0.0.0.0' }, secrets,
        stopTimeout: Duration.seconds(120), logging: LogDriver.awsLogs({ logGroup: logs, streamPrefix: name }),
        // Liveness: do not restart the process just because a dependency's
        // readiness report returns 503. ALB health/readiness is caller-owned.
        healthCheck: {
          command: ['CMD', 'node', '-e', `fetch('http://127.0.0.1:${port}/health',{signal:AbortSignal.timeout(2000)}).then(()=>process.exit(0)).catch(()=>process.exit(1))`],
          interval: Duration.seconds(15), timeout: Duration.seconds(3), retries: 3, startPeriod: Duration.seconds(60),
        },
      });
      return def;
    };
    const mq = new MessageQueueTask(this, 'Queue', {
      table: props.messageQueueTable, repository: props.images.mq.repository, imageDigest: props.images.mq.digest,
      serviceAuthSecret: props.mqAuthSecret, allowedServices: ['platform-api', 'realtime-examples', 'event-catalog'], cpuArchitecture: props.cpuArchitecture,
    });
    const mqService = makeService('mq', mq.taskDefinition, 3000);
    this.messageQueue = mqService.service;
    const catalogTask = task('catalog', 3010, common, serviceSecrets);
    const catalogService = makeService('catalog', catalogTask, 3010);
    this.catalog = catalogService.service;
    const platformTask = task('platform', 3001, { ...common, ...grant }, {
      ...serviceSecrets, ...grants,
      LVS_WEBHOOK_SECRET: Secret.fromSecretsManager(props.videoWebhookSecret),
      VIDEO_ADMIN_TOKEN: Secret.fromSecretsManager(props.videoAdminSecret),
      SERVICE_AUTH_SECRET: Secret.fromSecretsManager(props.gatewayServiceAuthSecret),
    });
    props.tables.grantReadWriteData(platformTask.taskRole, props.platformTableNames);
    // Existing bootstrap reads TTL state; provisioning owns TTL changes.
    for (const name of ['social-outbox', 'document-video-sessions', 'pipeline-runs']) {
      const table = props.tables.get(name);
      platformTask.taskRole.addToPrincipalPolicy(new PolicyStatement({ actions: ['dynamodb:DescribeTimeToLive'], resources: [table.tableArn] }));
    }
    const platformService = makeService('platform', platformTask, 3001);
    this.platform = platformService.service;
    this.platformSecurityGroup = platformService.securityGroup;
    const gatewayTask = task('gateway', 8080, {
      ...common, ...grant, PLATFORM_API_URL: this.platformUrl,
      ENABLED_SERVICES: 'presence,cursor,crdt,subscribe,document-events,fileupload',
      WSG_ENABLE_OWNERSHIP_ROUTING: 'true', WSG_EXPECTED_CLUSTER_SIZE: '1',
      DIRECT_DYNAMO_WRITE: 'true', FILEUPLOAD_BLOB_DIR: '/var/lib/document-uploads',
      SERVICE_AUTH_ALLOWED_SERVICES: 'platform-api',
    }, { ...serviceSecrets, ...grants, SERVICE_AUTH_SECRET: Secret.fromSecretsManager(props.gatewayServiceAuthSecret) });
    props.tables.grantReadWriteData(gatewayTask.taskRole, props.gatewayTableNames);
    const accessPoint = props.uploads.accessPoint;
    gatewayTask.addVolume({ name: 'document-uploads', efsVolumeConfiguration: {
      fileSystemId: accessPoint.fileSystem.fileSystemId, transitEncryption: 'ENABLED',
      authorizationConfig: { accessPointId: accessPoint.accessPointId, iam: 'ENABLED' },
    } });
    gatewayTask.defaultContainer!.addMountPoints({ sourceVolume: 'document-uploads', containerPath: '/var/lib/document-uploads', readOnly: false });
    gatewayTask.taskRole.addToPrincipalPolicy(new PolicyStatement({
      actions: ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite'],
      resources: [accessPoint.fileSystem.fileSystemArn],
      conditions: { StringEquals: { 'elasticfilesystem:AccessPointArn': accessPoint.accessPointArn } },
    }));
    const gatewayService = makeService('gateway', gatewayTask, 8080);
    this.gateway = gatewayService.service;
    this.gatewaySecurityGroup = gatewayService.securityGroup;
    props.uploads.securityGroup.addIngressRule(gatewayService.securityGroup, Port.tcp(2049), 'Document upload filesystem');
    for (const service of [gatewayService, platformService, catalogService]) {
      mqService.securityGroup.addIngressRule(service.securityGroup, Port.tcp(3000), `${service.service.node.id} queue`);
    }
    for (const service of [gatewayService, platformService]) {
      catalogService.securityGroup.addIngressRule(service.securityGroup, Port.tcp(3010), 'Document catalog client');
    }
    platformService.securityGroup.addIngressRule(gatewayService.securityGroup, Port.tcp(3001), 'Gateway document workflows');
    gatewayService.securityGroup.addIngressRule(platformService.securityGroup, Port.tcp(8080), 'Platform document bridge');
  }
}
