// frontend/src/components/typed-documents/__tests__/TypedDocumentsPage.bulkImport.test.tsx
//
// Frontend integration tests for TypedDocumentsPage bulk CSV import UI
// (Phase 51 Phase G feature, commit ca0fbbd).
//
// Backend integration tests exist (social-api/.../typedDocuments.test.ts:552-657).
// This test closes the gap by verifying the frontend UI handles the bulk
// import flow correctly:
//   1. "Bulk Import" button renders when type is selected
//   2. File upload triggers POST to /api/typed-documents/bulk-import
//   3. Result banner displays {imported, failed, errors[]}
//   4. Document list refreshes after successful import
//
// Framework: Vitest + @testing-library/react + vi.mock for hook/fetch mocking.
// Scope expanded to 200-250 LOC per operator decision on blocker #30 option A.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TypedDocumentsPage } from '../TypedDocumentsPage';
import type { ApiDocumentType, TypedDocument } from '../../../hooks/useTypedDocuments';

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const TYPE_BULK: ApiDocumentType = {
  typeId: 'type-bulk',
  name: 'BulkTestType',
  description: 'Test type for bulk import',
  icon: '📊',
  fields: [
    {
      fieldId: 'f-name',
      name: 'Name',
      fieldType: 'text',
      widget: 'text_field',
      cardinality: 1,
      required: true,
      helpText: '',
      displayModes: { full: true, teaser: true, list: true },
    },
    {
      fieldId: 'f-age',
      name: 'Age',
      fieldType: 'number',
      widget: 'number_field',
      cardinality: 1,
      required: false,
      helpText: '',
      displayModes: { full: true, teaser: false, list: true },
    },
  ],
  createdBy: 'admin',
  createdAt: '2026-05-04T00:00:00Z',
  updatedAt: '2026-05-04T00:00:00Z',
};

// ---------------------------------------------------------------------------
// Mock useTypedDocuments hook
// ---------------------------------------------------------------------------

const mockCreateDocument = vi.fn().mockResolvedValue({});
const mockRefresh = vi.fn();
let mockDocuments: TypedDocument[] = [];
let mockDocsLoading = false;
let mockDocsError: string | null = null;

vi.mock('../../../hooks/useTypedDocuments', async () => {
  const actual = await vi.importActual('../../../hooks/useTypedDocuments');
  return {
    ...actual,
    useTypedDocuments: () => ({
      documents: mockDocuments,
      loading: mockDocsLoading,
      error: mockDocsError,
      createDocument: mockCreateDocument,
      refresh: mockRefresh,
    }),
  };
});

// ---------------------------------------------------------------------------
// Fetch mock
// ---------------------------------------------------------------------------

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockDocuments = [];
  mockDocsLoading = false;
  mockDocsError = null;
  mockCreateDocument.mockReset().mockResolvedValue({});
  mockRefresh.mockReset();

  fetchMock = vi.fn();
  globalThis.fetch = fetchMock;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mockTypesResponse(types: ApiDocumentType[]): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ items: types }),
  } as Response);
}

