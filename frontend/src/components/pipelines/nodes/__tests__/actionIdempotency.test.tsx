// The executor derives its dedup key from `idempotencyMode` alone and never
// reads `idempotent`. With the mode unset there is NO dedup gate: the action
// fires again on every retry. Ticking the box used to store only the flag,
// while the select rendered `?? 'per-step'` and told the reader "fire once
// regardless of retries" — for a post-comment or a notify, the opposite of
// what ran.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ActionConfig from '../action/ActionConfig';
import type { ActionNodeData } from '../../../../types/pipeline';

function show(data: Partial<ActionNodeData>, onChange = vi.fn()) {
  render(
    <ActionConfig
      data={{ type: 'action', actionType: 'post-comment', ...data } as ActionNodeData}
      onChange={onChange}
    />,
  );
  return onChange;
}

describe('ActionConfig idempotency', () => {
  it('writes the mode it displays when the box is ticked', () => {
    const onChange = show({ idempotent: false });
    fireEvent.click(screen.getByRole('checkbox', { name: /idempotent/i }));
    expect(onChange).toHaveBeenCalledWith({ idempotent: true, idempotencyMode: 'per-step' });
  });

  it('keeps an already-chosen mode instead of resetting it', () => {
    const onChange = show({ idempotent: false, idempotencyMode: 'per-attempt' });
    fireEvent.click(screen.getByRole('checkbox', { name: /idempotent/i }));
    expect(onChange).toHaveBeenCalledWith({ idempotent: true, idempotencyMode: 'per-attempt' });
  });

  it('clears the mode when unticked, so no stale dedup key is left behind', () => {
    const onChange = show({ idempotent: true, idempotencyMode: 'per-step' });
    fireEvent.click(screen.getByRole('checkbox', { name: /idempotent/i }));
    expect(onChange).toHaveBeenCalledWith({ idempotent: false, idempotencyMode: undefined });
  });

  it('says what happens with idempotency off, rather than only what it means', () => {
    show({ idempotent: false });
    expect(screen.getByText(/fires again on every\s+retry/i)).toBeTruthy();
  });

  it('describes per-attempt as able to fire again, not as deduplicated', () => {
    show({ idempotent: true, idempotencyMode: 'per-attempt' });
    expect(screen.getByText(/a retry can fire the action again/i)).toBeTruthy();
  });
});
