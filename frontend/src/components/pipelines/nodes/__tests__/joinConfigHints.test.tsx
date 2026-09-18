// The join panel's settings are the ones that most need explaining: what
// happens to branches that did not arrive, and what happens when two set the
// same key. These assertions exist because the old hints answered neither —
// and one of them named a context key the executor has never written.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import JoinConfig from '../join/JoinConfig';
import type { JoinNodeData } from '../../../../types/pipeline';

function show(data: Partial<JoinNodeData> = {}) {
  render(
    <JoinConfig
      data={{ type: 'join', mode: 'all', mergeStrategy: 'deep-merge', ...data } as JoinNodeData}
      onChange={() => {}}
    />,
  );
}

describe('JoinConfig hints', () => {
  it('names the context key array-collect actually writes', () => {
    show();
    expect(screen.getByText(/context\.joined/)).toBeTruthy();
    // The key the old hint claimed, which the executor has never written.
    expect(screen.queryByText(/joinInputs/)).toBeNull();
  });

  it('says a failed branch still counts as reported for All', () => {
    show();
    expect(screen.getByText(/still counts as reported/i)).toBeTruthy();
  });

  it('says Any does not wait for the rest', () => {
    show();
    expect(screen.getByText(/does not wait for the rest/i)).toBeTruthy();
  });

  it('explains what N counts, and what M is', () => {
    show({ mode: 'n_of_m', n: 2 });
    const help = screen.getByText(/How many branches must succeed/i);
    expect(help.textContent).toMatch(/M is the\s+number of branches wired into it/i);
  });

  it('says which branch wins a key collision under deep merge', () => {
    show();
    expect(screen.getByText(/the later branch wins/i)).toBeTruthy();
  });
});
