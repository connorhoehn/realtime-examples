// frontend/src/components/pipelines/validation/__tests__/validatePipeline.test.ts
//
// Tests for validatePipeline: error checks (trigger count, cycles, edge handles,
// node configs, join inputs) and key warning lints (orphan, dead-end, unused
// branches, no error handler, LLM maxTokens, approval timeout, scheduled draft).

import { describe, it, expect } from 'vitest';
import { validatePipeline } from '../validatePipeline';
import type {
  PipelineDefinition,
  PipelineEdge,
  PipelineNode,
} from '../../../../types/pipeline';

// ---------------------------------------------------------------------------
// Minimal factory helpers
// ---------------------------------------------------------------------------

function def(overrides: Partial<PipelineDefinition> = {}): PipelineDefinition {
  return {
    id: 'p-1',
    name: 'Test Pipeline',
    version: 1,
    status: 'draft',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdBy: 'user-1',
    nodes: [],
    edges: [],
    ...overrides,
  };
}

function triggerNode(id = 't1'): PipelineNode {
  return {
    id,
    type: 'trigger',
    position: { x: 0, y: 0 },
    data: { type: 'trigger', triggerType: 'manual' },
  };
}

function llmNode(id = 'llm1', partial = false): PipelineNode {
  return {
    id,
    type: 'llm',
    position: { x: 1, y: 0 },
    data: {
      type: 'llm',
      provider: partial ? '' : 'anthropic',
      model: partial ? '' : 'claude-sonnet',
      systemPrompt: partial ? '' : 'Be helpful.',
      userPromptTemplate: partial ? '' : 'Do {{task}}.',
      maxTokens: 1024,
    },
  };
}

function transformNode(id = 'xf1'): PipelineNode {
  return {
    id,
    type: 'transform',
    position: { x: 2, y: 0 },
    data: { type: 'transform', transformType: 'jsonpath', expression: '$.output' },
  };
}

function conditionNode(id = 'cond1'): PipelineNode {
  return {
    id,
    type: 'condition',
    position: { x: 2, y: 0 },
    // Must satisfy the executor grammar (context.<path> === <literal>) —
    // unsupported expressions are now a blocking validation error.
    data: { type: 'condition', expression: 'context.output === "yes"' },
  };
}

function actionNode(id = 'act1'): PipelineNode {
  return {
    id,
    type: 'action',
    position: { x: 3, y: 0 },
    data: { type: 'action', actionType: 'http' },
  };
}

function forkNode(id = 'fork1', branchCount = 2): PipelineNode {
  return {
    id,
    type: 'fork',
    position: { x: 2, y: 0 },
    data: { type: 'fork', branchCount },
  };
}

function joinNode(id = 'join1'): PipelineNode {
  return {
    id,
    type: 'join',
    position: { x: 4, y: 0 },
    data: { type: 'join', mode: 'all', mergeStrategy: 'deep-merge' },
  };
}

function approvalNode(id = 'appr1'): PipelineNode {
  return {
    id,
    type: 'approval',
    position: { x: 3, y: 0 },
    data: {
      type: 'approval',
      approvers: [{ userId: 'user-1', displayName: 'Alice', role: 'member' }],
      requiredCount: 1,
      timeoutMs: 60000,
      onTimeout: 'reject',
    },
  };
}

function edge(
  id: string,
  source: string,
  target: string,
  sourceHandle = 'out',
  targetHandle = 'in',
): PipelineEdge {
  return { id, source, target, sourceHandle, targetHandle };
}

function codes(issues: { code: string }[]): string[] {
  return issues.map((i) => i.code);
}

// ---------------------------------------------------------------------------
// Valid minimal pipeline (trigger → llm, llm has error edge)
// ---------------------------------------------------------------------------

