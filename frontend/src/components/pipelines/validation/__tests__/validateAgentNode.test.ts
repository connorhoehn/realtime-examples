// frontend/src/components/pipelines/validation/__tests__/validateAgentNode.test.ts
//
// Validation coverage for the `agent` node.
//
// Two rules, and they pull in opposite directions on purpose:
//
//   1. An empty `prompt` is an ERROR (MISSING_CONFIG) — the same treatment
//      an LLM node's empty userPromptTemplate gets. There is nothing to run.
//   2. An empty `allowedTools` is NOT an error. Default-deny is the
//      contract, and a bounded toolless loop is a legitimate thing to
//      author. It draws a WARNING (AGENT_NO_TOOLS) so the author is told
//      they are paying agent prices for llm behaviour, but publish is not
//      blocked.
//
// Getting these two backwards in either direction is the failure this file
// exists to catch.

import { describe, it, expect } from 'vitest';
import { validatePipeline } from '../validatePipeline';
import type {
  AgentNodeData,
  PipelineDefinition,
  PipelineNode,
} from '../../../../types/pipeline';

function def(nodes: PipelineNode[], edges: PipelineDefinition['edges'] = []): PipelineDefinition {
  return {
    id: 'p-1',
    name: 'Agent Pipeline',
    version: 1,
    status: 'draft',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdBy: 'user-1',
    nodes,
    edges,
  };
}

function triggerNode(id = 't1'): PipelineNode {
  return { id, type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', triggerType: 'manual' } };
}

function agentNode(overrides: Partial<AgentNodeData> = {}, id = 'a1'): PipelineNode {
  return {
    id,
    type: 'agent',
    position: { x: 200, y: 0 },
    data: {
      type: 'agent',
      prompt: 'Summarise every open TODO.',
      model: 'sonnet',
      allowedTools: ['Grep', 'Read'],
      maxTurns: 8,
      timeoutMs: 120_000,
      ...overrides,
    },
  };
}

/** Issues for our agent node only — ignores the unrelated wiring lints. */
function agentIssues(d: PipelineDefinition) {
  const r = validatePipeline(d);
  return {
    errors: r.errors.filter((i) => i.nodeId === 'a1'),
    warnings: r.warnings.filter((i) => i.nodeId === 'a1'),
    canPublish: r.canPublish,
  };
}

describe('agent node — prompt is required', () => {
  it('raises MISSING_CONFIG on an empty prompt, the way LLM nodes do', () => {
    const { errors, canPublish } = agentIssues(def([triggerNode(), agentNode({ prompt: '' })]));
    const missing = errors.filter((e) => e.code === 'MISSING_CONFIG' && e.field === 'prompt');
    expect(missing).toHaveLength(1);
    expect(missing[0].severity).toBe('error');
    expect(canPublish).toBe(false);
  });

  it('treats a whitespace-only prompt as missing', () => {
    const { errors } = agentIssues(def([triggerNode(), agentNode({ prompt: '  \n\t ' })]));
    expect(errors.some((e) => e.code === 'MISSING_CONFIG' && e.field === 'prompt')).toBe(true);
  });

  it('accepts a real prompt', () => {
    const { errors } = agentIssues(def([triggerNode(), agentNode()]));
    expect(errors.filter((e) => e.code === 'MISSING_CONFIG')).toHaveLength(0);
  });
});

describe('agent node — tools are default-deny, not required', () => {
  it('an empty allowlist WARNS but does not block publish', () => {
    const d = def([triggerNode(), agentNode({ allowedTools: [] })]);
    const { errors, warnings } = agentIssues(d);

    // Not an error — a toolless agent is legal.
    expect(errors.filter((e) => e.field === 'allowedTools')).toHaveLength(0);

    const warn = warnings.filter((w) => w.code === 'AGENT_NO_TOOLS');
    expect(warn).toHaveLength(1);
    expect(warn[0].severity).toBe('warning');
    expect(warn[0].message).toMatch(/expensive LLM step/i);
  });

  it('an ABSENT allowlist warns identically — undefined is not "all tools"', () => {
    const { warnings } = agentIssues(
      def([triggerNode(), agentNode({ allowedTools: undefined })]),
    );
    expect(warnings.some((w) => w.code === 'AGENT_NO_TOOLS')).toBe(true);
  });

  it('no warning once at least one tool is granted', () => {
    const { warnings } = agentIssues(def([triggerNode(), agentNode({ allowedTools: ['Read'] })]));
    expect(warnings.some((w) => w.code === 'AGENT_NO_TOOLS')).toBe(false);
  });
});

describe('agent node — bounds must be sane', () => {
  it('rejects maxTurns below 1', () => {
    const { errors } = agentIssues(def([triggerNode(), agentNode({ maxTurns: 0 })]));
    expect(errors.some((e) => e.field === 'maxTurns')).toBe(true);
  });

  it('rejects a fractional maxTurns', () => {
    const { errors } = agentIssues(def([triggerNode(), agentNode({ maxTurns: 2.5 })]));
    expect(errors.some((e) => e.field === 'maxTurns')).toBe(true);
  });

  it('rejects a sub-second timeout', () => {
    const { errors } = agentIssues(def([triggerNode(), agentNode({ timeoutMs: 50 })]));
    expect(errors.some((e) => e.field === 'timeoutMs')).toBe(true);
  });

  it('accepts omitted bounds — the executor applies its defaults', () => {
    const { errors } = agentIssues(
      def([triggerNode(), agentNode({ maxTurns: undefined, timeoutMs: undefined })]),
    );
    expect(errors).toHaveLength(0);
  });
});

describe('agent node — wiring', () => {
  it('accepts trigger.out → agent.in', () => {
    const d = def(
      [triggerNode(), agentNode()],
      [{ id: 'e1', source: 't1', sourceHandle: 'out', target: 'a1', targetHandle: 'in' }],
    );
    expect(validatePipeline(d).errors.filter((e) => e.code === 'INVALID_HANDLE')).toHaveLength(0);
  });

  it('rejects a connection to a handle the agent node does not have', () => {
    const d = def(
      [triggerNode(), agentNode()],
      [{ id: 'e1', source: 't1', sourceHandle: 'out', target: 'a1', targetHandle: 'in-0' }],
    );
    expect(validatePipeline(d).errors.some((e) => e.code === 'INVALID_HANDLE')).toBe(true);
  });

  it('warns about a missing error handler, like llm and action nodes', () => {
    const d = def(
      [triggerNode(), agentNode()],
      [{ id: 'e1', source: 't1', sourceHandle: 'out', target: 'a1', targetHandle: 'in' }],
    );
    expect(validatePipeline(d).warnings.some(
      (w) => w.code === 'NO_ERROR_HANDLER' && w.nodeId === 'a1',
    )).toBe(true);
  });
});
