// Phase 51 Phase A — page that lists API-side document types, lets the
// end-user pick one, renders an auto-generated form for that type, and
// shows the resulting persisted instances below the form.
//
// Phase A scope: read-only on types (CRUD on types is the wizard's job).
// Phase A.5 will unify the type-creation surface; until then this page
// simply consumes whatever types the backend has.

import { useEffect, useMemo, useState } from 'react';
import type React from 'react';
import { TypedDocumentForm, type ReferenceOption } from './TypedDocumentForm';
import { ALL_DISPLAY_MODES, visibleFieldsForMode } from './displayMode';
import {
  useTypedDocuments,
  type ApiDisplayMode,
  type ApiDocumentType,
  type TypedDocument,
} from '../../hooks/useTypedDocuments';

interface Props {
  idToken: string | null;
}

function getBaseUrl(): string {
  return (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';
}

export function TypedDocumentsPage({ idToken }: Props): React.JSX.Element {
  const [types, setTypes] = useState<ApiDocumentType[]>([]);
  const [typesLoading, setTypesLoading] = useState(true);
  const [typesError, setTypesError] = useState<string | null>(null);
  const [selectedTypeId, setSelectedTypeId] = useState<string | null>(null);
  const [displayMode, setDisplayMode] = useState<ApiDisplayMode>('full');

  // Phase 51 Phase G — bulk CSV import state
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    imported: number;
    failed: number;
    columns?: string[];
    errors: Array<{ row: number; reason: string; rawRow?: Record<string, string> }>;
  } | null>(null);
  const [importFilename, setImportFilename] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // Fetch the list of document types from the backend.
  useEffect(() => {
    if (!idToken) return;
    let cancelled = false;
    setTypesLoading(true);
    setTypesError(null);
    fetch(`${getBaseUrl()}/api/document-types`, {
      headers: { Authorization: `Bearer ${idToken}` },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load types (${res.status})`);
        return res.json() as Promise<{ items: ApiDocumentType[] }>;
      })
      .then((data) => {
        if (cancelled) return;
        setTypes(data.items ?? []);
        if ((data.items ?? []).length > 0 && !selectedTypeId) {
          setSelectedTypeId(data.items[0].typeId);
        }
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setTypesError(err.message);
      })
      .finally(() => {
        if (!cancelled) setTypesLoading(false);
      });
    return () => { cancelled = true; };
  }, [idToken]);

  const selectedType = types.find((t) => t.typeId === selectedTypeId) ?? null;

  const { documents, loading: docsLoading, error: docsError, createDocument, refresh } = useTypedDocuments({
    idToken,
    typeId: selectedTypeId,
  });

  // Phase 51 Phase G — bulk CSV import handler
  const handleBulkImport = async (file: File) => {
    if (!idToken || !selectedTypeId) return;
    setImporting(true);
    setImportResult(null);
    setImportError(null);
    setImportFilename(file.name);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`${getBaseUrl()}/api/typed-documents/bulk-import?typeId=${encodeURIComponent(selectedTypeId)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: formData,
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(errorData.error || `Import failed (${res.status})`);
      }
      const result = await res.json() as {
        imported: number;
        failed: number;
        columns?: string[];
        errors: Array<{ row: number; reason: string; rawRow?: Record<string, string> }>;
      };
      setImportResult(result);
      if (result.imported > 0) {
        refresh();
      }
    } catch (e) {
      setImportError((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  // Phase 51 polish — re-emit a CSV of just the failed rows so the operator
  // can fix them in their spreadsheet and re-upload, instead of editing the
  // original 1000-row file. Prepends an Error column carrying the per-row
  // reason; preserves the original header order for round-tripping.
  const handleDownloadFailedRows = () => {
    if (!importResult || importResult.errors.length === 0) return;
    const columns = importResult.columns ?? [];
    const rowsWithRaw = importResult.errors.filter((e) => e.rawRow);
    if (columns.length === 0 || rowsWithRaw.length === 0) return;
    const escape = (cell: string): string =>
      /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
    const header = ['Error', ...columns].map(escape).join(',');
    const lines = rowsWithRaw.map((err) => {
      const cells = [err.reason, ...columns.map((c) => err.rawRow?.[c] ?? '')];
      return cells.map(escape).join(',');
    });
    const csv = [header, ...lines].join('\n') + '\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const base = (importFilename ?? 'bulk-import').replace(/\.csv$/i, '');
    a.download = `${base}-failed.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Phase C — pre-fetch instances of any DocumentType referenced by the
  // selected type's `reference`-kind fields so the picker has a populated
  // option list. Keyed by referenced typeId. Best-effort: failed fetches
  // leave the picker disabled with the "no options" hint.
  const referencedTypeIds = useMemo<string[]>(() => {
    if (!selectedType) return [];
    const ids = new Set<string>();
    for (const f of selectedType.fields) {
      if (f.fieldType === 'reference' && f.referenceTypeId) ids.add(f.referenceTypeId);
    }
    return Array.from(ids);
  }, [selectedType]);

  const [referenceOptions, setReferenceOptions] = useState<Record<string, ReferenceOption[]>>({});

  useEffect(() => {
    if (!idToken || referencedTypeIds.length === 0) {
      setReferenceOptions({});
      return;
    }
    let cancelled = false;
    Promise.all(
      referencedTypeIds.map(async (refTypeId) => {
        const res = await fetch(
          `${getBaseUrl()}/api/typed-documents?typeId=${encodeURIComponent(refTypeId)}`,
          { headers: { Authorization: `Bearer ${idToken}` } },
        );
        if (!res.ok) return [refTypeId, []] as const;
        const data = (await res.json()) as { items: TypedDocument[] };
        const refTypeMeta = types.find((t) => t.typeId === refTypeId);
        const labelField = refTypeMeta?.fields.find((f) => f.fieldType === 'text');
        const opts: ReferenceOption[] = (data.items ?? []).map((d) => ({
          value: d.documentId,
          label: (labelField && (d.values[labelField.fieldId] as string)) || d.documentId,
        }));
        return [refTypeId, opts] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      setReferenceOptions(Object.fromEntries(entries));
    });
    return () => { cancelled = true; };
  }, [idToken, referencedTypeIds, types]);

  return (
    <div data-testid="typed-documents-page" style={{ display: 'flex', height: '100%', overflow: 'hidden', fontFamily: 'inherit' }}>

      <aside style={{ width: 240, flexShrink: 0, borderRight: '1px solid var(--color-border, #e2e8f0)', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--color-surface-inset, #fafbfc)' }}>
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--color-border, #e2e8f0)', fontSize: 13, fontWeight: 700, color: 'var(--color-text-primary, #374151)' }}>
          Document Types
        </div>
        <div data-testid="types-list" style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
          {typesLoading && <div style={{ color: 'var(--color-text-tertiary, #94a3b8)', fontSize: 13, padding: 12 }}>Loading…</div>}
          {typesError && (
            <div data-testid="types-error" role="alert" style={{ color: 'var(--color-danger-fg, #dc2626)', fontSize: 13, padding: 12 }}>
              {typesError}
            </div>
          )}
          {!typesLoading && !typesError && types.length === 0 && (
            <div data-testid="types-empty" style={{ color: 'var(--color-text-tertiary, #94a3b8)', fontSize: 13, padding: 12 }}>
              No types yet. Use the wizard to create one.
            </div>
          )}
          {types.map((t) => (
            <button
              key={t.typeId}
              data-testid={`type-${t.typeId}`}
              onClick={() => setSelectedTypeId(t.typeId)}
              style={{
                display: 'flex', alignItems: 'center', gap: 8,
                width: '100%', textAlign: 'left',
                padding: '8px 10px', borderRadius: 7, marginBottom: 2,
                background: selectedTypeId === t.typeId ? '#ede9fe' : 'transparent',
                border: selectedTypeId === t.typeId ? '1px solid #c4b5fd' : '1px solid transparent',
                cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
              }}
            >
              <span style={{ fontSize: 18 }}>{t.icon}</span>
              <span style={{ flex: 1, color: 'var(--color-text-primary, #0f172a)' }}>{t.name}</span>
              <span style={{ fontSize: 11, color: 'var(--color-text-tertiary, #94a3b8)' }}>
                {t.fields.length} field{t.fields.length !== 1 ? 's' : ''}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <main style={{ flex: 1, overflowY: 'auto', padding: '28px 36px' }} data-testid="typed-documents-main">
        {!selectedType && (
          <div data-testid="empty-detail" style={{ color: 'var(--color-text-tertiary, #94a3b8)', fontSize: 14 }}>
            Select a document type to start creating documents.
          </div>
        )}

        {selectedType && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
            <TypedDocumentForm
              key={selectedType.typeId}
              type={selectedType}
              onSubmit={async (values) => { await createDocument(values); }}
              referenceOptions={referenceOptions}
            />

            <section data-testid="documents-list">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-text-primary, #0f172a)' }}>
                  {selectedType.name} documents ({documents.length})
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--color-text-secondary, #64748b)' }}>
                    Display:
                    <select
                      data-testid="display-mode-picker"
                      value={displayMode}
                      onChange={(e) => setDisplayMode(e.target.value as ApiDisplayMode)}
                      style={{ fontFamily: 'inherit', fontSize: 12, padding: '3px 6px', border: '1px solid var(--color-border-emphasis, #cbd5e1)', borderRadius: 5, background: 'var(--color-surface, #fff)' }}
                    >
                      {ALL_DISPLAY_MODES.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                  <label
                    style={{
                      cursor: importing ? 'not-allowed' : 'pointer',
                      fontFamily: 'inherit', fontSize: 12, fontWeight: 600,
                      padding: '5px 12px', borderRadius: 5,
                      background: 'var(--color-surface, #fff)', color: 'var(--color-primary, #646cff)', border: '1px solid #646cff',
                      opacity: importing ? 0.5 : 1,
                    }}
                  >
                    {importing ? 'Importing…' : 'Bulk Import'}
                    <input
                      type="file"
                      accept=".csv"
                      disabled={importing}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleBulkImport(file);
                        e.target.value = '';
                      }}
                      style={{ display: 'none' }}
                    />
                  </label>
                </div>
              </div>
              {importError && (
                <div
                  data-testid="import-error"
                  role="alert"
                  style={{
                    marginBottom: 12, padding: 12, borderRadius: 8,
                    background: '#fef2f2', border: '1px solid #fca5a5',
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-danger-fg, #dc2626)', marginBottom: 6 }}>
                    Import failed
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-primary, #0f172a)' }}>
                    {importError}
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <button
                      onClick={() => setImportError(null)}
                      style={{
                        fontSize: 11, padding: '3px 8px', borderRadius: 4,
                        background: 'none', border: '1px solid var(--color-border-emphasis, #cbd5e1)', cursor: 'pointer', fontFamily: 'inherit',
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
              {importResult && (
                <div
                  data-testid="import-result"
                  style={{
                    marginBottom: 12, padding: 12, borderRadius: 8,
                    background: importResult.failed > 0 ? '#fef2f2' : '#f0fdf4',
                    border: `1px solid ${importResult.failed > 0 ? '#fca5a5' : '#86efac'}`,
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 600, color: importResult.failed > 0 ? '#dc2626' : '#16a34a', marginBottom: 6 }}>
                    Import {importResult.failed > 0 ? 'Partially' : 'Successfully'} Completed
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-primary, #0f172a)' }}>
                    {importResult.imported} imported, {importResult.failed} failed
                  </div>
                  {importResult.errors.length > 0 && (
                    <details style={{ marginTop: 8, fontSize: 12 }}>
                      <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--color-danger-fg, #dc2626)' }}>
                        {importResult.errors.length} error{importResult.errors.length !== 1 ? 's' : ''}
                      </summary>
                      <ul style={{ margin: '6px 0 0 0', padding: '0 0 0 20px', maxHeight: 150, overflowY: 'auto' }}>
                        {importResult.errors.map((err, i) => (
                          <li key={i} style={{ marginTop: 4 }}>
                            <span style={{ fontWeight: 600 }}>Row {err.row}:</span> {err.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                    {importResult.errors.length > 0 && importResult.errors.some((e) => e.rawRow) && (
                      <button
                        data-testid="download-failed-rows"
                        onClick={handleDownloadFailedRows}
                        style={{
                          fontSize: 11, padding: '3px 8px', borderRadius: 4,
                          background: 'var(--color-surface, #fff)', border: '1px solid #dc2626', color: 'var(--color-danger-fg, #dc2626)',
                          cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600,
                        }}
                      >
                        Download failed rows
                      </button>
                    )}
                    <button
                      onClick={() => setImportResult(null)}
                      style={{
                        fontSize: 11, padding: '3px 8px', borderRadius: 4,
                        background: 'none', border: '1px solid var(--color-border-emphasis, #cbd5e1)', cursor: 'pointer', fontFamily: 'inherit',
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
              {docsLoading && <div style={{ color: 'var(--color-text-tertiary, #94a3b8)', fontSize: 13 }}>Loading…</div>}
              {docsError && (
                <div data-testid="documents-error" role="alert" style={{ color: 'var(--color-danger-fg, #dc2626)', fontSize: 13 }}>
                  {docsError}
                </div>
              )}
              {!docsLoading && !docsError && documents.length === 0 && (
                <div data-testid="documents-empty" style={{ color: 'var(--color-text-tertiary, #94a3b8)', fontSize: 13 }}>
                  No documents yet. Fill the form above to add one.
                </div>
              )}
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {documents.map((doc: TypedDocument) => (
                  <li
                    key={doc.documentId}
                    data-testid={`document-${doc.documentId}`}
                    style={{ border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 8, padding: 12, background: 'var(--color-surface, #fff)' }}
                  >
                    <div style={{ fontSize: 11, color: 'var(--color-text-tertiary, #94a3b8)', marginBottom: 6 }}>
                      {doc.createdAt} · by {doc.createdBy}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {visibleFieldsForMode(selectedType, displayMode).map((f) => {
                        const v = doc.values[f.fieldId];
                        if (v === undefined) return null;
                        let display: string;
                        if (Array.isArray(v)) {
                          display = v.join(', ');
                        } else if (typeof v === 'boolean') {
                          display = v ? '✓' : '—';
                        } else {
                          display = String(v);
                        }
                        return (
                          <div key={f.fieldId} style={{ fontSize: 13 }}>
                            <span style={{ fontWeight: 500, color: 'var(--color-text-primary, #374151)' }}>{f.name}: </span>
                            <span style={{ color: 'var(--color-text-primary, #0f172a)' }}>{display}</span>
                          </div>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
