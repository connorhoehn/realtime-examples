// frontend/src/components/pipelines/__tests__/actionConfig.test.tsx
//
// Hub#1286 — ActionConfig idempotency mode UI: checkbox + dedup scope dropdown.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import ActionConfig from '../nodes/action/ActionConfig';
import type { ActionNodeData } from '../../../types/pipeline';

function baseData(overrides: Partial<ActionNodeData> = {}): ActionNodeData {
  return {
    type: 'action',
    actionType: 'webhook',
    label: 'Send webhook',
    config: {},
    onError: 'fail-run',
    idempotent: false,
    ...overrides,
  };
}

describe('ActionConfig — idempotency checkbox', () => {
  it('dedup scope dropdown is hidden when idempotent is false', () => {
    const { queryByText } = render(
      <ActionConfig data={baseData({ idempotent: false })} onChange={vi.fn()} />,
    );
    expect(queryByText('Dedup scope')).toBeNull();
  });

  it('dedup scope dropdown appears when idempotent is true', () => {
    const { getByText } = render(
      <ActionConfig data={baseData({ idempotent: true })} onChange={vi.fn()} />,
    );
    expect(getByText('Dedup scope')).toBeInTheDocument();
  });

  // The box must write the MODE as well as the flag. The executor derives its
  // dedup key from `idempotencyMode` alone; with the flag set and the mode
  // unset there is no dedup gate at all, while the panel claimed "fire once
  // regardless of retries".
  it('checking idempotent also writes the dedup mode it displays', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <ActionConfig data={baseData({ idempotent: false })} onChange={onChange} />,
    );
    const checkbox = getByRole('checkbox', { name: /idempotent/i });
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith({ idempotent: true, idempotencyMode: 'per-step' });
  });

  it('unchecking idempotent clears the dedup mode with it', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <ActionConfig data={baseData({ idempotent: true })} onChange={onChange} />,
    );
    const checkbox = getByRole('checkbox', { name: /idempotent/i });
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith({ idempotent: false, idempotencyMode: undefined });
  });
});

describe('ActionConfig — dedup scope dropdown (idempotencyMode)', () => {
  it('defaults to per-step when idempotencyMode is undefined', () => {
    const { getAllByRole } = render(
      <ActionConfig
        data={baseData({ idempotent: true, idempotencyMode: undefined })}
        onChange={vi.fn()}
      />,
    );
    // [0] = action-type dropdown, [1] = dedup-scope dropdown
    const dedupSelect = getAllByRole('combobox')[1] as HTMLSelectElement;
    expect(dedupSelect.value).toBe('per-step');
  });

  it('reflects per-attempt when set', () => {
    const { getAllByRole } = render(
      <ActionConfig
        data={baseData({ idempotent: true, idempotencyMode: 'per-attempt' })}
        onChange={vi.fn()}
      />,
    );
    const dedupSelect = getAllByRole('combobox')[1] as HTMLSelectElement;
    expect(dedupSelect.value).toBe('per-attempt');
  });

  it('changing to per-attempt calls onChange with idempotencyMode', () => {
    const onChange = vi.fn();
    const { getAllByRole } = render(
      <ActionConfig
        data={baseData({ idempotent: true, idempotencyMode: 'per-step' })}
        onChange={onChange}
      />,
    );
    const dedupSelect = getAllByRole('combobox')[1]!;
    fireEvent.change(dedupSelect, { target: { value: 'per-attempt' } });
    expect(onChange).toHaveBeenCalledWith({ idempotencyMode: 'per-attempt' });
  });

  it('shows per-step help text when mode is per-step', () => {
    const { getByText } = render(
      <ActionConfig
        data={baseData({ idempotent: true, idempotencyMode: 'per-step' })}
        onChange={vi.fn()}
      />,
    );
    expect(
      getByText(/every retry of it is deduplicated against the first/i),
    ).toBeInTheDocument();
  });

  it('shows per-attempt help text when mode is per-attempt', () => {
    const { getByText } = render(
      <ActionConfig
        data={baseData({ idempotent: true, idempotencyMode: 'per-attempt' })}
        onChange={vi.fn()}
      />,
    );
    expect(
      getByText(/a retry can fire the action again/i),
    ).toBeInTheDocument();
  });
});

describe('ActionConfig — action type change', () => {
  it('switching action type clears config', () => {
    const onChange = vi.fn();
    const { getAllByRole } = render(
      <ActionConfig
        data={baseData({ actionType: 'webhook', config: { url: 'https://example.com' } })}
        onChange={onChange}
      />,
    );
    // The action-type dropdown is the first <select> in the form.
    const selects = getAllByRole('combobox') as HTMLSelectElement[];
    fireEvent.change(selects[0]!, { target: { value: 'notify' } });
    expect(onChange).toHaveBeenCalledWith({ actionType: 'notify', config: {} });
  });
});
