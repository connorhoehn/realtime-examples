// NFR #76: a DynamoDB outage must not take the gateway down.
import { createProcessErrorGuard, isRecoverableError } from '../src/utils/process-error-guard';

function econnrefused(): Error {
    return Object.assign(new Error('connect ECONNREFUSED 10.96.0.5:8000'), { code: 'ECONNREFUSED' });
}

describe('isRecoverableError', () => {
    test('socket errors, AWS SDK service errors and wrapped causes are recoverable', () => {
        expect(isRecoverableError(econnrefused())).toBe(true);
        expect(isRecoverableError(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(true);
        expect(isRecoverableError(Object.assign(new Error('x'), { name: 'ResourceNotFoundException', $metadata: { httpStatusCode: 400 } }))).toBe(true);
        expect(isRecoverableError(new Error('outer', { cause: econnrefused() }))).toBe(true);
        expect(isRecoverableError(new AggregateError([econnrefused()], 'all failed'))).toBe(true);
        // node-redis's class does not set `name`: recognised by its class.
        class SocketClosedUnexpectedlyError extends Error {}
        expect(isRecoverableError(new SocketClosedUnexpectedlyError('Socket closed unexpectedly'))).toBe(true);
    });

    test('programming errors are not', () => {
        expect(isRecoverableError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
        expect(isRecoverableError(new RangeError('Maximum call stack size exceeded'))).toBe(false);
        expect(isRecoverableError('a string')).toBe(false);
        expect(isRecoverableError(undefined)).toBe(false);
    });
});

describe('createProcessErrorGuard', () => {
    function setup(now = { t: 0 }) {
        const logger = { warn: jest.fn(), error: jest.fn() };
        const onFatal = jest.fn();
        const guard = createProcessErrorGuard({ logger, onFatal, logsPerWindow: 2, windowMs: 1000, now: () => now.t });
        return { logger, onFatal, guard, now };
    }

    test('a DynamoDB connection rejection is logged and the process keeps serving', () => {
        const { logger, onFatal, guard } = setup();
        expect(guard.handle('unhandledRejection', econnrefused())).toBe('recovered');
        expect(onFatal).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn.mock.calls[0][0]).toMatchObject({ kind: 'unhandledRejection', signature: 'Error:ECONNREFUSED' });
    });

    test('a bug still shuts down', () => {
        const { onFatal, guard } = setup();
        const bug = new TypeError('boom');
        expect(guard.handle('uncaughtException', bug)).toBe('fatal');
        expect(onFatal).toHaveBeenCalledWith('uncaughtException', bug);
    });

    test('an outage storm logs a few stacks per window and then a suppressed count', () => {
        const { logger, guard, now } = setup();
        for (let i = 0; i < 50; i++) guard.handle('unhandledRejection', econnrefused());
        expect(logger.warn).toHaveBeenCalledTimes(2);
        now.t = 1500;
        guard.handle('unhandledRejection', econnrefused());
        const summary = logger.warn.mock.calls.find((c) => c[0].suppressed !== undefined);
        expect(summary?.[0]).toMatchObject({ suppressed: 48 });
        expect(guard.recoveredCount()).toBe(51);
    });
});

describe('DynamoDB client error tagging', () => {
    test('a failed request carries its command, table and caller', async () => {
        const { createDynamoClient } = jest.requireActual('../src/utils/dynamo-client');
        const { GetItemCommand } = jest.requireActual('@aws-sdk/client-dynamodb');
        const prev = process.env.DYNAMODB_ENDPOINT;
        process.env.DYNAMODB_ENDPOINT = 'http://127.0.0.1:1'; // nothing listens: ECONNREFUSED
        try {
            const client = createDynamoClient();
            const err: any = await client.send(new GetItemCommand({ TableName: 'nfr76-table', Key: { id: { S: 'x' } } })).catch((e: unknown) => e);
            expect(isRecoverableError(err)).toBe(true);
            expect(err.ddbCommand).toBe('GetItemCommand');
            expect(err.ddbTable).toBe('nfr76-table');
            expect(String(err.ddbCallSite)).toContain('process-error-guard.test');
            client.destroy();
        } finally {
            if (prev === undefined) delete process.env.DYNAMODB_ENDPOINT; else process.env.DYNAMODB_ENDPOINT = prev;
        }
    }, 20000);
});
