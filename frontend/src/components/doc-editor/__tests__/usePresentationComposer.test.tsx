// usePresentationComposer: what the composer on a deck sends where.
//
// The composer itself (ContextComposer: ⌥1/2/3, the `>` and `/run` triggers,
// the idle row) is the library's and tested there; this pins the host's half,
// spread onto a stubbed ContextComposer — which modes are on and why, what
// the reference chip says, and which agent call each kind of reference makes.
// The real composite is in usePresentationComposer.contextComposer.test.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import { ContextComposer, type ContextComposerProps } from '@connorhoehn/ui-components/social/rich-composer';
import {
  usePresentationComposer,
  type UsePresentationComposerOptions,
  agentInstruction,
  agentPlaceholder,
  referenceLabel,
  scopeOfReference,
  slideTargets,
  taskSignature,
  validReference,
} from '../usePresentationComposer';
import type { UseDeckAgentResult } from '../useDeckAgent';
import type { UseDocumentTaskResult } from '../useDocumentTask';
import { CHAT_UNAVAILABLE_REASON, TERMINAL_UNAVAILABLE_REASON } from '../../../chat/composerModes';
import { EditorShellBindingContext, type EditorShellBinding } from '../editorShellBinding';

type ComposerProps = ContextComposerProps;
const h = vi.hoisted(() => ({ props: null as ComposerProps | null }));
vi.mock('@connorhoehn/ui-components/social/rich-composer', async () => {
  const { DropdownMenu } = await import('@connorhoehn/ui-components');
  return {
  // Renders the slots the hook fills: the strip, status line (with its
  // action), the mode-row end (scope), the suggestions and the deck actions
  // (under `Agent ⌄` in the real composite), as the real composer would.
  ContextComposer: (p: ComposerProps) => {
    h.props = p;
    return (
      <div data-testid={p['data-testid']}>
        {p.strip}
        {p.status && (
          <div data-testid={p.status['data-testid']}>
            {p.status.text}
            {p.status.action && <button type="button" data-testid={p.status.action['data-testid']} onClick={p.status.action.onSelect}>{p.status.action.label}</button>}
          </div>
        )}
        {p.modeRowEnd}
        {p.suggestions?.map((suggestion) => <button key={suggestion} type="button" onClick={() => p.onSuggestion?.(suggestion)}>{suggestion}</button>)}
        {p.moreActions && <DropdownMenu trigger={<span>{p.moreActionsLabel}</span>} triggerLabel={p.moreActionsLabel ?? 'Actions'} triggerTestId={`${p.composerTestId}-mode-menu`} sections={[...p.moreActions]} />}
      </div>
    );
  },
  };
});

/** As PresentationEditorPage mounts it (its `PresentationComposer`). */
function PresentationComposerHarness(options: UsePresentationComposerOptions) {
  return (
    <ContextComposer
      context={{ kind: 'document', id: options.documentId, title: options.deckTitle }}
      {...usePresentationComposer(options)}
      data-testid="presentation-composer-dock"
      composerTestId="presentation-composer"
    />
  );
}

const SOURCE = { documentId: 'plan', title: 'Plan' };
const SPEC: DeckSpec = {
  title: 'audit-deck-2355',
  slides: [
    { id: 'cover', layout: 'title', title: 'Release', sources: [SOURCE] },
    { id: 'decisions', layout: 'bullets', title: 'Decisions', bullets: ['Ship Thursday', 'Risks before noon'], notes: 'Say it slowly', sources: [SOURCE] },
  ],
};

function agentResult(extra: Partial<UseDeckAgentResult> = {}): UseDeckAgentResult {
  const ok = { ok: true as const, result: { requestId: 'r', runId: 'run-1', revisionId: 'v5', kind: 'revise' as const, summary: 'Done it.', changedSlideIds: ['decisions'], warnings: [] } };
  return {
    revise: vi.fn(async () => ok),
    createSlide: vi.fn(async () => ({ ...ok, result: { ...ok.result, kind: 'create-slide' as const } })),
    generateDeck: vi.fn(async () => ok),
    cancel: vi.fn(), undo: vi.fn(async () => true), canUndo: true, busy: false, pending: null, generatingSlideIds: [],
    lastResult: null, error: null, clearError: vi.fn(),
    status: { active: [], recent: [], generatingSlideIds: [], isGenerating: false, get: () => undefined },
    ...extra,
  } as UseDeckAgentResult;
}

