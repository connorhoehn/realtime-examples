// The page editor's floating composer (WS2): which modes it offers and why
// not, what Agent mode starts, and what the task strip says — phase only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { RichChatComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { CHAT_UNAVAILABLE_REASON, TERMINAL_UNAVAILABLE_REASON } from '../../../chat/composerModes';
import type { AgentRunStatus } from '../../../hooks/useAgentRunStatus';
import { DIAGRAM_AGENT_UNAVAILABLE, DocumentComposerDock, pageAgentInstruction, pageTaskReport, taskStatusOfRun } from '../DocumentComposerDock';

type ComposerProps = ComponentProps<typeof RichChatComposer>;
const h = vi.hoisted(() => ({
  props: null as ComposerProps | null,
  status: undefined as AgentRunStatus | undefined,
  runs: [] as unknown[],
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', () => ({
  RichChatComposer: (p: ComposerProps) => { h.props = p; return <div data-testid={p['data-testid']}>{p.submitLead}</div>; },
}));
vi.mock('../../../hooks/useAgentRunStatus', () => ({
  requestAgentEdit: vi.fn(),
  useAgentRunStatus: (runs: unknown[]) => { h.runs = runs; return () => h.status; },
}));

const message = (text: string) => ({ html: '', text, mentions: [], privacy: 'visible' as const, files: [] });

beforeEach(() => { h.props = null; h.status = undefined; h.runs = []; });
afterEach(cleanup);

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

  it('strips the /agent prefix the switchable composer adds', () => {
    expect(pageAgentInstruction({ text: '/agent  fix the dates ' })).toBe('fix the dates');
  });
});

describe('DocumentComposerDock', () => {
  it('uses the compact modes with shortcuts and prefix triggers', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" />);
    expect(h.props?.modeControl).toBe('compact');
    expect(h.props?.modeShortcuts).toBe(true);
    expect(h.props?.modeTriggers).toBe(true);
  });

  it('without a conversation, Chat and Terminal are off with reasons and the mode is Agent', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" />);
    expect(h.props?.mode).toBe('agent');
    expect(h.props?.disabledModes).toEqual(['chat', 'terminal']);
    expect(h.props?.modeUnavailableReasons).toEqual({ chat: CHAT_UNAVAILABLE_REASON, terminal: TERMINAL_UNAVAILABLE_REASON });
  });

  it('with a conversation, Chat is the default and sends the text there', async () => {
    const onChatSend = vi.fn(async () => true);
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={onChatSend} />);
    expect(h.props?.mode).toBe('chat');
    expect(h.props?.disabledModes).toEqual(['terminal']);
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('  hello room ')); });
    expect(sent).toBe(true);
    expect(onChatSend).toHaveBeenCalledWith('hello room');
  });

  it('Agent mode starts the document agent and shows its phase in the strip', async () => {
    const requestEdit = vi.fn(async () => ({ runId: 'run-1', pipelineId: 'document-agent-edit', documentId: 'd1', agent: { userId: 'a', displayName: 'Haiku' } }));
    const onTaskChange = vi.fn();
    const { rerender } = render(
      <DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" requestEdit={requestEdit} onTaskChange={onTaskChange} />,
    );
    await act(async () => { await h.props!.onSend(message('/agent Add a risks section')); });
    expect(requestEdit).toHaveBeenCalledWith('tok', { documentId: 'd1', instruction: 'Add a risks section', requestedByName: 'Connor' });
    expect(h.runs).toEqual([{ runId: 'run-1', pipelineId: 'document-agent-edit' }]);
    expect(screen.getByTestId('page-task-strip-phase').textContent).toBe('Starting');

    h.status = { phase: 'running', stepLabel: 'Reading the document' } as AgentRunStatus;
    rerender(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" requestEdit={requestEdit} onTaskChange={onTaskChange} />);
    expect(screen.getByTestId('page-task-strip-phase').textContent).toBe('Reading the document');
    expect(screen.queryByTestId('page-task-strip-percent')).toBeNull();
    expect(screen.queryByTestId('page-task-strip-stop')).toBeNull();
    expect(onTaskChange).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'running', phase: 'Reading the document' }));
  });

  it('keeps the draft and says why when the agent cannot start', async () => {
    const requestEdit = vi.fn(async () => { throw new Error('Forbidden: not an editor'); });
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" requestEdit={requestEdit} />);
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('do it')); });
    expect(sent).toBe(false);
    expect(screen.getByTestId('page-composer-error').textContent).toMatch(/not an editor/);
  });

  it('"Make a deck from this page" runs the draft and reports its phase', async () => {
    let finish: (v: { ok: true } | { ok: false; reason: string }) => void = () => {};
    const onMakeDeck = vi.fn(() => new Promise<{ ok: true } | { ok: false; reason: string }>((r) => { finish = r; }));
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" onMakeDeck={onMakeDeck} />);
    fireEvent.click(screen.getByTestId('page-composer-actions'));
    fireEvent.click(await screen.findByTestId('page-action-make-deck'));
    expect(onMakeDeck).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('page-task-strip-phase').textContent).toBe('Drafting slides');
    await act(async () => { finish({ ok: false, reason: 'No material to draft from' }); });
    expect(screen.getByTestId('page-task-strip-phase').textContent).toBe('No material to draft from');
  });
});

describe('DocumentComposerDock on a diagram', () => {
  it('keeps Chat on the conversation and turns Agent off with the reason', async () => {
    const onChatSend = vi.fn(async () => true);
    const requestEdit = vi.fn();
    render(<DocumentComposerDock surface="diagram" agentUnavailableReason={DIAGRAM_AGENT_UNAVAILABLE} documentId="d1" documentTitle="Board" idToken="tok" displayName="Connor" onChatSend={onChatSend} requestEdit={requestEdit} />);
    const p = h.props!;
    expect(p.mode).toBe('chat');
    expect(p.disabled).toBeFalsy();
    expect(p.disabledModes).toEqual(expect.arrayContaining(['agent', 'terminal']));
    expect(p.modeUnavailableReasons?.agent).toBe(DIAGRAM_AGENT_UNAVAILABLE);
    expect(p.modePlaceholders?.chat).toMatch(/diagram/);
    await act(async () => { await p.onSend(message('looks good')); });
    expect(onChatSend).toHaveBeenCalledWith('looks good');
    expect(requestEdit).not.toHaveBeenCalled();
  });

  it('with no conversation nothing is sendable: the placeholder and a refused send say why; no edit is started', async () => {
    const requestEdit = vi.fn();
    render(<DocumentComposerDock surface="diagram" agentUnavailableReason={DIAGRAM_AGENT_UNAVAILABLE} documentId="d1" documentTitle="Board" idToken="tok" displayName="Connor" requestEdit={requestEdit} />);
    const p = h.props!;
    expect(p.disabled).toBeFalsy();
    expect(p.modePlaceholders?.agent).toBe(DIAGRAM_AGENT_UNAVAILABLE);
    expect(p.modeUnavailableReasons?.chat).toBe('This diagram has no conversation to post to yet.');
    let sent: unknown;
    await act(async () => { sent = await p.onSend(message('add a box')); });
    expect(sent).toBe(false);
    expect(requestEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId('page-composer-error').textContent).toContain(DIAGRAM_AGENT_UNAVAILABLE);
  });
});
