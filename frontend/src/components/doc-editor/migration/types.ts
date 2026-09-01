// frontend/src/components/doc-editor/migration/types.ts
//
// What the bulk migration reports back, per document.
//
// Per document is the whole point: a run over eleven documents that says
// "done" tells the operator nothing about the one that refused, the one that
// parked three unrepresentable forms in code blocks, or the one whose Y.Doc
// never synced.

import type { CanvasUnsupportedForm } from '@connorhoehn/ui-components/doc-editor';

/** A legacy field the transform did not carry onto the page. Mirrors `DroppedField`. */
export interface DroppedFieldReport {
  /** Where it was: `meta`, or `section:<id>`, or `section:<id>.item:<id>`. */
  at: string;
  key: string;
  reason: string;
}

export type MigrationOutcome =
  /** The body was written and `schemaVersion` set, in one transaction. */
  | 'converted'
  /**
   * `materialize()` said no. Almost always a non-empty body — the refusal that
   * stops a double-convert from duplicating content. Never bypassed.
   */
  | 'refused'
  /** Threw, or the document never synced. */
  | 'failed'
  /** Already `schemaVersion >= 2`. Nothing to do, and nothing was written. */
  | 'already-page';

export interface DocumentMigrationResult {
  documentId: string;
  title: string;
  outcome: MigrationOutcome;
  /** The refusal reason or the error text. Present for refused/failed. */
  reason?: string;
  sectionsConverted?: number;
  /** Sections whose rich-text fragment was empty — not a loss, but worth seeing. */
  sectionsWithoutProse?: string[];
  macrosCreated?: number;
  dropped?: DroppedFieldReport[];
  /**
   * Forms the ProseMirror schema could not express. `migrate.ts` PRESERVES
   * these as text rather than dropping them, so this is a pointer to go and
   * look — not an error. Reported even on success, because a conversion can
   * succeed and still have parked something.
   */
  unsupported?: CanvasUnsupportedForm[];
}

/** What a scan pass learns without writing anything. */
export interface DocumentScanResult {
  documentId: string;
  title: string;
  schemaVersion: number;
  isCanvas: boolean;
  sectionCount: number;
  /** Set when the document could not be read at all. */
  error?: string;
}
