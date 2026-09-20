import { RemovalPolicy } from 'aws-cdk-lib';
import { Attribute, AttributeType, BillingMode, ITable, ProjectionType, Table, TableEncryption } from 'aws-cdk-lib/aws-dynamodb';
import { IGrantable } from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

type Key = { name: string; type: 'S' | 'N' | 'B' };
type TableSpec = {
  tableName: string; hashKey: Key; rangeKey?: Key; ttlAttribute?: string;
  gsi?: { indexName: string; hashKey: Key; rangeKey?: Key; projection: 'ALL' | 'KEYS_ONLY' }[];
};
// One schema contract for local initialization and AWS provisioning.
const manifest = require('../infra/dynamodb-schemas.json') as { tables: TableSpec[] };

export interface ApplicationTablesProps {
  /** Required namespace for newly provisioned tables, e.g. "orgiq-realtime-". */
  readonly tablePrefix: string;
  /** Select a feature's tables; omitted means the complete application schema. */
  readonly tableNames?: readonly string[];
  /** Inject existing tables by logical schema name; these are never modified. */
  readonly existingTables?: Readonly<Record<string, ITable>>;
}

function attribute(key: Key): Attribute {
  const types = { S: AttributeType.STRING, N: AttributeType.NUMBER, B: AttributeType.BINARY };
  if (!types[key.type]) throw new Error(`Unsupported key type for ${key.name}`);
  return { name: key.name, type: types[key.type] };
}

/** Opt-in data resources only. Does not create identity, networking or services. */
export class ApplicationTables extends Construct {
  public readonly tablePrefix: string;
  public readonly tables: ReadonlyMap<string, ITable>;

  constructor(scope: Construct, id: string, props: ApplicationTablesProps) {
    super(scope, id);
    this.tablePrefix = props.tablePrefix;
    if (!/^[A-Za-z0-9_.-]+$/.test(props.tablePrefix)) {
      throw new Error('tablePrefix must be a non-empty DynamoDB table namespace');
    }
    const schemas = new Map(manifest.tables.map(spec => [spec.tableName, spec]));
    const names = props.tableNames ?? [...schemas.keys()];
    if (new Set(names).size !== names.length) throw new Error('Duplicate application table selection');
    for (const name of [...names, ...Object.keys(props.existingTables ?? {})]) {
      if (!schemas.has(name) || !names.includes(name)) throw new Error(`Unknown or unselected application table: ${name}`);
    }
    const tables = new Map<string, ITable>();
    for (const name of names) {
      const existing = props.existingTables?.[name];
      if (existing) { tables.set(name, existing); continue; }
      const spec = schemas.get(name)!;
      const table = new Table(this, name, {
        tableName: props.tablePrefix + name,
        partitionKey: attribute(spec.hashKey),
        sortKey: spec.rangeKey ? attribute(spec.rangeKey) : undefined,
        billingMode: BillingMode.PAY_PER_REQUEST,
        encryption: TableEncryption.AWS_MANAGED,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: RemovalPolicy.RETAIN,
        timeToLiveAttribute: spec.ttlAttribute,
      });
      for (const index of spec.gsi ?? []) {
        if (!['ALL', 'KEYS_ONLY'].includes(index.projection)) throw new Error(`Unsupported projection on ${name}/${index.indexName}`);
        table.addGlobalSecondaryIndex({
          indexName: index.indexName,
          partitionKey: attribute(index.hashKey),
          sortKey: index.rangeKey ? attribute(index.rangeKey) : undefined,
          projectionType: index.projection === 'ALL' ? ProjectionType.ALL : ProjectionType.KEYS_ONLY,
        });
      }
      tables.set(name, table);
    }
    this.tables = tables;
  }

  public get(name: string): ITable {
    const table = this.tables.get(name);
    if (!table) throw new Error(`Application table was not selected: ${name}`);
    return table;
  }

  /** Callers explicitly choose which tables each task may access. */
  public grantReadWriteData(grantee: IGrantable, names: readonly string[]): void {
    for (const name of names) this.get(name).grantReadWriteData(grantee);
  }
}
