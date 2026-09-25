// The catalog page over a stubbed API. What is pinned: bursts collapse to
// their representative frame by default and expand on demand; the scene
// filter comes from the rows themselves; an empty catalog says how to fill it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

vi.mock('../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ idToken: 'tok', userId: 'dev-alice' }),
}));
vi.mock('../../hooks/useAuthedAttachmentSrc', () => ({
  useAuthedMediaSrc: () => (url: string) => url.includes('missing') ? null : `blob:${url}`,
}));

import { MemoryRouter } from 'react-router';
import { MediaCatalogPage as Page } from '../MediaCatalogPage';

/** A card links to its editor, so the page renders inside a router. */
const MediaCatalogPage = () => <MemoryRouter><Page /></MemoryRouter>;

const ID = (n: number) => n.toString(16).padStart(64, '0');
const row = (n: number, over: Record<string, unknown> = {}) => ({
  fileId: ID(n), root: '/v', path: `/v/trip/IMG_${n}.jpg`, relPath: `trip/IMG_${n}.jpg`, sizeBytes: 10, mimeType: 'image/jpeg', kind: 'image',
  width: 100, height: 100, capturedAt: '2026-09-14T12:00:00.000Z', modifiedAt: '2026-09-14T12:00:00.000Z', shotAt: '2026-09-14T12:00:00.000Z',
  cameraId: 'Sony ILCE-7M4', dhash: 'ffff0000ffff0000', burstId: 'burst-a', burstSize: 1, isRepresentative: true, imageId: `media-${ID(n)}`,
  scene: null, sceneConfidence: null, caption: null, catalogedAt: '2026-09-14T12:01:00.000Z', runId: 'r', ...over,
});

let items: Array<Record<string, unknown>> = [];
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ items, cursor: null }) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('MediaCatalogPage', () => {
  it('explains when a search has no matches', async () => {
    items = [row(1)];
    render(<MediaCatalogPage />);
    await screen.findByTestId('media-grid');
    fireEvent.change(screen.getByRole('textbox', { name: /Search paths/ }), { target: { value: 'no-such-photo' } });
    expect(screen.getByText('No matching media')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByTestId('media-grid')).toBeInTheDocument();
    expect(screen.queryByText('No matching media')).toBeNull();
  });

  it('labels missing and failed previews instead of showing blank tiles', async () => {
    items = [row(1, { imageId: null }), row(2, { imageId: 'missing' })];
    render(<MediaCatalogPage />);
    await screen.findByTestId('media-grid');
    expect(screen.getAllByText('Preview unavailable')).toHaveLength(2);
  });
  it('shows one frame per burst, badged with the count, and every frame on demand', async () => {
    items = [
      row(1, { burstId: 'burst-1', burstSize: 3, isRepresentative: false }),
      row(2, { burstId: 'burst-1', burstSize: 3, isRepresentative: true, scene: 'landscape' }),
      row(3, { burstId: 'burst-1', burstSize: 3, isRepresentative: false }),
      row(4, { scene: 'food' }),
    ];
    render(<MediaCatalogPage />);
    await waitFor(() => expect(screen.getByTestId('media-grid')).toBeTruthy());
    expect(screen.getAllByTestId(/^media-card-/)).toHaveLength(2);
    expect(screen.getByTestId('media-burst-badge').textContent).toBe('×3');

    fireEvent.click(screen.getByTestId('media-all-frames'));
    expect(screen.getAllByTestId(/^media-card-/)).toHaveLength(4);
  });

  it('filters by a scene the rows carry', async () => {
    items = [row(1, { scene: 'landscape' }), row(2, { scene: 'food' }), row(3)];
    render(<MediaCatalogPage />);
    await waitFor(() => expect(screen.getByTestId('media-grid')).toBeTruthy());
    fireEvent.click(screen.getByTestId('media-scene-food'));
    expect(screen.getAllByTestId(/^media-card-/)).toHaveLength(1);
    expect(screen.getByText('IMG_2.jpg')).toBeTruthy();
  });

  it('an empty catalog says how to fill it', async () => {
    items = [];
    render(<MediaCatalogPage />);
    await waitFor(() => expect(screen.getByTestId('media-walker-hint')).toBeTruthy());
    expect(screen.getByTestId('media-walker-hint').textContent).toContain('media-walker-host');
  });
});

describe('MediaCatalogPage → editor', () => {
  it('links each card to its photo editor', async () => {
    items = [row(7)];
    render(<MediaCatalogPage />);
    const link = await screen.findByRole('link', { name: 'Edit IMG_7.jpg' });
    expect(link).toHaveAttribute('href', `/media/${ID(7)}/edit`);
  });
});
