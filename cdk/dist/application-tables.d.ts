import { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { IGrantable } from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
export interface ApplicationTablesProps {
    /** Required namespace for newly provisioned tables, e.g. "orgiq-realtime-". */
    readonly tablePrefix: string;
    /** Select a feature's tables; omitted means the complete application schema. */
    readonly tableNames?: readonly string[];
    /** Inject existing tables by logical schema name; these are never modified. */
    readonly existingTables?: Readonly<Record<string, ITable>>;
}
/** Opt-in data resources only. Does not create identity, networking or services. */
export declare class ApplicationTables extends Construct {
    readonly tablePrefix: string;
    readonly tables: ReadonlyMap<string, ITable>;
    constructor(scope: Construct, id: string, props: ApplicationTablesProps);
    get(name: string): ITable;
    /** Callers explicitly choose which tables each task may access. */
    grantReadWriteData(grantee: IGrantable, names: readonly string[]): void;
}
