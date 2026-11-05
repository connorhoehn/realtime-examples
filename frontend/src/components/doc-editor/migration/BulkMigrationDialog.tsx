// frontend/src/components/doc-editor/migration/BulkMigrationDialog.tsx
//
// Convert many sectioned documents into pages, one at a time, and say exactly
// what happened to each one.
//
// ## What this is not
//
// It is not a second migration. Every document goes through
// `DocumentMigrationWorker` → `buildLegacyCanvasModel` → `migrateLegacyDocument`
// → `canvas.materialize()`, which is the same path the single-document Convert
// button in the editor takes. A divergent second transform is how documents end
// up rotting differently depending on which button someone pressed.
//
// It is also not a server job. Conversion needs the document's live Y.Doc and a
// live ProseMirror schema; the server has neither, and giving it one would mean
// a second implementation of the transform in a language runtime that cannot
// run ProseMirror.
//
// ## Why the report is the product
//
// `migrate.ts` PRESERVES what it cannot express rather than dropping it — an
// unrepresentable form is parked on the page as text — and `materialize()`
// REFUSES a document whose body is already non-empty, which is the guard that
// stops a double convert from duplicating content. A bulk run that collapses
// all of that into one "Done" is worse than no bulk run, because it hides the
// two things a person actually has to go and look at. So every document gets
// its own row: what it was, what happened, why it refused, and what it parked.
//
// ## The engine
//
// One `pass` at a time; one worker mounted at a time. A pass is a queue of
// documents and a cursor into it, and the cursor advances only when the mounted
// worker reports. That bounds open Y.Doc subscriptions to one, keeps each
// document's report unambiguous, and means an operator can convert a single
// document, go and read it, and only then run the rest.

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Banner,
  Button,
  Checkbox,
  Chip,
  Modal,
  type ChipTone,
} from '@connorhoehn/ui-components/shared';
import DocumentMigrationWorker from './DocumentMigrationWorker';
import { useCanvasSchemaProbe } from './useCanvasSchemaProbe';
import type { DocumentMigrationResult, DocumentScanResult, MigrationOutcome } from './types';

export interface BulkMigrationDocument {
  id: string;
  title: string;
  icon?: string;
}

export interface BulkMigrationDialogProps {
  open: boolean;
  onClose: () => void;
  documents: readonly BulkMigrationDocument[];
}

/**
 * A run in progress.
 *
 * `scan` reads and writes nothing — it is how the dialog learns which
 * documents are legacy, since `schemaVersion` lives on each document's CRDT
 * and not in the metadata the list page already has.
 */
interface Pass {
  kind: 'scan' | 'convert';
  queue: readonly BulkMigrationDocument[];
  cursor: number;
}

const OUTCOME_TONE: Record<MigrationOutcome, ChipTone> = {
  converted: 'success',
  refused: 'warning',
  failed: 'danger',
  'already-page': 'neutral',
};

const OUTCOME_LABEL: Record<MigrationOutcome, string> = {
  converted: 'Converted',
  refused: 'Refused',
  failed: 'Failed',
  'already-page': 'Already a page',
};

