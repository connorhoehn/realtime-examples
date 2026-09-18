// The condition panel's example showed `context.steps.classify.output.kind`.
// There is no `.output` level — the executor calls
// `accumulateContext(node, context, outcome.output)` and stores that under
// `steps[node.id]`, so a step's output IS `context.steps.<id>`. Copying the
// old shape produced `undefined`, and a condition comparing undefined takes
// the false branch without complaining, which is the worst way to be wrong.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ConditionConfig from '../condition/ConditionConfig';
import type { ConditionNodeData } from '../../../../types/pipeline';

function show(expression: string) {
  render(
    <ConditionConfig
      data={{ type: 'condition', expression } as ConditionNodeData}
      onChange={() => {}}
    />,
  );
}

describe('ConditionConfig example', () => {
  it('shows a step output directly under its id', () => {
    show('context.safety.safe === true');
    expect(screen.getByText(/context\.steps\.classify\.kind/)).toBeTruthy();
  });

  it('no longer shows the phantom .output level', () => {
    show('context.safety.safe === true');
    expect(screen.queryByText(/steps\.classify\.output\./)).toBeNull();
  });

  it('also mentions the root merge, which real pipelines rely on', () => {
    show('context.safety.safe === true');
    expect(screen.getByText(/context\.safety\.safe works too/)).toBeTruthy();
  });
});
