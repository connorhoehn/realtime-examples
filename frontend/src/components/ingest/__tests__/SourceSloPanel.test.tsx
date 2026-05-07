// frontend/src/components/ingest/__tests__/SourceSloPanel.test.tsx
//
// Coverage for the per-source SLO panel (hub#2188). Verifies that the
// three KPI values (p95 latency, error rate, queue depth) render the
// last non-null point from the matching time series, and that the
// window-picker triggers a refetch via the hook (mocked).

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { SloWindow, SourceSloMetrics } from '../../../hooks/useSourceSloMetrics';

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'op',
    displayName: 'Op',
    userEmail: 'op@example.com',
    idToken: 'tok',
    onSignOut: () => {},
  }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

let metricsState: SourceSloMetrics | null;
let windowSeen: SloWindow = '1h';

vi.mock('../../../hooks/useSourceSloMetrics', () => ({
  useSourceSloMetrics: (_sourceId: string, w: SloWindow) => {
    windowSeen = w;
    return {
      metrics: metricsState,
      loading: false,
      error: null,
      refresh: vi.fn(async () => {}),
    };
  },
}));

import SourceSloPanel from '../SourceSloPanel';

beforeEach(() => {
  metricsState = null;
  windowSeen = '1h';
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPanel() {
  return render(
    <MemoryRouter>
      <SourceSloPanel sourceId="src-x" />
    </MemoryRouter>,
  );
}

function makeMetrics(over: Partial<SourceSloMetrics> = {}): SourceSloMetrics {
  const stamp = (i: number) => new Date(Date.now() - (5 - i) * 60_000).toISOString();
  return {
    sourceId: 'src-x',
    window: '1h',
    bucketSizeMs: 5 * 60 * 1000,
    latencyP95: [
      { at: stamp(0), value: null },
      { at: stamp(1), value: 200 },
      { at: stamp(2), value: 320 },
    ],
    errorRate: [
      { at: stamp(0), value: 0 },
      { at: stamp(1), value: 12.5 },
    ],
    queueDepth: [
      { at: stamp(0), value: 4 },
      { at: stamp(1), value: 7 },
    ],
    ...over,
  };
}

describe('SourceSloPanel', () => {
  test('renders the three KPI values from the most recent non-null sample', () => {
    metricsState = makeMetrics();
    renderPanel();
    expect(screen.getByTestId('slo-latency-value').textContent).toBe('320 ms');
    expect(screen.getByTestId('slo-error-rate-value').textContent).toBe('12.5%');
    expect(screen.getByTestId('slo-queue-depth-value').textContent).toBe('7');
  });

  test('renders em-dash when latency series has no non-null samples', () => {
    metricsState = makeMetrics({
      latencyP95: [
        { at: new Date().toISOString(), value: null },
      ],
    });
    renderPanel();
    expect(screen.getByTestId('slo-latency-value').textContent).toBe('—');
  });

  test('window picker change updates the requested window for the hook', () => {
    metricsState = makeMetrics();
    renderPanel();
    expect(windowSeen).toBe('1h');
    fireEvent.change(screen.getByTestId('slo-window-picker'), { target: { value: '24h' } });
    expect(windowSeen).toBe('24h');
  });
});
