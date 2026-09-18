import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import PipelineOverview from '../canvas/PipelineOverview';
import type { PipelineDefinition } from '../../../types/pipeline';

function defWith(triggerData: Record<string, unknown>): PipelineDefinition {
  return {
    id: 'p1', name: 'P', version: 1,
    nodes: [
      { id: 't1', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', ...triggerData } },
      { id: 'a1', type: 'action', position: { x: 200, y: 0 }, data: { type: 'action' } },
    ],
    edges: [{ id: 'e1', source: 't1', sourceHandle: 'out', target: 'a1', targetHandle: 'in' }],
  } as unknown as PipelineDefinition;
}

function show(d: PipelineDefinition) {
  render(<PipelineOverview definition={d} issues={[]} onSelectNode={() => {}} />);
}

describe('PipelineOverview — how the pipeline starts', () => {
  it('does not claim a schedule when there is no cron expression', () => {
    show(defWith({ triggerType: 'schedule', label: 'Suggestion reviewed' }));
    expect(screen.getByText(/Starts on: Suggestion reviewed\./)).toBeTruthy();
    expect(screen.queryByText(/Runs on a schedule/)).toBeNull();
  });

  it('still reports a real schedule with its expression', () => {
    show(defWith({ triggerType: 'schedule', schedule: '0 3 1 1 *', label: 'On a schedule' }));
    expect(screen.getByText(/Runs on a schedule \(0 3 1 1 \*\)\./)).toBeTruthy();
  });

  it('prefers an authored label over the manual placeholder', () => {
    show(defWith({ triggerType: 'manual', label: '/doc command' }));
    expect(screen.getByText(/Starts on: \/doc command\./)).toBeTruthy();
  });

  it('falls back to the plain wording when no label was authored', () => {
    show(defWith({ triggerType: 'manual' }));
    expect(screen.getByText(/Runs when someone presses Run\./)).toBeTruthy();
  });

  it('prefers a real webhook path over its label', () => {
    show(defWith({ triggerType: 'webhook', webhookPath: '/hooks/x', label: 'Walker batch' }));
    expect(screen.getByText(/Runs when POSTed to \/hooks\/x\./)).toBeTruthy();
  });

  it('reports a platform trigger by the event its label names', () => {
    show(defWith({ triggerType: 'platform', label: 'Suggestion reviewed' }));
    expect(screen.getByText(/Starts on: Suggestion reviewed\./)).toBeTruthy();
  });

  it('says who starts it when a platform trigger carries no label', () => {
    show(defWith({ triggerType: 'platform' }));
    expect(screen.getByText(/Started by the platform\./)).toBeTruthy();
  });
});