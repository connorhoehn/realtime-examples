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
    onDelete: vi.fn(),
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

  it('renders Delete button', () => {
    const { getByTestId } = setup();
    expect(getByTestId('runs-bulk-delete')).toBeInTheDocument();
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

  it('calls onDelete when Delete is clicked', () => {
    const { getByTestId, props } = setup();
    fireEvent.click(getByTestId('runs-bulk-delete'));
    expect(props.onDelete).toHaveBeenCalledOnce();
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