describe('validatePipeline — valid baseline', () => {
  it('returns isValid=true and no errors for a well-formed pipeline', () => {
    const terminalLLM = { ...llmNode('llm1'), data: { ...llmNode('llm1').data, terminal: true } } as PipelineNode;
    const pipeline = def({
      nodes: [triggerNode(), terminalLLM],
      edges: [edge('e1', 't1', 'llm1')],
    });
    const result = validatePipeline(pipeline);
    expect(result.isValid).toBe(true);
    expect(result.canPublish).toBe(true);
    expect(result.errors).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Trigger count errors
// ---------------------------------------------------------------------------

describe('validatePipeline — trigger count', () => {
  it('error NO_TRIGGER when no trigger node', () => {
    const result = validatePipeline(def({ nodes: [llmNode()] }));
    expect(codes(result.errors)).toContain('NO_TRIGGER');
    expect(result.isValid).toBe(false);
  });

  it('error MULTIPLE_TRIGGERS when two trigger nodes exist', () => {
    const pipeline = def({
      nodes: [triggerNode('t1'), triggerNode('t2'), llmNode()],
    });
    const result = validatePipeline(pipeline);
    expect(codes(result.errors)).toContain('MULTIPLE_TRIGGERS');
    expect(result.errors.filter((e) => e.code === 'MULTIPLE_TRIGGERS')).toHaveLength(2);
  });

  it('includes nodeId for each duplicate trigger', () => {
    const pipeline = def({ nodes: [triggerNode('t1'), triggerNode('t2')] });
    const result = validatePipeline(pipeline);
    const multiErrors = result.errors.filter((e) => e.code === 'MULTIPLE_TRIGGERS');
    expect(multiErrors.map((e) => e.nodeId)).toEqual(expect.arrayContaining(['t1', 't2']));
  });
});

// ---------------------------------------------------------------------------
// Edge handle validation
// ---------------------------------------------------------------------------

describe('validatePipeline — edge handles', () => {
  it('INVALID_HANDLE when edge references non-existent source node', () => {
    const pipeline = def({
      nodes: [triggerNode()],
      edges: [edge('e1', 'ghost', 't1')],
    });
    const result = validatePipeline(pipeline);
    expect(codes(result.errors)).toContain('INVALID_HANDLE');
  });

  it('INVALID_HANDLE when edge references non-existent target node', () => {
    const pipeline = def({
      nodes: [triggerNode()],
      edges: [edge('e1', 't1', 'ghost')],
    });
    const result = validatePipeline(pipeline);
    expect(codes(result.errors)).toContain('INVALID_HANDLE');
  });
});

// ---------------------------------------------------------------------------
// Node config errors
// ---------------------------------------------------------------------------

describe('validatePipeline — LLM config', () => {
  it('errors MISSING_CONFIG when provider, model, systemPrompt, userPromptTemplate are empty', () => {
    const pipeline = def({ nodes: [triggerNode(), llmNode('llm1', true)] });
    const result = validatePipeline(pipeline);
    const missingFields = result.errors
      .filter((e) => e.code === 'MISSING_CONFIG' && e.nodeId === 'llm1')
      .map((e) => e.field);
    expect(missingFields).toEqual(expect.arrayContaining(['provider', 'model', 'systemPrompt', 'userPromptTemplate']));
  });
});

describe('validatePipeline — Transform config', () => {
  it('MISSING_CONFIG when transformType and expression are missing', () => {
    const badTransform: PipelineNode = {
      id: 'xf1', type: 'transform', position: { x: 0, y: 0 },
      data: { type: 'transform', transformType: '' as never, expression: '' },
    };
    const pipeline = def({ nodes: [triggerNode(), badTransform] });
    const result = validatePipeline(pipeline);
    const fields = result.errors.filter((e) => e.nodeId === 'xf1').map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['transformType', 'expression']));
  });
});

describe('validatePipeline — Condition config', () => {
  it('MISSING_CONFIG when expression is empty', () => {
    const badCond: PipelineNode = {
      id: 'c1', type: 'condition', position: { x: 0, y: 0 },
      data: { type: 'condition', expression: '  ' },
    };
    const pipeline = def({ nodes: [triggerNode(), badCond] });
    const result = validatePipeline(pipeline);
    expect(codes(result.errors)).toContain('MISSING_CONFIG');
  });
});

// ---------------------------------------------------------------------------
// Condition expression grammar — author-time mirror of the executor.
//
// The executor (distributed-core PipelineExecutor.evaluateCondition) only
// evaluates `context.<path> === <string|number|boolean literal>` and FAILS
// the step loudly for anything else. Publishing an expression outside that
// grammar used to surface only as a runtime step failure ("Condition
// expression is not supported: ..."); it must be a blocking error at
// authoring time instead.
// ---------------------------------------------------------------------------

describe('validatePipeline — Condition expression grammar', () => {
  function condWith(expression: string): PipelineNode {
    return {
      id: 'c1', type: 'condition', position: { x: 0, y: 0 },
      data: { type: 'condition', expression },
    };
  }

  function validateExpr(expression: string) {
    return validatePipeline(def({ nodes: [triggerNode(), condWith(expression)] }));
  }

  const unsupported = [
    '1 === 1',               // the operator's screenshot case — no context path
    "context.x == 'y'",      // double equals, not strict ===
    "foo === 'bar'",         // path does not start with context.
    'context.llm.response.length > 500', // comparison operator outside grammar
  ];
  for (const expr of unsupported) {
    it(`blocks unsupported expression ${JSON.stringify(expr)}`, () => {
      const result = validateExpr(expr);
      const issue = result.errors.find(
        (e) => e.code === 'UNSUPPORTED_CONDITION_EXPRESSION' && e.nodeId === 'c1',
      );
      expect(issue).toBeDefined();
      expect(issue!.field).toBe('expression');
      // The message must TEACH the grammar, not just reject.
      expect(issue!.message).toContain('Supported grammar');
      expect(issue!.message).toContain('context.<path> ===');
      expect(result.canPublish).toBe(false);
    });
  }

  const supported = [
    'context.kind === "x"',
    'context.n === 3',
    'context.ok === true',
    "context.steps.classify.output.safe === 'yes'", // nested path, single quotes
    '  context.n === -1.5  ',                        // whitespace + negative float
  ];
  for (const expr of supported) {
    it(`accepts supported expression ${JSON.stringify(expr)}`, () => {
      const result = validateExpr(expr);
      expect(codes(result.errors)).not.toContain('UNSUPPORTED_CONDITION_EXPRESSION');
    });
  }
});

describe('validatePipeline — Action config', () => {
  it('MISSING_CONFIG when actionType is missing', () => {
    const badAction: PipelineNode = {
      id: 'a1', type: 'action', position: { x: 0, y: 0 },
      data: { type: 'action', actionType: '' as never },
    };
    const pipeline = def({ nodes: [triggerNode(), badAction] });
    const result = validatePipeline(pipeline);
    expect(result.errors.some((e) => e.nodeId === 'a1' && e.field === 'actionType')).toBe(true);
  });
});

describe('validatePipeline — Fork config', () => {
  it('MISSING_CONFIG when branchCount < 2', () => {
    const badFork: PipelineNode = {
      id: 'f1', type: 'fork', position: { x: 0, y: 0 },
      data: { type: 'fork', branchCount: 1 },
    };
    const pipeline = def({ nodes: [triggerNode(), badFork] });
    const result = validatePipeline(pipeline);
    expect(result.errors.some((e) => e.nodeId === 'f1' && e.field === 'branchCount')).toBe(true);
  });

  it('no error when branchCount = 2', () => {
    const pipeline = def({ nodes: [triggerNode(), forkNode('f1', 2)] });
    const result = validatePipeline(pipeline);
    expect(result.errors.filter((e) => e.nodeId === 'f1')).toHaveLength(0);
  });
});

describe('validatePipeline — Join config', () => {
  it('MISSING_CONFIG when mode and mergeStrategy are missing', () => {
    const badJoin: PipelineNode = {
      id: 'j1', type: 'join', position: { x: 0, y: 0 },
      data: { type: 'join', mode: '' as never, mergeStrategy: '' as never },
    };
    const pipeline = def({ nodes: [triggerNode(), badJoin] });
    const result = validatePipeline(pipeline);
    const fields = result.errors.filter((e) => e.nodeId === 'j1').map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['mode', 'mergeStrategy']));
  });

  it('MISSING_CONFIG for n_of_m mode when n < 1', () => {
    const badJoin: PipelineNode = {
      id: 'j1', type: 'join', position: { x: 0, y: 0 },
      data: { type: 'join', mode: 'n_of_m', mergeStrategy: 'deep-merge', n: 0 },
    };
    const pipeline = def({ nodes: [triggerNode(), badJoin] });
    const result = validatePipeline(pipeline);
    expect(result.errors.some((e) => e.nodeId === 'j1' && e.field === 'n')).toBe(true);
  });
});

