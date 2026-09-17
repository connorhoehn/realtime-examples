// Tests for the collapsible palette rail.
//
// NodePalette itself comes from ui-components and needs the editor's providers;
// what matters here is the rail's own contract — starts shut, remembers the
// choice, and survives a browser that refuses to store it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@connorhoehn/ui-components/pipelines', () => ({
  NodePalette: ({ disabledTypes }: { disabledTypes?: string[] }) => (
    <div data-testid="node-palette">{(disabledTypes ?? []).join(',')}</div>
  ),
}));

import PaletteRail from '../canvas/PaletteRail';

const STORAGE_KEY = 'pipelines.paletteOpen';

describe('PaletteRail', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('starts collapsed, so the canvas gets the width', () => {
    render(<PaletteRail />);
    expect(screen.getByTestId('palette-rail-collapsed')).toBeInTheDocument();
    expect(screen.queryByTestId('node-palette')).not.toBeInTheDocument();
  });

  it('opens on click and shows the palette', async () => {
    render(<PaletteRail />);
    await userEvent.click(screen.getByTestId('palette-rail-open'));
    expect(screen.getByTestId('node-palette')).toBeInTheDocument();
  });

  it('passes disabledTypes through when open', async () => {
    render(<PaletteRail disabledTypes={['trigger']} />);
    await userEvent.click(screen.getByTestId('palette-rail-open'));
    expect(screen.getByTestId('node-palette')).toHaveTextContent('trigger');
  });

  it('remembers that it was opened', async () => {
    const { unmount } = render(<PaletteRail />);
    await userEvent.click(screen.getByTestId('palette-rail-open'));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');
    unmount();
    render(<PaletteRail />);
    expect(screen.getByTestId('node-palette')).toBeInTheDocument();
  });

  it('remembers that it was closed again', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'true');
    render(<PaletteRail />);
    await userEvent.click(screen.getByTestId('palette-rail-close'));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('false');
    expect(screen.getByTestId('palette-rail-collapsed')).toBeInTheDocument();
  });

  it('tells the caller which way it went, so the canvas can re-fit', async () => {
    const onToggle = vi.fn();
    render(<PaletteRail onToggle={onToggle} />);
    await userEvent.click(screen.getByTestId('palette-rail-open'));
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it('still renders when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => render(<PaletteRail />)).not.toThrow();
    expect(screen.getByTestId('palette-rail-collapsed')).toBeInTheDocument();
  });
});
