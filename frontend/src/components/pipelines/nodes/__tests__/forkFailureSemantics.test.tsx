// The fork panel said only "Between 2 and 8 parallel branches". What decides
// whether a fork is safe is what happens when a branch FAILS: the executor
// hands the failure to the first Join downstream and lets that Join's mode
// decide, and — in its own words — "the branch dies silently" when no Join is
// on its path. A fork whose branches never converge swallows their failures.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ForkConfig from '../fork/ForkConfig';
import type { ForkNodeData } from '../../../../types/pipeline';

function show(data: Partial<ForkNodeData> = {}) {
  render(
    <ForkConfig
      data={{ type: 'fork', branchCount: 2, ...data } as ForkNodeData}
      onChange={() => {}}
    />,
  );
}

describe('ForkConfig — branch failure semantics', () => {
  it('says a failed branch does not fail the run', () => {
    show();
    expect(screen.getByText(/does not fail the run/i)).toBeTruthy();
  });

  it('names the Join as what decides a branch failure', () => {
    show();
    expect(screen.getByText(/handed to\s+the first Join downstream/i)).toBeTruthy();
  });

  it('warns that a branch with no Join fails silently', () => {
    show();
    expect(screen.getByText(/fails silently/i)).toBeTruthy();
  });
});
