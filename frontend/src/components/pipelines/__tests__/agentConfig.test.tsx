// frontend/src/components/pipelines/__tests__/agentConfig.test.tsx
//
// Unit coverage for the `agent` node's config panel.
//
// The thing worth testing here is not "does a textarea call onChange" — it
// is the default-deny tool allowlist. An empty allowlist is a legal,
// saveable configuration that silently turns an agent step into an
// expensive LLM step, and the only defence against an author shipping that
// by accident is the panel saying so in words. So the assertions below are
// about the *words*, the toggle semantics, and the fact that granting a
// tool is strictly additive (never an implicit widening).

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import AgentConfig from '../nodes/agent/AgentConfig';
import type { AgentNodeData } from '../../../types/pipeline';

function baseData(overrides: Partial<AgentNodeData> = {}): AgentNodeData {
  return {
    type: 'agent',
    prompt: 'Find every TODO in the repo and summarise them.',
    systemPrompt: '',
    model: 'sonnet',
    allowedTools: [],
    maxTurns: 8,
    timeoutMs: 120_000,
    ...overrides,
  };
}

describe('AgentConfig — default-deny tool allowlist', () => {
  it('states in words that an empty allowlist means NO tools', () => {
    const { getByTestId } = render(
      <AgentConfig data={baseData({ allowedTools: [] })} onChange={vi.fn()} />,
    );
    const notice = getByTestId('agent-tools-notice');
    // The specific claims, not just "some text is present":
    //   - what the step DEGENERATES into, not merely that the list is empty;
    //   - the exact field a reader will later see on the run (`toolless`),
    //     so the panel and the run detail use one vocabulary;
    //   - and the consequence in plain words.
    expect(notice.textContent).toMatch(/No tools selected/i);
    expect(notice.textContent).toMatch(/plain completion/i);
    expect(notice.textContent).toMatch(/toolless: true/);
    expect(notice.textContent).toMatch(/expensive LLM step/i);
  });

  it('treats an ABSENT allowlist identically to an empty one', () => {
    // `allowedTools?: string[]` — undefined is the shape a backend that
    // omits the field will send, and it must not read as "all tools".
    const { getByTestId } = render(
      <AgentConfig data={baseData({ allowedTools: undefined })} onChange={vi.fn()} />,
    );
    expect(getByTestId('agent-tools-notice').textContent).toMatch(/No tools selected/i);
  });

  it('drops the alarm copy once at least one tool is granted', () => {
    const { getByTestId } = render(
      <AgentConfig data={baseData({ allowedTools: ['Read'] })} onChange={vi.fn()} />,
    );
    const notice = getByTestId('agent-tools-notice');
    expect(notice.textContent).toMatch(/only the ticked tools are available/i);
    expect(notice.textContent).not.toMatch(/No tools selected/i);
    expect(notice.textContent).not.toMatch(/toolless/i);
    // Granting is availability, not authority — the panel must not imply the
    // allowlist can widen what a tool may reach.
    expect(notice.textContent).toMatch(/never widen/i);
  });

  it('shows a live count of granted tools in the section header', () => {
    const { getByText, rerender } = render(
      <AgentConfig data={baseData({ allowedTools: [] })} onChange={vi.fn()} />,
    );
    expect(getByText('Allowed tools (0)')).toBeInTheDocument();

    rerender(<AgentConfig data={baseData({ allowedTools: ['Read', 'Bash'] })} onChange={vi.fn()} />);
    expect(getByText('Allowed tools (2)')).toBeInTheDocument();
  });

  it('every tool starts unchecked — nothing is granted by default', () => {
    const { getByTestId } = render(
      <AgentConfig data={baseData({ allowedTools: [] })} onChange={vi.fn()} />,
    );
    for (const tool of ['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep', 'WebFetch', 'WebSearch']) {
      expect((getByTestId(`agent-tool-${tool}`) as HTMLInputElement).checked).toBe(false);
    }
  });

  it('ticking a tool adds exactly that tool and nothing else', () => {
    const onChange = vi.fn();
    const { getByTestId } = render(
      <AgentConfig data={baseData({ allowedTools: ['Read'] })} onChange={onChange} />,
    );
    fireEvent.click(getByTestId('agent-tool-Bash'));
    // Not `expect.arrayContaining` — the point is that no third tool
    // sneaks in. Implicit widening is the failure mode.
    expect(onChange).toHaveBeenCalledWith({ allowedTools: ['Read', 'Bash'] });
  });

  it('unticking a tool removes only that tool', () => {
    const onChange = vi.fn();
    const { getByTestId } = render(
      <AgentConfig data={baseData({ allowedTools: ['Read', 'Bash', 'Grep'] })} onChange={onChange} />,
    );
    fireEvent.click(getByTestId('agent-tool-Bash'));
    expect(onChange).toHaveBeenCalledWith({ allowedTools: ['Read', 'Grep'] });
  });

  it('reflects the granted set in the checkboxes', () => {
    const { getByTestId } = render(
      <AgentConfig data={baseData({ allowedTools: ['Read', 'Grep'] })} onChange={vi.fn()} />,
    );
    expect((getByTestId('agent-tool-Read') as HTMLInputElement).checked).toBe(true);
    expect((getByTestId('agent-tool-Grep') as HTMLInputElement).checked).toBe(true);
    expect((getByTestId('agent-tool-Bash') as HTMLInputElement).checked).toBe(false);
  });
});

