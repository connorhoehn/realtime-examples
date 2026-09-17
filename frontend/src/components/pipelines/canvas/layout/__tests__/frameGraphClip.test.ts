import { describe, it, expect, vi } from 'vitest';
import { frameGraph, FRAME_MIN_ZOOM } from '../frameGraph';

function ports(zoomAfterFit: number) {
  return {
    fitView: vi.fn(),
    getViewport: vi.fn(() => ({ x: 0, y: 0, zoom: zoomAfterFit })),
    setViewport: vi.fn(),
  };
}

describe('frameGraph — reporting a clipped view', () => {
  it('reports clipped when the graph could not fit at a readable zoom', async () => {
    vi.useFakeTimers();
    const onFramed = vi.fn();
    frameGraph(ports(FRAME_MIN_ZOOM), { minX: 0, minY: 0 }, { onFramed });
    vi.runAllTimers();
    vi.useRealTimers();
    expect(onFramed).toHaveBeenCalledWith(expect.objectContaining({ clipped: true }));
  });

  it('reports not clipped when the whole graph fitted', () => {
    vi.useFakeTimers();
    const onFramed = vi.fn();
    frameGraph(ports(0.9), { minX: 0, minY: 0 }, { onFramed });
    vi.runAllTimers();
    vi.useRealTimers();
    expect(onFramed).toHaveBeenCalledWith(expect.objectContaining({ clipped: false }));
  });

  it('still anchors the top-left when clipped', () => {
    vi.useFakeTimers();
    const p = ports(FRAME_MIN_ZOOM);
    frameGraph(p, { minX: 100, minY: 50 }, {});
    vi.runAllTimers();
    vi.useRealTimers();
    expect(p.setViewport).toHaveBeenCalled();
  });

  it('does not move the viewport when everything fitted', () => {
    vi.useFakeTimers();
    const p = ports(0.9);
    frameGraph(p, { minX: 0, minY: 0 }, {});
    vi.runAllTimers();
    vi.useRealTimers();
    expect(p.setViewport).not.toHaveBeenCalled();
  });
});
