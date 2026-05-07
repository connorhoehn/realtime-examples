// frontend/src/components/ingest/__tests__/SourceDetailPage.test.tsx
//
// Coverage for the SourceDetailPage save flow + dirty-state guard
// (hub#2185). Verifies: PUT body shape including the new
// pipelineByDocType field; dirty-state beforeunload guard; per-DocType
// override section add / remove flow.

import type { ReactNode } from 'react';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import type { IngestSource } from '../../../types/ingest';

// ---------------------------------------------------------------------------
// Mocks — must run before SUT import.
// ---------------------------------------------------------------------------

vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({
    userId: 'op-1',
    displayName: 'Op',
    userEmail: 'op@example.com',
    idToken: 'tok',
    onSignOut: () => {},
  }),
  IdentityProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../../../hooks/usePipelineDefs', () => ({
  usePipelineDefs: () => ({
    pipelines: [
      { id: 'pipe-1', name: 'Default Pipeline', status: 'published' },
      { id: 'pipe-2', name: 'Override Pipeline', status: 'published' },
    ],
    isLoading: false,
    error: null,
  }),
}));

vi.mock('../../../hooks/useDocumentTypes', () => ({
  useDocumentTypes: () => ({
    types: [
      { id: 'type-invoice', name: 'Invoice', fields: [], createdAt: '', updatedAt: '' },
      { id: 'type-contract', name: 'Contract', fields: [], createdAt: '', updatedAt: '' },
    ],
    createType: vi.fn(),
    updateType: vi.fn(),
    deleteType: vi.fn(),
    getType: vi.fn(),
    lastSync: null,
  }),
}));

import SourceDetailPage from '../SourceDetailPage';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SOURCE: IngestSource = {
  sourceId: 'src-1',
  name: 'Test Source',
  type: 'local',
  config: { rootPath: '/tmp/x' },
  syncSchedule: null,
  mappingRules: [],
  defaultPipelineId: 'pipe-1',
  status: 'active',
  lastSyncAt: null,
  lastSyncStats: null,
  createdAt: '2026-04-23T00:00:00.000Z',
  updatedAt: '2026-04-23T00:00:00.000Z',
};

let fetchSpy: ReturnType<typeof vi.spyOn>;
let putBody: Record<string, unknown> | null = null;

beforeEach(() => {
  putBody = null;
  fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
    const u = String(url);
    if (u.endsWith('/api/ingest/sources/src-1') && (init?.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify(SOURCE), { status: 200 });
    }
    if (u.endsWith('/api/ingest/sources/src-1') && init?.method === 'PUT') {
      putBody = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ ...SOURCE, ...putBody }), { status: 200 });
    }
    return new Response('not mocked', { status: 404 });
  });
});

afterEach(() => {
  fetchSpy.mockRestore();
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/ingest/sources/src-1']}>
      <Routes>
        <Route path="/ingest/sources/:id" element={<SourceDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SourceDetailPage — save flow', () => {
  test('saves via PUT with full body including pipelineByDocType', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Test Source')).toBeTruthy());

    // Enter edit mode.
    await act(async () => fireEvent.click(screen.getByText('Edit')));

    // Toggle the overrides section open and add an override row.
    await act(async () => fireEvent.click(screen.getByTestId('overrides-toggle')));
    await act(async () =>
      fireEvent.change(screen.getByTestId('overrides-add-type'), {
        target: { value: 'type-invoice' },
      }),
    );

    // Override the pipeline for that type.
    await act(async () =>
      fireEvent.change(screen.getByTestId('overrides-pipeline-type-invoice'), {
        target: { value: 'pipe-2' },
      }),
    );

    // Save.
    await act(async () => fireEvent.click(screen.getByText('Save Changes')));

    await waitFor(() => expect(putBody).not.toBeNull());
    expect(putBody!.defaultPipelineId).toBe('pipe-1');
    expect(putBody!.pipelineByDocType).toEqual({ 'type-invoice': 'pipe-2' });

    // Verify the PUT URL + method.
    const putCall = fetchSpy.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === 'PUT',
    );
    expect(putCall).toBeDefined();
    expect(String(putCall![0])).toMatch(/\/api\/ingest\/sources\/src-1$/);
  });

  test('overrides section: add then remove leaves an empty map', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Test Source')).toBeTruthy());

    await act(async () => fireEvent.click(screen.getByText('Edit')));
    await act(async () => fireEvent.click(screen.getByTestId('overrides-toggle')));
    await act(async () =>
      fireEvent.change(screen.getByTestId('overrides-add-type'), {
        target: { value: 'type-contract' },
      }),
    );

    expect(screen.getByTestId('overrides-pipeline-type-contract')).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByTestId('overrides-remove-type-contract')));
    expect(screen.queryByTestId('overrides-pipeline-type-contract')).toBeNull();

    await act(async () => fireEvent.click(screen.getByText('Save Changes')));
    await waitFor(() => expect(putBody).not.toBeNull());
    expect(putBody!.pipelineByDocType).toEqual({});
  });
});

describe('SourceDetailPage — dirty-state guard', () => {
  test('beforeunload fires while editing+dirty; cleared after save', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    renderPage();
    await waitFor(() => expect(screen.getByText('Test Source')).toBeTruthy());

    // Not editing → no listener wired.
    expect(addSpy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(false);

    await act(async () => fireEvent.click(screen.getByText('Edit')));
    // Editing but no changes → still not dirty.
    expect(addSpy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(false);

    // Make a change → becomes dirty → listener wired.
    await act(async () => fireEvent.click(screen.getByTestId('overrides-toggle')));
    await act(async () =>
      fireEvent.change(screen.getByTestId('overrides-add-type'), {
        target: { value: 'type-invoice' },
      }),
    );
    await waitFor(() =>
      expect(addSpy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(true),
    );

    // Save → no longer dirty → listener removed.
    await act(async () => fireEvent.click(screen.getByText('Save Changes')));
    await waitFor(() =>
      expect(removeSpy.mock.calls.some(([type]) => type === 'beforeunload')).toBe(true),
    );
  });
});