function taskState(extra: Partial<UseDocumentTaskResult> = {}): UseDocumentTaskResult {
  return { task: null, loop: {} as UseDocumentTaskResult['loop'], deck: {} as UseDocumentTaskResult['deck'], ...extra };
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  h.props = null;
  fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderDock(props: Partial<UsePresentationComposerOptions> = {}) {
  const agent = props.agent ?? agentResult();
  const view = render(
    <PresentationComposerHarness
      documentId="doc-deck"
      idToken="token"
      deckTitle="audit-deck-2355"
      spec={SPEC}
      agent={agent}
      selectedSlideId="decisions"
      documentTask={taskState()}
      generateSources={[]}
      {...props}
    />,
  );
  return { agent, ...view };
}

const send = (text: string) => act(async () => { await h.props!.onSend({ html: '', text, mentions: [], files: [], privacy: 'visible', mode: h.props!.mode }); });

describe('modes', () => {
  it('a document context without its own chip; without a conversation Chat is off and Agent is the mode', () => {
    renderDock();
    expect(h.props).toMatchObject({ context: { kind: 'document', id: 'doc-deck' }, contextChip: false, modes: ['chat', 'agent', 'terminal'], mode: 'agent', submitLabel: { chat: 'Send', agent: 'Run agent', terminal: 'Run' }, moreActionsLabel: 'Deck actions' });
    expect(h.props!.disabledModes).toEqual(['chat', 'terminal']);
    expect(h.props!.modeUnavailableReasons).toEqual({ chat: CHAT_UNAVAILABLE_REASON, terminal: TERMINAL_UNAVAILABLE_REASON });
    expect(h.props!.onShellCommand).toBeUndefined();
  });

  it('with a conversation, Chat is on and sends there with the reference', async () => {
    const onChatSend = vi.fn();
    renderDock({ onChatSend });
    expect(h.props!.mode).toBe('chat');
    expect(h.props!.disabledModes).toEqual(['terminal']);
    await send('Looks good');
    expect(onChatSend).toHaveBeenCalledWith('Looks good', { kind: 'slide', slideId: 'decisions' });
  });

  it('Terminal turns on only with a running loop, and a line goes to that loop’s /instruct', async () => {
    renderDock({ documentTask: taskState({ instructableRunId: 'loop-1' }) });
    expect(h.props!.disabledModes).toEqual(['chat']);
    act(() => { h.props!.onModeChange!('terminal'); });
    expect(h.props!.mode).toBe('terminal');
    await act(async () => { h.props!.onShellCommand!('npm test'); await Promise.resolve(); });
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/agent-loops\/loop-1\/instruct$/);
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ text: 'npm test' });
  });

  it('falls back to Agent when the loop under a terminal prompt stops', () => {
    const { rerender, agent } = renderDock({ documentTask: taskState({ instructableRunId: 'loop-1' }) });
    act(() => { h.props!.onModeChange!('terminal'); });
    rerender(<PresentationComposerHarness generateSources={[]} documentId="doc-deck" idToken="token" deckTitle="audit-deck-2355" spec={SPEC} agent={agent} selectedSlideId="decisions" documentTask={taskState()} />);
    expect(h.props!.mode).toBe('agent');
  });
});

describe('a generated slide on the stage', () => {
  it('drops the reference to the whole deck while the Sources slide is on the stage, and re-attaches when a slide of the deck\'s own returns', () => {
    const { rerender, agent } = renderDock();
    expect(h.props!.references).toEqual([{ id: 'deck-reference', label: 'audit-deck-2355 · Slide 2' }]);
    rerender(<PresentationComposerHarness documentId="doc-deck" idToken="token" deckTitle="audit-deck-2355" spec={SPEC} agent={agent} stageGenerated documentTask={taskState()} generateSources={[]} />);
    expect(h.props!.references).toEqual([]);
    expect((h.props!.modePlaceholders as { agent: string }).agent).toContain('across the whole deck');
    rerender(<PresentationComposerHarness documentId="doc-deck" idToken="token" deckTitle="audit-deck-2355" spec={SPEC} agent={agent} selectedSlideId="decisions" documentTask={taskState()} generateSources={[]} />);
    expect(h.props!.references).toEqual([{ id: 'deck-reference', label: 'audit-deck-2355 · Slide 2' }]);
  });
});

