// The pure half of a document's composer: a run's phase as the strip's
// words, the Agent-mode instruction without its prefix, and the page's
// slash commands.
import { describe, expect, it } from 'vitest';
import type { AgentRunStatus } from '../../hooks/useAgentRunStatus';
import { DIAGRAM_AGENT_UNAVAILABLE, documentDockCommands, pageAgentInstruction, pageTaskReport, taskStatusOfRun } from '../documentComposer';

describe('pure helpers', () => {
  it('maps a run phase to the strip status', () => {
    expect(taskStatusOfRun(undefined)).toBe('queued');
    expect(taskStatusOfRun('running')).toBe('running');
    expect(taskStatusOfRun('awaiting_approval')).toBe('awaiting');
    expect(taskStatusOfRun('completed')).toBe('done');
    expect(taskStatusOfRun('failed')).toBe('failed');
  });

  it('reports the step label as the phase and never a percentage', () => {
    const report = pageTaskReport(
      { id: 'r1', kind: 'edit', instruction: 'Tighten the agenda', startedAt: 1, runId: 'r1', pipelineId: 'document-agent-edit' },
      { phase: 'running', stepLabel: 'Planning the edit' } as AgentRunStatus,
      (p, r) => `/pipelines/${p}/runs/${r}`,
    );
    expect(report).toMatchObject({ status: 'running', phase: 'Planning the edit', runHref: '/pipelines/document-agent-edit/runs/r1' });
    expect(report.percent).toBeUndefined();
  });

  it('says a suggested edit is waiting on the page', () => {
    const report = pageTaskReport(
      { id: 'r1', kind: 'edit', instruction: 'x', startedAt: 1, runId: 'r1', pipelineId: 'p' },
      { phase: 'completed', suggestion: {} } as AgentRunStatus,
    );
    expect(report.phase).toMatch(/Suggested/);
  });

  it('strips the /agent prefix the switchable composer adds, and a typed /doc, which is this agent', () => {
    expect(pageAgentInstruction({ text: '/agent  fix the dates ' })).toBe('fix the dates');
    expect(pageAgentInstruction({ text: '/doc tighten the agenda' })).toBe('tighten the agenda');
    expect(pageAgentInstruction({ text: '/document is a word' })).toBe('/document is a word');
  });

  it('lists the editor registry — /doc, in scope for this document — and nothing invented', () => {
    const commands = documentDockCommands({ documentId: 'd1', displayName: 'Connor', idToken: 't', chatChannel: 'doc:d1', apiBaseUrl: 'http://api' });
    expect(commands.map((c) => c.trigger)).toEqual(['/doc']);
    expect(commands[0]).toMatchObject({ label: 'Edit this document with Haiku' });
    expect(commands[0]?.disabled).toBeFalsy();
    expect(commands[0]).not.toHaveProperty('run');
  });

  it('on a diagram /doc is listed off, with the diagram reason as its hint', () => {
    const [doc] = documentDockCommands({ documentId: 'd1', displayName: 'Connor', idToken: 't', agentUnavailableReason: DIAGRAM_AGENT_UNAVAILABLE });
    expect(doc).toMatchObject({ trigger: '/doc', disabled: true, hint: DIAGRAM_AGENT_UNAVAILABLE });
  });
});
