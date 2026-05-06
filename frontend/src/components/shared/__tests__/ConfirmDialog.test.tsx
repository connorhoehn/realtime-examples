import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import ConfirmDialog from '../ConfirmDialog';

describe('ConfirmDialog', () => {
  test('renders nothing when closed', () => {
    render(<ConfirmDialog open={false} onConfirm={vi.fn()} onCancel={vi.fn()} title="Delete?" />);
    expect(screen.queryByText('Delete?')).not.toBeInTheDocument();
  });

  test('renders title, body, and children when open', () => {
    render(
      <ConfirmDialog open onConfirm={vi.fn()} onCancel={vi.fn()} title="Delete?" body="This is permanent.">
        <span>Preview content</span>
      </ConfirmDialog>,
    );
    expect(screen.getByText('Delete?')).toBeInTheDocument();
    expect(screen.getByText('This is permanent.')).toBeInTheDocument();
    expect(screen.getByText('Preview content')).toBeInTheDocument();
  });

  test('calls onConfirm when confirm button clicked', () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open onConfirm={onConfirm} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  test('calls onCancel when cancel button clicked', () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog open onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  test('calls onCancel when Escape pressed', () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog open onConfirm={vi.fn()} onCancel={onCancel} title="Sure?" />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  test('confirm button is disabled when confirmDisabled=true', () => {
    render(<ConfirmDialog open onConfirm={vi.fn()} onCancel={vi.fn()} confirmDisabled />);
    expect(screen.getByTestId('confirm-dialog-confirm')).toBeDisabled();
  });

  test('uses custom button labels', () => {
    render(
      <ConfirmDialog
        open onConfirm={vi.fn()} onCancel={vi.fn()}
        confirmLabel="Yes, delete" cancelLabel="No, keep"
      />,
    );
    expect(screen.getByText('Yes, delete')).toBeInTheDocument();
    expect(screen.getByText('No, keep')).toBeInTheDocument();
  });

  test('destructive tone applies red background to confirm button', () => {
    render(<ConfirmDialog open onConfirm={vi.fn()} onCancel={vi.fn()} tone="destructive" />);
    const btn = screen.getByTestId('confirm-dialog-confirm');
    expect(btn.style.background).toBe('rgb(220, 38, 38)');
  });
});
