// The pipelines page's composer wiring (usePipelinesComposer, spread onto a
// stubbed ContextComposer — the suite sees exactly the props the page hands
// it): Agent only (with the reasons the other modes are off), the send option
// that decides what the button does, the strip while planning, and the status
// line afterwards. The real composite is in usePipelinesComposer.contextComposer.test.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextComposer, type ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import type { AgentRunStatus } from '../../../hooks/useAgentRunStatus';
import type { GenerateFn } from '../../../hooks/useGeneratePipelineDraft';
import {
  PIPELINES_CHAT_UNAVAILABLE,
  PIPELINES_TERMINAL_UNAVAILABLE,
  PIPELINES_COMPOSER_CONTEXT,
  composerIntentOf,
  draftTaskStatus,
  draftTaskStrip,
  usePipelinesComposer,
  type UsePipelinesComposerOptions,
} from '../usePipelinesComposer';

type ComposerProps = ContextComposerProps;
const h = vi.hoisted(() => ({
  props: null as ComposerProps | null,
  status: undefined as AgentRunStatus | undefined,
  runs: [] as unknown[],
}));
vi.mock('@connorhoehn/ui-components/social/rich-composer', () => ({
  ContextComposer: (p: ComposerProps) => {
    h.props = p;
    return (
      <div data-testid={p['data-testid']}>
        {p.strip}
        {p.submitLead}
        {p.toolbarExtras}
        {p.status ? (
          <div data-testid={p.status['data-testid'] ?? 'status'} data-tone={p.status.tone}>
            {p.status.text}
            {p.status.action ? <button type="button" data-testid={p.status.action['data-testid']} onClick={p.status.action.onSelect}>{p.status.action.label}</button> : null}
          </div>
        ) : null}
      </div>
    );
  },
}));
vi.mock('../../../hooks/useAgentRunStatus', () => ({
  useAgentRunStatus: (runs: unknown[]) => { h.runs = runs; return () => h.status; },
}));
vi.mock('@connorhoehn/realtime-modules/client/pipelines', () => ({
  generatePipelineDraft: vi.fn(),
  newPipelineDraftRequestId: () => 'req-1',
}));

const message = (text: string) => ({ html: '', text, mentions: [], privacy: 'visible' as const, files: [] });
const pipeline = { id: 'agent-review-a1b2c3', name: 'Review a document', version: 1, status: 'draft' as const, createdAt: '', updatedAt: '' };
const ok = (extra: Record<string, unknown> = {}) => ({ pipeline, planner: { source: 'model' as const, steps: 4 }, requestId: 'req-1', ...extra });
const agentLabel = () => (h.props!.submitLabel as Record<string, string>).agent;

/** As PipelinesPage mounts it (its `PipelinesComposer`). */
function Harness(options: UsePipelinesComposerOptions) {
  return <ContextComposer context={PIPELINES_COMPOSER_CONTEXT} {...usePipelinesComposer(options)} data-testid="pipelines-composer-dock" composerTestId="pipelines-composer" />;
}

function mount(extra: Partial<UsePipelinesComposerOptions> = {}) {
  const onOpenPipeline = vi.fn();
  const onOpenRun = vi.fn();
  const utils = render(<Harness idToken="tok" onOpenPipeline={onOpenPipeline} onOpenRun={onOpenRun} {...extra} />);
  return { ...utils, onOpenPipeline, onOpenRun };
}

beforeEach(() => { h.props = null; h.status = undefined; h.runs = []; });
afterEach(cleanup);

