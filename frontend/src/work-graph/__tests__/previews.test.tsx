import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CACHED_PREVIEWS, useArtifactPreviews } from '../previews';
import { WorkGraphApiError } from '../api';

const created: string[] = [];
const revoked: string[] = [];

function Harness({ handles, scope, api, reachable, retryDelaysMs }: {
  handles: string[];
  scope: { personId: string; day: string; timezone: string };
  api: { fetchPreview: ReturnType<typeof vi.fn> };
  reachable?: boolean;
  retryDelaysMs?: number[];
}) {
  const previews = useArtifactPreviews(handles, {
    api: api as never,
    scope,
    ...(reachable !== undefined ? { reachable } : {}),
    ...(retryDelaysMs ? { retryDelaysMs } : {}),
  });
  return (
    <div data-testid="out">
      {handles.map((handle) => (
        <span key={handle} data-url={previews.url(handle) ?? ''}>{previews.render(handle, handle)}</span>
      ))}
    </div>
  );
}

const scope = { personId: 'dev-connor', day: '2026-09-21', timezone: 'America/New_York' };

beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  let next = 0;
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => { const url = `blob:${next += 1}`; created.push(url); return url; }),
    revokeObjectURL: vi.fn((url: string) => { revoked.push(url); }),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const blobApi = () => ({ fetchPreview: vi.fn().mockResolvedValue(new Blob(['<svg/>'], { type: 'image/svg+xml' })) });

describe('resolving authorized revision previews', () => {
  it('fetches each handle once and shows the bytes it got back', async () => {
    const api = blobApi();
    const view = render(<Harness handles={['deck.v1', 'deck.v2']} scope={scope} api={api} />);
    await waitFor(() => expect(screen.getAllByTestId('work-artifact-preview')).toHaveLength(2));

    expect(api.fetchPreview).toHaveBeenCalledTimes(2);
    expect(api.fetchPreview).toHaveBeenCalledWith('deck.v1', scope, expect.any(AbortSignal));
    const images = screen.getAllByRole('img');
    expect(images[0]).toHaveAttribute('src', expect.stringContaining('blob:'));
    expect(images.map((image) => image.getAttribute('alt'))).toEqual(['deck.v1', 'deck.v2']);

    // Re-rendering the same set asks the server for nothing more.
    view.rerender(<Harness handles={['deck.v2', 'deck.v1']} scope={scope} api={api} />);
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalledTimes(2));
  });

  it('loads a fetched preview eagerly — lazy never fired inside the pane and the slide stayed blank', async () => {
    render(<Harness handles={['deck.v1']} scope={scope} api={blobApi()} />);
    await waitFor(() => expect(screen.getByTestId('work-artifact-preview')).toBeInTheDocument());
    const image = screen.getByRole('img');
    expect(image).toHaveAttribute('loading', 'eager');
    expect(image).toHaveAttribute('src', expect.stringContaining('blob:'));
  });

  it('caps in the caller’s priority order, so what is on screen is never the handle cut', async () => {
    const api = blobApi();
    // 70 older handles that sort BEFORE the one on screen; the caller lists it first.
    const older = Array.from({ length: 70 }, (_, index) => `a-deck-${String(index).padStart(2, '0')}.v1`);
    render(<Harness handles={['z-deck.v2', ...older]} scope={scope} api={api} />);
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalledWith('z-deck.v2', scope, expect.any(AbortSignal)));
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalledTimes(MAX_CACHED_PREVIEWS));
  });

  it('revokes every object URL when the card leaves', async () => {
    const api = blobApi();
    const view = render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    await waitFor(() => expect(created).toHaveLength(1));
    view.unmount();
    expect(revoked).toEqual(created);
  });

  it('drops a previous person’s previews rather than showing them beside a new one', async () => {
    const api = blobApi();
    const view = render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    await waitFor(() => expect(created).toHaveLength(1));

    view.rerender(<Harness handles={['deck.v1']} scope={{ ...scope, personId: 'dev-carol' }} api={api} />);
    await waitFor(() => expect(revoked).toContain(created[0]));
    // Re-fetched under the new scope, which is the one that authorized it.
    await waitFor(() => expect(api.fetchPreview).toHaveBeenLastCalledWith(
      'deck.v1',
      { ...scope, personId: 'dev-carol' },
      expect.any(AbortSignal),
    ));
  });

  it('shows a loading skeleton while the fetch is still in flight, never "unavailable"', async () => {
    const api = { fetchPreview: vi.fn(() => new Promise<Blob>(() => {})) };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalled());

    const loading = await screen.findByTestId('work-artifact-preview-loading');
    expect(loading).toHaveAttribute('aria-label', 'Loading preview…');
    expect(loading).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.queryByTestId('work-artifact-preview-absent')).not.toBeInTheDocument();
    expect(screen.queryByTestId('work-artifact-preview-failed')).not.toBeInTheDocument();
    expect(screen.queryByText(/unavailable/i)).not.toBeInTheDocument();
  });

  it('draws no picture on a 404, and says the bytes are gone for good', async () => {
    const api = { fetchPreview: vi.fn().mockRejectedValue(new WorkGraphApiError('unavailable', 404)) };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalled());
    // No broken-image glyph and no grey rectangle: an absent deck looks absent.
    expect(screen.queryByTestId('work-artifact-preview')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(await screen.findByTestId('work-artifact-preview-absent')).toHaveTextContent(/no longer stored/i);
    // A 404 is a settled fact, not a fault worth retrying.
    expect(screen.queryByTestId('work-artifact-preview-retry')).not.toBeInTheDocument();
  });

  it('tells a network failure apart from a 404, and offers Retry', async () => {
    const api = { fetchPreview: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalled());
    expect(screen.queryByTestId('work-artifact-preview')).not.toBeInTheDocument();
    expect(screen.queryByTestId('work-artifact-preview-absent')).not.toBeInTheDocument();
    expect(await screen.findByTestId('work-artifact-preview-failed')).toHaveTextContent(/could not be loaded/i);
    expect(screen.getByTestId('work-artifact-preview-retry')).toBeInTheDocument();
  });

  it('also treats a 5xx as a failure worth retrying, not a verdict on the revision', async () => {
    const api = { fetchPreview: vi.fn().mockRejectedValue(new WorkGraphApiError('source-unavailable', 503)) };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    expect(await screen.findByTestId('work-artifact-preview-failed')).toBeInTheDocument();
  });

  it('Retry re-fetches the same handle and renders the image on success', async () => {
    const user = userEvent.setup();
    const api = {
      fetchPreview: vi.fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(new Blob(['<svg/>'], { type: 'image/svg+xml' })),
    };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    await screen.findByTestId('work-artifact-preview-failed');
    expect(api.fetchPreview).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('work-artifact-preview-retry'));

    await waitFor(() => expect(screen.getByTestId('work-artifact-preview')).toBeInTheDocument());
    expect(api.fetchPreview).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('work-artifact-preview-failed')).not.toBeInTheDocument();
  });
});

