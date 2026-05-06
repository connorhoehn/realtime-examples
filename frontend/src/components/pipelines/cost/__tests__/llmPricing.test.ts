// frontend/src/components/pipelines/cost/__tests__/llmPricing.test.ts
//
// Tests for estimateCost, aggregateCost, formatUsd, nodeDisplayLabel,
// stepCostUsd, costByNode, and dailyCostTrend from llmPricing.ts.
// Pure functions — no mocking needed.

import { describe, it, expect } from 'vitest';
import {
  estimateCost,
  aggregateCost,
  formatUsd,
  nodeDisplayLabel,
  stepCostUsd,
  costByNode,
  dailyCostTrend,
  MODEL_PRICING,
} from '../llmPricing';
import type {
  PipelineNode,
  PipelineRun,
  StepExecution,
  NodeData,
} from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// estimateCost
// ---------------------------------------------------------------------------

describe('estimateCost — known model', () => {
  it('computes inputCostUsd from tokensIn', () => {
    // claude-sonnet-4-6: $3 / 1M input
    const r = estimateCost('claude-sonnet-4-6', 1_000_000, 0);
    expect(r.inputCostUsd).toBeCloseTo(3);
    expect(r.outputCostUsd).toBe(0);
    expect(r.modelFound).toBe(true);
  });

  it('computes outputCostUsd from tokensOut', () => {
    // claude-sonnet-4-6: $15 / 1M output
    const r = estimateCost('claude-sonnet-4-6', 0, 1_000_000);
    expect(r.outputCostUsd).toBeCloseTo(15);
  });

  it('totalCostUsd = inputCostUsd + outputCostUsd', () => {
    const r = estimateCost('claude-sonnet-4-6', 1_000_000, 1_000_000);
    expect(r.totalCostUsd).toBeCloseTo(r.inputCostUsd + r.outputCostUsd);
  });

  it('returns correct token counts (truncated to int via |0)', () => {
    const r = estimateCost('claude-sonnet-4-6', 100.9, 200.9);
    expect(r.inputTokens).toBe(100);
    expect(r.outputTokens).toBe(200);
  });

  it('clamps negative tokens to zero', () => {
    const r = estimateCost('claude-sonnet-4-6', -50, -100);
    expect(r.inputTokens).toBe(0);
    expect(r.outputTokens).toBe(0);
    expect(r.totalCostUsd).toBe(0);
  });
});

describe('estimateCost — unknown model', () => {
  it('returns modelFound=false', () => {
    const r = estimateCost('gpt-5-turbo', 1_000_000, 1_000_000);
    expect(r.modelFound).toBe(false);
  });

  it('returns zero cost for unknown model', () => {
    const r = estimateCost('gpt-5-turbo', 1_000, 1_000);
    expect(r.inputCostUsd).toBe(0);
    expect(r.outputCostUsd).toBe(0);
    expect(r.totalCostUsd).toBe(0);
  });

  it('still returns token counts for unknown model', () => {
    const r = estimateCost('gpt-5-turbo', 500, 300);
    expect(r.inputTokens).toBe(500);
    expect(r.outputTokens).toBe(300);
  });
});

// ---------------------------------------------------------------------------
// aggregateCost
// ---------------------------------------------------------------------------

describe('aggregateCost — edge cases', () => {
  it('returns zero totals for empty array', () => {
    const { total } = aggregateCost([]);
    expect(total.totalCostUsd).toBe(0);
    expect(total.inputTokens).toBe(0);
    expect(total.modelFound).toBe(false);
  });

  it('skips entries with no model', () => {
    const { total } = aggregateCost([{ tokensIn: 1000, tokensOut: 500 }]);
    expect(total.totalCostUsd).toBe(0);
  });
});

describe('aggregateCost — single model', () => {
  it('creates perModel entry', () => {
    const { perModel } = aggregateCost([
      { model: 'claude-sonnet-4-6', tokensIn: 1_000_000, tokensOut: 0 },
    ]);
    expect(perModel['claude-sonnet-4-6']).toBeDefined();
    expect(perModel['claude-sonnet-4-6'].inputCostUsd).toBeCloseTo(3);
  });

  it('total.modelFound=true when at least one known model', () => {
    const { total } = aggregateCost([
      { model: 'claude-sonnet-4-6', tokensIn: 100, tokensOut: 100 },
    ]);
    expect(total.modelFound).toBe(true);
  });
});

