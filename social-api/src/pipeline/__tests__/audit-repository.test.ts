// social-api/src/pipeline/__tests__/audit-repository.test.ts
//
// Unit tests for AuditRepository: record() ULID+timestamp generation,
// optional field handling, and GSI query shapes for listByActor/listByPipeline.

import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

const mockSend = jest.fn();
const mockDocClient = { send: mockSend } as unknown as DynamoDBDocumentClient;

jest.mock('../../lib/ddb-table-name', () => ({
  tableName: (name: string) => `test-${name}`,
}));

// Prevent module-level singleton from trying to import real AWS credentials.
jest.mock('../../lib/aws-clients', () => ({
  docClient: { send: jest.fn() },
}));

import { AuditRepository, type AuditEvent } from '../audit-repository';

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    action: 'pipeline.trigger',
    actorUserId: 'user-1',
    pipelineId: 'pipeline-42',
    ...overrides,
  };
}

beforeEach(() => {
  mockSend.mockReset();
});

// ---------------------------------------------------------------------------
// record
// ---------------------------------------------------------------------------

describe('AuditRepository — record', () => {
  it('issues a PutCommand to the pipeline-audit table', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event());

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    expect(cmd).toBeInstanceOf(PutCommand);
    expect(cmd.input.TableName).toBe('test-pipeline-audit');
  });

  it('generates a 26-char uppercase ULID as auditId', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event());

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    const auditId = cmd.input.Item?.auditId as string;
    expect(typeof auditId).toBe('string');
    expect(auditId).toMatch(/^[0-9A-Z]{26}$/);
  });

  it('sets a non-empty ISO timestamp', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event());

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    const ts = cmd.input.Item?.timestamp as string;
    expect(typeof ts).toBe('string');
    expect(ts.length).toBeGreaterThan(10);
    expect(() => new Date(ts).toISOString()).not.toThrow();
  });

  it('includes action, actorUserId, pipelineId in the persisted item', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event({ action: 'pipeline.approve', actorUserId: 'user-99', pipelineId: 'pipe-1' }));

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    expect(cmd.input.Item).toMatchObject({
      action: 'pipeline.approve',
      actorUserId: 'user-99',
      pipelineId: 'pipe-1',
    });
  });

  it('includes optional runId when provided', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event({ runId: 'run-77' }));

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    expect(cmd.input.Item?.runId).toBe('run-77');
  });

  it('omits runId from the item when not provided', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event()); // no runId

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    expect(Object.prototype.hasOwnProperty.call(cmd.input.Item, 'runId')).toBe(false);
  });

  it('includes optional decision when provided', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event({ decision: 'approved' }));

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    expect(cmd.input.Item?.decision).toBe('approved');
  });

  it('omits decision from the item when not provided', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event());

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    expect(Object.prototype.hasOwnProperty.call(cmd.input.Item, 'decision')).toBe(false);
  });

  it('includes details when provided', async () => {
    mockSend.mockResolvedValue({});
    const repo = new AuditRepository(mockDocClient);
    await repo.record(event({ details: { source: 'webhook' } }));

    const cmd = mockSend.mock.calls[0][0] as PutCommand;
    expect(cmd.input.Item?.details).toEqual({ source: 'webhook' });
  });
});

// ---------------------------------------------------------------------------
// listByActor
// ---------------------------------------------------------------------------

describe('AuditRepository — listByActor', () => {
  it('queries actor-time-index GSI by actorUserId, newest first', async () => {
    mockSend.mockResolvedValue({ Items: [] });
    const repo = new AuditRepository(mockDocClient);
    await repo.listByActor('user-42');

    const cmd = mockSend.mock.calls[0][0] as QueryCommand;
    expect(cmd.input.IndexName).toBe('actor-time-index');
    expect(cmd.input.ExpressionAttributeValues).toMatchObject({ ':uid': 'user-42' });
    expect(cmd.input.ScanIndexForward).toBe(false);
  });

  it('defaults limit to 100', async () => {
    mockSend.mockResolvedValue({ Items: [] });
    const repo = new AuditRepository(mockDocClient);
    await repo.listByActor('user-1');

    const cmd = mockSend.mock.calls[0][0] as QueryCommand;
    expect(cmd.input.Limit).toBe(100);
  });

  it('accepts a custom limit', async () => {
    mockSend.mockResolvedValue({ Items: [] });
    const repo = new AuditRepository(mockDocClient);
    await repo.listByActor('user-1', 25);

    const cmd = mockSend.mock.calls[0][0] as QueryCommand;
    expect(cmd.input.Limit).toBe(25);
  });

  it('returns empty array when Items is undefined', async () => {
    mockSend.mockResolvedValue({ Items: undefined });
    const repo = new AuditRepository(mockDocClient);
    const result = await repo.listByActor('user-1');
    expect(result).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// listByPipeline
// ---------------------------------------------------------------------------

describe('AuditRepository — listByPipeline', () => {
  it('queries pipeline-time-index GSI by pipelineId, newest first', async () => {
    mockSend.mockResolvedValue({ Items: [] });
    const repo = new AuditRepository(mockDocClient);
    await repo.listByPipeline('pipeline-7');

    const cmd = mockSend.mock.calls[0][0] as QueryCommand;
    expect(cmd.input.IndexName).toBe('pipeline-time-index');
    expect(cmd.input.ExpressionAttributeValues).toMatchObject({ ':pid': 'pipeline-7' });
    expect(cmd.input.ScanIndexForward).toBe(false);
  });

  it('defaults limit to 100', async () => {
    mockSend.mockResolvedValue({ Items: [] });
    const repo = new AuditRepository(mockDocClient);
    await repo.listByPipeline('pipeline-1');

    const cmd = mockSend.mock.calls[0][0] as QueryCommand;
    expect(cmd.input.Limit).toBe(100);
  });
});
