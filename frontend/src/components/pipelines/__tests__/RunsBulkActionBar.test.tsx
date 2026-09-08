// frontend/src/components/pipelines/__tests__/RunsBulkActionBar.test.tsx
//
// Tests for RunsBulkActionBar: renders selection count, fires callbacks
// on button clicks, and exposes correct data-testid attributes.

import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import RunsBulkActionBar from '../RunsBulkActionBar';

function setup(overrides: Partial<{ selectionCount: number }> = {}) {
  const props = {
    selectionCount: 3,
    onExport: vi.fn(),
    onCompare: vi.fn(),
    onClear: vi.fn(),
    ...overrides,
  };
  const view = render(<RunsBulkActionBar {...props} />);
  return { ...view, props };
}

describe('RunsBulkActionBar', () => {
  it('displays the selection count', () => {
    const { getByText } = setup({ selectionCount: 7 });
    expect(getByText(/7 selected/i)).toBeInTheDocument();
  });

  it('renders Export JSON button', () => {
    const { getByTestId } = setup();
    expect(getByTestId('runs-bulk-export')).toBeInTheDocument();
  });

  // Delete was removed on 2026-09-08: there is no server-side run-delete
  // endpoint, so it pruned only the localStorage cache while its dialog said
  // "This cannot be undone" — and a reload brought every row back.
  it('does NOT render a Delete button', () => {
    const { queryByTestId } = setup();
    expect(queryByTestId('runs-bulk-delete')).toBeNull();
  });

  it('renders Compare, disabled unless exactly two runs are selected', () => {
    const three = setup({ selectionCount: 3 });
    expect(three.getByTestId('runs-bulk-compare')).toBeDisabled();
    three.unmount();

    const one = setup({ selectionCount: 1 });
    expect(one.getByTestId('runs-bulk-compare')).toBeDisabled();
    one.unmount();

    const two = setup({ selectionCount: 2 });
    expect(two.getByTestId('runs-bulk-compare')).toBeEnabled();
  });

  it('renders Clear button', () => {
    const { getByTestId } = setup();
    expect(getByTestId('runs-bulk-clear')).toBeInTheDocument();
  });

  it('calls onExport when Export JSON is clicked', () => {
    const { getByTestId, props } = setup();
    fireEvent.click(getByTestId('runs-bulk-export'));
    expect(props.onExport).toHaveBeenCalledOnce();
  });

  it('calls onCompare when Compare is clicked at exactly two selected', () => {
    const { getByTestId, props } = setup({ selectionCount: 2 });
    fireEvent.click(getByTestId('runs-bulk-compare'));
    expect(props.onCompare).toHaveBeenCalledOnce();
  });

  it('calls onClear when Clear is clicked', () => {
    const { getByTestId, props } = setup();
    fireEvent.click(getByTestId('runs-bulk-clear'));
    expect(props.onClear).toHaveBeenCalledOnce();
  });

  it('renders the toolbar container with data-testid', () => {
    const { getByTestId } = setup();
    expect(getByTestId('runs-bulk-toolbar')).toBeInTheDocument();
  });
});
