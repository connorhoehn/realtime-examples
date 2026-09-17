// Tests for the connection verdict.
//
// The rules were always there; what was missing was saying them out loud. So
// what matters here is that a refusal names the thing the person got wrong.

import { describe, it, expect } from 'vitest';
import {
  explainHandleConnection,
  isValidHandleConnection,
} from '../validation/handleCompatibility';

describe('explainHandleConnection — allowed', () => {
  it('accepts trigger.out -> llm.in', () => {
    expect(explainHandleConnection('trigger', 'out', 'llm', 'in')).toEqual({ ok: true });
  });

  it('accepts a condition branch', () => {
    expect(explainHandleConnection('condition', 'true', 'action', 'in').ok).toBe(true);
  });

  it('accepts an error output into a normal input', () => {
    expect(explainHandleConnection('llm', 'error', 'action', 'in').ok).toBe(true);
  });

  it('accepts a server-registered kind at both ends', () => {
    const v = explainHandleConnection(
      'transcription:transcribe' as 'llm',
      'out',
      'transcript:store' as 'llm',
      'in',
    );
    expect(v.ok).toBe(true);
  });
});

describe('explainHandleConnection — refused, with a reason', () => {
  it('refuses anything into a trigger, and says why a trigger has no input', () => {
    const v = explainHandleConnection('llm', 'out', 'trigger', 'in');
    expect(v.ok).toBe(false);
    expect(v.ok === false && v.reason).toBe(
      'A trigger starts the pipeline, so nothing can connect into it.',
    );
  });

  it('refuses a handle the source does not have, and names it', () => {
    const v = explainHandleConnection('transform', 'error', 'action', 'in');
    expect(v.ok === false && v.reason).toBe('Transform has no "error" output.');
  });

  it('refuses a handle the target does not have, and names it', () => {
    const v = explainHandleConnection('llm', 'out', 'condition', 'in-3');
    expect(v.ok === false && v.reason).toBe('Condition has no "in-3" input.');
  });

  it('quotes a namespaced server kind rather than capitalising it', () => {
    const v = explainHandleConnection('llm', 'out', 'document:apply' as 'llm', 'nope');
    expect(v.ok === false && v.reason).toBe('"document:apply" has no "nope" input.');
  });

  it('refuses a step connecting to itself', () => {
    // Both handles exist, so the handle tables alone said yes — and the server
    // then rejected the saved pipeline at publish with EDGE_SELF_LOOP.
    const v = explainHandleConnection('llm', 'out', 'llm', 'in', 'a', 'a');
    expect(v.ok === false && v.reason).toBe('A step cannot connect to itself.');
  });

  it('allows two DIFFERENT nodes of the same type to connect', () => {
    expect(explainHandleConnection('llm', 'out', 'llm', 'in', 'a', 'b').ok).toBe(true);
  });

  it('skips the self check when ids are not supplied', () => {
    expect(explainHandleConnection('llm', 'out', 'llm', 'in').ok).toBe(true);
  });
});

describe('isValidHandleConnection stays a predicate', () => {
  it('agrees with the verdict', () => {
    expect(isValidHandleConnection('trigger', 'out', 'llm', 'in')).toBe(true);
    expect(isValidHandleConnection('llm', 'out', 'trigger', 'in')).toBe(false);
  });
});
