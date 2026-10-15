import { IVpc, ISecurityGroup, SecurityGroup, SubnetSelection } from 'aws-cdk-lib/aws-ec2';
import { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { IRepository } from 'aws-cdk-lib/aws-ecr';
import { IAccessPoint } from 'aws-cdk-lib/aws-efs';
import { CpuArchitecture, FargateService, ICluster } from 'aws-cdk-lib/aws-ecs';
import { ISecret } from 'aws-cdk-lib/aws-secretsmanager';
import { IPrivateDnsNamespace } from 'aws-cdk-lib/aws-servicediscovery';
import { Construct } from 'constructs';
import { ApplicationTables } from './application-tables';
export { ApplicationTables } from './application-tables';
export { MessageQueueTask } from './message-queue-task';
export { RedisService } from './redis-service';
export interface DocumentServiceImage {
    readonly repository: IRepository;
    readonly digest: string;
}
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
    readonly redis: {
        readonly host: string;
        readonly port?: number;
        readonly securityGroup: ISecurityGroup;
    };
    /** Existing filesystem adapter: persist upload bytes on EFS, never task-local disk. */
    readonly uploads: {
        readonly accessPoint: IAccessPoint;
        readonly securityGroup: ISecurityGroup;
    };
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
    readonly cognito: {
        readonly region: string;
        readonly userPoolId: string;
    };
}
/** Reuses the deployed gateway binary and REST platform. No ALB, VPC, identity,
 * Redis, schema copy, autoscaling or cloud apply is hidden in this construct.
 * Caller supplies ALB listeners and network access to the BFF epoch endpoint.
 * N=1 stop-before-start deliberately admits a short reconnect during releases. */
export declare class DocumentWorkspaceServices extends Construct {
    readonly gateway: FargateService;
    readonly platform: FargateService;
    readonly catalog: FargateService;
    readonly messageQueue: FargateService;
    readonly gatewaySecurityGroup: SecurityGroup;
    readonly platformSecurityGroup: SecurityGroup;
    readonly gatewayUrl: string;
    readonly platformUrl: string;
    readonly catalogUrl: string;
    readonly messageQueueUrl: string;
    constructor(scope: Construct, id: string, props: DocumentWorkspaceServicesProps);
}
