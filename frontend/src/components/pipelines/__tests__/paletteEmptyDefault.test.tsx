// A brand-new pipeline shows "Pipeline must have exactly one Trigger node" in
// the rail and used to hide the palette — the only place to get a trigger from.
// Collapsed is the right default for reading an existing pipeline and the wrong
// one for the single case where there is nothing to read.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import PaletteRail from '../canvas/PaletteRail';

vi.mock('@connorhoehn/ui-components/pipelines', () => ({
  NodePalette: () => <div data-testid="node-palette-stub" />,
}));

beforeEach(() => window.localStorage.clear());

describe('PaletteRail default open state', () => {
  it('opens on an empty pipeline, where it is the only useful thing on screen', () => {
    render(<PaletteRail isEmptyPipeline />);
    expect(screen.getByTestId('palette-rail-expanded')).toBeTruthy();
  });

  it('stays collapsed on a pipeline that has steps to read', () => {
    render(<PaletteRail isEmptyPipeline={false} />);
    expect(screen.getByTestId('palette-rail-collapsed')).toBeTruthy();
  });

  it('stays collapsed when emptiness is unknown, e.g. still loading', () => {
    render(<PaletteRail />);
    expect(screen.getByTestId('palette-rail-collapsed')).toBeTruthy();
  });

  // An explicit choice outranks the heuristic in both directions.
  it('keeps a remembered "closed" even on an empty pipeline', () => {
    window.localStorage.setItem('pipelines.paletteOpen', 'false');
    render(<PaletteRail isEmptyPipeline />);
    expect(screen.getByTestId('palette-rail-collapsed')).toBeTruthy();
  });

  it('keeps a remembered "open" on a pipeline with steps', () => {
    window.localStorage.setItem('pipelines.paletteOpen', 'true');
    render(<PaletteRail isEmptyPipeline={false} />);
    expect(screen.getByTestId('palette-rail-expanded')).toBeTruthy();
  });
});
