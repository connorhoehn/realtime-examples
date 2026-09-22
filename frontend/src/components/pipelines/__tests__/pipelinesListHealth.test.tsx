// frontend/src/components/pipelines/__tests__/pipelinesListHealth.test.tsx
//
// The pipelines list as a person uses it: can I see which one is broken, can
// I narrow to just those, and can I fix the reason a draft's Run button is
// dead without leaving the page?
//
// Three specific regressions are pinned here:
//
//   1. The list showed nothing at all about runs. Its own header comment said
//      "Phase 1: no real run data yet, so runs-today is always 'never run'".
//   2. Run was disabled on every draft and the only explanation was a `title`
//      tooltip; the only publish path was selection mode → bulk publish.
//   3. `/pipelines/dlq` was a live route with no link anywhere in the app.

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import type { ReactNode } from 'react';
import type { PipelineRun, RunStatus } from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Context + transport mocks (must precede the SUT import)
// ---------------------------------------------------------------------------

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'test-user',
    displayName: 'Test User',
    userEmail: 'test@example.com',
    idToken: 'test-token',
    onSignOut: () => {},
  }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../../../contexts/PresenceContext', () => ({
  usePresenceContext: () => ({ presenceUsers: [], currentClientId: 'test-user', setTyping: () => {} }),
  PresenceProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../../../contexts/WebSocketContext', () => ({
  useWebSocketContext: () => ({
    connectionState: 'connected',
    sendMessage: () => {},
    onMessage: () => () => {},
    ws: null,
    clientId: 'test-user',
    sessionToken: 'test-session',
  }),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const runsByPipeline = new Map<string, PipelineRun[]>();
vi.mock('../../../api/pipelineRuns', () => ({
  listPipelineRuns: (id: string) => Promise.resolve({ runs: runsByPipeline.get(id) ?? [] }),
}));
vi.mock('../../../api/rateLimitGate', () => ({
  isRateLimited: () => false,
  throwIfRateLimited: () => {},
  checkResponseForRateLimit: () => {},
}));

// `publishPipeline` has to be steerable per-test: the blocked-publish path is
// one of the behaviours under test.
const publishOutcome = { mode: 'ok' as 'ok' | 'blocked' | 'error' };

vi.mock('../persistence/pipelineStorageRemote', async () => {
  const local = await import('../persistence/pipelineStorage');
  class PublishBlockedError extends Error {}
  return {
    listPipelines: () => Promise.resolve(local.listPipelines()),
    listPipelinesFull: () =>
      Promise.resolve(
        local.listPipelines()
          .map((e) => local.loadPipeline(e.id))
          .filter((d): d is NonNullable<typeof d> => d !== null),
      ),
    PublishBlockedError,
    loadPipeline: (id: string) => Promise.resolve(local.loadPipeline(id)),
    savePipeline: (def: Parameters<typeof local.savePipeline>[0]) => {
      local.savePipeline(def);
      return Promise.resolve(def);
    },
    deletePipeline: (id: string) => Promise.resolve(local.deletePipeline(id)),
    publishPipeline: (id: string) => {
      if (publishOutcome.mode === 'blocked') {
        return Promise.reject(new PublishBlockedError('prompt is empty'));
      }
      if (publishOutcome.mode === 'error') return Promise.reject(new Error('server said no'));
      return Promise.resolve(local.publishPipeline(id));
    },
    createPipeline: (...args: Parameters<typeof local.createPipeline>) =>
      Promise.resolve(local.createPipeline(...args)),
  };
});

import PipelinesPage, { parseHealthParam } from '../PipelinesPage';
import { ToastProvider } from '@connorhoehn/ui-components';
import { createPipeline, loadPipeline, savePipeline } from '../persistence/pipelineStorage';
import { __resetPipelineHealthCache } from '../hooks/usePipelineHealth';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let seq = 0;
function makeRun(pipelineId: string, status: RunStatus, startedAt: string): PipelineRun {
  seq += 1;
  return {
    id: `run-${seq}`,
    pipelineId,
    pipelineVersion: 1,
    status,
    triggeredBy: { triggerType: 'manual', userId: 'u', payload: {} },
    ownerNodeId: 'node-1',
    startedAt,
    currentStepIds: [],
    steps: {},
    context: {},
  } as PipelineRun;
}

/** A published pipeline whose latest run failed. */
function seedFailing(name: string): string {
  const def = createPipeline({ name, createdBy: 'test-user' });
  def.status = 'published';
  savePipeline(def);
  runsByPipeline.set(def.id, [makeRun(def.id, 'failed', '2026-01-05T00:00:00.000Z')]);
  return def.id;
}

