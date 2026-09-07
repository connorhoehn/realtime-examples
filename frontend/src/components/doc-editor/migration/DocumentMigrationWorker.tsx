// frontend/src/components/doc-editor/migration/DocumentMigrationWorker.tsx
//
// One document, opened headlessly, scanned or converted, then reported.
//
// ## Why this is a component and not a function
//
// Conversion is inherently CLIENT-side. It needs the document's live Y.Doc
// (the sections, and each section's rich-text `Y.XmlFragment`) and a live
// ProseMirror schema. The Y.Doc arrives over the same gateway WebSocket the
// editor uses, through `useYjsDoc` — a hook. So "open a document" is a mount,
// and "done" is a callback. There is no server endpoint for this and there
// should not be one: the server has no ProseMirror.
//
// ## Why exactly one at a time
//
// The caller renders ONE of these, keyed by document id, and advances only on
// `onDone`. That is deliberate: it bounds the number of open Y.Doc
// subscriptions to one, it makes the per-document report unambiguous, and it
// means an operator can convert a single document, go look at it, and only
// then continue.
//
// ## The transform is not reimplemented here
//
// `buildLegacyCanvasModel` → `migrateLegacyDocument` is the SAME path the
// single-document Convert button takes (`CanvasDocumentPane.handleConvert`).
// A second transform is how documents rot differently depending on which
// button you pressed.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useYjsDoc, useCanvasDocument } from '@connorhoehn/realtime-modules/client';
import type { Editor } from '@tiptap/react';
import { useWebSocketContext } from '../../../contexts/WebSocketContext';
import { useDocumentMetadata } from '@connorhoehn/ui-components/hooks';
import { useSectionList } from '@connorhoehn/ui-components/hooks';
import { buildLegacyCanvasModel } from '../canvas/legacyDocModel';
import type { DocumentMigrationResult, DocumentScanResult } from './types';

/**
 * Quiet window: how long the Y.Doc must go with NO update at all before it
 * counts as fully arrived.
 *
 * ## Why `synced` is not enough — measured, not theorised
 *
 * `GatewayProvider` sets `synced` on the FIRST snapshot frame, and the gateway
 * does not guarantee that frame carries the whole document: subscribe is
 * retried at 0/500/1500ms and content keeps landing as `crdt:update` frames
 * afterwards. Scanning the same 19 documents twice, back to back, gave
 * different answers — "Suggestion Seam Proof" read as 6 sections in one pass
 * and 0 in the next, "RFC: New Auth System" as 0 and then 4.
 *
 * A 0 that should have been 6 is not a cosmetic bug here. Converting on that
 * reading would write an EMPTY page over a real document, and `materialize`
 * refuses the second attempt — so the mistake would be permanent.
 *
 * The timer therefore hangs off `ydoc.on('update')`, not off React state:
 * ANY frame — meta, sections, prose, a collaborator's keystroke — restarts it.
 */
const QUIET_MS = 1200;

/**
 * Floor on how long to hold a document open before reading it, regardless of
 * quiet. Covers the case where the first snapshot is empty and the frame that
 * carries the content has not been sent yet, so there is nothing to be quiet
 * between.
 */
const MIN_DWELL_MS = 2500;

/** Bounded wait for `synced`, so a document that never loads reports itself. */
const SYNC_TIMEOUT_MS = 15_000;

export interface DocumentMigrationWorkerProps {
  documentId: string;
  title: string;
  /** `scan` never writes. `convert` runs the migration. */
  mode: 'scan' | 'convert';
  /**
   * The live ProseMirror schema, from `useCanvasSchemaProbe`. Required in
   * `convert` mode; ignored in `scan`.
   */
  schema: Editor['schema'] | null;
  /**
   * How many sections the SCAN pass saw on this document.
   *
   * The convert pass refuses if it now sees fewer. That is the backstop for
   * the load race described on `QUIET_MS`: a document that reads as empty
   * because its content has not arrived would otherwise be converted into an
   * empty page, and `materialize` refuses the retry — so the loss would be
   * permanent. Refusing costs one more click; not refusing costs a document.
   */
  expectedSections?: number;
  onScanned?: (result: DocumentScanResult) => void;
  onConverted?: (result: DocumentMigrationResult) => void;
}

