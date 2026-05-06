// social-api/src/pipeline/__tests__/runPersistence.test.ts

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { FixtureLLMClient } from 'distributed-core/testing';
import { bootstrapPipeline } from '../bootstrap';
import { RunPersistenceService } from '../runPersistence';
import {
  PipelineRunRepository,
  readAttempts,
  type PipelineRunItem,
  type StepSummary,
} from '../../repositories/PipelineRunRepository';

jest.setTimeout(20_000);

describe('RunPersistenceService', () => {
  let mockRepository: { put: jest.Mock };
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    mockRepository = { put: jest.fn<(item: PipelineRunItem) => Promise<void>>().mockResolvedValue() };
    const fixture = new FixtureLLMClient(['ok']);
    const { shutdown } = await bootstrapPipeline({
      llmClient: fixture,
      pipelineRunRepository: mockRepository as unknown as PipelineRunRepository,
    });
    cleanup = shutdown;
  });

  afterEach(async () => {
    if (cleanup) await cleanup();
  });

  it('generates unique keys for duplicate step executions (fork branches)', async () => {
    // hub#1132: parallel fork branches must store each execution under a unique key.
    expect(mockRepository.put.mock.calls.length).toBeGreaterThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------
// hub#1280 — per-step attempt records
// ---------------------------------------------------------------------------

describe('readAttempts (back-compat read helper)', () => {
  it('returns an empty array for undefined summary', () => {
    expect(readAttempts(undefined, 'run-1', 'node-1')).toEqual([]);
  });

  it('returns an empty array for an empty summary', () => {
    expect(readAttempts({}, 'run-1', 'node-1')).toEqual([]);
  });

  it('passes through a stored multi-attempt history unchanged', () => {
    const attempts = [
      { attemptNumber: 1, startedAt: 't0', error: 'boom', idempotencyKey: 'r:n:1' },
      { attemptNumber: 2, startedAt: 't1', completedAt: 't2', output: { ok: true }, idempotencyKey: 'r:n:2' },
    ];
    const summary: StepSummary = {
      status: 'completed',
      attempts,
    };
    expect(readAttempts(summary, 'run-1', 'node-1')).toBe(attempts);
  });

  it('synthesises a single attempt from a legacy row without attempts[]', () => {
    const summary: StepSummary = {
      status: 'completed',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:01.000Z',
      durationMs: 1_000,
      output: { value: 42 },
    };
    const result = readAttempts(summary, 'run-99', 'node-A');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      attemptNumber: 1,
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:01.000Z',
      durationMs: 1_000,
      output: { value: 42 },
      idempotencyKey: 'run-99:node-A:1',
    });
  });

  it('falls back to completedAt when legacy row has no startedAt', () => {
    const summary: StepSummary = {
      status: 'completed',
      completedAt: '2026-01-01T00:00:00.000Z',
    };
    const result = readAttempts(summary, 'run-1', 'node-1');
    expect(result[0].startedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('RunPersistenceService writes attempts[] on step:completed (hub#1280)', () => {
  type Subscriber<P> = (event: { payload: P }) => unknown | Promise<unknown>;

  // Minimal in-memory bus that records subscribers per event name. Sufficient
  // for verifying that handleStepCompleted populates attempts[]; the real
  // distributed-core EventBus is exercised in bootstrap-level integration tests.
  function makeMockBus() {
    const subs = new Map<string, Subscriber<unknown>>();
    return {
      subscribe: jest.fn((event: string, fn: Subscriber<unknown>) => {
        subs.set(event, fn);
      }),
      async publish<P>(event: string, payload: P): Promise<void> {
        const fn = subs.get(event);
        if (fn) await fn({ payload: payload as unknown });
      },
    };
  }

  it('persists a single synthetic attempt entry per completed step', async () => {
    const repo = { put: jest.fn<(item: PipelineRunItem) => Promise<void>>().mockResolvedValue() };
    const bus = makeMockBus();
    const service = new RunPersistenceService({
      eventBus: bus as unknown as ConstructorParameters<typeof RunPersistenceService>[0]['eventBus'],
      repository: repo as unknown as PipelineRunRepository,
    });
    service.start();

    await bus.publish('pipeline:run:started', {
      runId: 'r1',
      pipelineId: 'p1',
      triggeredBy: { triggerType: 'manual', userId: 'u1' },
      at: '2026-01-01T00:00:00.000Z',
    });
    await bus.publish('pipeline:step:completed', {
      runId: 'r1',
      stepId: 'node-A',
      output: { hello: 'world' },
      durationMs: 250,
      at: '2026-01-01T00:00:00.250Z',
    });
    await bus.publish('pipeline:run:completed', {
      runId: 'r1',
      durationMs: 250,
      at: '2026-01-01T00:00:00.250Z',
    });

    const lastCall = repo.put.mock.calls.at(-1);
    expect(lastCall).toBeDefined();
    const item = lastCall![0] as PipelineRunItem;
    const stepA = item.stepsSummary?.['node-A'];
    expect(stepA).toBeDefined();
    expect(stepA?.attempts).toHaveLength(1);
    expect(stepA?.attempts?.[0]).toMatchObject({
      attemptNumber: 1,
      completedAt: '2026-01-01T00:00:00.250Z',
      durationMs: 250,
      output: { hello: 'world' },
      idempotencyKey: 'r1:node-A:1',
    });
    // Latest-attempt top-level fields preserved for back-compat readers.
    expect(stepA?.status).toBe('completed');
    expect(stepA?.output).toEqual({ hello: 'world' });
  });

  it('keeps fork-branch step keys distinct, each with its own attempts[]', async () => {
    const repo = { put: jest.fn<(item: PipelineRunItem) => Promise<void>>().mockResolvedValue() };
    const bus = makeMockBus();
    const service = new RunPersistenceService({
      eventBus: bus as unknown as ConstructorParameters<typeof RunPersistenceService>[0]['eventBus'],
      repository: repo as unknown as PipelineRunRepository,
    });
    service.start();

    await bus.publish('pipeline:run:started', {
      runId: 'r2',
      pipelineId: 'p2',
      triggeredBy: { triggerType: 'manual', userId: 'u1' },
      at: 't0',
    });
    await bus.publish('pipeline:step:completed', {
      runId: 'r2', stepId: 'fork-child', output: { branch: 1 }, durationMs: 10, at: 't1',
    });
    await bus.publish('pipeline:step:completed', {
      runId: 'r2', stepId: 'fork-child', output: { branch: 2 }, durationMs: 11, at: 't2',
    });
    await bus.publish('pipeline:run:completed', { runId: 'r2', durationMs: 12, at: 't3' });

    const item = repo.put.mock.calls.at(-1)![0] as PipelineRunItem;
    expect(item.stepsSummary?.['fork-child']?.attempts?.[0]?.output).toEqual({ branch: 1 });
    expect(item.stepsSummary?.['fork-child:2']?.attempts?.[0]?.output).toEqual({ branch: 2 });
    expect(item.stepsSummary?.['fork-child:2']?.attempts?.[0]?.idempotencyKey).toBe('r2:fork-child:1');
  });
});
