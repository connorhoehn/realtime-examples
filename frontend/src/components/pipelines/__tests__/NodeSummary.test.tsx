// Tests for the summary line above the config fields.
//
// Two things matter: it says the true thing about a node, and it says NOTHING
// rather than something wrong when the step-kind catalog is unavailable —
// telling someone their pipeline is broken because a fetch failed is worse
// than staying quiet.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

import NodeSummary from '../canvas/NodeSummary';
import { resetStepKindsCache } from '../hooks/useStepKinds';

function mockCatalog(kinds: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ kinds: kinds.map((k) => ({ kind: k, source: 'registered' })) }),
    }),
  );
}

describe('NodeSummary', () => {
  beforeEach(() => resetStepKindsCache());
  afterEach(() => vi.unstubAllGlobals());

  it('shows a built-in type its own description', () => {
    mockCatalog([]);
    render(<NodeSummary nodeType="trigger" docs="The entry point." isServerStep={false} />);
    expect(screen.getByText('The entry point.')).toBeInTheDocument();
  });

  it('never calls a built-in type unrecognised, whatever the catalog says', () => {
    mockCatalog([]);
    render(<NodeSummary nodeType="trigger" docs="The entry point." isServerStep={false} />);
    expect(screen.queryByTestId('node-summary-kind-missing')).not.toBeInTheDocument();
  });

  it('renders nothing for a built-in type with no description', () => {
    mockCatalog([]);
    const { container } = render(<NodeSummary nodeType="llm" docs="" isServerStep={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('confirms a server kind the catalog knows', async () => {
    mockCatalog(['transcription:transcribe']);
    render(
      <NodeSummary nodeType="transcription:transcribe" docs="boilerplate" isServerStep />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('node-summary-kind-ok')).toBeInTheDocument(),
    );
  });

  it('flags a server kind the catalog does not have, and says what will happen', async () => {
    mockCatalog(['transcript:store-summary']);
    render(<NodeSummary nodeType="transcript:sumarize" docs="boilerplate" isServerStep />);
    await waitFor(() =>
      expect(screen.getByTestId('node-summary-kind-missing')).toBeInTheDocument(),
    );
    expect(screen.getByText(/will fail when the pipeline runs/)).toBeInTheDocument();
  });

  it('does not repeat the boilerplate ServerStepConfig already prints', async () => {
    mockCatalog(['transcription:transcribe']);
    render(
      <NodeSummary nodeType="transcription:transcribe" docs="boilerplate" isServerStep />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('node-summary-kind-ok')).toBeInTheDocument(),
    );
    expect(screen.queryByText('boilerplate')).not.toBeInTheDocument();
  });

  it('stays silent about a server kind when the catalog cannot be fetched', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const { container } = render(
      <NodeSummary nodeType="anything:at-all" docs="boilerplate" isServerStep />,
    );
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByTestId('node-summary-kind-missing')).not.toBeInTheDocument();
  });

  it('stays silent when the server has no step-kinds route at all', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    const { container } = render(
      <NodeSummary nodeType="anything:at-all" docs="boilerplate" isServerStep />,
    );
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
