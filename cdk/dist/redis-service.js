"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RedisService = void 0;
const constructs_1 = require("constructs");
const aws_cdk_lib_1 = require("aws-cdk-lib");
const aws_ecs_1 = require("aws-cdk-lib/aws-ecs");
const aws_ec2_1 = require("aws-cdk-lib/aws-ec2");
const aws_logs_1 = require("aws-cdk-lib/aws-logs");
const aws_servicediscovery_1 = require("aws-cdk-lib/aws-servicediscovery");
const aws_iam_1 = require("aws-cdk-lib/aws-iam");
/**
 * Reusable construct that deploys Redis as an ECS Fargate service
 * with CloudMap service discovery (redis.ws.local:6379).
 */
class RedisService extends constructs_1.Construct {
    constructor(scope, id, props) {
        super(scope, id);
        if (props.devOnly !== true) {
            throw new Error('RedisService runs Redis with no AUTH and no TLS: it is dev only. Pass devOnly: true '
                + '(the gateway stack reads `-c insecureDevRedis=true`) for a dev stack, or use ElastiCache '
                + 'with an auth token and in-transit encryption.');
        }
        const stack = aws_cdk_lib_1.Stack.of(this);
        const executionRole = new aws_iam_1.Role(this, 'RedisExecutionRole', {
            assumedBy: new aws_iam_1.ServicePrincipal('ecs-tasks.amazonaws.com'),
            managedPolicies: [
                aws_iam_1.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
            ],
        });
        const taskDef = new aws_ecs_1.FargateTaskDefinition(this, 'RedisTaskDef', {
            cpu: 256,
            memoryLimitMiB: 512,
            executionRole,
            runtimePlatform: {
                cpuArchitecture: props.cpuArchitecture ?? aws_ecs_1.CpuArchitecture.ARM64,
                operatingSystemFamily: aws_ecs_1.OperatingSystemFamily.LINUX,
            },
        });
        taskDef.addContainer('RedisContainer', {
            image: props.image ?? aws_ecs_1.ContainerImage.fromRegistry(`${stack.account}.dkr.ecr.${stack.region}.amazonaws.com/redis:7-alpine`),
            memoryLimitMiB: 512,
            portMappings: [{ containerPort: 6379 }],
            essential: true,
            healthCheck: {
                command: ['CMD', 'redis-cli', 'ping'],
                interval: aws_cdk_lib_1.Duration.seconds(10),
                timeout: aws_cdk_lib_1.Duration.seconds(5),
                retries: 3,
                startPeriod: aws_cdk_lib_1.Duration.seconds(10),
            },
            logging: aws_ecs_1.LogDriver.awsLogs({
                streamPrefix: 'redis',
                logRetention: aws_logs_1.RetentionDays.ONE_WEEK,
            }),
        });
        this.securityGroup = new aws_ec2_1.SecurityGroup(this, 'RedisSecurityGroup', {
            vpc: props.vpc,
            description: 'Security group for shared Redis ECS service',
            allowAllOutbound: true,
        });
        this.service = new aws_ecs_1.FargateService(this, 'RedisFargateService', {
            cluster: props.cluster,
            taskDefinition: taskDef,
            desiredCount: 1,
            minHealthyPercent: 0, // Single replica — allow 0 during deployment
            maxHealthyPercent: 100,
            assignPublicIp: false,
            vpcSubnets: props.subnets ?? {
                subnetType: aws_ec2_1.SubnetType.PRIVATE_ISOLATED,
            },
            securityGroups: [this.securityGroup],
            cloudMapOptions: {
                name: 'redis',
                cloudMapNamespace: props.namespace,
                dnsRecordType: aws_servicediscovery_1.DnsRecordType.A,
                dnsTtl: aws_cdk_lib_1.Duration.seconds(10),
            },
        });
    }
    /**
     * Allow inbound traffic from a given security group on port 6379.
     */
    allowFrom(securityGroup) {
        this.securityGroup.addIngressRule(securityGroup, aws_ec2_1.Port.tcp(6379), 'Allow inbound from ECS tasks to Redis');
    }
}
exports.RedisService = RedisService;
