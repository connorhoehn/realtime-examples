import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useArtifactPreviews } from '../previews';

const created: string[] = [];
const revoked: string[] = [];

function Harness({ handles, scope, api }: {
  handles: string[];
  scope: { personId: string; day: string; timezone: string };
  api: { fetchPreview: ReturnType<typeof vi.fn> };
}) {
  const previews = useArtifactPreviews(handles, { api: api as never, scope });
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

  it('draws no picture when a preview is unavailable, and says why instead', async () => {
    const api = { fetchPreview: vi.fn().mockRejectedValue(new Error('unavailable')) };
    render(<Harness handles={['deck.v1']} scope={scope} api={api} />);
    await waitFor(() => expect(api.fetchPreview).toHaveBeenCalled());
    // No broken-image glyph and no grey rectangle: an absent deck looks absent.
    expect(screen.queryByTestId('work-artifact-preview')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    // But the reader is told, because the renderer's own fallback is a bare
    // "Preview unavailable" that reads the same as a slow network.
    expect(await screen.findByTestId('work-artifact-preview-absent')).toHaveTextContent(/no longer stored/i);
  });
});
