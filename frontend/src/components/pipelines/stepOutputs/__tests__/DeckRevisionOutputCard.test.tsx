// The run-view card for a `deck-revise` run's write step.
//
// Fixtures are the verbatim `write` output of run 5a68f791 of `deck-revise` on
// the local stack (a composer edit to audit-deck-2355, v5 → v6) and the v6 row
// of that document's `/revisions` answer, trimmed only of fields no card reads.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import DeckRevisionOutputCard from '../DeckRevisionOutputCard';
import { releaseHeldSlidePreviews } from '../../../doc-editor/presentationDocument';
import { RunArtifactStepCard, hasRunArtifactCard } from '../RunArtifactStepCard';
import { classifyStepOutput } from '../../utils/classifyStepOutput';
import { asAgendaOutput, asDeckOutput, asDeckRevisionOutput } from '../../utils/agentLoopOutputs';
import type { DeckRevisionStepOutput, StepExecution } from '../../../../types/pipeline';

const DOC = '6cdfcbaf-95f6-4205-933a-b0a98f497ea1';

const WRITE: DeckRevisionStepOutput = {
  revisionId: 'v6',
  summary: 'Consolidated two bullets into one concise statement per decision-owner pair.',
  result: { kind: 'document', documentId: DOC },
  warnings: ['"Release risks identified before noon — Connor" repeats what the deck already says.'],
  documentId: DOC,
  written: true,
  baseRevisionId: 'v5',
  changedSlideIds: ['decisions-owners'],
  artifacts: [{ revisionId: 'v6', artifactId: DOC, slideCount: 6, title: 'audit-deck-2355', kind: 'presentation' }],
};

const REVISIONS = {
  documentId: DOC,
  title: 'audit-deck-2355',
  type: 'presentation',
  revisions: [{
    id: 'v6', label: 'v6', createdAt: '2026-09-23T02:50:23.722Z', createdBy: 'dev-frank', slideCount: 6, heading: 'Audit deck',
    slides: [
      { id: 'cover', index: 1, title: 'audit-deck-2355' },
      { id: 'transcript', index: 2, title: 'Transcript' },
      { id: 'said', index: 3, title: 'From the meeting' },
      { id: 'who-spoke', index: 4, title: 'Who spoke' },
      { id: 'decisions-owners', index: 5, title: 'Decisions and owners' },
      { id: 'sources', index: 6, title: 'Sources' },
    ],
  }],
};

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:slide');
  globalThis.URL.revokeObjectURL = vi.fn();
  globalThis.fetch = vi.fn(async (url: string) => {
    if (/\/revisions(\?|$)/.test(String(url))) {
      return { ok: true, status: 200, json: async () => REVISIONS };
    }
    // Every slide of the revision in one answer (NFR #6).
    return { ok: true, status: 200, json: async () => ({ slides: [{ id: 'decisions-owners', svg: '<svg/>' }] }) };
  }) as unknown as typeof fetch;
});