describe('validatePipeline — Approval config', () => {
  it('APPROVAL_NO_APPROVERS when approvers array is empty', () => {
    const badApproval: PipelineNode = {
      id: 'ap1', type: 'approval', position: { x: 0, y: 0 },
      data: { type: 'approval', approvers: [], requiredCount: 1, timeoutMs: 60000, onTimeout: 'reject' },
    };
    const pipeline = def({ nodes: [triggerNode(), badApproval] });
    const result = validatePipeline(pipeline);
    expect(codes(result.errors)).toContain('APPROVAL_NO_APPROVERS');
  });

  it('MISSING_CONFIG when requiredCount < 1', () => {
    const badApproval: PipelineNode = {
      id: 'ap1', type: 'approval', position: { x: 0, y: 0 },
      data: {
        type: 'approval',
        approvers: [{ userId: 'u1', displayName: 'Alice', role: 'member' }],
        requiredCount: 0,
        timeoutMs: 60000,
        onTimeout: 'reject',
      },
    };
    const pipeline = def({ nodes: [triggerNode(), badApproval] });
    const result = validatePipeline(pipeline);
    expect(result.errors.some((e) => e.nodeId === 'ap1' && e.field === 'requiredCount')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Join insufficient inputs
// ---------------------------------------------------------------------------

describe('validatePipeline — JOIN_INSUFFICIENT_INPUTS', () => {
  it('error when join has only 1 incoming edge', () => {
    const pipeline = def({
      nodes: [triggerNode(), joinNode('j1')],
      edges: [edge('e1', 't1', 'j1', 'out', 'in-0')],
    });
    const result = validatePipeline(pipeline);
    expect(result.errors.some((e) => e.code === 'JOIN_INSUFFICIENT_INPUTS' && e.nodeId === 'j1')).toBe(true);
  });

  it('no error when join has 2+ incoming edges', () => {
    const pipeline = def({
      nodes: [triggerNode(), llmNode('l1'), llmNode('l2'), joinNode('j1')],
      edges: [
        edge('e1', 't1', 'l1'),
        edge('e2', 't1', 'l2'),
        edge('e3', 'l1', 'j1', 'out', 'in-0'),
        edge('e4', 'l2', 'j1', 'out', 'in-1'),
      ],
    });
    const result = validatePipeline(pipeline);
    expect(result.errors.filter((e) => e.code === 'JOIN_INSUFFICIENT_INPUTS')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Orphan node warning
// ---------------------------------------------------------------------------

describe('validatePipeline — ORPHAN_NODE warning', () => {
  it('warns when a node is unreachable from the trigger', () => {
    const terminal: PipelineNode = { ...llmNode('orphan'), data: { ...llmNode('orphan').data } };
    const pipeline = def({
      nodes: [triggerNode(), llmNode('reachable'), terminal],
      edges: [edge('e1', 't1', 'reachable')],
    });
    const result = validatePipeline(pipeline);
    const orphanWarnings = result.warnings.filter((w) => w.code === 'ORPHAN_NODE');
    expect(orphanWarnings.some((w) => w.nodeId === 'orphan')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Dead end warning
// ---------------------------------------------------------------------------

describe('validatePipeline — DEAD_END warning', () => {
  // A pipeline has to stop somewhere, so ending on a step that DOES something
  // is not a defect. The rule only fires where stopping throws the work away.
  it('does not warn when a pipeline simply ends on a step that does work', () => {
    const pipeline = def({
      nodes: [triggerNode(), llmNode('llm1')],
      edges: [edge('e1', 't1', 'llm1')],
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.filter((w) => w.code === 'DEAD_END')).toHaveLength(0);
  });

  it('warns when a condition is the last step, so both branches are discarded', () => {
    const pipeline = def({
      nodes: [triggerNode(), conditionNode('cond1')],
      edges: [edge('e1', 't1', 'cond1')],
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.some((w) => w.code === 'DEAD_END' && w.nodeId === 'cond1')).toBe(true);
  });

  it('warns when a join is the last step, so the merged result is discarded', () => {
    const pipeline = def({
      nodes: [triggerNode(), joinNode('join1')],
      edges: [edge('e1', 't1', 'join1', 'out', 'in-0')],
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.some((w) => w.code === 'DEAD_END' && w.nodeId === 'join1')).toBe(true);
  });

  it('skips dead-end lint for terminal:true nodes', () => {
    const terminal: PipelineNode = {
      ...conditionNode('cond1'),
      data: { ...conditionNode('cond1').data, terminal: true },
    };
    const pipeline = def({
      nodes: [triggerNode(), terminal],
      edges: [edge('e1', 't1', 'cond1')],
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.filter((w) => w.code === 'DEAD_END')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Unused fork/condition branch warnings
// ---------------------------------------------------------------------------

describe('validatePipeline — UNUSED_FORK_BRANCH warning', () => {
  it('warns for each unwired fork branch', () => {
    const pipeline = def({
      nodes: [triggerNode(), forkNode('f1', 3)],
      edges: [edge('e1', 't1', 'f1')],
    });
    const result = validatePipeline(pipeline);
    const forkWarnings = result.warnings.filter(
      (w) => w.code === 'UNUSED_FORK_BRANCH' && w.nodeId === 'f1',
    );
    expect(forkWarnings).toHaveLength(3); // branch-0, branch-1, branch-2
  });
});

describe('validatePipeline — UNUSED_CONDITION_BRANCH warning', () => {
  it('warns for both true and false when condition has no outgoing edges', () => {
    const pipeline = def({
      nodes: [triggerNode(), conditionNode('c1')],
      edges: [edge('e1', 't1', 'c1')],
    });
    const result = validatePipeline(pipeline);
    const condWarnings = result.warnings.filter(
      (w) => w.code === 'UNUSED_CONDITION_BRANCH' && w.nodeId === 'c1',
    );
    expect(condWarnings.map((w) => w.field)).toEqual(expect.arrayContaining(['true', 'false']));
  });
});

// ---------------------------------------------------------------------------
// NO_ERROR_HANDLER lint
// ---------------------------------------------------------------------------

describe('validatePipeline — NO_ERROR_HANDLER lint', () => {
  it('warns when llm node has no error edge', () => {
    const pipeline = def({
      nodes: [triggerNode(), { ...llmNode('llm1'), data: { ...llmNode('llm1').data, terminal: true } }],
      edges: [edge('e1', 't1', 'llm1')],
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.some((w) => w.code === 'NO_ERROR_HANDLER' && w.nodeId === 'llm1')).toBe(true);
  });

  it('no NO_ERROR_HANDLER warning when llm has error edge', () => {
    const terminal: PipelineNode = { ...transformNode('errHandler'), data: { ...transformNode('errHandler').data, terminal: true } };
    const pipeline = def({
      nodes: [triggerNode(), { ...llmNode('llm1'), data: { ...llmNode('llm1').data, terminal: true } }, terminal],
      edges: [
        edge('e1', 't1', 'llm1'),
        edge('e2', 'llm1', 'errHandler', 'error', 'in'),
      ],
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.filter((w) => w.code === 'NO_ERROR_HANDLER' && w.nodeId === 'llm1')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// LLM_NO_MAX_TOKENS lint
// ---------------------------------------------------------------------------

describe('validatePipeline — LLM_NO_MAX_TOKENS lint', () => {
  it('warns when maxTokens is not set', () => {
    const noMaxTokensLLM: PipelineNode = {
      ...llmNode('llm1'),
      data: {
        type: 'llm', provider: 'anthropic', model: 'claude-sonnet',
        systemPrompt: 'Be helpful.', userPromptTemplate: 'Do {{task}}.',
      },
    };
    const pipeline = def({ nodes: [triggerNode(), noMaxTokensLLM] });
    const result = validatePipeline(pipeline);
    expect(result.warnings.some((w) => w.code === 'LLM_NO_MAX_TOKENS' && w.nodeId === 'llm1')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// UNGUARDED_APPROVAL_TIMEOUT lint
// ---------------------------------------------------------------------------

describe('validatePipeline — UNGUARDED_APPROVAL_TIMEOUT lint', () => {
  it('warns when approval has no timeoutMs', () => {
    const noTimeoutApproval: PipelineNode = {
      id: 'ap1', type: 'approval', position: { x: 0, y: 0 },
      data: {
        type: 'approval',
        approvers: [{ userId: 'u1', displayName: 'Alice', role: 'member' }],
        requiredCount: 1,
        onTimeout: 'reject',
      },
    };
    const pipeline = def({ nodes: [triggerNode(), noTimeoutApproval] });
    const result = validatePipeline(pipeline);
    expect(result.warnings.some((w) => w.code === 'UNGUARDED_APPROVAL_TIMEOUT' && w.nodeId === 'ap1')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// SCHEDULED_DRAFT lint
// ---------------------------------------------------------------------------

describe('validatePipeline — SCHEDULED_DRAFT lint', () => {
  it('warns for draft pipeline with schedule trigger', () => {
    const pipeline = def({
      nodes: [triggerNode()],
      status: 'draft',
      triggerBinding: { event: 'schedule', schedule: '0 9 * * *' },
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.some((w) => w.code === 'NO_PUBLISHED_VERSION_BUT_TRIGGER_SCHEDULED')).toBe(true);
  });

  it('no warning for published pipeline with schedule trigger', () => {
    const pipeline = def({
      nodes: [triggerNode()],
      status: 'published',
      triggerBinding: { event: 'schedule', schedule: '0 9 * * *' },
    });
    const result = validatePipeline(pipeline);
    expect(result.warnings.filter((w) => w.code === 'NO_PUBLISHED_VERSION_BUT_TRIGGER_SCHEDULED')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// isValid / canPublish
// ---------------------------------------------------------------------------

describe('validatePipeline — isValid / canPublish', () => {
  it('isValid=false and canPublish=false when errors exist', () => {
    const result = validatePipeline(def()); // no trigger
    expect(result.isValid).toBe(false);
    expect(result.canPublish).toBe(false);
  });

  it('isValid=true and canPublish=true when only warnings exist', () => {
    const pipeline = def({
      nodes: [triggerNode(), { ...llmNode('llm1'), data: { ...llmNode('llm1').data, terminal: true } }],
      edges: [edge('e1', 't1', 'llm1')],
    });
    const result = validatePipeline(pipeline);
    expect(result.isValid).toBe(true);
    expect(result.canPublish).toBe(true);
    // Warnings exist (dead-end etc.) but errors = 0
    expect(result.errors).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Malformed nodes — a node with missing/undefined data is a VALIDATION ERROR,
// never a crash. Regression: inserting any palette type without a
// defaultNodeData factory (knowledge-base, graph-query, memory, guardrail,
// policy) created `data: undefined` and `checkNodeConfigs` threw
// `TypeError: Cannot read properties of undefined (reading 'type')`,
// killing the whole editor via the ErrorBoundary.
// ---------------------------------------------------------------------------

describe('validatePipeline — malformed nodes', () => {
  const malformedNode = (id: string, type: string): PipelineNode =>
    ({ id, type, position: { x: 3, y: 0 } } as unknown as PipelineNode); // no data at all

  it('does not throw on a node whose data is undefined', () => {
    const pipeline = def({
      nodes: [triggerNode(), malformedNode('kb1', 'knowledge-base')],
      edges: [],
    });
    expect(() => validatePipeline(pipeline)).not.toThrow();
  });

  it('reports MALFORMED_NODE as a blocking error', () => {
    const pipeline = def({
      nodes: [triggerNode(), malformedNode('kb1', 'knowledge-base')],
      edges: [],
    });
    const result = validatePipeline(pipeline);
    const malformed = result.errors.filter((e) => e.code === 'MALFORMED_NODE');
    expect(malformed).toHaveLength(1);
    expect(malformed[0].nodeId).toBe('kb1');
    expect(result.canPublish).toBe(false);
  });

  it('reports one MALFORMED_NODE per broken node (all five audited types)', () => {
    const types = ['knowledge-base', 'graph-query', 'memory', 'guardrail', 'policy'];
    const pipeline = def({
      nodes: [triggerNode(), ...types.map((t, i) => malformedNode(`bad-${i}`, t))],
      edges: [],
    });
    const result = validatePipeline(pipeline);
    expect(result.errors.filter((e) => e.code === 'MALFORMED_NODE')).toHaveLength(5);
  });

  it('treats data without a `type` discriminator as malformed too', () => {
    const node = {
      id: 'x1',
      type: 'llm',
      position: { x: 3, y: 0 },
      data: {} as never,
    } as PipelineNode;
    const result = validatePipeline(def({ nodes: [triggerNode(), node], edges: [] }));
    expect(result.errors.some((e) => e.code === 'MALFORMED_NODE' && e.nodeId === 'x1')).toBe(true);
  });

  it('still validates the well-formed remainder of the pipeline', () => {
    const pipeline = def({
      nodes: [triggerNode(), llmNode('llm1', /* partial= */ true), malformedNode('kb1', 'memory')],
      edges: [edge('e1', 't1', 'llm1')],
    });
    const result = validatePipeline(pipeline);
    // Malformed error AND the llm's MISSING_CONFIG errors coexist.
    expect(result.errors.some((e) => e.code === 'MALFORMED_NODE')).toBe(true);
    expect(result.errors.some((e) => e.code === 'MISSING_CONFIG' && e.nodeId === 'llm1')).toBe(true);
  });
});
