// test/call-session-binding-repository.test.ts
//
// Locks the contract of the gateway-side DDB lookup table that maps
// LVS sessionId / channelArn / lobbyName to gateway-side callId. This
// is the resolution glue used by the recording-completed webhook path
// (LVS arn → platform-api VideoSession lookup → sessionId → this table
// → callId). A regression in IndexName, KeyConditionExpression,
// ScanIndexForward, or unmarshal defaults would silently mis-attribute
// recordings to the wrong call's participants — or strand them with
// empty callerIds.
//
// Tests cover all 5 public methods (`put`, `getByCallId`,
// `findBySessionId`, `findLatestByLobbyName`, `get`) plus the private
// `unmarshal` defaults (surfaced via findBySessionId returning a
// single empty-shaped Item).

'use strict';

import {
    CallSessionBindingRepository,
    type CallSessionBinding,
} from '../src/realtime-fanout/call/CallSessionBindingRepository';
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';

// ---------------------------------------------------------------------------
// Fake DDB client (captures outbound commands; returns canned responses
// keyed by command constructor name — mirrors the test/ddb-snapshot-store
// pattern).
// ---------------------------------------------------------------------------

interface CapturedCommand {
    constructor: { name: string };
    input: Record<string, unknown> & { TableName?: string; Item?: Record<string, { S?: string; N?: string }> };
}

function makeDdb(responses: Record<string, unknown> = {}): {
    _calls: CapturedCommand[];
    send: jest.Mock;
} {
    const calls: CapturedCommand[] = [];
    return {
        _calls: calls,
        send: jest.fn(async (command: CapturedCommand) => {
            calls.push(command);
            const name = command.constructor.name;
            if (name in responses) {
                const r = responses[name];
                return typeof r === 'function' ? (r as (c: CapturedCommand) => unknown)(command) : r;
            }
            return {};
        }),
    };
}

const SEVEN_DAYS_S = 7 * 24 * 60 * 60;

const sample = (): CallSessionBinding => ({
    callId: 'call-abc',
    sessionId: 'sess-xyz',
    channelArn: 'arn:aws:ivs:us-east-1:123:channel/abc',
    lobbyName: 'lobby-1',
    participants: [
        { userId: 'u1', displayName: 'Alice' },
        { userId: 'u2' },
    ],
    callerId: 'u1',
    createdAt: '2026-06-07T11:00:00.000Z',
});

// ---------------------------------------------------------------------------
// put
// ---------------------------------------------------------------------------

describe('CallSessionBindingRepository.put', () => {
    test('issues exactly one PutItemCommand to the call-session-bindings table', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        await repo.put(sample());

        expect(ddb.send).toHaveBeenCalledTimes(1);
        const cmd = ddb._calls[0];
        expect(cmd.constructor.name).toBe('PutItemCommand');
        expect(cmd.input.TableName).toMatch(/call-session-bindings$/);
    });

    test('respects DDB_TABLE_PREFIX', async () => {
        const prior = process.env.DDB_TABLE_PREFIX;
        process.env.DDB_TABLE_PREFIX = 'agent42-';
        try {
            const ddb = makeDdb({ PutItemCommand: {} });
            const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
            await repo.put(sample());
            expect(ddb._calls[0].input.TableName).toBe('agent42-call-session-bindings');
        } finally {
            if (prior === undefined) delete process.env.DDB_TABLE_PREFIX;
            else process.env.DDB_TABLE_PREFIX = prior;
        }
    });

    test('writes a TTL ≈ now + 7 days (seconds)', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        const before = Math.floor(Date.now() / 1000) + SEVEN_DAYS_S;
        await repo.put(sample());
        const after = Math.floor(Date.now() / 1000) + SEVEN_DAYS_S;
        const item = ddb._calls[0].input.Item!;
        const ttl = parseInt(item.ttl.N!, 10);
        expect(ttl).toBeGreaterThanOrEqual(before - 1);
        expect(ttl).toBeLessThanOrEqual(after + 1);
    });

    test('marshalled Item carries every CallSessionBinding field', async () => {
        const ddb = makeDdb({ PutItemCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        const b = sample();
        await repo.put(b);
        const item = ddb._calls[0].input.Item!;
        expect(item.callId.S).toBe(b.callId);
        expect(item.sessionId.S).toBe(b.sessionId);
        expect(item.channelArn.S).toBe(b.channelArn);
        expect(item.lobbyName.S).toBe(b.lobbyName);
        expect(item.callerId.S).toBe(b.callerId);
        expect(item.createdAt.S).toBe(b.createdAt);
        // participants list is present (exact list-marshal shape is the
        // marshallItem helper's responsibility, not this repository's)
        expect(item.participants).toBeDefined();
    });
});

// ---------------------------------------------------------------------------
// getByCallId
// ---------------------------------------------------------------------------