describe('batched preview requests', () => {
  const svg = () => new Blob(['<svg/>'], { type: 'image/svg+xml' });

  it('asks for a pane\'s previews in batches, the caller\'s first handles first', async () => {
    const fetchPreviews = vi.fn(async (handles: string[]) => handles.map((handle) => (handle === 'deck.v9'
      ? { handle, status: 'absent' as const }
      : { handle, status: 'ready' as const, blob: svg() })));
    const api = { fetchPreview: vi.fn(), fetchPreviews };
    const handles = ['deck.v9', ...Array.from({ length: 9 }, (_, index) => `deck.v1.slide-${index}`)];
    render(<Harness handles={handles} scope={scope} api={api as never} />);
    await waitFor(() => expect(screen.getAllByTestId('work-artifact-preview')).toHaveLength(9));

    expect(api.fetchPreview).not.toHaveBeenCalled();
    expect(fetchPreviews).toHaveBeenCalledTimes(2);
    // The first batch is the first six in the caller's order, not sorted.
    expect(fetchPreviews.mock.calls[0]![0]).toEqual(handles.slice(0, 6));
    expect(fetchPreviews.mock.calls[1]![0]).toEqual(handles.slice(6));
    expect(fetchPreviews.mock.calls[0]![1]).toEqual(scope);
  });

  it('marks a whole failed batch as worth a retry, and retries one handle at a time', async () => {
    const fetchPreviews = vi.fn().mockRejectedValue(new WorkGraphApiError('unavailable', 503));
    const api = { fetchPreview: vi.fn().mockResolvedValue(svg()), fetchPreviews };
    render(<Harness handles={['deck.v1']} scope={scope} api={api as never} />);
    const retry = await screen.findByRole('button', { name: /retry/i });
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId('work-artifact-preview')).toBeInTheDocument());
    expect(api.fetchPreview).toHaveBeenCalledWith('deck.v1', scope, undefined);
  });
});

describe('automatic retry of a failed preview (NFR #86)', () => {
  const svg = () => new Blob(['<svg/>'], { type: 'image/svg+xml' });
  const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

  it('retries on its own with backoff and draws the preview once the platform answers', async () => {
    const api = {
      fetchPreview: vi.fn()
        .mockRejectedValueOnce(new WorkGraphApiError('source-unavailable', 503))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(svg()),
    };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} retryDelaysMs={[10, 10, 10]} />);
    await waitFor(() => expect(screen.getByTestId('work-artifact-preview')).toBeInTheDocument());
    expect(api.fetchPreview).toHaveBeenCalledTimes(3);
  });

  it('is bounded: after the last delay it stays failed with Retry', async () => {
    const api = { fetchPreview: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} retryDelaysMs={[5, 5]} />);
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalledTimes(3));
    await sleep(40);
    expect(api.fetchPreview).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('work-artifact-preview-retry')).toBeInTheDocument();
  });

  it('asks again the moment the source is reachable again', async () => {
    const api = {
      fetchPreview: vi.fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(svg()),
    };
    const view = render(<Harness handles={['deck.v1']} scope={scope} api={api} reachable={false} retryDelaysMs={[]} />);
    await screen.findByTestId('work-artifact-preview-failed');
    await sleep(20);
    expect(api.fetchPreview).toHaveBeenCalledTimes(1);
    view.rerender(<Harness handles={['deck.v1']} scope={scope} api={api} reachable retryDelaysMs={[]} />);
    await waitFor(() => expect(screen.getByTestId('work-artifact-preview')).toBeInTheDocument());
    expect(api.fetchPreview).toHaveBeenCalledTimes(2);
  });

  it('never retries a 404', async () => {
    const api = { fetchPreview: vi.fn().mockRejectedValue(new WorkGraphApiError('not-found', 404)) };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} retryDelaysMs={[5, 5]} />);
    await screen.findByTestId('work-artifact-preview-absent');
    await sleep(30);
    expect(api.fetchPreview).toHaveBeenCalledTimes(1);
  });
});
