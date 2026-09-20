import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkReference, WorkReferenceResolution } from '../contracts';
import { MessageWorkReferences } from '../MessageWorkReferences';

vi.mock('@connorhoehn/ui-components/graph', () => ({
  WorkReferenceCard: (props: {
    state: string;
    target: { id: string };
    onSelect?: () => void;
    onOpen?: () => void;
  }) => (
    <div data-testid={`reference-${props.target.id}`} data-state={props.state}>
      <button onClick={props.onSelect}>Select</button>
      {props.onOpen && <button onClick={props.onOpen}>Open</button>}
    </div>
  ),
}));

const reference: WorkReference = {
  version: 1,
  personId: 'owner',
  day: '2026-09-19',
  timezone: 'UTC',
  target: { kind: 'node', id: 'opaque-node' },
};

describe('MessageWorkReferences', () => {
  it('resolves for the current reader and changes the same card to unavailable after revoke', async () => {
    const available: WorkReferenceResolution = {
      reference,
      state: 'available',
      node: {
        id: 'opaque-node', kind: 'document', title: 'Plan', status: 'running', disclosure: 'summary',
        updatedAt: '2026-09-19T12:00:00.000Z', capabilities: ['view-document'],
      },
    };
    const resolveReferences = vi.fn()
      .mockResolvedValueOnce([available])
      .mockResolvedValueOnce([{ reference, state: 'unavailable' }]);
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    render(
      <MessageWorkReferences
        metadata={{ workReferences: [reference] }}
        api={{ resolveReferences }}
        onSelect={onSelect}
        onOpen={onOpen}
        revalidateMs={60_000}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('reference-opaque-node')).toHaveAttribute('data-state', 'available'));
    screen.getByRole('button', { name: 'Open' }).click();
    expect(onOpen).toHaveBeenCalledWith(available);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(screen.getByTestId('reference-opaque-node')).toHaveAttribute('data-state', 'unavailable'));
    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
  });

  it('ignores malformed reference metadata rather than leaking sender labels', () => {
    const resolveReferences = vi.fn();
    const { container } = render(
      <MessageWorkReferences
        metadata={{ workReferences: [{ title: 'private title', target: { kind: 'node', id: 'secret' } }] }}
        api={{ resolveReferences }}
        onSelect={() => {}}
        onOpen={() => {}}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(resolveReferences).not.toHaveBeenCalled();
  });
});