export default function BulkMigrationDialog({
  open,
  onClose,
  documents,
}: BulkMigrationDialogProps) {
  const [pass, setPass] = useState<Pass | null>(null);
  const [scans, setScans] = useState<Record<string, DocumentScanResult>>({});
  const [results, setResults] = useState<Record<string, DocumentMigrationResult>>({});
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  // Opening starts a fresh scan. `documents` is deliberately not a dependency:
  // the scan is a snapshot of the workspace at the moment the dialog opened,
  // and re-running it because a collaborator renamed something elsewhere would
  // throw away results the operator is still reading.
  useEffect(() => {
    if (!open) {
      setPass(null);
      return;
    }
    setScans({});
    setResults({});
    setSelected(new Set());
    setExpanded(new Set());
    setPass({ kind: 'scan', queue: documents, cursor: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // One live ProseMirror schema for the whole run, mounted for as long as the
  // dialog is open so it is ready before the first Convert click.
  const { schema, probe } = useCanvasSchemaProbe(open);

  const active = pass && pass.cursor < pass.queue.length ? pass.queue[pass.cursor] : null;
  const busy = active !== null;

  const advance = useCallback(() => {
    setPass((p) => (p ? { ...p, cursor: p.cursor + 1 } : p));
  }, []);

  const handleScanned = useCallback(
    (result: DocumentScanResult) => {
      setScans((prev) => ({ ...prev, [result.documentId]: result }));
      advance();
    },
    [advance],
  );

  const handleConverted = useCallback(
    (result: DocumentMigrationResult) => {
      setResults((prev) => ({ ...prev, [result.documentId]: result }));
      advance();
    },
    [advance],
  );

  /** Scanned, still sectioned, and not yet acted on in this session. */
  const convertible = useMemo(
    () =>
      documents.filter((d) => {
        const scan = scans[d.id];
        return !!scan && !scan.isCanvas && !scan.error && !results[d.id];
      }),
    [documents, scans, results],
  );

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const startConversion = useCallback((batch: readonly BulkMigrationDocument[]) => {
    if (batch.length === 0) return;
    setSelected(new Set());
    setPass({ kind: 'convert', queue: batch, cursor: 0 });
  }, []);

  if (!open) return null;

  const selectedConvertible = convertible.filter((d) => selected.has(d.id));
  const scanning = busy && pass?.kind === 'scan';
  const converting = busy && pass?.kind === 'convert';
  const scannedAll = !!pass && pass.kind === 'scan' && !busy;

  return (
    <Modal
      open={open}
      // A run must not be abandoned halfway by a stray backdrop click: the
      // worker would unmount mid-document and the report would be a lie.
      onClose={busy ? () => {} : onClose}
      ariaLabel="Convert documents to pages"
      maxWidth={760}
      zIndex={10000}
    >
      <div className="flex flex-col gap-4" data-testid="bulk-migration">
        <div>
          <h2 className="m-0 text-lg font-bold text-text-primary">Convert documents to pages</h2>
          <p className="mt-1 mb-0 text-[13px] text-text-secondary">
            Each section becomes a heading and its contents become the blocks that follow.
            Nothing is deleted — the original sections stay in the document — but a page does
            not turn back into sections, so convert one document first and go and read it.
          </p>
        </div>

        {/* The one live ProseMirror schema the whole run writes through. */}
        {probe}

        {scanning && (
          <Banner variant="info" title="Reading documents" data-testid="bulk-migration-scanning">
            {`Opening ${(pass?.cursor ?? 0) + 1} of ${pass?.queue.length ?? 0} — nothing is written during this pass.`}
          </Banner>
        )}

        {converting && (
          <Banner variant="info" title="Converting" data-testid="bulk-migration-converting">
            {`Document ${(pass?.cursor ?? 0) + 1} of ${pass?.queue.length ?? 0}: ${active?.title ?? ''}`}
          </Banner>
        )}

        {scannedAll && convertible.length === 0 && (
          <Banner variant="success" title="Nothing to convert">
            Every document in this workspace is already a page.
          </Banner>
        )}

        {!busy && !schema && (
          <Banner variant="warning" title="The page editor has not started yet">
            Conversion writes through a live editor schema, and that editor is still
            initialising. Give it a moment.
          </Banner>
        )}

        {/* ---- The documents, one row each ---- */}
        {/* Capped and scrolled. Without the cap the card grows past the
            viewport on a workspace of any size and the action buttons end up
            below the fold — which, for a dialog whose whole job is a per-
            document report, is the one thing it must not do. */}
        <div
          className="flex min-h-0 flex-col gap-1.5 overflow-y-auto pr-1 max-h-[60vh]"
          data-testid="bulk-migration-list"
        >
          {documents.map((doc) => {
            const scan = scans[doc.id];
            const result = results[doc.id];
            const isConvertible = !!scan && !scan.isCanvas && !scan.error && !result;
            const isExpanded = expanded.has(doc.id);
            const droppedCount = result?.dropped?.length ?? 0;
            const noProseCount = result?.sectionsWithoutProse?.length ?? 0;

            return (
              <div
                key={doc.id}
                data-testid={`bulk-migration-row-${doc.id}`}
                className="rounded-lg border border-border bg-surface px-3 py-2"
              >
                <div className="flex items-center gap-2.5">
                  <Checkbox
                    checked={selected.has(doc.id)}
                    onChange={() => toggle(doc.id)}
                    disabled={!isConvertible || busy}
                    aria-label={`Convert ${doc.title}`}
                    data-testid={`bulk-migration-select-${doc.id}`}
                  />
                  <span className="shrink-0 text-[18px]" aria-hidden="true">
                    {doc.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-text-primary">
                    {doc.title}
                  </span>

                  {!scan && (
                    <Chip tone="neutral" size="sm">
                      Reading…
                    </Chip>
                  )}

                  {scan && !result && (
                    <Chip tone={scan.isCanvas ? 'neutral' : 'info'} size="sm">
                      {scan.error
                        ? 'Unreadable'
                        : scan.isCanvas
                          ? 'Already a page'
                          : `${scan.sectionCount} section${scan.sectionCount === 1 ? '' : 's'}`}
                    </Chip>
                  )}

                  {result && (
                    <Chip tone={OUTCOME_TONE[result.outcome]} size="sm">
                      {OUTCOME_LABEL[result.outcome]}
                    </Chip>
                  )}
                </div>

                {/* Why it refused, or why it failed — verbatim from
                    `materialize()`. A refusal a person cannot read is a dead
                    button with extra steps. */}
                {(result?.reason || scan?.error) && (
                  <div
                    className="mt-1.5 pl-8 text-[12px] text-text-secondary"
                    data-testid={`bulk-migration-reason-${doc.id}`}
                  >
                    {result?.reason ?? scan?.error}
                  </div>
                )}

                {result?.outcome === 'converted' && (
                  <div className="mt-1.5 pl-8 text-[12px] text-text-secondary">
                    {`${result.sectionsConverted ?? 0} section${result.sectionsConverted === 1 ? '' : 's'} became headings`}
                    {result.macrosCreated ? `, ${result.macrosCreated} macros created` : ''}
                  </div>
                )}

                {/* Unsupported forms, NAMED. They are on the page as text, so
                    this is a pointer to go and look — not an error. */}
                {result?.unsupported && result.unsupported.length > 0 && (
                  <div
                    className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-8 text-[12px] text-text-secondary"
                    data-testid={`bulk-migration-unsupported-${doc.id}`}
                  >
                    <span>Kept on the page as text:</span>
                    {result.unsupported.map((u, i) => (
                      <Chip key={`${u.kind}-${i}`} tone="warning" size="xs">
                        {u.kind}
                      </Chip>
                    ))}
                  </div>
                )}

                {(droppedCount > 0 || noProseCount > 0) && (
                  <div className="mt-1.5 pl-8">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => toggleExpanded(doc.id)}
                      data-testid={`bulk-migration-detail-${doc.id}`}
                    >
                      {isExpanded
                        ? 'Hide detail'
                        : droppedCount > 0
                          ? `Detail — ${droppedCount} field${droppedCount === 1 ? '' : 's'} not carried over`
                          : `Detail — ${noProseCount} empty section${noProseCount === 1 ? '' : 's'}`}
                    </Button>
                  </div>
                )}

                {isExpanded && result && (
                  <div
                    className="mt-1.5 pl-8 text-[12px] text-text-secondary"
                    data-testid={`bulk-migration-dropped-${doc.id}`}
                  >
                    {/* Plain rows rather than a <ul>: `list-disc` is not in
                        ui-components' precompiled CSS (the app has no Tailwind
                        build), so a bulleted list would render as an unstyled
                        stack anyway — see scripts/check-uic-classes.mjs. */}
                    {result.dropped?.map((d, i) => (
                      <div key={`${d.at}-${d.key}-${i}`}>
                        {d.at} · {d.key} — {d.reason}
                      </div>
                    ))}
                    {noProseCount > 0 && (
                      <div className="mt-1">
                        {`${noProseCount} section${noProseCount === 1 ? '' : 's'} had no rich text to carry over.`}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* ---- Actions ---- */}
        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
          <Button
            variant="ghost"
            onClick={onClose}
            disabled={busy}
            data-testid="bulk-migration-close"
          >
            Close
          </Button>
          <Button
            variant="secondary"
            disabled={busy || !schema || convertible.length === 0}
            onClick={() => startConversion(convertible)}
            data-testid="bulk-migration-convert-all"
          >
            {`Convert all ${convertible.length} legacy`}
          </Button>
          <Button
            variant="primary"
            disabled={busy || !schema || selectedConvertible.length === 0}
            onClick={() => startConversion(selectedConvertible)}
            data-testid="bulk-migration-convert-selected"
          >
            {`Convert selected (${selectedConvertible.length})`}
          </Button>
        </div>
      </div>

      {/* The single worker. Keyed by pass AND document, so advancing is a fresh
          mount with a fresh Y.Doc subscription rather than a reused one still
          carrying the previous document's observers. */}
      {active && pass && (
        <DocumentMigrationWorker
          key={`${pass.kind}-${active.id}`}
          documentId={active.id}
          title={active.title}
          mode={pass.kind}
          schema={schema}
          // What the scan saw. The convert pass refuses to write if the
          // document reads as smaller than that — see `expectedSections`.
          expectedSections={scans[active.id]?.sectionCount}
          onScanned={handleScanned}
          onConverted={handleConverted}
        />
      )}
    </Modal>
  );
}
