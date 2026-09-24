// The run-view card for a `deck-revise` run's check step: the measurements,
// never the model's claim.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import DeckCheckOutputCard from '../DeckCheckOutputCard';
import { RunArtifactStepCard, hasRunArtifactCard } from '../RunArtifactStepCard';
import { asDeckCheckOutput, asDeckRevisionOutput } from '../../utils/agentLoopOutputs';
import type { DeckCheckStepOutput, StepExecution } from '../../../../types/pipeline';

const DOC = 'beeca980-0155-4fdf-99ec-618dbf26c337';

const CHECK: DeckCheckStepOutput = {
  documentId: DOC,
  facts: ['Title: 3 → 2 words'],
  constraints: [{ kind: 'delta', subject: 'title', metric: 'words', n: -1, phrase: 'one word shorter' }],
  retried: true,
  summary: 'Shortened the title. Measured: Title: 3 → 2 words.',
  changedSlideIds: ['risk'],
  warnings: [],
  changed: true,
};

const step = { nodeId: 'check', status: 'completed', output: CHECK } as unknown as StepExecution;
const nodeDataMap = { check: { type: 'deck:revise-check', data: {} } };

describe('asDeckCheckOutput', () => {
  it('claims the check output and the revision guard does not', () => {
    expect(asDeckCheckOutput(CHECK)).toBe(CHECK);
    expect(asDeckRevisionOutput(CHECK)).toBeNull();
    expect(asDeckCheckOutput({ ...CHECK, written: true })).toBeNull();
    expect(asDeckCheckOutput({ ...CHECK, retried: 'yes' })).toBeNull();
    expect(asDeckCheckOutput({ summary: 's', changedSlideIds: [], spec: {}, warnings: [], changed: true })).toBeNull();
  });
});

describe('DeckCheckOutputCard', () => {
  it('shows each measured fact, the second try, and what the instruction counted', () => {
    render(<DeckCheckOutputCard output={CHECK} state="completed" />);
    expect(screen.getAllByTestId('deck-check-output-card-fact').map((el) => el.textContent)).toEqual(['Title: 3 → 2 words']);
    expect(screen.getByTestId('deck-check-output-card-retried').textContent).toBe('Asked the model again');
    expect(screen.getByTestId('deck-check-output-card-asks').textContent).toBe('Counted in the instruction: “one word shorter”');
    expect(screen.getByTestId('deck-check-output-card-summary').textContent).toContain('Measured: Title: 3 → 2 words');
  });

  it('names what changed when there was nothing to count (Loop 29 ppt)', () => {
    render(<DeckCheckOutputCard output={{ ...CHECK, facts: [], changes: ['slide 1 subtitle'], constraints: [], retried: false, summary: 'Updated the subtitle. Changed: slide 1 subtitle.' }} state="completed" />);
    expect(screen.getByTestId('deck-check-output-card-changes').textContent).toBe('Changed: slide 1 subtitle');
    expect(screen.queryByTestId('deck-check-output-card-nothing')).toBeNull();
  });

  it('says plainly when there was nothing to count', () => {
    render(<DeckCheckOutputCard output={{ ...CHECK, facts: [], constraints: [], retried: false, summary: 'Renamed the slide.' }} state="completed" />);
    expect(screen.getByTestId('deck-check-output-card-nothing').textContent).toBe('Nothing to count');
    expect(screen.queryByTestId('deck-check-output-card-retried')).toBeNull();
    expect(screen.queryByTestId('deck-check-output-card-asks')).toBeNull();
  });

  it('shows the step error verbatim when the edit missed, and a chip while checking', () => {
    const error = 'deck-revise constraint-not-met: The edit did not do what was asked: Title has 3 words; before it had 3. Make it 2. Measured: Title: 3 → 3 words. Nothing was saved.';
    const { unmount } = render(<DeckCheckOutputCard output={null} state="failed" error={error} />);
    expect(screen.getByTestId('deck-check-output-card-failed').textContent).toContain('Edit not saved');
    expect(screen.getByTestId('deck-check-output-card-failed').textContent).toContain(error);
    unmount();
    render(<DeckCheckOutputCard output={null} state="running" />);
    expect(screen.getByTestId('deck-check-output-card-pending').textContent).toBe('Checking the edit…');
  });

  it('claims the check step and renders with the node id in its test id', () => {
    expect(hasRunArtifactCard(step, nodeDataMap)).toBe(true);
    expect(hasRunArtifactCard({ ...step, output: null } as unknown as StepExecution, nodeDataMap)).toBe(true);
    render(<RunArtifactStepCard step={step} nodeDataMap={nodeDataMap} idToken="tok" />);
    expect(screen.getByTestId('deck-check-output-card-check')).toBeTruthy();
  });
});
