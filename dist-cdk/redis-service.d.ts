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
