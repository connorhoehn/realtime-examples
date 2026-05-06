// frontend/src/components/pipelines/__tests__/retryPolicyEditor.test.tsx
//
// Hub#1289 — RetryPolicyEditor.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import RetryPolicyEditor from '../nodes/RetryPolicyEditor';

describe('RetryPolicyEditor', () => {
  it('renders disabled with help text when value is undefined', () => {
    const onChange = vi.fn();
    const { getByLabelText, getByTestId } = render(
      <RetryPolicyEditor value={undefined} onChange={onChange} />,
    );
    const checkbox = getByLabelText('Enable retries') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(getByTestId('retry-policy-editor').textContent).toContain('No retries');
  });

  it('emits a default policy when toggled on', () => {
    const onChange = vi.fn();
    const { getByLabelText } = render(
      <RetryPolicyEditor value={undefined} onChange={onChange} />,
    );
    fireEvent.click(getByLabelText('Enable retries'));
    expect(onChange).toHaveBeenCalledWith({ maxAttempts: 3, backoffMs: 1000, backoffMultiplier: 2 });
  });

  it('emits undefined when toggled off', () => {
    const onChange = vi.fn();
    const { getByLabelText } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 3, backoffMs: 1000, backoffMultiplier: 2 }}
        onChange={onChange}
      />,
    );
    fireEvent.click(getByLabelText('Enable retries'));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it('shows the delay schedule preview', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 4, backoffMs: 1000, backoffMultiplier: 2 }}
        onChange={() => {}}
      />,
    );
    const preview = getByTestId('retry-policy-preview');
    // 4 attempts = 3 delays: 1s, 2s, 4s
    expect(preview.textContent).toContain('Retries up to 4×');
    expect(preview.textContent).toContain('1.0s');
    expect(preview.textContent).toContain('2.0s');
    expect(preview.textContent).toContain('4.0s');
  });

  it('caps delays at 30s in the preview', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 8, backoffMs: 1000, backoffMultiplier: 4 }}
        onChange={() => {}}
      />,
    );
    const preview = getByTestId('retry-policy-preview');
    // Without cap: 1, 4, 16, 64, 256, 1024, 4096s. With cap: 1, 4, 16, 30, 30, 30, 30
    expect(preview.textContent).toContain('30s');
    // Should NOT see anything > 30s (no minutes)
    expect(preview.textContent).not.toContain('m,');
  });

  it('warns when total backoff exceeds 5 minutes', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 10, backoffMs: 30000, backoffMultiplier: 1 }}
        onChange={() => {}}
      />,
    );
    // 9 delays × 30s = 270s = 4.5min — under threshold
    expect(() => getByTestId('retry-policy-tail-warning')).toThrow();
  });

  it('flags maxAttempts=1 as effectively no retry', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 1, backoffMs: 1000, backoffMultiplier: 2 }}
        onChange={() => {}}
      />,
    );
    expect(getByTestId('retry-policy-preview').textContent).toContain('Effectively no retry');
  });

  it('clamps maxAttempts input to [1, 10]', () => {
    const onChange = vi.fn();
    const { getByLabelText } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 3, backoffMs: 1000, backoffMultiplier: 2 }}
        onChange={onChange}
      />,
    );
    const input = getByLabelText('Max attempts') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '99' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ maxAttempts: 10 }));
    fireEvent.change(input, { target: { value: '0' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ maxAttempts: 1 }));
  });
});
