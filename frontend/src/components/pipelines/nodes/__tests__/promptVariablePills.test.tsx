// The prompt panels offered clickable variable pills that pasted straight into
// the prompt: `context.doc.body`, `context.doc.title`, `context.trigger.userId`.
// Nothing in platform-api writes a `doc` or a `trigger` key, so clicking one
// produced a template that substituted to nothing, silently, at run time.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import LLMConfig from '../llm/LLMConfig';
import AgentConfig from '../agent/AgentConfig';
import type { LLMNodeData, AgentNodeData } from '../../../../types/pipeline';

const llm = {
  type: 'llm', provider: 'anthropic', model: 'claude-opus-5',
  systemPrompt: 'be brief', userPromptTemplate: 'summarise',
} as LLMNodeData;

const agent = { type: 'agent', prompt: 'do the thing' } as AgentNodeData;

describe('prompt variable pills name keys that exist', () => {
  it('offers no context.doc pill on the LLM panel', () => {
    render(<LLMConfig data={llm} onChange={() => {}} />);
    expect(screen.queryByText(/context\.doc\./)).toBeNull();
  });

  it('offers no context.trigger.userId pill on the LLM panel', () => {
    render(<LLMConfig data={llm} onChange={() => {}} />);
    expect(screen.queryByText(/context\.trigger\.userId/)).toBeNull();
  });

  it('offers keys the document pipelines really root-merge', () => {
    render(<LLMConfig data={llm} onChange={() => {}} />);
    expect(screen.getByText('context.documentOutline')).toBeTruthy();
    expect(screen.getByText('context.steps')).toBeTruthy();
  });

  it('applies the same correction to the agent panel', () => {
    render(<AgentConfig data={agent} onChange={() => {}} />);
    expect(screen.queryByText(/context\.doc\./)).toBeNull();
    expect(screen.getByText('context.requestedByName')).toBeTruthy();
  });
});