describe('the reference chip and what Agent sends', () => {
  it('follows the stage’s slide and sends a slide-scoped revise without the /agent prefix', async () => {
    const onAgentChanged = vi.fn();
    const { agent } = renderDock({ onAgentChanged });
    expect(h.props!.references).toEqual([{ id: 'deck-reference', label: 'audit-deck-2355 · Slide 2' }]);
    await send('/agent Tighten the bullets');
    expect(agent.revise).toHaveBeenCalledWith('Tighten the bullets', { kind: 'slide', slideId: 'decisions' });
    expect(onAgentChanged).toHaveBeenCalledWith(['decisions']);
    expect(screen.getByTestId('presentation-composer-notice').textContent).toContain('Done it.');
    fireEvent.click(screen.getByTestId('presentation-composer-undo'));
    expect(agent.undo).toHaveBeenCalled();
  });

  it('one × on the Undo notice clears it — the history offer for the same revision does not take its place', async () => {
    const agent = agentResult({ undoable: { revisionId: 'v5', beforeRevisionId: 'v4', label: 'v5', beforeLabel: 'v4', runId: 'run-1' } });
    renderDock({ agent });
    await send('/agent Tighten the bullets');
    expect(screen.getByTestId('presentation-composer-notice')).toBeTruthy();
    act(() => { h.props!.status!.onDismiss!(); });
    expect(screen.queryByTestId('presentation-composer-notice')).toBeNull();
    expect(screen.queryByTestId('presentation-composer-undo-offer')).toBeNull();
  });

  it('after a remount (no notice) the history still offers Undo of the agent’s revision', () => {
    const agent = agentResult({ undoable: { revisionId: 'v9', beforeRevisionId: 'v8', label: 'v9', beforeLabel: 'v8', runId: 'run-9' } });
    renderDock({ agent });
    const offer = screen.getByTestId('presentation-composer-undo-offer');
    expect(offer.textContent).toContain('v9 is the agent’s edit. Undo restores v8 as a new revision.');
    fireEvent.click(screen.getByTestId('presentation-composer-undo'));
    expect(agent.undo).toHaveBeenCalled();
    act(() => { h.props!.status!.onDismiss!(); });
    expect(screen.queryByTestId('presentation-composer-undo-offer')).toBeNull();
  });

  it('removing the chip points the agent at the whole deck', async () => {
    const { agent } = renderDock();
    act(() => { h.props!.onRemoveReference!('deck-reference'); });
    expect(h.props!.references).toEqual([]);
    expect(h.props!.modePlaceholders?.agent).toMatch(/whole deck/);
    await send('Shorter titles');
    expect(agent.revise).toHaveBeenCalledWith('Shorter titles', { kind: 'deck' });
  });

  it('a failed revise keeps the draft (onSend answers false) and shows the error', async () => {
    const agent = agentResult({
      revise: vi.fn(async () => ({ ok: false as const, error: { kind: 'model-unavailable' as const, message: 'The agent did not answer.' } })),
    });
    renderDock({ agent });
    let kept: unknown;
    await act(async () => { kept = await h.props!.onSend({ html: '', text: 'x', mentions: [], files: [], privacy: 'visible' }); });
    expect(kept).toBe(false);
  });

  it('shows the agent’s error with its words', () => {
    renderDock({ agent: agentResult({ error: { kind: 'conflict', status: 409, message: 'The deck changed while the agent was working.' } }) });
    expect(screen.getByTestId('presentation-composer-error').textContent).toContain('The deck changed while the agent was working.');
  });
});

describe('scope toggle and suggestions, pinned inside the dock', () => {
  it('toggles This slide / Whole deck and a suggestion chip runs the agent on the current scope', async () => {
    const { agent } = renderDock();
    const dock = screen.getByTestId('presentation-composer-dock');
    expect(dock.contains(screen.getByTestId('presentation-composer-scope'))).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Whole deck' }));
    expect(h.props!.references).toEqual([]);
    fireEvent.click(screen.getByRole('radio', { name: 'This slide (2)' }));
    expect(h.props!.references![0]!.label).toBe('audit-deck-2355 · Slide 2');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tighten the bullets' })); });
    expect(agent.revise).toHaveBeenCalledWith('Tighten the bullets', { kind: 'slide', slideId: 'decisions' });
  });
});

