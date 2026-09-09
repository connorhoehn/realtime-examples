// frontend/src/components/doc-editor/migration/CanvasSeedHost.tsx
//
// Turns "the user chose Page in the New Document modal" into the one fact the
// editor branches on: `meta.schemaVersion = 2` on the new document's Y.Doc —
// and, when they also picked a known document type, into the body that type
// opens with.
//
// Mounted once, near the root (DocumentsDomainProvider), so whichever New
// Document modal was used — the list page's or the app shell's — lands here.
// Renders nothing visible.
//
// ## Why this is not a conversion
//
// A brand-new page has no legacy content, so there is nothing to migrate and
// no `DocModel` to materialise FROM. What it needs is a schemaVersion and the
// opening metadata a document normally gets from the section-template pass,
// written together in ONE Y.js transaction so no peer and no snapshot ever
// observes a half-seeded document.
//
// `templateApplied` is part of that write on purpose. It is the guard
// `DocumentEditorPage` checks before auto-creating one section per document-
// type field, and a page must never accrue section objects it does not render.
// Before a page could carry a type this was simply "a page opens blank"; now it
// is stronger — the template HAS been applied, as blocks rather than sections,
// so the section pass must stay away for the same reason but with more at stake.
//
// ## The typed page
//
// A document type picked alongside the Page shape becomes the body:
// `buildDocumentTypeCanvasModel` turns its fields into `macro:field` blocks and
// headings, and `materialize()` writes that model through a live ProseMirror
// schema. Two consequences worth stating out loud:
//
//   * **A live schema is required**, and this component has no editor open. It
//     borrows the bulk migration's answer — `useCanvasSchemaProbe`, one hidden
//     read-only editor whose only job is to have a `schema` — and mounts it
//     only while a seed actually wants a body.
//   * **`materialize()` refuses a non-empty body.** That refusal is the
//     safeguard, not an obstacle: if the schema is slow and somebody has
//     already typed into the blank page, the seed is dropped rather than
//     written over their words.
//
// The metadata write does NOT wait for the schema. If it did, `schemaVersion`
// could land after `DocumentEditorPage`'s template effect had already read the
// document as a legacy one and written a section per field — the exact
// invisible-content bug the `templateApplied` note above is about. So the meta
// goes down the moment the document syncs, the body joins it in the same
// transaction when the schema is ready, and in the (very short) window between
// them the document is an empty page rather than a sectioned one.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/react';
import { useYjsDoc, useCanvasDocument, CANVAS_BODY_KEY } from '@connorhoehn/realtime-modules/client';
import { useWebSocketContext } from '../../../contexts/WebSocketContext';
import { loadTypes } from '../../../hooks/useDocumentTypes';
import type { DocumentType } from '../../../types/documentType';
import { buildDocumentTypeCanvasModel } from './documentTypeCanvasModel';
import { useCanvasSchemaProbe } from './useCanvasSchemaProbe';
import {
  completeCanvasSeed,
  getCanvasSeeds,
  type CanvasSeed,
  subscribeCanvasSeeds,
} from './canvasSeedQueue';

/** Schema version that means "this document is a page". Mirrors `CANVAS_SCHEMA_VERSION`. */
const CANVAS_SCHEMA_VERSION = 2;

/** Give up rather than hold a subscription open forever on a document that never syncs. */
const SYNC_TIMEOUT_MS = 15_000;

interface CanvasSeederProps {
  seed: CanvasSeed;
  /** The live ProseMirror schema, or null until the probe's editor has started. */
  schema: Editor['schema'] | null;
  /** The type whose fields become the body, when the creator picked one. */
  type: DocumentType | null;
}

