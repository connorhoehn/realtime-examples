import { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { IRepository } from 'aws-cdk-lib/aws-ecr';
import { CpuArchitecture, FargateTaskDefinition } from 'aws-cdk-lib/aws-ecs';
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
export declare class MessageQueueTask extends Construct {
    readonly taskDefinition: FargateTaskDefinition;
    constructor(scope: Construct, id: string, props: MessageQueueTaskProps);
}
