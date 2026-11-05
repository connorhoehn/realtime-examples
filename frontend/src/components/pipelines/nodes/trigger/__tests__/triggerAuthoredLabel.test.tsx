import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TriggerConfig from '../TriggerConfig';
import { selectLabels } from '../../../../../test-utils/listboxSelect';
import { ToastProvider } from '@connorhoehn/ui-components/shared';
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

  // The type that exists because eight system pipelines did not fit any of the
  // others. It configures nothing: what starts a platform pipeline lives in
  // the code that starts it.
  it('explains a platform trigger without contradicting its label', () => {
    show({ triggerType: 'platform', label: 'Suggestion reviewed' });
    expect(screen.getByTestId('trigger-authored-label')).toHaveTextContent('Suggestion reviewed');
    const help = screen.getByTestId('trigger-type-help').textContent ?? '';
    expect(help).toMatch(/Started by the platform/i);
    expect(help).not.toMatch(/presses Run/i);
  });

  it('asks a platform trigger for no configuration', () => {
    show({ triggerType: 'platform', label: '/doc command' });
    expect(screen.queryByText(/Cron expression is required/i)).toBeNull();
    expect(screen.queryByText(/Webhook path is required/i)).toBeNull();
  });

  it('still offers the platform option in the type list', () => {
    show({ triggerType: 'manual' });
    // The type picker is a listbox (ui-components 2.445+): its options exist only while open.
    expect(selectLabels(screen.getByLabelText(/trigger type/i))).toContain('Started by the platform');
  });
});