import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TriggerConfig from '../TriggerConfig';
import { ToastProvider } from '../../../../shared/ToastProvider';
import type { TriggerNodeData } from '../../../../../types/pipeline';

function show(data: Partial<TriggerNodeData> & { label?: string }) {
  render(
    <ToastProvider>
      <TriggerConfig
        data={{ type: 'trigger', triggerType: 'manual', ...data } as TriggerNodeData}
        onChange={() => {}}
      />
    </ToastProvider>,
  );
}

describe('TriggerConfig — the authored label', () => {
  // The pane used to pick the placeholder enum's explanation and contradict
  // the label on the node: "nothing starts it on its own", on a pipeline that
  // runs every time somebody accepts a suggestion.
  it('shows what the author said starts the pipeline', () => {
    show({ label: 'Suggestion reviewed' });
    expect(screen.getByTestId('trigger-authored-label')).toHaveTextContent('Suggestion reviewed');
  });

  it('says nothing extra when no label was authored', () => {
    show({});
    expect(screen.queryByTestId('trigger-authored-label')).toBeNull();
  });

  it('ignores a blank label rather than showing an empty box', () => {
    show({ label: '   ' });
    expect(screen.queryByTestId('trigger-authored-label')).toBeNull();
  });
});
