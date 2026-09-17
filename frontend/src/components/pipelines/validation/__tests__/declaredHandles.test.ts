import { describe, it, expect } from 'vitest';
import { explainHandleConnection } from '../handleCompatibility';
import type { NodeType } from '../../../../types/pipeline';

const judge = 'llm:judge' as NodeType;
const action = 'action' as NodeType;

describe('handle compatibility — declared handles', () => {
  // `llm:judge` routes on `fail` when a judgement does not pass. That is an
  // answer, not an error, and the out/error assumption refused the edge.
  it('refuses a non-default handle when the kind declares nothing', () => {
    const v = explainHandleConnection(judge, 'fail', action, 'in', 'j', 'a');
    expect(v.ok).toBe(false);
  });

  it('allows it once the kind declares that handle', () => {
    const v = explainHandleConnection(judge, 'fail', action, 'in', 'j', 'a',
      (t) => (t === 'llm:judge' ? { outputs: ['out', 'fail'], inputs: ['in'] } : undefined));
    expect(v.ok).toBe(true);
  });

  it('still refuses a handle the kind did not declare', () => {
    const v = explainHandleConnection(judge, 'sideways', action, 'in', 'j', 'a',
      (t) => (t === 'llm:judge' ? { outputs: ['out', 'fail'] } : undefined));
    expect(v.ok).toBe(false);
  });

  it('never lets a declaration override a canonical type', () => {
    // A condition routes on true/false whatever anyone declares.
    const v = explainHandleConnection('condition' as NodeType, 'out', action, 'in', 'c', 'a',
      () => ({ outputs: ['out'] }));
    expect(v.ok).toBe(false);
  });

  it('falls back to out/error when nothing is declared', () => {
    const v = explainHandleConnection('catalog:upsert' as NodeType, 'out', action, 'in', 'x', 'a');
    expect(v.ok).toBe(true);
  });
});