export default function DocumentMigrationWorker({
  documentId,
  title,
  mode,
  schema,
  expectedSections,
  onScanned,
  onConverted,
}: DocumentMigrationWorkerProps) {
  const { ws, onMessage } = useWebSocketContext();
  const { ydoc, synced } = useYjsDoc({ documentId, ws, onMessage });
  const { meta } = useDocumentMetadata(ydoc);
  const { sections, getSectionFragment } = useSectionList(ydoc);
  const canvas = useCanvasDocument({ ydoc });

  /** When this worker mounted, for the `MIN_DWELL_MS` floor. */
  const mountedAtRef = useRef(Date.now());

  /**
   * Bumped on EVERY Y.Doc update.
   *
   * The React state from `useDocumentMetadata` / `useSectionList` is not a
   * usable activity signal: prose lands inside a section's `Y.XmlFragment` and
   * never changes the section array's identity, so a document could still be
   * streaming in while both of those sat perfectly still. The raw doc-level
   * update event misses nothing.
   */
  const [activity, setActivity] = useState(0);
  useEffect(() => {
    if (!ydoc) return;
    const onUpdate = () => setActivity((n) => n + 1);
    ydoc.on('update', onUpdate);
    return () => {
      ydoc.off('update', onUpdate);
    };
  }, [ydoc]);

  // Fires exactly once per mount. The caller remounts (new key) for the next
  // document, so there is no reset path to get wrong.
  const doneRef = useRef(false);

  // Read through refs inside the timer: the effect is debounced by CRDT
  // updates, and the values it must act on are whatever arrived last — not
  // whatever was captured when the timer was armed.
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;

  /** Reports the document's shape without having written anything. */
  const finishScan = useCallback(
    (error?: string) => {
      if (doneRef.current) return;
      doneRef.current = true;
      onScanned?.({
        documentId,
        title,
        schemaVersion: canvasRef.current.schemaVersion,
        isCanvas: canvasRef.current.isCanvas,
        sectionCount: sectionsRef.current.length,
        ...(error ? { error } : {}),
      });
    },
    [documentId, title, onScanned],
  );

  const finishConvert = useCallback(
    (result: DocumentMigrationResult) => {
      if (doneRef.current) return;
      doneRef.current = true;
      onConverted?.(result);
    },
    [onConverted],
  );

  // ---- The bounded wait ----------------------------------------------------
  useEffect(() => {
    const t = setTimeout(() => {
      const reason = `The document did not sync within ${SYNC_TIMEOUT_MS / 1000}s, so nothing was read or written.`;
      if (mode === 'scan') finishScan(reason);
      else finishConvert({ documentId, title, outcome: 'failed', reason });
    }, SYNC_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [documentId, title, mode, finishScan, finishConvert]);

  // ---- The work ------------------------------------------------------------
  useEffect(() => {
    if (!synced || !ydoc || doneRef.current) return;

    // Restarted by every Y.Doc update (`activity`), and never firing before
    // the document has been open for MIN_DWELL_MS. See `QUIET_MS`.
    const elapsed = Date.now() - mountedAtRef.current;
    const delay = Math.max(QUIET_MS, MIN_DWELL_MS - elapsed);

    const t = setTimeout(() => {
      if (doneRef.current) return;

      if (mode === 'scan') {
        finishScan();
        return;
      }

      const live = canvasRef.current;

      // The load-race backstop. See `expectedSections`.
      if (expectedSections !== undefined && sectionsRef.current.length < expectedSections) {
        finishConvert({
          documentId,
          title,
          outcome: 'failed',
          reason:
            `The scan saw ${expectedSections} section${expectedSections === 1 ? '' : 's'} but only ` +
            `${sectionsRef.current.length} had loaded by the time it ran, so nothing was written. ` +
            'Close this dialog and try again.',
        });
        return;
      }

      if (live.isCanvas) {
        // Never re-materialise a page. Its body is non-empty, so `materialize`
        // would refuse anyway — but reporting it as "already a page" is the
        // truth, and reporting it as a refusal would look like a failure.
        finishConvert({ documentId, title, outcome: 'already-page' });
        return;
      }

      if (!schema) {
        finishConvert({
          documentId,
          title,
          outcome: 'failed',
          reason: 'The schema probe editor had not started, so nothing was converted.',
        });
        return;
      }

      try {
        const migration = buildLegacyCanvasModel({
          meta: metaRef.current,
          sections: sectionsRef.current,
          getSectionFragment,
        });
        const result = live.materialize(schema, migration.doc);

        if (!result.ok) {
          finishConvert({
            documentId,
            title,
            outcome: 'refused',
            reason: result.reason ?? 'Conversion was refused.',
            unsupported: result.unsupported ?? [],
          });
          return;
        }

        finishConvert({
          documentId,
          title,
          outcome: 'converted',
          sectionsConverted: migration.report.sectionsConverted,
          sectionsWithoutProse: migration.report.sectionsWithoutProse,
          macrosCreated: migration.report.macrosCreated,
          dropped: migration.report.dropped,
          unsupported: result.unsupported ?? [],
        });
      } catch (err) {
        finishConvert({
          documentId,
          title,
          outcome: 'failed',
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }, delay);

    return () => clearTimeout(t);
  }, [
    synced,
    ydoc,
    mode,
    schema,
    expectedSections,
    // `activity` is here to DEBOUNCE, not to be read: every Y.Doc update
    // restarts the settle timer. The values acted on come from the refs above.
    activity,
    getSectionFragment,
    documentId,
    title,
    finishScan,
    finishConvert,
  ]);

  return null;
}
