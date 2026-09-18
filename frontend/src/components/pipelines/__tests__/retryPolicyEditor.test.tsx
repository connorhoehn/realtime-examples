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

  // The preview used to clamp every delay to 30s, citing a cap that exists
  // nowhere in the code that runs: distributed-core sleeps `nextBackoffMs` as
  // computed and platform-api never clamps it. This policy really waits over
  // an hour on its last retry; the panel showed 30s and the >5min warning
  // never fired, so anyone sizing a policy here underestimated the tail badly.
  it('shows the delays the executor will really sleep, uncapped', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 8, backoffMs: 1000, backoffMultiplier: 4 }}
        onChange={() => {}}
      />,
    );
    const preview = getByTestId('retry-policy-preview');
    expect(preview.textContent).toContain('1.0s');
    expect(preview.textContent).toContain('16s');
    // 4^6 seconds is over an hour, and the panel now says so.
    expect(preview.textContent).toMatch(/68m/);
  });

  it('warns on a tail that really does exceed 5 minutes', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 8, backoffMs: 1000, backoffMultiplier: 4 }}
        onChange={() => {}}
      />,
    );
    expect(getByTestId('retry-policy-tail-warning')).toBeTruthy();
  });

  it('stays quiet for a tail genuinely under the threshold', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 4, backoffMs: 1000, backoffMultiplier: 2 }}
        onChange={() => {}}
      />,
    );
    // 1s + 2s + 4s = 7s.
    expect(() => getByTestId('retry-policy-tail-warning')).toThrow();
  });

  it('says retries are limited to failures the executor judges retryable', () => {
    const { getByTestId } = render(
      <RetryPolicyEditor
        value={{ maxAttempts: 3, backoffMs: 1000, backoffMultiplier: 2 }}
        onChange={() => {}}
      />,
    );
    expect(getByTestId('retry-policy-editor').textContent).toMatch(/judges transient/i);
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
