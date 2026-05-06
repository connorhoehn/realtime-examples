// test/dynamo-client.test.js
//
// Tests for createDynamoClient: region config, local endpoint wiring.
// Env vars are read at call time, not module load time, so setting them
// in beforeEach works without needing resetModules.

jest.mock('@aws-sdk/client-dynamodb', () => ({
    DynamoDBClient: jest.fn().mockImplementation((opts) => ({ opts })),
}));

const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { createDynamoClient } = require('../src/utils/dynamo-client');

beforeEach(() => {
    DynamoDBClient.mockClear();
    delete process.env.AWS_REGION;
    delete process.env.DYNAMODB_ENDPOINT;
    delete process.env.LOCALSTACK_ENDPOINT;
});

afterEach(() => {
    delete process.env.AWS_REGION;
    delete process.env.DYNAMODB_ENDPOINT;
    delete process.env.LOCALSTACK_ENDPOINT;
});

// ─── region config ─────────────────────────────────────────────────────────

describe('createDynamoClient — region', () => {
    test('defaults region to us-east-1 when AWS_REGION not set', () => {
        createDynamoClient();
        expect(DynamoDBClient).toHaveBeenCalledWith(
            expect.objectContaining({ region: 'us-east-1' }),
        );
    });

    test('uses AWS_REGION env var when set', () => {
        process.env.AWS_REGION = 'eu-west-1';
        createDynamoClient();
        expect(DynamoDBClient).toHaveBeenCalledWith(
            expect.objectContaining({ region: 'eu-west-1' }),
        );
    });
});

// ─── local endpoint ────────────────────────────────────────────────────────

describe('createDynamoClient — local endpoint', () => {
    test('no endpoint when neither DYNAMODB_ENDPOINT nor LOCALSTACK_ENDPOINT set', () => {
        createDynamoClient();
        const opts = DynamoDBClient.mock.calls[0][0];
        expect(opts.endpoint).toBeUndefined();
        expect(opts.credentials).toBeUndefined();
    });

    test('uses DYNAMODB_ENDPOINT and injects test credentials', () => {
        process.env.DYNAMODB_ENDPOINT = 'http://localhost:8000';
        createDynamoClient();
        expect(DynamoDBClient).toHaveBeenCalledWith(
            expect.objectContaining({
                endpoint: 'http://localhost:8000',
                credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
            }),
        );
    });

    test('falls back to LOCALSTACK_ENDPOINT when DYNAMODB_ENDPOINT not set', () => {
        process.env.LOCALSTACK_ENDPOINT = 'http://localstack:4566';
        createDynamoClient();
        expect(DynamoDBClient).toHaveBeenCalledWith(
            expect.objectContaining({ endpoint: 'http://localstack:4566' }),
        );
    });

    test('DYNAMODB_ENDPOINT takes precedence over LOCALSTACK_ENDPOINT', () => {
        process.env.DYNAMODB_ENDPOINT = 'http://dynamo:8000';
        process.env.LOCALSTACK_ENDPOINT = 'http://localstack:4566';
        createDynamoClient();
        expect(DynamoDBClient).toHaveBeenCalledWith(
            expect.objectContaining({ endpoint: 'http://dynamo:8000' }),
        );
    });

    test('returns a DynamoDBClient instance', () => {
        const client = createDynamoClient();
        expect(client).toBeDefined();
    });
});