describe('Deck actions', () => {
  it('offers one-part targets for the stage’s slide, and a picked bullet sends an element revise', async () => {
    const { agent } = renderDock();
    fireEvent.click(screen.getByTestId('presentation-composer-mode-menu'));
    fireEvent.click(await screen.findByTestId('deck-action-revise-part'));
    fireEvent.click(await screen.findByTestId('deck-action-target-bullets-1'));
    expect(h.props!.references![0]!.label).toBe('audit-deck-2355 · Slide 2 · Bullet 2');
    await send('Name the owner');
    expect(agent.revise).toHaveBeenCalledWith('Name the owner', { kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 1 } });
  });

  it('“Add a slide after slide 2” sends a create-slide request', async () => {
    const { agent } = renderDock();
    fireEvent.click(screen.getByTestId('presentation-composer-mode-menu'));
    fireEvent.click(await screen.findByTestId('deck-action-create-slide'));
    expect(h.props!.references![0]!.label).toBe('audit-deck-2355 · New slide after Slide 2');
    await send('A slide about risks');
    expect(agent.createSlide).toHaveBeenCalledWith('A slide about risks', 'decisions');
    expect(h.props!.references![0]!.label).toBe('audit-deck-2355 · Slide 2');
  });

  it('drafts a complete deck from a grounded file', async () => {
    const { agent } = renderDock({ generateSources: [{ from: { recordingId: 'rec-1' }, title: 'Planning sync' }] });
    fireEvent.click(screen.getByTestId('presentation-composer-mode-menu'));
    await act(async () => { fireEvent.click(await screen.findByTestId('deck-action-generate-0')); });
    expect(agent.generateDeck).toHaveBeenCalledWith({ from: { recordingId: 'rec-1' }, title: 'Planning sync' });
    expect(screen.getByTestId('presentation-composer-notice').textContent).toContain('Done it.');
  });
});

describe('the task strip', () => {
  it('renders the task’s phase with Stop, and no Pause', () => {
    const onStop = vi.fn();
    renderDock({ documentTask: taskState({ task: { id: 'r', source: 'deck-request', title: 'Revising slide 2 · bullet 2', status: 'running', phase: 'Writing the edit', slideIds: ['decisions'], mine: true, onStop } }) });
    expect(screen.getByTestId('presentation-task-strip-label').textContent).toContain('Revising slide 2 · bullet 2');
    expect(screen.getByTestId('presentation-task-strip-phase').textContent).toBe('Writing the edit');
    expect(screen.queryByTestId('presentation-task-strip-pause')).toBeNull();
    expect(screen.queryByTestId('presentation-task-strip-percent')).toBeNull();
    fireEvent.click(screen.getByTestId('presentation-task-strip-stop'));
    expect(onStop).toHaveBeenCalled();
  });

  it('Open run follows the run’s link', () => {
    const onNavigate = vi.fn();
    renderDock({ onNavigate, documentTask: taskState({ task: { id: 'r', source: 'deck-request', title: 'Revising slide 2', status: 'running', phase: 'Saving the new revision', slideIds: [], mine: true, runId: 'run-1', runHref: '/pipelines/deck-revise/runs/run-1' } }) });
    fireEvent.click(screen.getByTestId('presentation-task-strip-open'));
    expect(onNavigate).toHaveBeenCalledWith('/pipelines/deck-revise/runs/run-1');
  });

  it('without a host navigator, Open run stays in the app and keeps the tab’s ?as=', () => {
    const task = { id: 'r', source: 'deck-request' as const, title: 'Revising slide 2', status: 'running' as const, slideIds: [], mine: true, runId: 'run-1', runHref: '/pipelines/deck-revise/runs/run-1' };
    function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; }
    render(
      <MemoryRouter initialEntries={['/documents/doc-deck?as=frank']}>
        <PresentationComposerHarness documentId="doc-deck" idToken="token" deckTitle="d" spec={SPEC} agent={agentResult()} documentTask={taskState({ task })} generateSources={[]} />
        <Where />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('presentation-task-strip-open'));
    expect(screen.getByTestId('where').textContent).toBe('/pipelines/deck-revise/runs/run-1?as=frank');
  });

  it('hands the task to the workbench only when something visible changed', () => {
    const onTaskChange = vi.fn();
    const task = { id: 'r', source: 'deck-request' as const, title: 'Adding a slide', status: 'queued' as const, slideIds: [], mine: true };
    const { rerender, agent } = renderDock({ onTaskChange, documentTask: taskState({ task }) });
    rerender(<PresentationComposerHarness generateSources={[]} documentId="doc-deck" idToken="token" deckTitle="d" spec={SPEC} agent={agent} selectedSlideId="decisions" onTaskChange={onTaskChange} documentTask={taskState({ task: { ...task } })} />);
    expect(onTaskChange).toHaveBeenCalledTimes(1);
    rerender(<PresentationComposerHarness generateSources={[]} documentId="doc-deck" idToken="token" deckTitle="d" spec={SPEC} agent={agent} selectedSlideId="decisions" onTaskChange={onTaskChange} documentTask={taskState({ task: { ...task, phase: 'Reading sources' } })} />);
    expect(onTaskChange).toHaveBeenCalledTimes(2);
  });
});