/** A published pipeline whose latest run passed. */
function seedPassing(name: string): string {
  const def = createPipeline({ name, createdBy: 'test-user' });
  def.status = 'published';
  savePipeline(def);
  runsByPipeline.set(def.id, [makeRun(def.id, 'completed', '2026-01-04T00:00:00.000Z')]);
  return def.id;
}

/** A draft that has never run. */
function seedDraft(name: string): string {
  const def = createPipeline({ name, createdBy: 'test-user' });
  savePipeline(def);
  runsByPipeline.set(def.id, []);
  return def.id;
}

async function renderPage(initialEntry = '/pipelines') {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ToastProvider>
          <Routes>
            <Route path="/pipelines" element={<PipelinesPage />} />
            <Route path="/pipelines/dlq" element={<div data-testid="navigated-to-dlq" />} />
            <Route path="/pipelines/runs" element={<div data-testid="navigated-to-all-runs" />} />
            <Route path="/pipelines/:id" element={<div data-testid="navigated-to-editor" />} />
            <Route path="/pipelines/:id/runs" element={<div data-testid="navigated-to-runs" />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
  });
}

beforeEach(() => {
  seq = 0;
  localStorage.clear();
  runsByPipeline.clear();
  publishOutcome.mode = 'ok';
  __resetPipelineHealthCache();
});

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

describe('parseHealthParam', () => {
  test('missing, empty and all-garbage params are all "no filter"', () => {
    expect(parseHealthParam(null)).toBeNull();
    expect(parseHealthParam('')).toBeNull();
    expect(parseHealthParam('bogus,nonsense')).toBeNull();
  });

  test('unknown is not selectable — it describes the probe, not the pipeline', () => {
    expect(parseHealthParam('unknown')).toBeNull();
  });

  test('keeps the recognised keys and drops the rest', () => {
    expect(Array.from(parseHealthParam('failed,bogus,ok')!)).toEqual(['failed', 'ok']);
  });
});

// ---------------------------------------------------------------------------
// The last-run column
// ---------------------------------------------------------------------------

