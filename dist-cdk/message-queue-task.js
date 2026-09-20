"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MessageQueueTask = void 0;
const aws_cdk_lib_1 = require("aws-cdk-lib");
const aws_ecs_1 = require("aws-cdk-lib/aws-ecs");
const aws_logs_1 = require("aws-cdk-lib/aws-logs");
const constructs_1 = require("constructs");
/** Compute definition only: no scheduler until exclusive queue ownership exists. */
class MessageQueueTask extends constructs_1.Construct {
    taskDefinition;
    constructor(scope, id, props) {
        super(scope, id);
        if (!/^sha256:[a-f0-9]{64}$/.test(props.imageDigest))
            throw new Error('MQ requires an immutable ECR image digest');
        if (!props.allowedServices.length || props.allowedServices.some(name => !/^[A-Za-z0-9_-]+$/.test(name))) {
            throw new Error('MQ requires explicit valid service IDs');
        }
        this.taskDefinition = new aws_ecs_1.FargateTaskDefinition(this, 'Task', {
            cpu: 512, memoryLimitMiB: 1024,
            runtimePlatform: { cpuArchitecture: props.cpuArchitecture, operatingSystemFamily: aws_ecs_1.OperatingSystemFamily.LINUX },
        });
        props.table.grantReadWriteData(this.taskDefinition.taskRole);
        const logs = new aws_logs_1.LogGroup(this, 'Logs', { retention: aws_logs_1.RetentionDays.ONE_MONTH, removalPolicy: aws_cdk_lib_1.RemovalPolicy.RETAIN });
        this.taskDefinition.addContainer('message-queue', {
            image: aws_ecs_1.ContainerImage.fromEcrRepository(props.repository, props.imageDigest),
            portMappings: [{ containerPort: 3000 }],
            environment: {
                NODE_ENV: 'production', PORT: '3000', HOST: '0.0.0.0',
                AWS_REGION: aws_cdk_lib_1.Stack.of(this).region,
                MESSAGE_QUEUE_STORE: 'ddb', MESSAGE_QUEUE_TABLE: props.table.tableName,
                DDB_REQUIRED: 'true', AUTH_ENABLED: 'false',
                MQ_SERVICE_AUTH_ALLOWED_SERVICES: [...new Set(props.allowedServices)].join(','),
                // Catalog registration/policy is composed separately. Do not silently
                // contact the old localhost default when this feature is unconfigured.
                SCHEMA_VALIDATION_ENABLED: 'false',
            },
            secrets: {
                MQ_SERVICE_AUTH_SECRET: aws_ecs_1.Secret.fromSecretsManager(props.serviceAuthSecret),
                ...(props.redisUrlSecret ? { REDIS_URL: aws_ecs_1.Secret.fromSecretsManager(props.redisUrlSecret) } : {}),
            },
            readonlyRootFilesystem: true,
            stopTimeout: aws_cdk_lib_1.Duration.seconds(60),
            logging: aws_ecs_1.LogDriver.awsLogs({ logGroup: logs, streamPrefix: 'mq' }),
            // ECS does not inherit Dockerfile health checks. Dependency readiness is
            // separate; a store outage must not trigger replacement of the owner.
            healthCheck: {
                command: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:3000/health',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
                interval: aws_cdk_lib_1.Duration.seconds(15), timeout: aws_cdk_lib_1.Duration.seconds(3), retries: 3, startPeriod: aws_cdk_lib_1.Duration.seconds(30),
            },
        });
    }
}
exports.MessageQueueTask = MessageQueueTask;
