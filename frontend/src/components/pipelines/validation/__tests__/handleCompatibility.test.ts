// frontend/src/components/pipelines/validation/__tests__/handleCompatibility.test.ts
//
// Tests for isValidHandleConnection: all valid node-to-node paths (trigger,
// llm, transform, condition, action, fork, join, approval) and invalid
// combinations (wrong handles, trigger-as-target, bad fork/join handle syntax).

import { describe, it, expect } from 'vitest';
import { isValidHandleConnection } from '../handleCompatibility';

// ---------------------------------------------------------------------------
// Valid connections
// ---------------------------------------------------------------------------

describe('isValidHandleConnection — valid paths', () => {
  it('trigger(out) → llm(in)', () => {
    expect(isValidHandleConnection('trigger', 'out', 'llm', 'in')).toBe(true);
  });

  it('trigger(out) → transform(in)', () => {
    expect(isValidHandleConnection('trigger', 'out', 'transform', 'in')).toBe(true);
  });

  it('trigger(out) → condition(in)', () => {
    expect(isValidHandleConnection('trigger', 'out', 'condition', 'in')).toBe(true);
  });

  it('trigger(out) → action(in)', () => {
    expect(isValidHandleConnection('trigger', 'out', 'action', 'in')).toBe(true);
  });

  it('llm(out) → transform(in)', () => {
    expect(isValidHandleConnection('llm', 'out', 'transform', 'in')).toBe(true);
  });

  it('llm(error) → action(in)', () => {
    expect(isValidHandleConnection('llm', 'error', 'action', 'in')).toBe(true);
  });

  it('condition(true) → llm(in)', () => {
    expect(isValidHandleConnection('condition', 'true', 'llm', 'in')).toBe(true);
  });

  it('condition(false) → transform(in)', () => {
    expect(isValidHandleConnection('condition', 'false', 'transform', 'in')).toBe(true);
  });

  it('approval(approved) → transform(in)', () => {
    expect(isValidHandleConnection('approval', 'approved', 'transform', 'in')).toBe(true);
  });

  it('approval(rejected) → action(in)', () => {
    expect(isValidHandleConnection('approval', 'rejected', 'action', 'in')).toBe(true);
  });

  it('join(out) → transform(in)', () => {
    expect(isValidHandleConnection('join', 'out', 'transform', 'in')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Fork and Join dynamic handles
// ---------------------------------------------------------------------------

describe('isValidHandleConnection — fork and join dynamic handles', () => {
  it('fork(branch-0) → llm(in)', () => {
    expect(isValidHandleConnection('fork', 'branch-0', 'llm', 'in')).toBe(true);
  });

  it('fork(branch-99) → action(in)', () => {
    expect(isValidHandleConnection('fork', 'branch-99', 'action', 'in')).toBe(true);
  });

  it('llm(out) → join(in-0)', () => {
    expect(isValidHandleConnection('llm', 'out', 'join', 'in-0')).toBe(true);
  });

  it('transform(out) → join(in-5)', () => {
    expect(isValidHandleConnection('transform', 'out', 'join', 'in-5')).toBe(true);
  });

  it('fork → fork(in) is invalid — fork has no "fork" output handle', () => {
    // 'fork' is not a valid output handle name (they are 'branch-N')
    expect(isValidHandleConnection('fork', 'fork', 'transform', 'in')).toBe(false);
  });

  it('fork(branch-) → llm(in) is invalid — empty branch number', () => {
    expect(isValidHandleConnection('fork', 'branch-', 'llm', 'in')).toBe(false);
  });

  it('fork(branch-abc) → llm(in) is invalid — non-numeric branch', () => {
    expect(isValidHandleConnection('fork', 'branch-abc', 'llm', 'in')).toBe(false);
  });

  it('llm(out) → join(in-) is invalid — empty join input number', () => {
    expect(isValidHandleConnection('llm', 'out', 'join', 'in-')).toBe(false);
  });

  it('llm(out) → join(in) is invalid — bare "in" not accepted by join', () => {
    expect(isValidHandleConnection('llm', 'out', 'join', 'in')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Trigger cannot be a target
// ---------------------------------------------------------------------------

describe('isValidHandleConnection — trigger has no inputs', () => {
  it('llm(out) → trigger(in) is invalid', () => {
    expect(isValidHandleConnection('llm', 'out', 'trigger', 'in')).toBe(false);
  });

  it('transform(out) → trigger(in) is invalid', () => {
    expect(isValidHandleConnection('transform', 'out', 'trigger', 'in')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Invalid output handles
// ---------------------------------------------------------------------------

describe('isValidHandleConnection — invalid output handles', () => {
  it('llm(xyz) → transform(in) is invalid', () => {
    expect(isValidHandleConnection('llm', 'xyz', 'transform', 'in')).toBe(false);
  });

  it('condition(maybe) → transform(in) is invalid', () => {
    expect(isValidHandleConnection('condition', 'maybe', 'transform', 'in')).toBe(false);
  });

  it('approval(pending) → transform(in) is invalid', () => {
    expect(isValidHandleConnection('approval', 'pending', 'transform', 'in')).toBe(false);
  });

  it('trigger(in) → llm(in) is invalid — trigger only has "out"', () => {
    expect(isValidHandleConnection('trigger', 'in', 'llm', 'in')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Invalid target handles
// ---------------------------------------------------------------------------

describe('isValidHandleConnection — invalid target handles', () => {
  it('llm(out) → llm(out) is invalid — target handle must be "in"', () => {
    expect(isValidHandleConnection('llm', 'out', 'llm', 'out')).toBe(false);
  });

  it('transform(out) → action(xyz) is invalid', () => {
    expect(isValidHandleConnection('transform', 'out', 'action', 'xyz')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Consumer-registered kinds
// ---------------------------------------------------------------------------

describe('isValidHandleConnection — kinds the table has never heard of', () => {
  // platform-api writes its own step kinds into `node.type` and ships those
  // definitions here. Opening the built-in recording pipelines threw
  // `Cannot read properties of undefined (reading 'includes')` out of this
  // function and took the editor to its error boundary.
  const custom = 'transcription:transcribe' as unknown as Parameters<typeof isValidHandleConnection>[0];

  it('a custom step is a plain step: trigger(out) → custom(in)', () => {
    expect(isValidHandleConnection('trigger', 'out', custom, 'in')).toBe(true);
  });

  it('custom(out) → custom(in), and custom(error) → action(in)', () => {
    expect(isValidHandleConnection(custom, 'out', custom, 'in')).toBe(true);
    expect(isValidHandleConnection(custom, 'error', 'action', 'in')).toBe(true);
  });

  it('still refuses handles a plain step does not have — and never throws', () => {
    expect(isValidHandleConnection(custom, 'true', 'action', 'in')).toBe(false);
    expect(isValidHandleConnection('trigger', 'out', custom, 'in-0')).toBe(false);
  });
});

