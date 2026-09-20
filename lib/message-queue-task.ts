import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { IRepository } from 'aws-cdk-lib/aws-ecr';
import { ContainerImage, CpuArchitecture, FargateTaskDefinition, LogDriver, OperatingSystemFamily, Secret } from 'aws-cdk-lib/aws-ecs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { ISecret } from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

export interface MessageQueueTaskProps {
  /** Existing MQ pk/sk string table, with TTL attribute "ttl". Not an application table. */
  readonly table: ITable;
  readonly repository: IRepository;
  /** Immutable image digest, including the sha256: prefix. */
  readonly imageDigest: string;
  readonly serviceAuthSecret: ISecret;
  readonly allowedServices: readonly string[];
  /** Must match the built image. No implicit architecture conversion. */
  readonly cpuArchitecture: CpuArchitecture;
  readonly redisUrlSecret?: ISecret;
}

/** Compute definition only: no scheduler until exclusive queue ownership exists. */
export class MessageQueueTask extends Construct {
  public readonly taskDefinition: FargateTaskDefinition;

  constructor(scope: Construct, id: string, props: MessageQueueTaskProps) {
    super(scope, id);
    if (!/^sha256:[a-f0-9]{64}$/.test(props.imageDigest)) throw new Error('MQ requires an immutable ECR image digest');
    if (!props.allowedServices.length || props.allowedServices.some(name => !/^[A-Za-z0-9_-]+$/.test(name))) {
      throw new Error('MQ requires explicit valid service IDs');
    }
    this.taskDefinition = new FargateTaskDefinition(this, 'Task', {
      cpu: 512, memoryLimitMiB: 1024,
      runtimePlatform: { cpuArchitecture: props.cpuArchitecture, operatingSystemFamily: OperatingSystemFamily.LINUX },
    });
    props.table.grantReadWriteData(this.taskDefinition.taskRole);
    const logs = new LogGroup(this, 'Logs', { retention: RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.RETAIN });
    this.taskDefinition.addContainer('message-queue', {
      image: ContainerImage.fromEcrRepository(props.repository, props.imageDigest),
      portMappings: [{ containerPort: 3000 }],
      environment: {
        NODE_ENV: 'production', PORT: '3000', HOST: '0.0.0.0',
        AWS_REGION: Stack.of(this).region,
        MESSAGE_QUEUE_STORE: 'ddb', MESSAGE_QUEUE_TABLE: props.table.tableName,
        DDB_REQUIRED: 'true', AUTH_ENABLED: 'false',
        MQ_SERVICE_AUTH_ALLOWED_SERVICES: [...new Set(props.allowedServices)].join(','),
        // Catalog registration/policy is composed separately. Do not silently
        // contact the old localhost default when this feature is unconfigured.
        SCHEMA_VALIDATION_ENABLED: 'false',
      },
      secrets: {
        MQ_SERVICE_AUTH_SECRET: Secret.fromSecretsManager(props.serviceAuthSecret),
        ...(props.redisUrlSecret ? { REDIS_URL: Secret.fromSecretsManager(props.redisUrlSecret) } : {}),
      },
      readonlyRootFilesystem: true,
      stopTimeout: Duration.seconds(60),
      logging: LogDriver.awsLogs({ logGroup: logs, streamPrefix: 'mq' }),
      // ECS does not inherit Dockerfile health checks. Dependency readiness is
      // separate; a store outage must not trigger replacement of the owner.
      healthCheck: {
        command: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:3000/health',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
        interval: Duration.seconds(15), timeout: Duration.seconds(3), retries: 3, startPeriod: Duration.seconds(30),
      },
    });
  }
}