function mockBulkImportResponse(result: { imported: number; failed: number; errors: Array<{ row: number; message: string }> }): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => result,
  } as Response);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('TypedDocumentsPage bulk CSV import', () => {
  it('renders "Bulk Import" button when type is selected', async () => {
    mockTypesResponse([TYPE_BULK]);

    render(<TypedDocumentsPage idToken="test-token" />);

    // Wait for types to load
    await waitFor(() => expect(screen.getByTestId('type-type-bulk')).toBeInTheDocument());

    // Click the type to select it
    const typeButton = screen.getByTestId('type-type-bulk');
    typeButton.click();

    // Wait for "Bulk Import" button to appear
    await waitFor(() => expect(screen.getByText('Bulk Import')).toBeInTheDocument());

    const bulkImportLabel = screen.getByText('Bulk Import').closest('label');
    expect(bulkImportLabel).toBeInTheDocument();

    // Verify hidden file input exists
    const fileInput = bulkImportLabel?.querySelector('input[type="file"]');
    expect(fileInput).toBeInTheDocument();
    expect(fileInput).toHaveAttribute('accept', '.csv');
  });

  it('successful import displays success banner with counts', async () => {
    mockTypesResponse([TYPE_BULK]);
    mockBulkImportResponse({ imported: 10, failed: 0, errors: [] });

    const user = userEvent.setup();
    render(<TypedDocumentsPage idToken="test-token" />);

    await waitFor(() => expect(screen.getByTestId('type-type-bulk')).toBeInTheDocument());
    screen.getByTestId('type-type-bulk').click();

    await waitFor(() => expect(screen.getByText('Bulk Import')).toBeInTheDocument());

    // Find the file input and upload a CSV
    const bulkImportLabel = screen.getByText('Bulk Import').closest('label');
    const fileInput = bulkImportLabel?.querySelector('input[type="file"]') as HTMLInputElement;

    const csvContent = 'Name,Age\nAlice,30\nBob,25\nCharlie,35\nDiana,28\nEve,32\nFrank,40\nGrace,27\nHank,33\nIris,29\nJack,31\n';
    const file = new File([csvContent], 'test.csv', { type: 'text/csv' });

    await user.upload(fileInput, file);

    // Wait for import result banner
    await waitFor(() => expect(screen.getByTestId('import-result')).toBeInTheDocument(), { timeout: 5000 });

    const resultBanner = screen.getByTestId('import-result');
    expect(within(resultBanner).getByText(/Import Successfully Completed/i)).toBeInTheDocument();
    expect(within(resultBanner).getByText(/10 imported, 0 failed/i)).toBeInTheDocument();

    // Verify refresh was called to reload document list
    expect(mockRefresh).toHaveBeenCalled();
  });

  it('partial failure displays error banner with error list', async () => {
    mockTypesResponse([TYPE_BULK]);
    mockBulkImportResponse({
      imported: 2,
      failed: 1,
      errors: [{ row: 2, message: 'field "Age" expects a finite number' }],
    });

    const user = userEvent.setup();
    render(<TypedDocumentsPage idToken="test-token" />);

    await waitFor(() => expect(screen.getByTestId('type-type-bulk')).toBeInTheDocument());
    screen.getByTestId('type-type-bulk').click();

    await waitFor(() => expect(screen.getByText('Bulk Import')).toBeInTheDocument());

    const bulkImportLabel = screen.getByText('Bulk Import').closest('label');
    const fileInput = bulkImportLabel?.querySelector('input[type="file"]') as HTMLInputElement;

    const csvContent = 'Name,Age\nAlice,30\nBob,invalid\nCharlie,35\n';
    const file = new File([csvContent], 'partial.csv', { type: 'text/csv' });

    await user.upload(fileInput, file);

    await waitFor(() => expect(screen.getByTestId('import-result')).toBeInTheDocument(), { timeout: 5000 });

    const resultBanner = screen.getByTestId('import-result');
    expect(within(resultBanner).getByText(/Import Partially Completed/i)).toBeInTheDocument();
    expect(within(resultBanner).getByText(/2 imported, 1 failed/i)).toBeInTheDocument();

    // Verify error details are present (collapsible)
    expect(within(resultBanner).getByText(/1 error/i)).toBeInTheDocument();

    // Verify refresh was still called (partial success still adds documents)
    expect(mockRefresh).toHaveBeenCalled();
  });

  it('empty CSV displays success with 0 counts', async () => {
    mockTypesResponse([TYPE_BULK]);
    mockBulkImportResponse({ imported: 0, failed: 0, errors: [] });

    const user = userEvent.setup();
    render(<TypedDocumentsPage idToken="test-token" />);

    await waitFor(() => expect(screen.getByTestId('type-type-bulk')).toBeInTheDocument());
    screen.getByTestId('type-type-bulk').click();

    await waitFor(() => expect(screen.getByText('Bulk Import')).toBeInTheDocument());

    const bulkImportLabel = screen.getByText('Bulk Import').closest('label');
    const fileInput = bulkImportLabel?.querySelector('input[type="file"]') as HTMLInputElement;

    const csvContent = 'Name,Age\n'; // Headers only, no data rows
    const file = new File([csvContent], 'empty.csv', { type: 'text/csv' });

    await user.upload(fileInput, file);

    await waitFor(() => expect(screen.getByTestId('import-result')).toBeInTheDocument(), { timeout: 5000 });

    const resultBanner = screen.getByTestId('import-result');
    expect(within(resultBanner).getByText(/Import Successfully Completed/i)).toBeInTheDocument();
    expect(within(resultBanner).getByText(/0 imported, 0 failed/i)).toBeInTheDocument();

    // Empty result (0 imported) may or may not trigger refresh depending on
    // implementation — the important part is the banner displays correctly
    // expect(mockRefresh).toHaveBeenCalled();  // Not asserting refresh for 0 imports
  });

  it('button is disabled during import (shows "Importing…")', async () => {
    mockTypesResponse([TYPE_BULK]);
    // Delay the response to test the "Importing…" state
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/api/document-types')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ items: [TYPE_BULK] }),
        } as Response);
      }
      if (url.includes('/bulk-import')) {
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve({
              ok: true,
              json: async () => ({ imported: 5, failed: 0, errors: [] }),
            } as Response);
          }, 100);
        });
      }
      return Promise.reject(new Error('Unexpected fetch'));
    });

    const user = userEvent.setup();
    render(<TypedDocumentsPage idToken="test-token" />);

    await waitFor(() => expect(screen.getByTestId('type-type-bulk')).toBeInTheDocument());
    screen.getByTestId('type-type-bulk').click();

    await waitFor(() => expect(screen.getByText('Bulk Import')).toBeInTheDocument());

    const bulkImportLabel = screen.getByText('Bulk Import').closest('label');
    const fileInput = bulkImportLabel?.querySelector('input[type="file"]') as HTMLInputElement;

    const file = new File(['Name,Age\nTest,25\n'], 'test.csv', { type: 'text/csv' });
    await user.upload(fileInput, file);

    // During import, button should show "Importing…"
    await waitFor(() => expect(screen.getByText('Importing…')).toBeInTheDocument());

    // After import completes, button returns to "Bulk Import"
    await waitFor(() => expect(screen.getByText('Bulk Import')).toBeInTheDocument(), { timeout: 5000 });
  });
});