describe('reporting to the workbench', () => {
  it('reports once per visible change even when the route hands it a new binding every render (no null-then-task churn)', () => {
    const reportTask = vi.fn();
    const task = { id: 'r', source: 'deck-request' as const, title: 'Adding a slide', status: 'queued' as const, slideIds: [], mine: true };
    const agent = agentResult();
    const view = (n: number) => (
      <EditorShellBindingContext.Provider value={{ reportTask: (t: unknown) => reportTask(n, t) } as unknown as EditorShellBinding}>
        <PresentationComposerHarness generateSources={[]} documentId="doc-deck" idToken="token" deckTitle="d" spec={SPEC} agent={agent} selectedSlideId="decisions" documentTask={taskState({ task: { ...task } })} />
      </EditorShellBindingContext.Provider>
    );
    const { rerender, unmount } = render(view(1));
    rerender(view(2));
    rerender(view(3));
    expect(reportTask).toHaveBeenCalledTimes(1);
    expect(reportTask.mock.calls[0]![1]).toMatchObject({ title: 'Adding a slide', status: 'queued' });
    unmount();
    expect(reportTask).toHaveBeenLastCalledWith(3, null);
  });
});

describe('pure helpers', () => {
  it('lists the targets the revise route accepts for the slide’s layout', () => {
    expect(slideTargets(SPEC.slides[1]!).map((row) => row.target)).toEqual([
      { field: 'title' }, { field: 'bullets', index: 0 }, { field: 'bullets', index: 1 }, { field: 'notes' },
    ]);
  });

  it('drops a reference whose slide or bullet is gone', () => {
    expect(validReference({ kind: 'slide', slideId: 'gone' }, SPEC)).toBeNull();
    expect(validReference({ kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 5 } }, SPEC)).toEqual({ kind: 'slide', slideId: 'decisions' });
    expect(validReference({ kind: 'new-slide', afterSlideId: 'gone' }, SPEC)).toEqual({ kind: 'new-slide' });
  });

  it('labels, scopes and strips as documented', () => {
    expect(referenceLabel({ kind: 'element', slideId: 'decisions', target: { field: 'notes' } }, SPEC, 'D')).toBe('D · Slide 2 · Speaker notes');
    expect(scopeOfReference(null)).toEqual({ kind: 'deck' });
    expect(scopeOfReference({ kind: 'new-slide' })).toEqual({ kind: 'deck' });
    expect(agentInstruction({ text: '/agent  make it shorter ' })).toBe('make it shorter');
    expect(agentInstruction({ text: '/agents are fine' })).toBe('/agents are fine');
    expect(agentPlaceholder({ kind: 'element', slideId: 'decisions', target: { field: 'bullets', index: 1 } }, SPEC)).toBe('Tell the agent how to change bullet 2 on slide 2…');
    expect(agentPlaceholder({ kind: 'element', slideId: 'decisions', target: { field: 'title' } }, SPEC)).toBe('Tell the agent how to change the title on slide 2…');
    expect(taskSignature(null)).toBe('');
  });
});