describe('pipelines list — last-run column', () => {
  test('a failing pipeline is visible as failing without opening it', async () => {
    const bad = seedFailing('Nightly invoice sync');
    seedPassing('Weekly digest');
    await renderPage();

    await waitFor(() => {
      expect(within(screen.getByTestId(`pipeline-health-${bad}`)).getByText('Failed'))
        .toBeInTheDocument();
    });
  });

  test('a passing pipeline reads as passing', async () => {
    const good = seedPassing('Weekly digest');
    await renderPage();
    await waitFor(() => {
      expect(within(screen.getByTestId(`pipeline-health-${good}`)).getByText('Passed'))
        .toBeInTheDocument();
    });
  });

  test('a pipeline with no runs says "Never run", not a blank cell', async () => {
    const draft = seedDraft('Untouched');
    await renderPage();
    await waitFor(() => {
      expect(within(screen.getByTestId(`pipeline-health-${draft}`)).getByText('Never run'))
        .toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// The health filter
// ---------------------------------------------------------------------------

describe('pipelines list — health filter', () => {
  test('the Failing chip narrows the list to the broken pipelines', async () => {
    const bad = seedFailing('Nightly invoice sync');
    const good = seedPassing('Weekly digest');
    await renderPage();

    await waitFor(() => {
      expect(within(screen.getByTestId(`pipeline-health-${bad}`)).getByText('Failed'))
        .toBeInTheDocument();
    });

    await act(async () => { fireEvent.click(screen.getByTestId('health-chip-failed')); });

    expect(screen.getByTestId(`pipeline-card-${bad}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`pipeline-card-${good}`)).not.toBeInTheDocument();
  });

  test('the filter round-trips through ?health= so the view is shareable', async () => {
    const bad = seedFailing('Nightly invoice sync');
    const good = seedPassing('Weekly digest');
    await renderPage('/pipelines?health=failed');

    await waitFor(() => {
      expect(screen.queryByTestId(`pipeline-card-${good}`)).not.toBeInTheDocument();
    });
    expect(screen.getByTestId(`pipeline-card-${bad}`)).toBeInTheDocument();
  });

  test('filtering everything out offers a way back rather than a dead end', async () => {
    seedPassing('Weekly digest');
    await renderPage();
    await act(async () => { fireEvent.click(screen.getByTestId('health-chip-failed')); });

    const empty = screen.getByTestId('filtered-empty');
    expect(empty).toBeInTheDocument();

    await act(async () => { fireEvent.click(within(empty).getByText('Clear filters')); });
    expect(screen.queryByTestId('filtered-empty')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// The Run button that used to lie
// ---------------------------------------------------------------------------

describe('pipelines list — Run and Publish', () => {
  test('Run is disabled on a draft and a Publish button sits beside it', async () => {
    // The old row disabled Run and explained itself only in a `title=`
    // tooltip, with no publish affordance anywhere on the page outside
    // selection mode. A disabled control whose precondition is unreachable
    // from the same screen is a dead end.
    const draft = seedDraft('Half-built thing');
    await renderPage();

    const runBtn = screen.getByTestId(`run-pipeline-${draft}`) as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
    expect(screen.getByTestId(`publish-pipeline-${draft}`)).toBeInTheDocument();
  });

  test('a published pipeline can run and shows no Publish button', async () => {
    const pub = seedPassing('Weekly digest');
    await renderPage();

    expect((screen.getByTestId(`run-pipeline-${pub}`) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId(`publish-pipeline-${pub}`)).not.toBeInTheDocument();
  });

  test('the row Publish button actually publishes, and Run comes alive', async () => {
    const draft = seedDraft('Half-built thing');
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`publish-pipeline-${draft}`));
    });

    expect(loadPipeline(draft)?.status).toBe('published');
    await waitFor(() => {
      expect((screen.getByTestId(`run-pipeline-${draft}`) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  test('a publish blocked by validation names the pipeline and opens the editor', async () => {
    // The bulk bar reported this as a bare count ("blocked 1 with validation
    // errors") and left the user with nowhere to go. The editor is the only
    // surface that shows which rule broke.
    publishOutcome.mode = 'blocked';
    const draft = seedDraft('Half-built thing');
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`publish-pipeline-${draft}`));
    });

    expect(screen.getByText(/Half-built thing.*validation errors/i)).toBeInTheDocument();
    expect(screen.getByTestId('navigated-to-editor')).toBeInTheDocument();
  });

  test('a publish that fails for another reason surfaces the error, not silence', async () => {
    publishOutcome.mode = 'error';
    const draft = seedDraft('Half-built thing');
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`publish-pipeline-${draft}`));
    });

    expect(screen.getByText(/server said no/i)).toBeInTheDocument();
    expect(loadPipeline(draft)?.status).toBe('draft');
  });
});

// ---------------------------------------------------------------------------
// Reachability
// ---------------------------------------------------------------------------

describe('pipelines list — navigation', () => {
  test('the dead-letter queue is reachable by clicking', async () => {
    // `/pipelines/dlq` had a registered route, a fully-wired inspector, and
    // no link anywhere in the app.
    seedPassing('Weekly digest');
    await renderPage();
    await act(async () => { fireEvent.click(screen.getByTestId('dlq-btn')); });
    expect(screen.getByTestId('navigated-to-dlq')).toBeInTheDocument();
  });

  test('the cross-pipeline runs page is reachable from the list', async () => {
    seedPassing('Weekly digest');
    await renderPage();
    await act(async () => { fireEvent.click(screen.getByTestId('all-runs-btn')); });
    expect(screen.getByTestId('navigated-to-all-runs')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

describe('pipelines list — sorting', () => {
  test('sorting by Last run puts the broken pipelines first', async () => {
    const good = seedPassing('AAA passing');
    const bad = seedFailing('ZZZ failing');
    await renderPage();

    await waitFor(() => {
      expect(within(screen.getByTestId(`pipeline-health-${bad}`)).getByText('Failed'))
        .toBeInTheDocument();
    });

    await act(async () => { fireEvent.click(screen.getByTestId('pipeline-sort-lastrun')); });

    const ids = Array.from(
      screen.getByTestId('pipeline-grid').querySelectorAll('[data-testid^="pipeline-card-"]'),
    ).map((el) => el.getAttribute('data-testid'));
    expect(ids[0]).toBe(`pipeline-card-${bad}`);
    expect(ids[1]).toBe(`pipeline-card-${good}`);
  });

  test('clicking the Name header sorts A-Z, and again Z-A', async () => {
    seedPassing('Alpha');
    seedPassing('Zulu');
    await renderPage();

    const names = () => Array.from(
      screen.getByTestId('pipeline-grid').querySelectorAll('[data-testid^="pipeline-name-"]'),
    ).map((el) => el.textContent);

    await act(async () => { fireEvent.click(screen.getByTestId('pipeline-sort-name')); });
    expect(names()).toEqual(['Alpha', 'Zulu']);

    await act(async () => { fireEvent.click(screen.getByTestId('pipeline-sort-name')); });
    expect(names()).toEqual(['Zulu', 'Alpha']);
  });
});
