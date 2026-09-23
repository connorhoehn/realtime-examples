import { describe, expect, it } from 'vitest';
import { refusalCodeOf, refusalNotRetryableReason, runRefusal } from '../runRefusal';

describe('runRefusal', () => {
  it('reads each refusal code from the step\'s message, with or without the stored node prefix', () => {
    for (const code of ['constraint-not-met', 'forbidden', 'revision-conflict', 'invalid-request'] as const) {
      expect(refusalCodeOf(`deck-revise ${code}: reason`)).toBe(code);
      expect(refusalCodeOf(`check: deck-revise ${code}: reason`)).toBe(code);
    }
    expect(refusalCodeOf('anthropic API returned 403 Forbidden')).toBeNull();
    expect(refusalCodeOf('deck-revise cancelled: The edit was stopped.')).toBeNull();
    expect(refusalCodeOf(undefined)).toBeNull();
  });

  it('is a refusal only for a failed run whose category or message says so', () => {
    const message = 'deck-revise constraint-not-met: Title has 2 words; it must have exactly 0.';
    expect(runRefusal({ status: 'failed', error: { nodeId: 'check', message, errorCategory: 'Refused' } }))
      .toEqual({ code: 'constraint-not-met', message, nodeId: 'check' });
    expect(runRefusal({ status: 'failed', error: { nodeId: 'unknown', message, errorCategory: 'UnknownError' } }))
      .toEqual({ code: 'constraint-not-met', message });
    expect(runRefusal({ status: 'failed', error: { nodeId: 'check', message: 'something the platform called refused', errorCategory: 'Refused' } })?.code)
      .toBe('refused');
    expect(runRefusal({ status: 'failed', error: { nodeId: 'write', message: 'connect ECONNREFUSED', errorCategory: 'NetworkError' } })).toBeNull();
    expect(runRefusal({ status: 'completed', error: { nodeId: 'check', message, errorCategory: 'Refused' } })).toBeNull();
    expect(runRefusal(undefined)).toBeNull();
  });

  it('says why there is no retry', () => {
    expect(refusalNotRetryableReason({ code: 'forbidden', message: 'x' })).toMatch(/^Refused \(forbidden\): .*start a new run\.$/);
  });
});
