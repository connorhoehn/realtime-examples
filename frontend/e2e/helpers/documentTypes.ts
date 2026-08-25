// Shared helpers for document-type E2E specs.
//
// The /documents type picker and the /doc-types manager are REMOTE-FIRST as
// of the 2026-08 root fix: the browser reads `/api/document-types` and treats
// localStorage only as an offline cache. Two consequences for specs:
//
//  1. The dev-stack table is GLOBAL (no per-user filtering — see
//     platform-api DocumentTypeRepository.list()), so specs that hit the real
//     server must scope every assertion to uniquely-named types they created,
//     the same discipline as helpers/pipelines.ts.
//
//  2. Legacy pure-UI specs that seed localStorage and assert absolute counts
//     ("expect 1 type-item") can keep doing so by mocking the API with
//     `mockDocumentTypesApi()`: the page's fetch is answered from an
//     in-memory store instead of the shared dev table. localStorage seeds
//     still surface because the hook migrates cache-only types into the
//     (mock) server on first fetch — which is itself the migration behavior
//     under test.

import type { Page, Route } from '@playwright/test';

export interface MockDocTypesOptions {
  /**
   * Editor-shaped DocumentType records the mock server starts with.
   * They round-trip via editorSchema, so ids are preserved.
   */
  initial?: Array<Record<string, unknown> & { id: string; name: string }>;
}

/**
 * Intercept every /api/document-types call in this page with a stateful
 * in-memory fake. Must be installed BEFORE the first page.goto.
 */
export async function mockDocumentTypesApi(
  page: Page,
  { initial = [] }: MockDocTypesOptions = {},
): Promise<void> {
  const rows = new Map<string, { typeId: string; editorSchema: Record<string, unknown> }>(
    initial.map((t) => [`srv-${t.id}`, { typeId: `srv-${t.id}`, editorSchema: t }]),
  );

  const toItem = (r: { typeId: string; editorSchema: Record<string, unknown> }) => ({
    typeId: r.typeId,
    name: r.editorSchema.name,
    description: r.editorSchema.description ?? '',
    icon: r.editorSchema.icon ?? '📄',
    fields: [],
    editorSchema: r.editorSchema,
    createdAt: r.editorSchema.createdAt ?? new Date().toISOString(),
    updatedAt: r.editorSchema.updatedAt ?? new Date().toISOString(),
  });

  await page.route('**/api/document-types**', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const m = url.pathname.match(/\/api\/document-types(?:\/([^/]+))?$/);
    const typeId = m?.[1];
    const method = req.method();

    if (method === 'GET' && !typeId) {
      await route.fulfill({ json: { items: [...rows.values()].map(toItem) } });
      return;
    }
    if (method === 'POST') {
      const body = req.postDataJSON() as { editorSchema?: { id?: string } };
      const id = `srv-${body.editorSchema?.id ?? Math.random().toString(36).slice(2)}`;
      rows.set(id, { typeId: id, editorSchema: (body.editorSchema ?? body) as Record<string, unknown> });
      await route.fulfill({ status: 201, json: { typeId: id } });
      return;
    }
    if (method === 'PUT' && typeId) {
      const row = rows.get(typeId);
      if (!row) { await route.fulfill({ status: 404, json: {} }); return; }
      const body = req.postDataJSON() as { editorSchema?: Record<string, unknown> };
      if (body.editorSchema) row.editorSchema = body.editorSchema;
      await route.fulfill({ json: toItem(row) });
      return;
    }
    if (method === 'DELETE' && typeId) {
      rows.delete(typeId);
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    await route.fulfill({ status: 404, json: { error: 'mock: unhandled' } });
  });
}

/**
 * Mock an EMPTY document-types server that stays empty (writes rejected with
 * 503). For asserting the true server-driven empty state.
 */
export async function mockEmptyDocumentTypesApi(page: Page): Promise<void> {
  await page.route('**/api/document-types**', async (route: Route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { items: [] } });
    } else {
      await route.fulfill({ status: 503, json: { error: 'mock: read-only' } });
    }
  });
}

/** A type name no other run will collide with (global dev-stack table). */
export function uniqueTypeName(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
