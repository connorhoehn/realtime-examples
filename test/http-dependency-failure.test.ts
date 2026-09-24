// test/http-dependency-failure.test.ts
//
// Incident 2026-09-24: DynamoDB Local was down and the chat conversations /
// pins read routes answered 500 INTERNAL_ERROR on every poll. A dependency
// outage must answer 503 DEPENDENCY_UNAVAILABLE + Retry-After instead, via
// the one shared helper (src/utils/http-dependency-failure.ts).

import * as fs from 'fs';
import * as path from 'path';
import { respondStoreFailure, DEPENDENCY_RETRY_AFTER_S } from '../src/utils/http-dependency-failure';
import { isDependencyUnavailableError, isRecoverableError } from '../src/utils/process-error-guard';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { handleActiveCallsRequest } = require('../src/realtime-fanout/call/resume-route');

function stubRes() {
    const out: { status?: number; headers?: Record<string, string>; body?: any } = {};
    const res: any = {
        headersSent: false,
        writeHead(status: number, headers: Record<string, string>) {
            out.status = status;
            out.headers = headers;
            res.headersSent = true;
        },
        end(body: string) {
            out.body = body ? JSON.parse(body) : undefined;
        },
    };
    return { res, out };
}

function logger() {
    return { error: jest.fn(), warn: jest.fn() };
}

const econnrefused = () =>
    Object.assign(new Error('connect ECONNREFUSED 10.43.31.215:8000'), { code: 'ECONNREFUSED' });

// What the AWS SDK's NodeHttpHandler throws when connectionTimeout elapses.
const sdkConnectTimeout = () =>
    Object.assign(
        new Error('the request socket did not establish a connection with the server within the configured timeout of 1500 ms.'),
        { name: 'TimeoutError' },
    );

describe('isDependencyUnavailableError', () => {
    test('the two failures from the incident are outages', () => {
        expect(isDependencyUnavailableError(econnrefused())).toBe(true);
        expect(isDependencyUnavailableError(sdkConnectTimeout())).toBe(true);
    });

    test('follows cause / AggregateError chains', () => {
        expect(isDependencyUnavailableError(new Error('wrapped', { cause: econnrefused() }))).toBe(true);
        expect(isDependencyUnavailableError(new AggregateError([econnrefused()], 'all failed'))).toBe(true);
    });

    test('explicit unavailable / throttled service answers are outages', () => {
        const e = Object.assign(new Error('x'), { name: 'ServiceUnavailableException', $metadata: { httpStatusCode: 503 } });
        expect(isDependencyUnavailableError(e)).toBe(true);
        const t = Object.assign(new Error('x'), { name: 'ProvisionedThroughputExceededException', $metadata: {} });
        expect(isDependencyUnavailableError(t)).toBe(true);
    });

    test('a service that answered "your request is wrong" is NOT an outage (the process guard still keeps serving)', () => {
        const validation = Object.assign(new Error('bad key'), { name: 'ValidationException', $metadata: { httpStatusCode: 400 } });
        const missing = Object.assign(new Error('no table'), { name: 'ResourceNotFoundException', $metadata: { httpStatusCode: 400 } });
        const conflict = Object.assign(new Error('x'), { name: 'TransactionConflictException', $metadata: {} });
        for (const e of [validation, missing, conflict]) {
            expect(isDependencyUnavailableError(e)).toBe(false);
            expect(isRecoverableError(e)).toBe(true);
        }
    });

    test('programming errors are not outages', () => {
        expect(isDependencyUnavailableError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
        expect(isDependencyUnavailableError(undefined)).toBe(false);
        expect(isDependencyUnavailableError('ECONNREFUSED')).toBe(false);
    });
});

describe('respondStoreFailure', () => {
    const opts = (log = logger()) => ({
        logTag: '[chat-conversations] read failed',
        internalMessage: 'failed to read conversations',
        corsHeaders: { 'Access-Control-Allow-Origin': 'http://localhost:5174' },
        logger: log,
        logContext: { channel: 'room:design' },
    });

    test.each([
        ['ECONNREFUSED', econnrefused],
        ['SDK connect timeout', sdkConnectTimeout],
    ])('%s → 503 DEPENDENCY_UNAVAILABLE with Retry-After', (_label, make) => {
        const { res, out } = stubRes();
        const log = logger();
        expect(respondStoreFailure(res, make(), opts(log))).toBe(503);
        expect(out.status).toBe(503);
        expect(out.headers!['Retry-After']).toBe(String(DEPENDENCY_RETRY_AFTER_S));
        expect(out.headers!['Access-Control-Expose-Headers']).toContain('Retry-After');
        expect(out.headers!['Access-Control-Allow-Origin']).toBe('http://localhost:5174');
        expect(out.headers!['Content-Type']).toBe('application/json');
        expect(out.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
        expect(out.body.error.retryable).toBe(true);
        expect(out.body.error.retryAfterSeconds).toBe(DEPENDENCY_RETRY_AFTER_S);
        // An outage is a warning, not an error: nothing in the gateway is broken.
        expect(log.warn).toHaveBeenCalledWith(
            '[chat-conversations] read failed (dependency unavailable)',
            expect.objectContaining({ channel: 'room:design' }),
        );
        expect(log.error).not.toHaveBeenCalled();
    });

    test('any other failure keeps the route-specific 500, without Retry-After', () => {
        const { res, out } = stubRes();
        const log = logger();
        expect(respondStoreFailure(res, new TypeError('boom'), opts(log))).toBe(500);
        expect(out.status).toBe(500);
        expect(out.headers!['Retry-After']).toBeUndefined();
        expect(out.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'failed to read conversations' } });
        expect(log.error).toHaveBeenCalledWith('[chat-conversations] read failed', expect.objectContaining({ error: 'boom' }));
    });

    test('does not write a second response once headers went out', () => {
        const { res, out } = stubRes();
        res.headersSent = true;
        respondStoreFailure(res, econnrefused(), opts());
        expect(out.status).toBeUndefined();
    });
});