describe('pure helpers', () => {
  it('reads the typed line as blank, template or a plan', () => {
    expect(composerIntentOf('/blank')).toEqual({ kind: 'blank' });
    expect(composerIntentOf('/template deck revise')).toEqual({ kind: 'template', query: 'deck revise' });
    expect(composerIntentOf('/Template')).toEqual({ kind: 'template', query: '' });
    expect(composerIntentOf('/agent  Review a document ')).toEqual({ kind: 'plan', instruction: 'Review a document' });
    expect(composerIntentOf('Review a document')).toEqual({ kind: 'plan', instruction: 'Review a document' });
  });

  it('the strip says Planning with the seconds, then the run phase for a run', () => {
    const base = { requestId: 'r', instruction: 'Review a document', startedAt: 0 };
    expect(draftTaskStrip({ ...base, action: 'draft', phase: 'planning' }, 8)).toEqual({ label: 'Drafting: Review a document', status: 'running', phase: 'Planning… 8 s' });
    expect(draftTaskStrip({ ...base, action: 'draft', phase: 'created', result: ok(), finishedAt: 1 }, 9)).toBeNull();
    expect(draftTaskStrip({ ...base, action: 'run', phase: 'created', result: ok({ runId: 'run-1' }), finishedAt: 1 }, 9, { status: 'running', phase: 'Reading' }))
      .toEqual({ label: 'Running: Review a document', status: 'running', phase: 'Reading' });
  });

  it('the status line names the outcome and its one action', () => {
    const base = { requestId: 'r', instruction: 'x', startedAt: 0, finishedAt: 1 };
    const actions = { open: vi.fn(), viewRun: vi.fn() };
    expect(draftTaskStatus({ ...base, action: 'draft', phase: 'planning' } as never, actions)).toBeNull();
    const draft = draftTaskStatus({ ...base, action: 'draft', phase: 'created', result: ok() }, actions);
    expect(draft).toMatchObject({ text: 'Draft created · 4 steps', tone: 'success', action: { label: 'Open' } });
    const fallback = draftTaskStatus({ ...base, action: 'draft', phase: 'created', result: ok({ planner: { source: 'fallback', steps: 1 } }) }, actions);
    expect(fallback?.text).toBe('Draft created · 1 step · planned without the model');
    const run = draftTaskStatus({ ...base, action: 'run', phase: 'created', result: ok({ runId: 'run-1' }) }, actions);
    expect(run).toMatchObject({ text: 'Run started · 4 steps', action: { label: 'View run' } });
    run!.action!.onSelect();
    expect(actions.viewRun).toHaveBeenCalledWith('run-1');
    const noRun = draftTaskStatus({ ...base, action: 'run', phase: 'created', result: ok({ runError: 'bridge_unavailable' }) }, actions);
    expect(noRun).toMatchObject({ text: 'Published, but the run did not start: bridge_unavailable', tone: 'warning', action: { label: 'Open' } });
    const failed = draftTaskStatus({ ...base, action: 'draft', phase: 'failed', error: { message: 'Still planning', inProgress: true } }, actions);
    expect(failed).toMatchObject({ text: 'Still planning', tone: 'warning' });
  });
});

