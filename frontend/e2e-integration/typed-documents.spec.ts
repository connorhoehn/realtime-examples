import { test, expect, type Page } from '@playwright/test';

// ----------------------------------------------------------------------------
// Integration test: TypedDocuments server-side persistence (Phase 51)
//
// Prerequisites:
//   - platform-api running on http://localhost:3001 with DDB-local
//   - Frontend dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true in frontend/.env
//
// This test creates a DocumentType via API, navigates to the TypedDocuments
// page, fills the auto-generated form, submits, and verifies server-side
// persistence (refresh + API fetch).
// ----------------------------------------------------------------------------

const API_BASE = 'http://localhost:3001/api';

async function healthCheckPlatformApi(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/rooms`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

interface DocumentTypeField {
  fieldId: string;
  name: string;
  fieldType: 'text' | 'long_text' | 'number' | 'date' | 'boolean' | 'enum' | 'reference';
  widget: string;
  cardinality: 1 | 'unlimited';
  required: boolean;
  helpText: string;
  validation?: {
    min?: number;
    max?: number;
    pattern?: string;
    mustBeChecked?: boolean;
  };
  options?: string[];
  referenceTypeId?: string;
}

interface DocumentType {
  typeId: string;
  name: string;
  description: string;
  icon: string;
  fields: DocumentTypeField[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

async function createDocumentType(type: DocumentType): Promise<void> {
  const response = await fetch(`${API_BASE}/document-types`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(type),
  });
  if (!response.ok) {
    throw new Error(`Failed to create DocumentType: ${response.status} ${await response.text()}`);
  }
}

async function deleteDocumentType(typeId: string): Promise<void> {
  const response = await fetch(`${API_BASE}/document-types/${typeId}`, {
    method: 'DELETE',
  });
  if (!response.ok && response.status !== 404) {
    console.warn(`Failed to delete DocumentType ${typeId}: ${response.status}`);
  }
}

async function listTypedDocuments(typeId: string): Promise<unknown[]> {
  const response = await fetch(`${API_BASE}/typed-documents?typeId=${typeId}`);
  if (!response.ok) {
    throw new Error(`Failed to list TypedDocuments: ${response.status}`);
  }
  const data = await response.json();
  return data.documents ?? [];
}

async function deleteTypedDocument(documentId: string): Promise<void> {
  const response = await fetch(`${API_BASE}/typed-documents/${documentId}`, {
    method: 'DELETE',
  });
  if (!response.ok && response.status !== 404) {
    console.warn(`Failed to delete TypedDocument ${documentId}: ${response.status}`);
  }
}

test.describe('TypedDocuments integration', () => {
  const testTypeId = 'e2e-test-type-typed-docs';
  const now = new Date().toISOString();

  test.beforeAll(async () => {
    const platformApiReachable = await healthCheckPlatformApi();
    if (!platformApiReachable) {
      throw new Error(
        'platform-api is not reachable on http://localhost:3001 — start it before running integration tests',
      );
    }
  });

  test.beforeEach(async () => {
    // Cleanup: delete test type and any documents from previous runs
    await deleteDocumentType(testTypeId);
    const docs = await listTypedDocuments(testTypeId);
    for (const doc of docs) {
      await deleteTypedDocument((doc as { documentId: string }).documentId);
    }

    // Create test DocumentType with 3 fields: text (required), number, boolean
    const testType: DocumentType = {
      typeId: testTypeId,
      name: 'E2E Test Form',
      description: 'Test type for e2e integration test',
      icon: '📝',
      fields: [
        {
          fieldId: 'title',
          name: 'Title',
          fieldType: 'text',
          widget: 'text_field',
          cardinality: 1,
          required: true,
          helpText: 'Document title',
        },
        {
          fieldId: 'priority',
          name: 'Priority',
          fieldType: 'number',
          widget: 'number_input',
          cardinality: 1,
          required: false,
          helpText: 'Priority level',
          validation: { min: 1, max: 5 },
        },
        {
          fieldId: 'completed',
          name: 'Completed',
          fieldType: 'boolean',
          widget: 'checkbox',
          cardinality: 1,
          required: false,
          helpText: 'Is this task completed?',
        },
      ],
      createdBy: 'e2e-test',
      createdAt: now,
      updatedAt: now,
    };

    await createDocumentType(testType);
  });

  test.afterEach(async () => {
    // Cleanup after test
    await deleteDocumentType(testTypeId);
    const docs = await listTypedDocuments(testTypeId);
    for (const doc of docs) {
      await deleteTypedDocument((doc as { documentId: string }).documentId);
    }
  });

  test('create TypedDocument via auto-form → verify server persistence', async ({ page }) => {
    // Suppress expected errors
    page.on('pageerror', (err) => {
      if (/WebSocket|NetworkError/i.test(err.message)) return;
      console.warn('[e2e-integration/typed-documents] pageerror:', err.message);
    });

    // Step 1: Navigate to TypedDocuments page
    await page.goto('/typed-documents');
    await expect(page).toHaveURL(/\/typed-documents$/);

    // Step 2: Wait for page to load and select test type from dropdown
    // The page should have a type selector dropdown
    const typeSelect = page.locator('select').filter({ hasText: /Select.*type|Choose.*type/i }).or(
      page.locator('select[name="typeId"]'),
    ).or(
      page.locator('select').first(),
    );

    await typeSelect.waitFor({ state: 'visible', timeout: 5_000 });
    await typeSelect.selectOption({ label: 'E2E Test Form' });

    // Step 3: Wait for auto-generated form to appear
    // The form should render fields based on the DocumentType schema
    await page.waitForSelector('input[name="title"]', { timeout: 5_000 });

    // Step 4: Fill the form
    await page.locator('input[name="title"]').fill('Test Document Title');
    await page.locator('input[name="priority"]').fill('3');
    await page.locator('input[name="completed"]').check();

    // Step 5: Submit the form
    const submitBtn = page.getByRole('button', { name: /Submit|Create|Save/i });
    await submitBtn.click();

    // Step 6: Verify success message appears
    await expect(page.locator('text=/Created successfully|Success|Saved/i')).toBeVisible({
      timeout: 10_000,
    });

    // Step 7: Verify the document appears in the list on the same page
    // The page should show a list of created documents below the form
    await expect(page.locator('text=/Test Document Title/i')).toBeVisible({ timeout: 5_000 });

    // Step 8: Refresh page and verify persistence
    await page.reload();
    await page.waitForLoadState('networkidle');

    // Re-select the type (might be needed after refresh)
    const typeSelectAfterRefresh = page.locator('select').filter({ hasText: /Select.*type|Choose.*type/i }).or(
      page.locator('select[name="typeId"]'),
    ).or(
      page.locator('select').first(),
    );
    await typeSelectAfterRefresh.selectOption({ label: 'E2E Test Form' });

    // Document should still be visible in the list
    await expect(page.locator('text=/Test Document Title/i')).toBeVisible({ timeout: 5_000 });

    // Step 9: Verify via API that document exists in DDB
    const docs = await listTypedDocuments(testTypeId);
    expect(docs.length).toBeGreaterThan(0);

    const doc = docs[0] as {
      documentId: string;
      typeId: string;
      values: Record<string, unknown>;
    };
    expect(doc.typeId).toBe(testTypeId);
    expect(doc.values.title).toBe('Test Document Title');
    expect(doc.values.priority).toBe(3);
    expect(doc.values.completed).toBe(true);
  });

  test('form validation prevents submission with missing required field', async ({ page }) => {
    page.on('pageerror', (err) => {
      if (/WebSocket|NetworkError/i.test(err.message)) return;
      console.warn('[e2e-integration/typed-documents] pageerror:', err.message);
    });

    await page.goto('/typed-documents');
    await expect(page).toHaveURL(/\/typed-documents$/);

    // Select test type
    const typeSelect = page.locator('select').filter({ hasText: /Select.*type|Choose.*type/i }).or(
      page.locator('select[name="typeId"]'),
    ).or(
      page.locator('select').first(),
    );
    await typeSelect.waitFor({ state: 'visible', timeout: 5_000 });
    await typeSelect.selectOption({ label: 'E2E Test Form' });

    // Wait for form
    await page.waitForSelector('input[name="title"]', { timeout: 5_000 });

    // Try to submit without filling required "title" field
    const submitBtn = page.getByRole('button', { name: /Submit|Create|Save/i });
    await submitBtn.click();

    // Verify error message appears (browser native validation or custom error)
    // HTML5 required attribute should prevent submission, or app shows error
    const titleInput = page.locator('input[name="title"]');
    await expect(titleInput).toBeFocused({ timeout: 2_000 });

    // Verify no document was created
    const docs = await listTypedDocuments(testTypeId);
    expect(docs.length).toBe(0);
  });

  test('form respects number field validation (min/max)', async ({ page }) => {
    page.on('pageerror', (err) => {
      if (/WebSocket|NetworkError/i.test(err.message)) return;
      console.warn('[e2e-integration/typed-documents] pageerror:', err.message);
    });

    await page.goto('/typed-documents');

    const typeSelect = page.locator('select').filter({ hasText: /Select.*type|Choose.*type/i }).or(
      page.locator('select[name="typeId"]'),
    ).or(
      page.locator('select').first(),
    );
    await typeSelect.waitFor({ state: 'visible', timeout: 5_000 });
    await typeSelect.selectOption({ label: 'E2E Test Form' });

    await page.waitForSelector('input[name="title"]', { timeout: 5_000 });

    // Fill required field
    await page.locator('input[name="title"]').fill('Test Min/Max');

    // Try to enter invalid number (below min=1)
    await page.locator('input[name="priority"]').fill('0');

    const submitBtn = page.getByRole('button', { name: /Submit|Create|Save/i });
    await submitBtn.click();

    // Expect either HTML5 validation error or app error message
    // If validation is client-side, submission should be blocked
    // If validation is server-side, we should see an error message
    const errorMsg = page.locator('text=/invalid|error|min.*1|must be at least/i');

    // Wait briefly to see if error appears (may not if HTML5 validation blocks)
    const errorVisible = await errorMsg.isVisible({ timeout: 2_000 }).catch(() => false);

    if (!errorVisible) {
      // HTML5 validation likely blocked submission
      // Verify no document was created
      const docs = await listTypedDocuments(testTypeId);
      expect(docs.length).toBe(0);
    } else {
      // Server-side error message appeared
      await expect(errorMsg).toBeVisible();
    }
  });
});
