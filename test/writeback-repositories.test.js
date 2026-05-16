// test/writeback-repositories.test.js
//
// Unit tests for WriteBackEventRepository + WriteBackConflictRepository.
// Uses a stub DynamoDBClient (raw .send() shim) injected via the constructor
// opts — no real DDB, no middleware stack, no ESM module-mock gymnastics.
//
// Also covers the marshallItem / unmarshallItem utilities via __test__ export.

'use strict';

const {
  WriteBackEventRepository,
  marshallItem,
  unmarshallItem,
  __test__,
} = require('../src/sync/writeback-event-repository');

const { WriteBackConflictRepository } = require('../src/sync/writeback-conflict-repository');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a stub DynamoDB client. Returns { client, calls } for assertions. */
function makeClient(sendResult = {}) {
  const calls = [];
  const client = {
    send: jest.fn().mockImplementation(async (cmd) => {
      calls.push(cmd);
      if (sendResult instanceof Error) throw sendResult;
      return sendResult;
    }),
  };
  return { client, calls };
}

// ---------------------------------------------------------------------------
// marshallItem / unmarshallItem
// ---------------------------------------------------------------------------

describe('marshallItem / unmarshallItem', () => {
  const m = __test__ ? __test__ : { marshallItem, unmarshallItem };

  test('round-trips string, number, boolean', () => {
    const obj = { a: 'hello', b: 42, c: true };
    const item = m.marshallItem(obj);
    expect(item.a).toEqual({ S: 'hello' });
    expect(item.b).toEqual({ N: '42' });
    expect(item.c).toEqual({ BOOL: true });
    const back = m.unmarshallItem(item);
    expect(back).toEqual(obj);
  });

  test('round-trips nested object', () => {
    const obj = { meta: { kind: 'foo', count: 3 } };
    const item = m.marshallItem(obj);
    expect(item.meta.M).toBeDefined();
    const back = m.unmarshallItem(item);
    expect(back).toEqual(obj);
  });

  test('round-trips array of mixed types', () => {
    const obj = { tags: ['a', 'b', 'c'] };
    const item = m.marshallItem(obj);
    expect(item.tags.L).toHaveLength(3);
    const back = m.unmarshallItem(item);
    expect(back).toEqual(obj);
  });

  test('omits undefined and null values from marshalled item', () => {
    const obj = { present: 'yes', absent: undefined, nullable: null };
    const item = m.marshallItem(obj);
    expect(Object.keys(item)).toEqual(['present']);
  });

  test('unmarshallItem returns null for undefined input', () => {
    expect(m.unmarshallItem(undefined)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// WriteBackEventRepository
// ---------------------------------------------------------------------------

describe('WriteBackEventRepository', () => {
  const baseChange = {
    documentId: 'doc-1',
    sourceId: 'src-1',
    sourcePath: '/api/v1/items/1',
    changeKind: 'update',
    payload: { title: 'New title' },
    baseRevision: 'rev-0',
    at: '2026-05-15T00:00:00.000Z',
  };

  describe('createPending', () => {
    test('returns a row with pending status and attempts=0', async () => {
      const { client } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      const row = await repo.createPending(baseChange);
      expect(row.status).toBe('pending');
      expect(row.attempts).toBe(0);
      expect(row.lastError).toBeNull();
      expect(row.documentId).toBe('doc-1');
      expect(typeof row.eventId).toBe('string');
      expect(row.eventId.length).toBeGreaterThan(0);
    });

    test('sends PutItemCommand with correct table name', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      await repo.createPending(baseChange);
      expect(client.send).toHaveBeenCalledTimes(1);
      const cmd = calls[0];
      expect(cmd.input.TableName).toMatch(/pipeline-writeback-events/);
      expect(cmd.input.Item).toBeDefined();
      expect(cmd.input.Item.status).toEqual({ S: 'pending' });
    });

    test('accepts optional driverKind extra', async () => {
      const { client } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      const row = await repo.createPending(baseChange, { driverKind: 'google-docs' });
      expect(row.driverKind).toBe('google-docs');
    });

    test('sets driverKind to null when not supplied', async () => {
      const { client } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      const row = await repo.createPending(baseChange);
      expect(row.driverKind).toBeNull();
    });
  });

  describe('get', () => {
    test('returns null when Item is absent', async () => {
      const { client } = makeClient({ Item: undefined });
      const repo = new WriteBackEventRepository({ client });
      const result = await repo.get('evt-missing');
      expect(result).toBeNull();
    });

    test('sends GetItemCommand with the supplied eventId', async () => {
      const { client, calls } = makeClient({ Item: undefined });
      const repo = new WriteBackEventRepository({ client });
      await repo.get('evt-abc');
      const cmd = calls[0];
      expect(cmd.input.Key).toEqual({ eventId: { S: 'evt-abc' } });
    });

    test('returns unmarshalled row when Item is present', async () => {
      const fakeItem = {
        eventId: { S: 'evt-1' },
        status: { S: 'pending' },
        attempts: { N: '2' },
      };
      const { client } = makeClient({ Item: fakeItem });
      const repo = new WriteBackEventRepository({ client });
      const result = await repo.get('evt-1');
      expect(result).toMatchObject({ eventId: 'evt-1', status: 'pending', attempts: 2 });
    });
  });

  describe('updateStatus', () => {
    test('always sets status and statusUpdatedAt', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      await repo.updateStatus('evt-1', { status: 'dispatched' });
      const cmd = calls[0];
      expect(cmd.input.UpdateExpression).toContain('#status = :status');
      expect(cmd.input.UpdateExpression).toContain('statusUpdatedAt = :now');
      expect(cmd.input.ExpressionAttributeValues[':status']).toEqual({ S: 'dispatched' });
    });

    test('adds attempts increment when incrementAttempts is set', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      await repo.updateStatus('evt-1', { status: 'failed', incrementAttempts: 1 });
      const cmd = calls[0];
      expect(cmd.input.UpdateExpression).toContain('attempts =');
      expect(cmd.input.ExpressionAttributeValues[':inc']).toEqual({ N: '1' });
    });

    test('sets lastError to NULL attribute when null is passed', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      await repo.updateStatus('evt-1', { status: 'done', lastError: null });
      const cmd = calls[0];
      expect(cmd.input.ExpressionAttributeValues[':err']).toEqual({ NULL: true });
    });

    test('sets lastError to string attribute when message is passed', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      await repo.updateStatus('evt-1', { status: 'failed', lastError: 'conflict on revision' });
      const cmd = calls[0];
      expect(cmd.input.ExpressionAttributeValues[':err']).toEqual({ S: 'conflict on revision' });
    });

    test('truncates lastError to 1000 chars', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      const longError = 'x'.repeat(2000);
      await repo.updateStatus('evt-1', { status: 'failed', lastError: longError });
      const cmd = calls[0];
      expect(cmd.input.ExpressionAttributeValues[':err'].S).toHaveLength(1000);
    });

    test('sets driverKind when supplied', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackEventRepository({ client });
      await repo.updateStatus('evt-1', { status: 'dispatched', driverKind: 'notion' });
      const cmd = calls[0];
      expect(cmd.input.ExpressionAttributeValues[':driverKind']).toEqual({ S: 'notion' });
    });
  });

  describe('listByStatus', () => {
    test('queries status-index with the given status', async () => {
      const { client, calls } = makeClient({ Items: [] });
      const repo = new WriteBackEventRepository({ client });
      await repo.listByStatus('pending');
      const cmd = calls[0];
      expect(cmd.input.IndexName).toBe('status-index');
      expect(cmd.input.ExpressionAttributeValues[':status']).toEqual({ S: 'pending' });
      expect(cmd.input.ScanIndexForward).toBe(true);
    });

    test('returns empty array when no items', async () => {
      const { client } = makeClient({ Items: [] });
      const repo = new WriteBackEventRepository({ client });
      const result = await repo.listByStatus('pending');
      expect(result).toEqual([]);
    });

    test('maps Items through unmarshallItem', async () => {
      const items = [
        { eventId: { S: 'e1' }, status: { S: 'pending' } },
        { eventId: { S: 'e2' }, status: { S: 'pending' } },
      ];
      const { client } = makeClient({ Items: items });
      const repo = new WriteBackEventRepository({ client });
      const result = await repo.listByStatus('pending');
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ eventId: 'e1' });
    });

    test('caps limit at 200', async () => {
      const { client, calls } = makeClient({ Items: [] });
      const repo = new WriteBackEventRepository({ client });
      await repo.listByStatus('pending', { limit: 999 });
      const cmd = calls[0];
      expect(cmd.input.Limit).toBe(200);
    });
  });

  describe('listByDocument', () => {
    test('queries documentId-index with ScanIndexForward: false', async () => {
      const { client, calls } = makeClient({ Items: [] });
      const repo = new WriteBackEventRepository({ client });
      await repo.listByDocument('doc-xyz');
      const cmd = calls[0];
      expect(cmd.input.IndexName).toBe('documentId-index');
      expect(cmd.input.ExpressionAttributeValues[':docId']).toEqual({ S: 'doc-xyz' });
      expect(cmd.input.ScanIndexForward).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// WriteBackConflictRepository
// ---------------------------------------------------------------------------

describe('WriteBackConflictRepository', () => {
  const baseInput = {
    eventId: 'evt-c1',
    documentId: 'doc-1',
    sourceId: 'src-1',
    sourcePath: '/api/v1/items/1',
    expectedRevision: 'rev-0',
    remoteRevision: 'rev-9',
    localPayload: { title: 'Local draft' },
    remotePayload: { title: 'Remote version' },
  };

  describe('recordConflict', () => {
    test('returns row with status: open and a generated conflictId', async () => {
      const { client } = makeClient({});
      const repo = new WriteBackConflictRepository({ client });
      const row = await repo.recordConflict(baseInput);
      expect(row.status).toBe('open');
      expect(typeof row.conflictId).toBe('string');
      expect(row.conflictId.length).toBeGreaterThan(0);
      expect(row.resolvedBy).toBeNull();
      expect(row.resolvedAt).toBeNull();
    });

    test('sends PutItemCommand with correct table name', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackConflictRepository({ client });
      await repo.recordConflict(baseInput);
      expect(client.send).toHaveBeenCalledTimes(1);
      expect(calls[0].input.TableName).toMatch(/pipeline-writeback-conflicts/);
      expect(calls[0].input.Item.status).toEqual({ S: 'open' });
    });

    test('sets expectedRevision to null when not provided', async () => {
      const { client } = makeClient({});
      const repo = new WriteBackConflictRepository({ client });
      const row = await repo.recordConflict({ ...baseInput, expectedRevision: null });
      expect(row.expectedRevision).toBeNull();
    });

    test('sets remotePayload to null when not provided', async () => {
      const { client } = makeClient({});
      const repo = new WriteBackConflictRepository({ client });
      const { remotePayload: _, ...inputWithout } = baseInput;
      const row = await repo.recordConflict(inputWithout);
      expect(row.remotePayload).toBeNull();
    });
  });

  describe('get', () => {
    test('returns null when Item is absent', async () => {
      const { client } = makeClient({ Item: undefined });
      const repo = new WriteBackConflictRepository({ client });
      const result = await repo.get('conflict-missing');
      expect(result).toBeNull();
    });

    test('sends GetItemCommand with the supplied conflictId', async () => {
      const { client, calls } = makeClient({ Item: undefined });
      const repo = new WriteBackConflictRepository({ client });
      await repo.get('conflict-abc');
      expect(calls[0].input.Key).toEqual({ conflictId: { S: 'conflict-abc' } });
    });

    test('returns unmarshalled row when Item is present', async () => {
      const fakeItem = {
        conflictId: { S: 'c1' },
        status: { S: 'open' },
        eventId: { S: 'evt-1' },
      };
      const { client } = makeClient({ Item: fakeItem });
      const repo = new WriteBackConflictRepository({ client });
      const result = await repo.get('c1');
      expect(result).toMatchObject({ conflictId: 'c1', status: 'open' });
    });
  });

  describe('resolve', () => {
    test('sends UpdateItemCommand with correct resolution fields', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackConflictRepository({ client });
      await repo.resolve('c1', 'keep-local', 'alice');
      const cmd = calls[0];
      expect(cmd.input.Key).toEqual({ conflictId: { S: 'c1' } });
      expect(cmd.input.ExpressionAttributeValues[':status']).toEqual({ S: 'resolved' });
      expect(cmd.input.ExpressionAttributeValues[':res']).toEqual({ S: 'keep-local' });
      expect(cmd.input.ExpressionAttributeValues[':user']).toEqual({ S: 'alice' });
      expect(cmd.input.ExpressionAttributeValues[':now']).toBeDefined();
    });

    test('accepts keep-remote resolution', async () => {
      const { client, calls } = makeClient({});
      const repo = new WriteBackConflictRepository({ client });
      await repo.resolve('c2', 'keep-remote', 'bob');
      expect(calls[0].input.ExpressionAttributeValues[':res']).toEqual({ S: 'keep-remote' });
    });
  });

  describe('listOpen', () => {
    test('queries status-index for open conflicts, oldest-first', async () => {
      const { client, calls } = makeClient({ Items: [] });
      const repo = new WriteBackConflictRepository({ client });
      await repo.listOpen();
      const cmd = calls[0];
      expect(cmd.input.IndexName).toBe('status-index');
      expect(cmd.input.ExpressionAttributeValues[':status']).toEqual({ S: 'open' });
      expect(cmd.input.ScanIndexForward).toBe(true);
    });

    test('returns empty array when no open conflicts', async () => {
      const { client } = makeClient({ Items: [] });
      const repo = new WriteBackConflictRepository({ client });
      const result = await repo.listOpen();
      expect(result).toEqual([]);
    });
  });

  describe('listByDocument', () => {
    test('queries documentId-index with newest-first ordering', async () => {
      const { client, calls } = makeClient({ Items: [] });
      const repo = new WriteBackConflictRepository({ client });
      await repo.listByDocument('doc-abc');
      const cmd = calls[0];
      expect(cmd.input.IndexName).toBe('documentId-index');
      expect(cmd.input.ExpressionAttributeValues[':docId']).toEqual({ S: 'doc-abc' });
      expect(cmd.input.ScanIndexForward).toBe(false);
    });
  });
});