describe('usePipelinesComposer', () => {
  it('is an initiative context in Agent mode with Chat and Terminal off, and says why', () => {
    mount();
    expect(h.props?.context).toEqual({ kind: 'initiative', id: 'pipelines', title: 'Pipelines' });
    expect(h.props?.contextChip).toBe(false);
    expect(h.props?.modes).toEqual(['chat', 'agent', 'terminal']);
    expect(h.props?.mode).toBe('agent');
    expect(h.props?.disabledModes).toEqual(['chat', 'terminal']);
    expect(h.props?.modeUnavailableReasons).toEqual({ chat: PIPELINES_CHAT_UNAVAILABLE, terminal: PIPELINES_TERMINAL_UNAVAILABLE });
    expect(h.props?.modePlaceholders?.agent).toBe('Describe a pipeline…');
    expect(h.props?.allowAttachments).toBe(false);
    expect(h.props?.references).toEqual([expect.objectContaining({ id: 'all-pipelines', label: 'All pipelines' })]);
    expect(h.props?.commands?.map((c) => c.trigger)).toEqual(['/agent', '/template', '/blank']);
  });

  it('shows the current row as the reference chip when one is current', () => {
    mount({ currentPipeline: { id: 'deck-revise', name: 'Presentation edit' } });
    expect(h.props?.references).toEqual([expect.objectContaining({ id: 'deck-revise', label: 'Presentation edit' })]);
  });

  it('"Draft only" is the default and the button reads "Create draft" (the arrow is the library icon); picking "Create and run" flips the label', async () => {
    mount();
    expect(agentLabel()).toBe('Create draft');
    expect(screen.getByTestId('pipelines-send-option').textContent).toMatch(/Draft only/);
    fireEvent.click(screen.getByTestId('pipelines-send-option'));
    fireEvent.click(await screen.findByTestId('pipelines-send-option-run'));
    expect(agentLabel()).toBe('Create and run');
    expect(screen.getByTestId('pipelines-send-option').textContent).toMatch(/Create and run/);
  });

  it('Enter sends the selected option: a draft, with the request id, then "Draft created — Open"', async () => {
    const generate = vi.fn(async () => ok()) as unknown as GenerateFn;
    const onCreated = vi.fn();
    const { onOpenPipeline } = mount({ generate, onCreated });
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('/agent Create a pipeline that reviews a document')); });
    expect(sent).toBe(true);
    expect(generate).toHaveBeenCalledWith(expect.any(String), 'tok', { instruction: 'Create a pipeline that reviews a document', mode: 'draft', requestId: 'req-1' });
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ pipeline }));
    expect(screen.getByTestId('pipelines-composer-status').textContent).toMatch(/^Draft created · 4 steps/);
    fireEvent.click(screen.getByTestId('pipelines-composer-open'));
    expect(onOpenPipeline).toHaveBeenCalledWith('agent-review-a1b2c3');
    expect(screen.queryByTestId('pipelines-task-strip')).toBeNull();
  });

  it('shows "Planning… n s" in the strip and refuses a second send while planning', async () => {
    let finish: (v: ReturnType<typeof ok>) => void = () => {};
    const generate = vi.fn(() => new Promise<ReturnType<typeof ok>>((r) => { finish = r; })) as unknown as GenerateFn;
    mount({ generate });
    let first: Promise<unknown> = Promise.resolve();
    act(() => { first = h.props!.onSend(message('plan one')) as Promise<unknown>; });
    expect(h.props?.working).toBe(true);
    expect(screen.getByTestId('pipelines-task-strip-phase').textContent).toMatch(/^Planning… \d+ s$/);
    let second: unknown;
    await act(async () => { second = await h.props!.onSend(message('plan two')); });
    expect(second).toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('pipelines-composer-status').textContent).toMatch(/Still planning/);
    await act(async () => { finish(ok()); await first; });
    expect(h.props?.working).toBe(false);
  });

  it('"Create and run" publishes, starts the run, and the strip follows the run', async () => {
    const generate = vi.fn(async () => ok({ runId: 'run-7' })) as unknown as GenerateFn;
    const { onOpenRun, rerender } = mount({ generate });
    fireEvent.click(screen.getByTestId('pipelines-send-option'));
    fireEvent.click(await screen.findByTestId('pipelines-send-option-run'));
    await act(async () => { await h.props!.onSend(message('plan and go')); });
    expect(generate).toHaveBeenCalledWith(expect.any(String), 'tok', expect.objectContaining({ mode: 'run' }));
    expect(h.runs).toEqual([{ runId: 'run-7', pipelineId: 'agent-review-a1b2c3' }]);
    expect(screen.getByTestId('pipelines-composer-status').textContent).toMatch(/^Run started/);
    fireEvent.click(screen.getByTestId('pipelines-composer-view-run'));
    expect(onOpenRun).toHaveBeenCalledWith('agent-review-a1b2c3', 'run-7');
    expect(screen.getByTestId('pipelines-task-strip-phase').textContent).toBe('Starting');
    h.status = { phase: 'running', stepLabel: 'Reading the brief' } as AgentRunStatus;
    rerender(<Harness idToken="tok" onOpenPipeline={vi.fn()} onOpenRun={onOpenRun} generate={generate} />);
    expect(screen.getByTestId('pipelines-task-strip-phase').textContent).toBe('Reading the brief');
  });

  it('keeps the draft and shows the server reason on 409 and 422', async () => {
    const generate = vi.fn(async () => { throw Object.assign(new Error('invalid_instruction'), { status: 422, code: 'invalid_instruction', detail: 'too vague' }); }) as unknown as GenerateFn;
    mount({ generate });
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('hm')); });
    expect(sent).toBe(false);
    expect(screen.getByTestId('pipelines-composer-status').textContent).toBe('The planner could not read that instruction: too vague');
    expect(screen.getByTestId('pipelines-composer-status').getAttribute('data-tone')).toBe('danger');
  });

  it('/template and /blank open the modals instead of the planner; off with a reason when the page offers none', async () => {
    const generate = vi.fn(async () => ok()) as unknown as GenerateFn;
    const onOpenTemplates = vi.fn();
    const onStartBlank = vi.fn();
    mount({ generate, onOpenTemplates, onStartBlank });
    await act(async () => { await h.props!.onSend(message('/template deck')); });
    await act(async () => { await h.props!.onSend(message('/blank')); });
    expect(onOpenTemplates).toHaveBeenCalledWith('deck');
    expect(onStartBlank).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
    expect(h.props?.commands?.every((c) => !c.disabled)).toBe(true);
    // "+" offers the same two.
    fireEvent.click(screen.getByTestId('pipelines-composer-insert'));
    fireEvent.click(await screen.findByTestId('pipelines-composer-insert-blank'));
    expect(onStartBlank).toHaveBeenCalledTimes(2);

    cleanup();
    mount({ generate });
    expect(h.props?.commands?.filter((c) => c.disabled).map((c) => c.trigger)).toEqual(['/template', '/blank']);
    expect(screen.queryByTestId('pipelines-composer-insert')).toBeNull();
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('/blank')); });
    expect(sent).toBe(false);
    expect(screen.getByTestId('pipelines-composer-status').textContent).toMatch(/not available/);
  });

  it('signed out, a send is refused with the reason and nothing is requested', async () => {
    const generate = vi.fn(async () => ok()) as unknown as GenerateFn;
    mount({ generate, idToken: null });
    let sent: unknown;
    await act(async () => { sent = await h.props!.onSend(message('plan')); });
    expect(sent).toBe(false);
    expect(generate).not.toHaveBeenCalled();
    expect(screen.getByTestId('pipelines-composer-status').textContent).toMatch(/Sign in/);
  });
});
