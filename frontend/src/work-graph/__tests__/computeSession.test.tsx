import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComputeCapabilitySession, ComputeSessionRef, WorkGraphApiClient } from '../api';
import { ComputeCapabilitySessionView } from '../ComputeCapabilitySessionPage';

const target: ComputeSessionRef = {
  personId: 'person/ada',
  requestKey: 'request:key',
  sessionId: 'session-1',
};

function session(capability: ComputeCapabilitySession['capability']): ComputeCapabilitySession {
  return {
    sessionId: target.sessionId,
    capability,
    expiresAt: '2099-09-19T18:00:00.000Z',
    active: true,
  };
}

function api(capability: ComputeCapabilitySession['capability']): WorkGraphApiClient {
  return {
    getComputeSession: vi.fn().mockResolvedValue(session(capability)),
    useComputeSession: vi.fn().mockResolvedValue({ capability, result: { status: 'running' } }),
    closeComputeSession: vi.fn().mockResolvedValue(undefined),
  } as unknown as WorkGraphApiClient;
}

describe('compute capability session', () => {
  it('never uses an observe capability until the viewer explicitly refreshes', async () => {
    const client = api('observe-terminal');
    render(<ComputeCapabilitySessionView api={client} target={target} onClose={vi.fn()} />);

    expect(await screen.findByText('observe-terminal')).toBeInTheDocument();
    expect(client.useComputeSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Observe refresh' }));
    await waitFor(() => expect(client.useComputeSession).toHaveBeenCalledWith(target, 'observe-terminal'));
    expect(await screen.findByText('running')).toBeInTheDocument();
  });

  it('requires a second explicit confirmation before destructive control', async () => {
    const client = api('control-terminal');
    render(<ComputeCapabilitySessionView api={client} target={target} onClose={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Control / cancel compute' }));
    expect(client.useComputeSession).not.toHaveBeenCalled();
    expect(screen.getByText('This destructive action cannot be undone.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm cancel' }));
    await waitFor(() => expect(client.useComputeSession).toHaveBeenCalledWith(target, 'control-terminal'));
  });

  // The two polling tests drive the poll interval with fake timers. With a real
  // 10ms interval, a loaded runner can fire the second (rejecting) poll before
  // React commits the first `active` render; both updates then batch into one
  // commit and the capability never appears, so `findByText` times out.
  it('polls server authorization and fails closed after revocation without exposing errors', async () => {
    vi.useFakeTimers();
    try {
      const client = api('observe-terminal');
      vi.mocked(client.getComputeSession)
        .mockResolvedValueOnce(session('observe-terminal'))
        .mockRejectedValue(new Error('private source owner response'));
      const view = render(
        <ComputeCapabilitySessionView
          api={client}
          target={target}
          onClose={vi.fn()}
          pollIntervalMs={10}
        />,
      );

      // Flush the initial (resolved) poll without letting the interval fire.
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText('observe-terminal')).toBeInTheDocument();
      expect(client.getComputeSession).toHaveBeenCalledTimes(1);

      // One interval tick: the revoked poll rejects and the view fails closed.
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      expect(client.getComputeSession).toHaveBeenCalledTimes(2);
      expect(screen.getByText('This session expired, was revoked, or is no longer available.')).toBeInTheDocument();
      expect(screen.queryByText('observe-terminal')).not.toBeInTheDocument();
      expect(screen.queryByText(/private source owner/)).not.toBeInTheDocument();

      view.unmount();
      expect(client.closeComputeSession).toHaveBeenCalledWith(target);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not restore access when a stale poll resolves after a revocation response', async () => {
    vi.useFakeTimers();
    try {
      const client = api('observe-terminal');
      let resolveStale: ((value: ComputeCapabilitySession) => void) | undefined;
      vi.mocked(client.getComputeSession)
        .mockImplementationOnce(() => new Promise((resolve) => { resolveStale = resolve; }))
        .mockRejectedValue(new Error('revoked'));
      const view = render(
        <ComputeCapabilitySessionView
          api={client}
          target={target}
          onClose={vi.fn()}
          pollIntervalMs={10}
        />,
      );

      // The first poll is still pending; one interval tick issues the revoking poll.
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      expect(client.getComputeSession).toHaveBeenCalledTimes(2);
      expect(screen.getByText('This session expired, was revoked, or is no longer available.')).toBeInTheDocument();

      await act(async () => { resolveStale?.(session('observe-terminal')); });
      expect(screen.queryByText('observe-terminal')).not.toBeInTheDocument();
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the server session before the explicit Close callback', async () => {
    const client = api('observe-terminal');
    const onClose = vi.fn();
    render(<ComputeCapabilitySessionView api={client} target={target} onClose={onClose} />);

    await screen.findByText('observe-terminal');
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    await waitFor(() => expect(client.closeComputeSession).toHaveBeenCalledWith(target));
    expect(onClose).toHaveBeenCalledOnce();
    expect(client.closeComputeSession).toHaveBeenCalledTimes(1);
  });
});
