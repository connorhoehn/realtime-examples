// The page editor's floating composer (WS2): which modes it offers and why
// not, what Agent mode starts, and what the task strip says — phase only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { RichChatComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { CHAT_UNAVAILABLE_REASON, TERMINAL_UNAVAILABLE_REASON } from '../../../chat/composerModes';
import type { AgentRunStatus } from '../../../hooks/useAgentRunStatus';
import { DIAGRAM_AGENT_UNAVAILABLE, DocumentComposerDock, documentDockCommands, pageAgentInstruction, pageTaskReport, taskStatusOfRun } from '../DocumentComposerDock';

type ComposerProps = ComponentProps<typeof RichChatComposer>;
const h = vi.hoisted(() => ({
  props: null as ComposerProps | null,
  status: undefined as AgentRunStatus | undefined,
  runs: [] as unknown[],
  uploadAll: vi.fn(async (files: readonly File[]) => files.map((f) => ({ id: `t-${f.name}`, name: f.name, size: f.size, contentType: f.type, url: `/download/${f.name}` }))),
  uploadChannel: null as string | null,
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The ⋯ "Page actions" menu (moreActions) as the library draws it: the
  // trigger, then each item, pressable.
  RichChatComposer: (p: ComposerProps) => {
    h.props = p;
    return (
      <div data-testid={p['data-testid']}>
        {p.submitLead}
        {p.moreActions?.length ? <button type="button" data-testid={`${p['data-testid']}-more-actions-trigger`}>{p.moreActionsLabel}</button> : null}
        {p.moreActions?.flatMap((section) => section.items).map((item) => (
          <button key={item.label} type="button" data-testid={(item as { 'data-testid'?: string })['data-testid']} onClick={() => item.onSelect?.()}>{item.label}</button>
        ))}
      </div>
    );
  },
}));
vi.mock('../../../hooks/useChatAttachmentUpload', () => ({
  useChatAttachmentUpload: (channel: string | null) => { h.uploadChannel = channel; return { uploadAll: h.uploadAll, uploadOne: vi.fn() }; },
}));
vi.mock('../../../hooks/useAgentRunStatus', () => ({
  requestAgentEdit: vi.fn(),
  useAgentRunStatus: (runs: unknown[]) => { h.runs = runs; return () => h.status; },
}));

const message = (text: string) => ({ html: '', text, mentions: [], privacy: 'visible' as const, files: [] });

beforeEach(() => { h.props = null; h.status = undefined; h.runs = []; h.uploadAll.mockClear(); h.uploadChannel = null; });
const file = (name: string) => new File(['x'], name, { type: 'text/plain' });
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

describe('DocumentComposerDock', () => {
  it('uses the compact modes with shortcuts and prefix triggers', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" />);
    expect(h.props?.modeControl).toBe('menu');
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
    expect(onChatSend).toHaveBeenCalledWith('hello room', undefined);
  });

  it('hands the composer the real commands, so the strip shows "/ commands" and the bar names /doc', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={vi.fn(async () => true)} chatChannel="doc:d1" />);
    expect(h.props?.commands?.map((c) => c.trigger)).toEqual(['/doc']);
    expect(h.props?.commands?.[0]?.disabled).toBeFalsy();
  });

  it('Chat mode with a conversation offers the paperclip; files upload on that channel and ride the message as attachments', async () => {
    const onChatSend = vi.fn(async () => true);
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={onChatSend} chatChannel="doc:d1" />);
    expect(h.props?.allowAttachments).toBe(true);
    expect(h.uploadChannel).toBe('doc:d1');
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend({ ...message('see attached'), files: [file('notes.txt')] }); });
    expect(sent).toBe(true);
    expect(h.uploadAll).toHaveBeenCalledTimes(1);
    expect(onChatSend).toHaveBeenCalledWith('see attached', [expect.objectContaining({ name: 'notes.txt', url: '/download/notes.txt' })]);
  });

  it('a failed upload keeps the draft and says why; nothing is posted', async () => {
    const onChatSend = vi.fn(async () => true);
    h.uploadAll.mockRejectedValueOnce(new Error('upload timed out: big.bin'));
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={onChatSend} chatChannel="doc:d1" />);
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend({ ...message('here'), files: [file('big.bin')] }); });
    expect(sent).toBe(false);
    expect(onChatSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('page-composer-error').textContent).toMatch(/timed out/);
  });

  it('a conversation the host cannot upload to (no channel) has no paperclip', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={vi.fn(async () => true)} />);
    expect(h.props?.allowAttachments).toBe(false);
  });

  it('Agent mode has no paperclip — the agent-edit contract takes no files — and the ? menu says where files go', async () => {
    const requestEdit = vi.fn();
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={vi.fn(async () => true)} chatChannel="doc:d1" requestEdit={requestEdit} />);
    await act(async () => { h.props!.onModeChange?.('agent'); });
    expect(h.props?.mode).toBe('agent');
    expect(h.props?.allowAttachments).toBe(false);
    expect(h.props?.modeHints?.agent).toEqual(expect.arrayContaining([expect.objectContaining({ key: '⌥1', label: expect.stringMatching(/attach/i) })]));
    // A file that reached this mode anyway (staged in Chat, then switched) is refused with the reason, not silently dropped.
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend({ ...message('tighten it'), files: [file('a.txt')] }); });
    expect(sent).toBe(false);
    expect(requestEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId('page-composer-error').textContent).toMatch(/cannot take files/);
  });

  it('Agent mode runs a typed /doc as the instruction — the same agent, no prefix sent', async () => {
    const requestEdit = vi.fn(async () => ({ runId: 'r', pipelineId: 'p', documentId: 'd1', agent: { userId: 'a', displayName: 'Haiku' } }));
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="tok" displayName="Connor" requestEdit={requestEdit} />);
    await act(async () => { await h.props!.onSend(message('/doc add a summary')); });
    expect(requestEdit).toHaveBeenCalledWith('tok', expect.objectContaining({ instruction: 'add a summary' }));
  });

  it('without a conversation there are no mode hints about attaching', () => {
    render(<DocumentComposerDock documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" />);
    expect(h.props?.modeHints?.agent?.some((hint) => /attach/i.test(hint.label))).toBe(false);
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
    fireEvent.click(screen.getByTestId('page-composer-more-actions-trigger'));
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
    expect(onChatSend).toHaveBeenCalledWith('looks good', undefined);
    expect(requestEdit).not.toHaveBeenCalled();
  });

  it('lists /doc off with the diagram reason, and refuses a typed /doc with it instead of routing it', async () => {
    const onChatSend = vi.fn(async () => true);
    render(<DocumentComposerDock surface="diagram" agentUnavailableReason={DIAGRAM_AGENT_UNAVAILABLE} documentId="d1" documentTitle="Board" idToken="tok" displayName="Connor" onChatSend={onChatSend} chatChannel="doc:d1" />);
    expect(h.props?.commands?.[0]).toMatchObject({ trigger: '/doc', disabled: true, hint: DIAGRAM_AGENT_UNAVAILABLE });
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('/doc add a box')); });
    expect(sent).toBe(false);
    expect(onChatSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('page-composer-error').textContent).toContain(DIAGRAM_AGENT_UNAVAILABLE);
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