function CanvasSeeder({ seed, schema, type }: CanvasSeederProps) {
  const { doc, shape } = seed;
  const { ws, onMessage } = useWebSocketContext();
  const { ydoc, synced } = useYjsDoc({ documentId: doc.id, ws, onMessage });
  const canvas = useCanvasDocument({ ydoc });

  // `materialize` is the only thing read off `canvas`, and it is a
  // `useCallback` keyed on the Y.Doc — so pulling it out keeps this effect from
  // re-running every time the hook's `schemaVersion` state settles.
  const { materialize } = canvas;

  useEffect(() => {
    if (!synced || !ydoc) return;

    const yMeta = ydoc.getMap('meta');
    const body = ydoc.getXmlFragment(CANVAS_BODY_KEY);
    const alreadyCanvas = yMeta.get('schemaVersion') === CANVAS_SCHEMA_VERSION;
    // A type with no fields has no body to contribute; treating it as "wants a
    // body" would hold the seed open waiting for a schema in order to write an
    // empty document.
    // A bodyless seed (the pipeline transform) wants the canvas metadata only;
    // something else is about to write the body over CRDT.
    const wantsBody = !seed.bodyless && (!!seed.model || (!!type && type.fields.length > 0));

    // Idempotent: a reconnect that re-fires `synced`, or a second host, must
    // not write twice. (The writes are last-write-wins anyway, but not writing
    // is cheaper and keeps the update log clean.) A body that is already there
    // — ours, or somebody's typing — is finished either way.
    if (alreadyCanvas && (!wantsBody || body.length > 0)) {
      completeCanvasSeed(doc.id);
      return;
    }

    // Wait for the probe rather than write a body-less page and try to fill it
    // in later: `materialize` refuses a non-empty body, so a second pass has no
    // guarantee of landing. The `SYNC_TIMEOUT_MS` timer below is the escape.
    if (wantsBody && !schema) return;

    ydoc.transact(() => {
      if (!alreadyCanvas) {
        // The metadata a document normally receives when its section template
        // is applied. The header reads `meta.title` from the CRDT, not from the
        // document list, so skipping this leaves a page with a blank title.
        yMeta.set('id', doc.id);
        yMeta.set('title', doc.title);
        yMeta.set('sourceType', 'notes');
        yMeta.set('sourceId', '');
        yMeta.set('createdBy', doc.createdBy);
        yMeta.set('createdAt', doc.createdAt);
        yMeta.set('aiModel', '');
        yMeta.set('status', doc.status || 'draft');
        if (doc.type) yMeta.set('documentType', doc.type);
        // The template HAS been applied — as blocks, below — so the section
        // pass must not run. See the file header.
        yMeta.set('templateApplied', true);
        // The one thing that distinguishes a diagram from a page. An explicit
        // marker rather than inferring it later from "the body is exactly one
        // diagram macro": the body arrives over CRDT sync, so that inference is
        // UNKNOWN for the first frames, and treating unknown as "no" would flash
        // a normal page and thrash the sidebar on every open. Meta arrives with
        // the document, so the marker is known before the first paint.
        if (shape === 'diagram') yMeta.set('docShape', 'diagram');
        // Last, and in the same transaction as everything above.
        yMeta.set('schemaVersion', CANVAS_SCHEMA_VERSION);
      }

      // Nested inside the transaction above: Yjs merges a `transact` called
      // while one is open into the outer one, so the body and the metadata land
      // as a single update. `materialize` sets `schemaVersion` itself, which is
      // the same value written a few lines up — idempotent, not a conflict.
      if (wantsBody && schema && body.length === 0) {
        // A transformed document arrives with its body; a kick-started one gets
        // the type's field list.
        materialize(schema, seed.model ?? buildDocumentTypeCanvasModel(doc.title, type!).doc);
      }
    });

    completeCanvasSeed(doc.id);
  }, [synced, ydoc, doc, shape, schema, type, seed.model, seed.bodyless, materialize]);

  // A document that never syncs must not pin this component (and its WebSocket
  // subscription) open for the rest of the session. Dropping it means the
  // document stays a sectioned one, which is recoverable: the editor still
  // offers Convert, and so does the bulk migration.
  useEffect(() => {
    const t = setTimeout(() => completeCanvasSeed(doc.id), SYNC_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [doc.id]);

  return null;
}

/**
 * The document type a seed names, out of the local cache.
 *
 * The cache is the right place to look and not a shortcut. `ensureCookbookType`
 * writes the type there BEFORE the modal calls `onCreate`, precisely so the
 * type is present by the time anything downstream needs it, and
 * `DocumentEditorPage`'s template effect resolves the same way. A miss (a type
 * created in another tab, a cleared profile) means the page opens blank, which
 * is exactly what a page used to do.
 */
function useSeedTypes(seeds: readonly CanvasSeed[]): Map<string, DocumentType> {
  const ids = seeds
    .map((s) => s.documentTypeId)
    .filter((id): id is string => !!id)
    .join(',');
  return useMemo(() => {
    const wanted = new Set(ids.split(',').filter(Boolean));
    if (wanted.size === 0) return new Map<string, DocumentType>();
    const found = new Map<string, DocumentType>();
    for (const type of loadTypes()) {
      if (wanted.has(type.id)) found.set(type.id, type);
    }
    return found;
    // `ids` rather than `seeds`: the queue's array identity changes on every
    // enqueue/complete, and re-reading localStorage on each of those would be
    // pointless work.
  }, [ids]);
}

export default function CanvasSeedHost() {
  const seeds = useSyncExternalStore(subscribeCanvasSeeds, getCanvasSeeds, getCanvasSeeds);
  const types = useSeedTypes(seeds);

  /**
   * Whether any queued seed actually needs a ProseMirror schema.
   *
   * The probe is a real (hidden, read-only) Tiptap editor, so it is mounted
   * only while a typed page is waiting — a blank page and a diagram need no
   * schema, and that is the overwhelming majority of creates.
   */
  const needsSchema = seeds.some((s) => {
    if (s.model) return true;
    const type = s.documentTypeId ? types.get(s.documentTypeId) : undefined;
    return !!type && type.fields.length > 0;
  });
  // One frame of grace after the last typed seed finishes, so the probe is not
  // torn down and rebuilt if two documents are created back to back.
  const [probeActive, setProbeActive] = useState(false);
  useEffect(() => {
    if (needsSchema) {
      setProbeActive(true);
      return;
    }
    const t = setTimeout(() => setProbeActive(false), 1000);
    return () => clearTimeout(t);
  }, [needsSchema]);

  const { schema, probe } = useCanvasSchemaProbe(probeActive);

  return (
    <>
      {probe}
      {seeds.map((seed) => (
        <CanvasSeeder
          key={seed.doc.id}
          seed={seed}
          schema={schema}
          type={(seed.documentTypeId ? types.get(seed.documentTypeId) : undefined) ?? null}
        />
      ))}
    </>
  );
}
