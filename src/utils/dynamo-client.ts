// src/utils/dynamo-client.ts
//
// Shared DynamoDB client factory. Creates a single client configured for
// the current environment (production AWS or local DynamoDB/LocalStack).

import { DynamoDBClient, DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';

/**
 * Create a DynamoDB client configured from environment variables.
 *
 * - Production: uses default AWS credentials and AWS_REGION
 * - Local dev: uses DYNAMODB_ENDPOINT (or legacy LOCALSTACK_ENDPOINT) with dummy credentials
 *
 * @returns {DynamoDBClient}
 */
export function createDynamoClient(): DynamoDBClient {
    // A lost store connection must surface to document/save callers instead
    // of occupying a WebSocket request indefinitely. Bound each SDK attempt.
    const opts: DynamoDBClientConfig = {
        region: process.env.AWS_REGION || 'us-east-1',
        maxAttempts: 2,
        requestHandler: {
            connectionTimeout: 1500,
            requestTimeout: 3000,
            throwOnRequestTimeout: true,
        },
    };

    const endpoint = process.env.DYNAMODB_ENDPOINT || process.env.LOCALSTACK_ENDPOINT;
    if (endpoint) {
        opts.endpoint = endpoint;
        opts.credentials = { accessKeyId: 'test', secretAccessKey: 'test' };
    }

    return new DynamoDBClient(opts);
}
