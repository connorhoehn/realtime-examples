// frontend/e2e/documents-remote-types.spec.ts
//
// GATE: the /documents "+ New Document" type picker must read from
// platform-api, not localStorage.
//
// The bug this locks down (operator report 2026-08-24, "I can no longer see
// document templates and all that jazz"): NewDocumentModal read types ONLY
// from localStorage, while the doc-types wizard merely dual-wrote to the
// server as a fire-and-forget shadow. Any browser-state loss then rendered
// "No document types defined yet" even while GET /api/document-types
// returned rows. The tests below run with a COLD localStorage — captured at
// document-start, same technique as pipeline-runs-remote.spec.ts — so the
// only place the picker can possibly get its types from is the server.
//
// The dev-stack document-types table is GLOBAL (no per-user filter), so all
// assertions are scoped to uniquely-named types seeded by this spec, and the
// spec deletes them afterwards.

import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { PLATFORM_API, tolerateBackendErrors } from './helpers/pipelines';
import { mockEmptyDocumentTypesApi, uniqueTypeName } from './helpers/documentTypes';

// ---------------------------------------------------------------------------
// Cold-cache instrumentation (pipeline-runs-remote.spec.ts pattern)
// ---------------------------------------------------------------------------

async function assertColdCacheAtBoot(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __lsAtBoot?: number };
    if (w.__lsAtBoot === undefined) {
      try {
        w.__lsAtBoot = localStorage.length;
      } catch {
        w.__lsAtBoot = 0;
      }
    }
  });
}

async function expectBootedCold(page: Page): Promise<void> {
  const atBoot = await page.evaluate(
    () => (window as unknown as { __lsAtBoot?: number }).__lsAtBoot ?? -1,
  );
  expect(atBoot, 'localStorage must be EMPTY at first paint — that is the whole point').toBe(0);
}

// ---------------------------------------------------------------------------
// Server-side seeding — field-based shape, exactly what
// scripts/seed-document-types.mjs POSTs (no editorSchema, so this also
// exercises the derived server→editor hydration path).
// ---------------------------------------------------------------------------

async function seedTypeViaApi(
  request: APIRequestContext,
  name: string,
): Promise<string> {
  const res = await request.post(`${PLATFORM_API}/api/document-types`, {
    data: {
      name,
      description: 'seeded by documents-remote-types.spec',
      icon: '🧪',
      fields: [
        { name: 'Title', fieldType: 'text', widget: 'text_field', cardinality: 1, required: true, helpText: '' },
        { name: 'Body', fieldType: 'long_text', widget: 'textarea', cardinality: 1, required: false, helpText: '' },
      ],
    },
  });
  expect(res.status(), `seed type -> ${res.status()} ${await res.text()}`).toBe(201);
  const body = (await res.json()) as { typeId: string };
  return body.typeId;
}

async function deleteTypeViaApi(request: APIRequestContext, typeId: string): Promise<void> {
  await request.delete(`${PLATFORM_API}/api/document-types/${typeId}`).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('/documents type picker reads the server, not localStorage', () => {
  test('server-seeded types are visible + selectable in a cold browser, and a document can be created', async ({
    page,
    request,
  }) => {
    tolerateBackendErrors(page, 'documents-remote');
    const nameA = uniqueTypeName('Remote RFC');
    const nameB = uniqueTypeName('Remote Runbook');
    const idA = await seedTypeViaApi(request, nameA);
    const idB = await seedTypeViaApi(request, nameB);

    try {
      await assertColdCacheAtBoot(page);
      await page.goto('/documents');
      await page.getByTestId('new-document-btn').click();
      await expect(page.getByTestId('modal-backdrop')).toBeVisible();

      // THE journey that was broken: cold localStorage + server rows must
      // still render the picker. Derived types use the server typeId as id.
      const optionA = page.getByTestId(`type-option-${idA}`);
      const optionB = page.getByTestId(`type-option-${idB}`);
      await expect(optionA).toBeVisible();
      await expect(optionB).toBeVisible();
      await expect(optionA).toContainText(nameA);
      await expect(page.getByText(/No document types defined yet/i)).toHaveCount(0);

      // Select + create a document from the seeded type.
      await optionB.click();
      await expect(optionB).toContainText('✓');
      await page.getByTestId('new-doc-title').fill(`Doc from ${nameB}`);
      const submit = page.getByTestId('new-doc-submit');
      await expect(submit).toBeEnabled();
      await submit.click();

      // Creation succeeds: the modal closes and the new document shows up as
      // a card in the /documents list (the create is a WS round-trip through
      // the gateway; the app does not auto-navigate into the editor).
      await expect(page.getByTestId('modal-backdrop')).toBeHidden();
      await expect(
        page.locator('[data-testid^="document-card-"]', { hasText: `Doc from ${nameB}` }).first(),
      ).toBeVisible({ timeout: 15_000 });

      await expectBootedCold(page);
    } finally {
      await deleteTypeViaApi(request, idA);
      await deleteTypeViaApi(request, idB);
    }
  });

  test('a server-confirmed empty list renders the empty state — no crash, no stale ghosts', async ({
    page,
  }) => {
    tolerateBackendErrors(page, 'documents-remote-empty');
    // The server answers [] — the ONLY correct reading is "no types exist",
    // regardless of what any previous session cached.
    await mockEmptyDocumentTypesApi(page);

    await assertColdCacheAtBoot(page);
    await page.goto('/documents');
    await page.getByTestId('new-document-btn').click();
    await expect(page.getByTestId('modal-backdrop')).toBeVisible();

    await expect(page.getByTestId('doc-types-empty')).toBeVisible();
    await expect(page.getByText(/No document types defined yet/i)).toBeVisible();
    // The dev empty state points at the seed script for post-wipe recovery.
    await expect(page.getByText(/seed-document-types\.mjs/)).toBeVisible();
    await expect(page.locator('[data-testid^="type-option-"]')).toHaveCount(0);

    await expectBootedCold(page);
  });
});