describe('GET /api/calls/active through the shared helper', () => {
    test('a Redis/Dynamo connection refusal answers 503, not 500', async () => {
        const { res, out } = stubRes();
        await handleActiveCallsRequest({}, res, 'u-1', {
            stateStore: {},
            messageRouter: { getClientsByUserId: () => Promise.reject(econnrefused()) },
            logger: logger(),
        }, { 'Access-Control-Allow-Origin': '*' });
        expect(out.status).toBe(503);
        expect(out.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
        expect(out.headers!['Retry-After']).toBeDefined();
    });
});

// server.ts starts a server at import time, so its routes are checked by
// source shape (the repo's convention — see
// test/server-boot-conversation-state-route-dispatch.test.js). The helper's
// behaviour is covered above; this guards that the routes still use it.
describe('server.ts store-backed browser routes use the shared helper', () => {
    const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.ts'), 'utf8');

    function methodBody(name: string): string {
        const m = SRC.match(new RegExp(`^    (?:private |public |protected )?(?:async )?${name}\\(`, 'm'));
        expect(m).not.toBeNull();
        const end = SRC.indexOf('\n    }\n', m!.index!);
        return SRC.slice(m!.index!, end);
    }

    test.each([
        ['handleChatConversations', ['failed to read conversations']],
        ['handleChatConversationState', ['failed to update the conversation']],
        ['handleChatPins', ['failed to read pins', 'failed to update pins']],
        ['handleChatChannelHistorySnapshot', ['failed to read history']],
    ])('%s maps store failures through respondStoreFailure', (name, messages) => {
        const body = methodBody(name);
        for (const msg of messages) {
            expect(body).toMatch(new RegExp(`respondStoreFailure\\(res, err, \\{[\\s\\S]{0,200}?internalMessage: '${msg}'`));
        }
        // No hand-rolled 500 left behind in the store catch.
        expect(body).not.toMatch(/writeHead\(500|fail\(500/);
    });
});
