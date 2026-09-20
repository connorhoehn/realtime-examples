"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ApplicationTables = void 0;
const aws_cdk_lib_1 = require("aws-cdk-lib");
const aws_dynamodb_1 = require("aws-cdk-lib/aws-dynamodb");
const constructs_1 = require("constructs");
// One schema contract for local initialization and AWS provisioning.
const manifest = require('../infra/dynamodb-schemas.json');
function attribute(key) {
    const types = { S: aws_dynamodb_1.AttributeType.STRING, N: aws_dynamodb_1.AttributeType.NUMBER, B: aws_dynamodb_1.AttributeType.BINARY };
    if (!types[key.type])
        throw new Error(`Unsupported key type for ${key.name}`);
    return { name: key.name, type: types[key.type] };
}
/** Opt-in data resources only. Does not create identity, networking or services. */
class ApplicationTables extends constructs_1.Construct {
    tablePrefix;
    tables;
    constructor(scope, id, props) {
        super(scope, id);
        this.tablePrefix = props.tablePrefix;
        if (!/^[A-Za-z0-9_.-]+$/.test(props.tablePrefix)) {
            throw new Error('tablePrefix must be a non-empty DynamoDB table namespace');
        }
        const schemas = new Map(manifest.tables.map(spec => [spec.tableName, spec]));
        const names = props.tableNames ?? [...schemas.keys()];
        if (new Set(names).size !== names.length)
            throw new Error('Duplicate application table selection');
        for (const name of [...names, ...Object.keys(props.existingTables ?? {})]) {
            if (!schemas.has(name) || !names.includes(name))
                throw new Error(`Unknown or unselected application table: ${name}`);
        }
        const tables = new Map();
        for (const name of names) {
            const existing = props.existingTables?.[name];
            if (existing) {
                tables.set(name, existing);
                continue;
            }
            const spec = schemas.get(name);
            const table = new aws_dynamodb_1.Table(this, name, {
                tableName: props.tablePrefix + name,
                partitionKey: attribute(spec.hashKey),
                sortKey: spec.rangeKey ? attribute(spec.rangeKey) : undefined,
                billingMode: aws_dynamodb_1.BillingMode.PAY_PER_REQUEST,
                encryption: aws_dynamodb_1.TableEncryption.AWS_MANAGED,
                pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
                deletionProtection: true,
                removalPolicy: aws_cdk_lib_1.RemovalPolicy.RETAIN,
                timeToLiveAttribute: spec.ttlAttribute,
            });
            for (const index of spec.gsi ?? []) {
                if (!['ALL', 'KEYS_ONLY'].includes(index.projection))
                    throw new Error(`Unsupported projection on ${name}/${index.indexName}`);
                table.addGlobalSecondaryIndex({
                    indexName: index.indexName,
                    partitionKey: attribute(index.hashKey),
                    sortKey: index.rangeKey ? attribute(index.rangeKey) : undefined,
                    projectionType: index.projection === 'ALL' ? aws_dynamodb_1.ProjectionType.ALL : aws_dynamodb_1.ProjectionType.KEYS_ONLY,
                });
            }
            tables.set(name, table);
        }
        this.tables = tables;
    }
    get(name) {
        const table = this.tables.get(name);
        if (!table)
            throw new Error(`Application table was not selected: ${name}`);
        return table;
    }
    /** Callers explicitly choose which tables each task may access. */
    grantReadWriteData(grantee, names) {
        for (const name of names)
            this.get(name).grantReadWriteData(grantee);
    }
}
exports.ApplicationTables = ApplicationTables;