describe('aggregateCost — multiple models', () => {
  it('accumulates tokens across repeated model entries', () => {
    const { perModel } = aggregateCost([
      { model: 'claude-sonnet-4-6', tokensIn: 500_000, tokensOut: 0 },
      { model: 'claude-sonnet-4-6', tokensIn: 500_000, tokensOut: 0 },
    ]);
    expect(perModel['claude-sonnet-4-6'].inputTokens).toBe(1_000_000);
    expect(perModel['claude-sonnet-4-6'].inputCostUsd).toBeCloseTo(3);
  });

  it('sums total across different models', () => {
    const { total } = aggregateCost([
      { model: 'claude-sonnet-4-6', tokensIn: 1_000_000, tokensOut: 0 }, // $3
      { model: 'claude-haiku-4-5-20251001', tokensIn: 1_000_000, tokensOut: 0 }, // $0.80
    ]);
    expect(total.inputCostUsd).toBeCloseTo(3.8);
    expect(total.totalCostUsd).toBeCloseTo(3.8);
  });

  it('defaults missing tokensIn/tokensOut to 0', () => {
    const { total } = aggregateCost([{ model: 'claude-sonnet-4-6' }]);
    expect(total.inputTokens).toBe(0);
    expect(total.outputTokens).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// formatUsd
// ---------------------------------------------------------------------------

describe('formatUsd', () => {
  it('returns "—" for null', () => {
    expect(formatUsd(null)).toBe('—');
  });

  it('returns "—" when modelFound=false and cost=0', () => {
    const cost = estimateCost('unknown', 100, 100);
    expect(formatUsd(cost)).toBe('—');
  });

  it('returns "$0.00" when modelFound=true and cost=0', () => {
    const cost = estimateCost('claude-sonnet-4-6', 0, 0);
    expect(formatUsd(cost)).toBe('$0.00');
  });

  it('uses 4 decimal places for amounts under $0.01', () => {
    // claude-sonnet-4-6: 1000 input tokens = $0.003
    const cost = estimateCost('claude-sonnet-4-6', 1_000, 0);
    const formatted = formatUsd(cost);
    expect(formatted).toMatch(/^\$0\.\d{4}$/);
  });

  it('uses 2 decimal places for amounts >= $0.01', () => {
    // claude-sonnet-4-6: 1M tokens = $3.00
    const cost = estimateCost('claude-sonnet-4-6', 1_000_000, 0);
    expect(formatUsd(cost)).toBe('$3.00');
  });
});

// ---------------------------------------------------------------------------
// nodeDisplayLabel
// ---------------------------------------------------------------------------

function makeNode(id: string, data: NodeData): PipelineNode {
  return { id, type: data.type, position: { x: 0, y: 0 }, data };
}

describe('nodeDisplayLabel', () => {
  it('prefers explicit label field when present', () => {
    const n = makeNode('n1', { type: 'condition', expression: '$.x', label: 'My Check' });
    expect(nodeDisplayLabel(n)).toBe('My Check');
  });

  it('falls back to model for llm nodes', () => {
    const n = makeNode('n1', {
      type: 'llm',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      systemPrompt: '',
      userPromptTemplate: '',
      streaming: false,
    });
    expect(nodeDisplayLabel(n)).toBe('claude-sonnet-4-6');
  });

  it('falls back to triggerType for trigger nodes', () => {
    const n = makeNode('n1', { type: 'trigger', triggerType: 'webhook' });
    expect(nodeDisplayLabel(n)).toBe('webhook');
  });

  it('falls back to actionType for action nodes', () => {
    const n = makeNode('n1', { type: 'action', actionType: 'notify', config: {} });
    expect(nodeDisplayLabel(n)).toBe('notify');
  });

  it('falls back to transformType for transform nodes', () => {
    const n = makeNode('n1', { type: 'transform', transformType: 'jsonpath', expression: '' });
    expect(nodeDisplayLabel(n)).toBe('jsonpath');
  });

  it('prefixes mode for join nodes', () => {
    const n = makeNode('n1', { type: 'join', mode: 'all', mergeStrategy: 'deep-merge' });
    expect(nodeDisplayLabel(n)).toBe('join:all');
  });

  it('returns bare type for unknown/condition nodes without label', () => {
    const n = makeNode('n1', { type: 'condition', expression: '$.x' });
    expect(nodeDisplayLabel(n)).toBe('condition');
  });
});

// ---------------------------------------------------------------------------
// stepCostUsd
// ---------------------------------------------------------------------------

function makeStep(nodeId: string, overrides: Partial<StepExecution> = {}): StepExecution {
  return { nodeId, status: 'success', ...overrides };
}

describe('stepCostUsd', () => {
  it('returns 0 for a step with no llm data', () => {
    const step = makeStep('n1');
    expect(stepCostUsd(step, new Map())).toBe(0);
  });

  it('returns 0 when model is not in the map', () => {
    const step = makeStep('n1', { llm: { prompt: '', response: '', tokensIn: 1000, tokensOut: 500 } });
    expect(stepCostUsd(step, new Map())).toBe(0);
  });

  it('computes cost from llm tokens when model is present', () => {
    const step = makeStep('n1', { llm: { prompt: '', response: '', tokensIn: 1_000_000, tokensOut: 0 } });
    const models = new Map([['n1', 'claude-sonnet-4-6']]);
    expect(stepCostUsd(step, models)).toBeCloseTo(3);
  });

  it('adds extra costUsd field if present and positive', () => {
    const step = makeStep('n1', { llm: { prompt: '', response: '', tokensIn: 0, tokensOut: 0 } } as Partial<StepExecution>);
    (step as unknown as { costUsd: number }).costUsd = 0.5;
    const models = new Map([['n1', 'claude-sonnet-4-6']]);
    expect(stepCostUsd(step, models)).toBeCloseTo(0.5);
  });
});

// ---------------------------------------------------------------------------
// costByNode
// ---------------------------------------------------------------------------

function makePipelineDef() {
  const llmData: NodeData = {
    type: 'llm',
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    systemPrompt: '',
    userPromptTemplate: '',
    streaming: false,
  };
  const triggerData: NodeData = { type: 'trigger', triggerType: 'manual' };
  return {
    id: 'pd-1', name: 'Test', version: 1, status: 'draft' as const,
    nodes: [makeNode('t1', triggerData), makeNode('llm1', llmData)],
    edges: [], triggerBindings: [], createdBy: 'u1', createdAt: '', updatedAt: '',
  };
}

function makeRun(steps: StepExecution[]): PipelineRun {
  const stepsMap: Record<string, StepExecution> = {};
  for (const s of steps) stepsMap[s.nodeId] = s;
  return {
    id: 'run-1',
    pipelineId: 'pd-1',
    pipelineVersion: 1,
    status: 'success',
    triggeredBy: { triggerType: 'manual', payload: {} },
    ownerNodeId: 'n1',
    startedAt: '2025-06-01T00:00:00Z',
    currentStepIds: [],
    steps: stepsMap,
    context: {},
  };
}

describe('costByNode', () => {
  it('returns empty array for null def', () => {
    expect(costByNode([], null)).toEqual([]);
  });

  it('returns zero-cost rows for nodes never touched by runs', () => {
    const def = makePipelineDef();
    const rows = costByNode([], def);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.totalCostUsd).toBe(0);
      expect(row.stepCount).toBe(0);
    }
  });

  it('accumulates cost from llm step', () => {
    const def = makePipelineDef();
    const step: StepExecution = makeStep('llm1', {
      llm: { prompt: '', response: '', tokensIn: 1_000_000, tokensOut: 0 },
    });
    const rows = costByNode([makeRun([step])], def);
    const llmRow = rows.find((r) => r.nodeId === 'llm1')!;
    expect(llmRow.totalCostUsd).toBeCloseTo(3);
    expect(llmRow.stepCount).toBe(1);
  });

  it('sorts rows by totalCostUsd descending', () => {
    const def = makePipelineDef();
    const step = makeStep('llm1', { llm: { prompt: '', response: '', tokensIn: 1_000_000, tokensOut: 0 } });
    const rows = costByNode([makeRun([step])], def);
    expect(rows[0].nodeId).toBe('llm1'); // highest cost first
  });

  it('skips steps for nodes not in def', () => {
    const def = makePipelineDef();
    const step = makeStep('ghost-node', { llm: { prompt: '', response: '', tokensIn: 1_000_000, tokensOut: 0 } });
    const rows = costByNode([makeRun([step])], def);
    const found = rows.find((r) => r.nodeId === 'ghost-node');
    expect(found).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// dailyCostTrend
// ---------------------------------------------------------------------------

describe('dailyCostTrend', () => {
  const NOW = new Date('2025-06-15T12:00:00Z');

  it('returns `days` points (default 30)', () => {
    const points = dailyCostTrend([], null, 30, NOW);
    expect(points).toHaveLength(30);
  });

  it('last point corresponds to today (UTC)', () => {
    const points = dailyCostTrend([], null, 7, NOW);
    expect(points[points.length - 1].date).toBe('2025-06-15');
  });

  it('first point is days-1 before today', () => {
    const points = dailyCostTrend([], null, 7, NOW);
    expect(points[0].date).toBe('2025-06-09');
  });

  it('zero-fills days with no runs', () => {
    const points = dailyCostTrend([], null, 7, NOW);
    for (const p of points) {
      expect(p.totalCostUsd).toBe(0);
      expect(p.runCount).toBe(0);
    }
  });

  it('accumulates a run on the correct day bucket', () => {
    const def = makePipelineDef();
    const step = makeStep('llm1', { llm: { prompt: '', response: '', tokensIn: 1_000_000, tokensOut: 0 } });
    const run: PipelineRun = {
      ...makeRun([step]),
      startedAt: '2025-06-12T08:00:00Z',
    };
    const points = dailyCostTrend([run], def, 7, NOW);
    const day = points.find((p) => p.date === '2025-06-12')!;
    expect(day.totalCostUsd).toBeCloseTo(3);
    expect(day.runCount).toBe(1);
  });

  it('ignores runs outside the rolling window', () => {
    const run: PipelineRun = { ...makeRun([]), startedAt: '2025-01-01T00:00:00Z' };
    const points = dailyCostTrend([run], null, 7, NOW);
    const total = points.reduce((s, p) => s + p.runCount, 0);
    expect(total).toBe(0);
  });
});
