import { Construct } from 'constructs';
import { ContainerImage, CpuArchitecture, FargateService, Cluster } from 'aws-cdk-lib/aws-ecs';
import { SecurityGroup, Vpc, SubnetSelection } from 'aws-cdk-lib/aws-ec2';
import { PrivateDnsNamespace } from 'aws-cdk-lib/aws-servicediscovery';
export interface RedisServiceProps {
    vpc: Vpc;
    cluster: Cluster;
    namespace: PrivateDnsNamespace;
    image?: ContainerImage;
    cpuArchitecture?: CpuArchitecture;
    subnets?: SubnetSelection;
    /**
     * Package 17 (security review 2026-11-07): this Redis runs with no AUTH
     * and no TLS — anything that reaches port 6379 in the VPC can read every
     * session, presence and pub/sub frame. It is for dev stacks only, and the
     * caller must say so. Production needs ElastiCache with an auth token and
     * in-transit encryption.
     */
    devOnly?: boolean;
}
export interface RedisServiceResult {
    service: FargateService;
    securityGroup: SecurityGroup;
}
/**
 * Reusable construct that deploys Redis as an ECS Fargate service
 * with CloudMap service discovery (redis.ws.local:6379).
 */
export declare class RedisService extends Construct {
    readonly service: FargateService;
    readonly securityGroup: SecurityGroup;
    constructor(scope: Construct, id: string, props: RedisServiceProps);
    /**
     * Allow inbound traffic from a given security group on port 6379.
     */
    allowFrom(securityGroup: SecurityGroup): void;
}