afterEach(() => {
  releaseHeldSlidePreviews();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function fetchedUrls(): string[] {
  return (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => String(url));
}

describe('asDeckRevisionOutput', () => {
  it('claims the write output and no other deck/agenda guard does', () => {
    expect(asDeckRevisionOutput(WRITE)).not.toBeNull();
    expect(asDeckOutput(WRITE)).toBeNull();
    expect(asAgendaOutput(WRITE)).toBeNull();
    expect(classifyStepOutput(WRITE as unknown as Record<string, unknown>)).toBe('deck-revision');
  });

  it('accepts a no-op write (nothing changed, no revision) and refuses a written one without an id', () => {
    expect(asDeckRevisionOutput({ ...WRITE, written: false, revisionId: null, changedSlideIds: [] })).not.toBeNull();
    expect(asDeckRevisionOutput({ ...WRITE, revisionId: null })).toBeNull();
    expect(asDeckRevisionOutput({ documentId: DOC, written: 'document', itemCount: 3 })).toBeNull();
  });
});

describe('DeckRevisionOutputCard', () => {
  it('says which revision was written, on top of which, and how many slides changed', async () => {
    render(<DeckRevisionOutputCard output={WRITE} state="completed" idToken="tok" />);
    expect(screen.getByTestId('deck-revision-output-card-revision').textContent).toBe('v6 written');
    expect(screen.getByTestId('deck-revision-output-card-base').textContent).toBe('from v5');
    await waitFor(() =>
      expect(screen.getByTestId('deck-revision-output-card-changed').textContent).toBe('1 slide changed of 6'));
    expect(screen.getByTestId('deck-revision-output-card-summary').textContent).toContain('Consolidated');
    expect(screen.getAllByTestId('deck-revision-output-card-warning')).toHaveLength(1);
    // The deck's own heading is a subtitle under the name, not a second name.
    await waitFor(() => expect(screen.getByTestId('deck-revision-output-card-view-subtitle').textContent).toBe('Titled “Audit deck”'));
    expect(screen.getByTestId('deck-revision-output-card-view-title').textContent).toBe('audit-deck-2355');
  });

  it('reads the revision it wrote in one request and shows its changed slides', async () => {
    render(<DeckRevisionOutputCard output={WRITE} state="completed" idToken="tok" />);
    await waitFor(() => expect(fetchedUrls().some((u) => u.endsWith('/slides'))).toBe(true));
    const reads = fetchedUrls().filter((u) => u.includes('/slides'));
    expect(reads).toEqual([expect.stringMatching(/\/revisions\/v6\/slides$/)]);
    expect(screen.getByTestId('deck-revision-output-card-view')).toBeTruthy();
  });

  it('shows the check step’s measured facts as chips, and that the model was asked again', () => {
    render(<DeckRevisionOutputCard output={{ ...WRITE, facts: ['Title: 3 → 2 words'], retried: true, summary: 'Shortened the title. Measured: Title: 3 → 2 words.' }} state="completed" idToken="tok" />);
    expect(screen.getAllByTestId('deck-revision-output-card-fact').map((el) => el.textContent)).toEqual(['Title: 3 → 2 words']);
    expect(screen.getByTestId('deck-revision-output-card-retried').textContent).toBe('Asked the model again');
    expect(screen.getByTestId('deck-revision-output-card-summary').textContent).toContain('Measured: Title: 3 → 2 words');
  });

  it('draws no facts row for a write without measurements', () => {
    render(<DeckRevisionOutputCard output={WRITE} state="completed" idToken="tok" />);
    expect(screen.queryByTestId('deck-revision-output-card-facts')).toBeNull();
  });

  it('says nothing changed, fetches nothing, and draws no slides for a no-op write', () => {
    render(
      <DeckRevisionOutputCard
        output={{ ...WRITE, written: false, revisionId: null, changedSlideIds: [] }}
        state="completed"
        idToken="tok"
      />,
    );
    expect(screen.getByTestId('deck-revision-output-card-unchanged')).toBeTruthy();
    expect(screen.queryByTestId('deck-revision-output-card-view')).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('says so when the revision is not in the list rather than guessing slides', async () => {
    render(<DeckRevisionOutputCard output={{ ...WRITE, revisionId: 'v9' }} state="completed" idToken="tok" />);
    await waitFor(() => expect(screen.getByTestId('deck-revision-output-card-missing').textContent)
      .toContain('v9 is not in'));
  });

  it('shows the step error verbatim when it failed, and a skeleton while running', () => {
    const { rerender } = render(
      <DeckRevisionOutputCard output={null} state="failed" error="deck-revise revision-conflict: v6 was saved after" idToken="tok" />,
    );
    expect(screen.getByTestId('deck-revision-output-card-failed').textContent).toContain('revision-conflict');
    rerender(<DeckRevisionOutputCard output={null} state="running" idToken="tok" />);
    expect(screen.getByText('Saving the revision…')).toBeTruthy();
  });

  it('offers Open presentation only when wired', () => {
    const onOpen = vi.fn();
    render(<DeckRevisionOutputCard output={WRITE} state="completed" idToken="tok" onOpen={onOpen} />);
    screen.getByTestId('deck-revision-output-card-open').click();
    expect(onOpen).toHaveBeenCalledWith(DOC);
  });
});

describe('RunArtifactStepCard routes a deck-revise write step to the revision card', () => {
  const step = { nodeId: 'write', status: 'completed', output: WRITE } as unknown as StepExecution;
  const nodeDataMap = { write: { type: 'deck:revise-write', data: {} } };

  it('claims the write step and none of load/propose', () => {
    expect(hasRunArtifactCard(step, nodeDataMap)).toBe(true);
    const propose = { nodeId: 'propose', status: 'completed', output: { summary: 's', changedSlideIds: [], spec: {}, warnings: [], changed: true } } as unknown as StepExecution;
    expect(hasRunArtifactCard(propose, { propose: { type: 'deck:revise', data: {} } })).toBe(false);
  });

  it('renders the revision card with the node id in its test id', () => {
    render(<RunArtifactStepCard step={step} nodeDataMap={nodeDataMap} idToken="tok" />);
    expect(screen.getByTestId('deck-revision-output-card-write')).toBeTruthy();
  });
});

describe('DeckRevisionOutputCard paging', () => {
  it('pages the changed subset as 1 of n, not by the slide\'s place in the deck', async () => {
    render(<DeckRevisionOutputCard output={WRITE} state="completed" idToken="tok" />);
    await waitFor(() => expect(screen.getByTestId('deck-revision-output-card-view-position').textContent).toBe('Slide 1 of 1'));
    expect(screen.getByTestId('deck-revision-output-card-view-outline').textContent).toContain('Decisions and owners (slide 5)');
  });
});