describe('CallSessionBindingRepository.getByCallId', () => {
    test('issues a QueryCommand keyed on callId only (no IndexName — base table)', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        await repo.getByCallId('call-77');
        const cmd = ddb._calls[0];
        expect(cmd.constructor.name).toBe('QueryCommand');
        expect(cmd.input.IndexName).toBeUndefined();
        expect(cmd.input.KeyConditionExpression).toBe('callId = :c');
        expect(cmd.input.ExpressionAttributeValues).toEqual({ ':c': { S: 'call-77' } });
    });

    test('returns [] when DDB has no Items', async () => {
        const ddb = makeDdb({ QueryCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        expect(await repo.getByCallId('nope')).toEqual([]);
    });

    test('maps every Item through unmarshal', async () => {
        const b = sample();
        const item = {
            callId: { S: b.callId },
            sessionId: { S: b.sessionId },
            lobbyName: { S: b.lobbyName },
            callerId: { S: b.callerId },
            createdAt: { S: b.createdAt },
            channelArn: { S: b.channelArn! },
            participants: { L: [{ M: { userId: { S: 'u1' } } }] },
        };
        const ddb = makeDdb({ QueryCommand: { Items: [item, item] } });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        const out = await repo.getByCallId(b.callId);
        expect(out).toHaveLength(2);
        expect(out[0].callId).toBe(b.callId);
        expect(out[0].sessionId).toBe(b.sessionId);
    });
});

// ---------------------------------------------------------------------------
// findBySessionId
// ---------------------------------------------------------------------------

describe('CallSessionBindingRepository.findBySessionId', () => {
    test('uses sessionId-index with Limit 1', async () => {
        const ddb = makeDdb({ QueryCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        await repo.findBySessionId('sess-1');
        const cmd = ddb._calls[0];
        expect(cmd.constructor.name).toBe('QueryCommand');
        expect(cmd.input.IndexName).toBe('sessionId-index');
        expect(cmd.input.Limit).toBe(1);
        expect(cmd.input.KeyConditionExpression).toBe('sessionId = :s');
        expect(cmd.input.ExpressionAttributeValues).toEqual({ ':s': { S: 'sess-1' } });
    });

    test('returns null when no Items', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [] } });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        expect(await repo.findBySessionId('sess-missing')).toBeNull();
    });

    test('returns the (single) item when present', async () => {
        const ddb = makeDdb({
            QueryCommand: {
                Items: [
                    {
                        callId: { S: 'c1' },
                        sessionId: { S: 'sess-1' },
                        lobbyName: { S: 'lob' },
                        callerId: { S: 'u1' },
                        createdAt: { S: 't' },
                    },
                ],
            },
        });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        const out = await repo.findBySessionId('sess-1');
        expect(out).not.toBeNull();
        expect(out!.callId).toBe('c1');
        expect(out!.sessionId).toBe('sess-1');
    });
});

// ---------------------------------------------------------------------------
// findLatestByLobbyName
// ---------------------------------------------------------------------------

describe('CallSessionBindingRepository.findLatestByLobbyName', () => {
    test('uses lobbyName-index, Limit 1, ScanIndexForward false (newest first)', async () => {
        const ddb = makeDdb({ QueryCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        await repo.findLatestByLobbyName('lobby-7');
        const cmd = ddb._calls[0];
        expect(cmd.constructor.name).toBe('QueryCommand');
        expect(cmd.input.IndexName).toBe('lobbyName-index');
        expect(cmd.input.Limit).toBe(1);
        expect(cmd.input.ScanIndexForward).toBe(false);
        expect(cmd.input.KeyConditionExpression).toBe('lobbyName = :l');
        expect(cmd.input.ExpressionAttributeValues).toEqual({ ':l': { S: 'lobby-7' } });
    });

    test('returns null when no Items', async () => {
        const ddb = makeDdb({ QueryCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        expect(await repo.findLatestByLobbyName('lobby-empty')).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

describe('CallSessionBindingRepository.get', () => {
    test('issues a GetItemCommand with both keys', async () => {
        const ddb = makeDdb({ GetItemCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        await repo.get('call-9', 'sess-9');
        const cmd = ddb._calls[0];
        expect(cmd.constructor.name).toBe('GetItemCommand');
        expect(cmd.input.Key).toEqual({ callId: { S: 'call-9' }, sessionId: { S: 'sess-9' } });
    });

    test('returns null when Item is absent', async () => {
        const ddb = makeDdb({ GetItemCommand: {} });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        expect(await repo.get('call-9', 'sess-9')).toBeNull();
    });

    test('returns the unmarshalled binding when Item is present', async () => {
        const ddb = makeDdb({
            GetItemCommand: {
                Item: {
                    callId: { S: 'c' },
                    sessionId: { S: 's' },
                    lobbyName: { S: 'l' },
                    callerId: { S: 'u' },
                    createdAt: { S: '2026-06-07' },
                },
            },
        });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        const out = await repo.get('c', 's');
        expect(out).not.toBeNull();
        expect(out!.callId).toBe('c');
        expect(out!.sessionId).toBe('s');
    });
});

// ---------------------------------------------------------------------------
// unmarshal defaults (surfaced via findBySessionId on an empty Item)
// ---------------------------------------------------------------------------

describe('CallSessionBindingRepository unmarshal defaults', () => {
    test('missing string fields → ""; channelArn → undefined; participants → []', async () => {
        const ddb = makeDdb({ QueryCommand: { Items: [{}] } });
        const repo = new CallSessionBindingRepository(ddb as unknown as DynamoDBClient);
        const out = await repo.findBySessionId('whatever');
        expect(out).not.toBeNull();
        expect(out!.callId).toBe('');
        expect(out!.sessionId).toBe('');
        expect(out!.lobbyName).toBe('');
        expect(out!.callerId).toBe('');
        expect(out!.createdAt).toBe('');
        expect(out!.channelArn).toBeUndefined();
        expect(out!.participants).toEqual([]);
    });
});
