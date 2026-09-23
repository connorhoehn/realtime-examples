// frontend/src/components/pipelines/__tests__/runsUtils.test.ts
//
// Unit tests for the pure utility functions in runsUtils.ts:
// triggerTypeToKind, countTotalRetries, filterRuns, and parseFilterParams.

import { describe, it, expect } from 'vitest';
import type { PipelineRun } from '../../../types/pipeline';
import {
  runRequesterLabel,
  triggerTypeToKind,
  countTotalRetries,
  filterRuns,
  pipelineDisplayName,
  parseFilterParams,
  type RunFilterCriteria,
} from '../runsUtils';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function run(overrides: Partial<PipelineRun> & { triggerType?: string }): PipelineRun {
  const { triggerType = 'manual', ...rest } = overrides;
  return {
    id: 'run-1',
    pipelineId: 'pipe-1',
    pipelineVersion: 1,
    status: 'completed',
    triggeredBy: { triggerType, payload: {} },
    ownerNodeId: 'node-1',
    startedAt: new Date(Date.now() - 1000).toISOString(),
    currentStepIds: [],
    steps: {},
    context: {},
    ...rest,
  } as PipelineRun;
}

function criteria(overrides: Partial<RunFilterCriteria> = {}): RunFilterCriteria {
  return {
    query: '',
    statuses: new Set(),
    triggerKinds: new Set(),
    range: 'all',
    now: Date.now(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// triggerTypeToKind
// ---------------------------------------------------------------------------

describe('triggerTypeToKind', () => {
  it('maps "document" to "document"', () => {
    expect(triggerTypeToKind('document')).toBe('document');
  });

  it('maps "document.created" to "document"', () => {
    expect(triggerTypeToKind('document.created')).toBe('document');
  });

  it('maps "document.updated" to "document"', () => {
    expect(triggerTypeToKind('document.updated')).toBe('document');
  });

  it('maps "schedule" to "scheduled"', () => {
    expect(triggerTypeToKind('schedule')).toBe('scheduled');
  });

  it('maps "scheduled" to "scheduled"', () => {
    expect(triggerTypeToKind('scheduled')).toBe('scheduled');
  });

  it('maps "webhook" to "webhook"', () => {
    expect(triggerTypeToKind('webhook')).toBe('webhook');
  });

  it('maps "manual" to "manual"', () => {
    expect(triggerTypeToKind('manual')).toBe('manual');
  });

  it('falls back to "manual" for unknown values', () => {
    expect(triggerTypeToKind('unknown-type')).toBe('manual');
    expect(triggerTypeToKind('')).toBe('manual');
  });
});

// ---------------------------------------------------------------------------
// countTotalRetries
// ---------------------------------------------------------------------------

describe('countTotalRetries', () => {
  it('returns 0 when steps is empty', () => {
    expect(countTotalRetries(run({ steps: {} }))).toBe(0);
  });

  it('returns 0 when all steps have 0 or 1 attempts', () => {
    const r = run({
      steps: {
        a: { attempts: [{ attemptNumber: 1 } as never] } as never,
        b: { attempts: [] as never[] } as never,
      },
    });
    expect(countTotalRetries(r)).toBe(0);
  });

  it('counts one retry for a step with 2 attempts', () => {
    const r = run({
      steps: {
        a: { attempts: [{ attemptNumber: 1 } as never, { attemptNumber: 2 } as never] } as never,
      },
    });
    expect(countTotalRetries(r)).toBe(1);
  });

  it('accumulates retries across multiple steps', () => {
    const r = run({
      steps: {
        a: { attempts: Array.from({ length: 3 }, (_, i) => ({ attemptNumber: i + 1 })) } as never,
        b: { attempts: Array.from({ length: 2 }, (_, i) => ({ attemptNumber: i + 1 })) } as never,
      },
    });
    // a: 2 retries, b: 1 retry → 3
    expect(countTotalRetries(r)).toBe(3);
  });

  it('returns 0 when steps is undefined', () => {
    expect(countTotalRetries(run({ steps: undefined as never }))).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// filterRuns — status filter
// ---------------------------------------------------------------------------

describe('filterRuns — status filter', () => {
  it('returns all runs when statuses set is empty', () => {
    const runs = [run({ status: 'completed' }), run({ status: 'failed' })];
    expect(filterRuns(runs, criteria())).toHaveLength(2);
  });

  it('filters to only matching status', () => {
    const runs = [
      run({ id: 'r1', status: 'completed' }),
      run({ id: 'r2', status: 'failed' }),
      run({ id: 'r3', status: 'running' }),
    ];
    const result = filterRuns(runs, criteria({ statuses: new Set(['failed']) }));
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('r2');
  });

  it('supports multiple statuses', () => {
    const runs = [
      run({ status: 'completed' }),
      run({ status: 'failed' }),
      run({ status: 'running' }),
    ];
    const result = filterRuns(runs, criteria({ statuses: new Set(['completed', 'failed']) }));
    expect(result).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// filterRuns — trigger kind filter
// ---------------------------------------------------------------------------

describe('filterRuns — trigger kind filter', () => {
  it('returns all runs when triggerKinds set is empty', () => {
    const runs = [run({ triggerType: 'manual' }), run({ triggerType: 'webhook' })];
    expect(filterRuns(runs, criteria())).toHaveLength(2);
  });

  it('filters to webhook triggers only', () => {
    const runs = [
      run({ id: 'r1', triggerType: 'manual' }),
      run({ id: 'r2', triggerType: 'webhook' }),
    ];
    const result = filterRuns(runs, criteria({ triggerKinds: new Set(['webhook']) }));
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('r2');
  });

  it('treats document.* triggerType as document kind', () => {
    const runs = [
      run({ id: 'r1', triggerType: 'document.created' }),
      run({ id: 'r2', triggerType: 'manual' }),
    ];
    const result = filterRuns(runs, criteria({ triggerKinds: new Set(['document']) }));
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('r1');
  });
});

// ---------------------------------------------------------------------------
// filterRuns — date range filter
// ---------------------------------------------------------------------------

describe('filterRuns — date range filter', () => {
  const BASE_NOW = 1_000_000_000_000; // fixed epoch ms

  it('passes all runs when range is "all"', () => {
    const old = run({ id: 'old', startedAt: new Date(0).toISOString() });
    const recent = run({ id: 'recent', startedAt: new Date(BASE_NOW - 1000).toISOString() });
    const result = filterRuns([old, recent], criteria({ range: 'all', now: BASE_NOW }));
    expect(result).toHaveLength(2);
  });

  it('excludes runs older than 24h', () => {
    const ms24h = 24 * 60 * 60 * 1000;
    const old = run({ id: 'old', startedAt: new Date(BASE_NOW - ms24h - 1).toISOString() });
    const recent = run({ id: 'recent', startedAt: new Date(BASE_NOW - ms24h + 1).toISOString() });
    const result = filterRuns([old, recent], criteria({ range: '24h', now: BASE_NOW }));
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('recent');
  });
});

// ---------------------------------------------------------------------------
// filterRuns — text query filter
// ---------------------------------------------------------------------------

describe('filterRuns — text query filter', () => {
  it('matches by run id substring (case-insensitive)', () => {
    const runs = [
      run({ id: 'run-ABCDEF', pipelineId: 'pipe-1' }),
      run({ id: 'run-123456', pipelineId: 'pipe-2' }),
    ];
    const result = filterRuns(runs, criteria({ query: 'abcdef' }));
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('run-ABCDEF');
  });

  it('matches by pipelineId substring', () => {
    const runs = [
      run({ id: 'r1', pipelineId: 'my-pipeline' }),
      run({ id: 'r2', pipelineId: 'other-pipeline' }),
    ];
    const result = filterRuns(runs, criteria({ query: 'my-' }));
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('r1');
  });

  it('returns all runs when query is empty after trim', () => {
    const runs = [run({ id: 'r1' }), run({ id: 'r2' })];
    expect(filterRuns(runs, criteria({ query: '   ' }))).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// parseFilterParams
// ---------------------------------------------------------------------------

describe('parseFilterParams', () => {
  it('returns defaults when params are empty', () => {
    const result = parseFilterParams(new URLSearchParams(''));
    expect(result.query).toBe('');
    expect(result.statuses.size).toBe(0);
    expect(result.triggerKinds.size).toBe(0);
    expect(result.range).toBe('7d');
  });

  it('parses query string param', () => {
    const result = parseFilterParams(new URLSearchParams('q=hello'));
    expect(result.query).toBe('hello');
  });

  it('parses valid status CSV', () => {
    const result = parseFilterParams(new URLSearchParams('status=completed,failed'));
    expect(result.statuses.has('completed')).toBe(true);
    expect(result.statuses.has('failed')).toBe(true);
  });

  it('ignores invalid status values', () => {
    const result = parseFilterParams(new URLSearchParams('status=completed,bogus'));
    expect(result.statuses.has('completed')).toBe(true);
    expect(result.statuses.has('bogus' as never)).toBe(false);
  });

  it('parses trigger kind CSV', () => {
    const result = parseFilterParams(new URLSearchParams('trigger=webhook,manual'));
    expect(result.triggerKinds.has('webhook')).toBe(true);
    expect(result.triggerKinds.has('manual')).toBe(true);
  });

  it('parses valid range values', () => {
    for (const r of ['24h', '7d', '30d', 'all'] as const) {
      expect(parseFilterParams(new URLSearchParams(`range=${r}`)).range).toBe(r);
    }
  });

  it('falls back to 7d for unknown range', () => {
    const result = parseFilterParams(new URLSearchParams('range=99d'));
    expect(result.range).toBe('7d');
  });
});

describe('pipelineDisplayName', () => {
  it('prefers the definition name', () => {
    expect(pipelineDisplayName('Presentation agent', 'active-now-presentation-agent')).toBe('Presentation agent');
  });
  it('reads a slug id as words when there is no definition (seeded rows)', () => {
    expect(pipelineDisplayName(undefined, 'active-now-presentation-agent')).toBe('Active now presentation agent');
    expect(pipelineDisplayName('  ', 'deck_revise')).toBe('Deck revise');
    expect(pipelineDisplayName(null, 'deckRevise')).toBe('Deck revise');
  });
  it('shortens a uuid id instead of printing it whole', () => {
    expect(pipelineDisplayName(undefined, '1a2b3c4d-0000-4000-8000-000000000000')).toBe('Pipeline 1a2b3c4d');
  });
});

describe('runRequesterLabel', () => {
  const people = [{ userId: 'dev-frank', displayName: 'Frank Davis' }];
  it('uses the directory name when the trigger only carries the id (or echoes it as the name)', () => {
    expect(runRequesterLabel({ userId: 'dev-frank', triggerType: 'manual', payload: {} }, people)).toBe('Frank Davis');
    expect(runRequesterLabel({ userId: 'dev-frank', triggerType: 'manual', payload: { requestedByName: 'dev-frank' } }, people)).toBe('Frank Davis');
  });
  it('prefers a real requestedByName, then falls back to the id and the trigger type', () => {
    expect(runRequesterLabel({ userId: 'dev-frank', triggerType: 'manual', payload: { requestedByName: 'Frank D.' } }, people)).toBe('Frank D.');
    expect(runRequesterLabel({ userId: 'dev-zed', triggerType: 'manual', payload: {} }, people)).toBe('dev-zed');
    expect(runRequesterLabel({ triggerType: 'schedule', payload: {} })).toBe('schedule');
  });
});
