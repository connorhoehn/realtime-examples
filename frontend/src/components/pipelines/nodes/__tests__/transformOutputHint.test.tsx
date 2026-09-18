// The output-key hint said "otherwise merges into root context", which is true
// only when the result is a plain object. A transform that returns a list —
// the ordinary case for this node — merges nowhere, and whoever wrote
// {{ context.activeItems }} downstream got nothing back. Same failure shape as
// the join panel naming a context key the executor never wrote.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TransformConfig from '../transform/TransformConfig';
import type { TransformNodeData } from '../../../../types/pipeline';

function show(data: Partial<TransformNodeData> = {}) {
  render(
    <TransformConfig
      data={{ type: 'transform', transformType: 'jsonpath', expression: '$.items', ...data } as TransformNodeData}
      onChange={() => {}}
    />,
  );
}

describe('TransformConfig — output key hint', () => {
  it('warns that a non-object result does not reach the root context', () => {
    show();
    expect(screen.getByText(/a list or a single value does not/i)).toBeTruthy();
  });

  it('names the key once one is set', () => {
    show({ outputKey: 'activeItems' });
    expect(screen.getByText(/Writes the result to context\.activeItems\./)).toBeTruthy();
  });

  it('always points at the step-keyed slot, which is never conditional', () => {
    show({ outputKey: 'activeItems' });
    expect(screen.getByText(/always recorded at context\.steps/i)).toBeTruthy();
  });
});