describe('AgentConfig — prompt', () => {
  it('flags a missing prompt inline', () => {
    const { getByTestId } = render(
      <AgentConfig data={baseData({ prompt: '' })} onChange={vi.fn()} />,
    );
    expect(getByTestId('agent-prompt-error').textContent).toMatch(/required/i);
  });

  it('treats whitespace-only as missing', () => {
    const { getByTestId } = render(
      <AgentConfig data={baseData({ prompt: '   \n  ' })} onChange={vi.fn()} />,
    );
    expect(getByTestId('agent-prompt-error')).toBeInTheDocument();
  });

  it('clears the error once a prompt is present', () => {
    const { queryByTestId } = render(
      <AgentConfig data={baseData({ prompt: 'Do the thing' })} onChange={vi.fn()} />,
    );
    expect(queryByTestId('agent-prompt-error')).toBeNull();
  });
});

describe('AgentConfig — bounds', () => {
  it('maxTurns and timeoutMs live under Advanced and are editable', () => {
    const onChange = vi.fn();
    const { getByText, getByLabelText, queryByLabelText } = render(
      <AgentConfig data={baseData()} onChange={onChange} />,
    );
    expect(queryByLabelText('Max turns')).toBeNull();

    fireEvent.click(getByText(/Advanced/));
    fireEvent.change(getByLabelText('Max turns'), { target: { value: '3' } });
    expect(onChange).toHaveBeenCalledWith({ maxTurns: 3 });

    fireEvent.change(getByLabelText('Timeout (ms)'), { target: { value: '30000' } });
    expect(onChange).toHaveBeenCalledWith({ timeoutMs: 30000 });
  });

  it('clearing a bound sends undefined so the server default applies', () => {
    const onChange = vi.fn();
    const { getByText, getByLabelText } = render(
      <AgentConfig data={baseData()} onChange={onChange} />,
    );
    fireEvent.click(getByText(/Advanced/));
    fireEvent.change(getByLabelText('Max turns'), { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith({ maxTurns: undefined });
  });
});

describe('AgentConfig — runtime and context budget', () => {
  it('defaults to Local and hides the context budget field', () => {
    const { getByText, getByLabelText, queryByLabelText } = render(
      <AgentConfig data={baseData()} onChange={vi.fn()} />,
    );
    fireEvent.click(getByText(/Advanced/));
    expect((getByLabelText('Runtime') as HTMLSelectElement).value).toBe('local');
    expect(queryByLabelText('Context budget (tokens)')).toBeNull();
  });

  it('switching to Devbox reveals the context budget field', () => {
    const onChange = vi.fn();
    const { getByText, getByLabelText, rerender } = render(
      <AgentConfig data={baseData()} onChange={onChange} />,
    );
    fireEvent.click(getByText(/Advanced/));
    fireEvent.change(getByLabelText('Runtime'), { target: { value: 'devbox' } });
    expect(onChange).toHaveBeenCalledWith({ runtime: 'devbox' });

    rerender(<AgentConfig data={baseData({ runtime: 'devbox' })} onChange={onChange} />);
    expect(getByLabelText('Context budget (tokens)')).toBeInTheDocument();
  });

  it('shows the k-shorthand hint once a context budget is set', () => {
    const { getByText, getByTestId } = render(
      <AgentConfig
        data={baseData({ runtime: 'devbox', contextBudgetTokens: 200_000 })}
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(getByText(/Advanced/));
    expect(getByTestId('agent-config').textContent).toMatch(/200k/);
  });

  it('editing the context budget emits the raw token count', () => {
    const onChange = vi.fn();
    const { getByText, getByLabelText } = render(
      <AgentConfig data={baseData({ runtime: 'devbox' })} onChange={onChange} />,
    );
    fireEvent.click(getByText(/Advanced/));
    fireEvent.change(getByLabelText('Context budget (tokens)'), { target: { value: '200000' } });
    expect(onChange).toHaveBeenCalledWith({ contextBudgetTokens: 200000 });
  });

  it('clearing back to Local removes both runtime and contextBudgetTokens', () => {
    const onChange = vi.fn();
    const { getByText, getByLabelText } = render(
      <AgentConfig
        data={baseData({ runtime: 'devbox', contextBudgetTokens: 200_000 })}
        onChange={onChange}
      />,
    );
    fireEvent.click(getByText(/Advanced/));
    fireEvent.change(getByLabelText('Runtime'), { target: { value: 'local' } });
    expect(onChange).toHaveBeenCalledWith({ runtime: undefined, contextBudgetTokens: undefined });
  });
});

describe('AgentConfig — model', () => {
  it('offers tier aliases, not pinned model ids', () => {
    const { getByLabelText } = render(<AgentConfig data={baseData()} onChange={vi.fn()} />);
    const select = getByLabelText('Model') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['sonnet', 'opus', 'haiku']);
  });

  it('changing the model emits the alias', () => {
    const onChange = vi.fn();
    const { getByLabelText } = render(<AgentConfig data={baseData()} onChange={onChange} />);
    fireEvent.change(getByLabelText('Model'), { target: { value: 'opus' } });
    expect(onChange).toHaveBeenCalledWith({ model: 'opus' });
  });
});
