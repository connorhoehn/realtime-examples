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
        // Standard retry mode: exponential backoff with jitter between attempts
        // (NFR #76 — a DynamoDB blip costs retries, then fails that request).
        maxAttempts: 3,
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

    const client = new DynamoDBClient(opts);
    tagErrorsWithCallSite(client);
    return client;
}

/**
 * NFR #76: an error from a request nobody awaited reaches the process guard
 * with only the SDK's timer stack, which says nothing about who asked. Tag
 * each failed request with its command, table and the synchronous call site
 * of `client.send` (captured before the first await, 10 frames, a few µs per
 * request) so the guard's log names the caller.
 */
function tagErrorsWithCallSite(client: DynamoDBClient): void {
    const stack = (client as any)?.middlewareStack;
    if (!stack?.add) return;
    stack.add(
        (next: any, context: any) => async (args: any) => {
            const holder: { stack?: string } = {};
            const prev = Error.stackTraceLimit;
            Error.stackTraceLimit = 10;
            Error.captureStackTrace(holder);
            Error.stackTraceLimit = prev;
            try {
                return await next(args);
            } catch (err: any) {
                if (err && typeof err === 'object') {
                    err.ddbCommand ??= context?.commandName;
                    err.ddbTable ??= args?.input?.TableName;
                    err.ddbCallSite ??= holder.stack?.split('\n').slice(1).map((l) => l.trim()).filter((l) => !l.includes('node_modules')).slice(0, 4).join(' <- ');
                }
                throw err;
            }
        },
        { step: 'initialize', name: 'errorCallSiteTag' },
    );
}
