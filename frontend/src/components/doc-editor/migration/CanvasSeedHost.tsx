// frontend/src/components/doc-editor/migration/CanvasSeedHost.tsx
//
// Turns "the user chose Page in the New Document modal" into the one fact the
// editor branches on: `meta.schemaVersion = 2` on the new document's Y.Doc.
//
// Mounted once, near the root (DocumentsDomainProvider), so whichever New
// Document modal was used — the list page's or the app shell's — lands here.
// Renders nothing.
//
// ## Why this is not a conversion
//
// A brand-new page has no legacy content, so there is nothing to migrate and
// no `DocModel` to materialise. What it needs is a schemaVersion and the
// opening metadata a document normally gets from the section-template pass,
// written together in ONE Y.js transaction so no peer and no snapshot ever
// observes a half-seeded document.
//
// `templateApplied` is part of that write on purpose. It is the guard
// `DocumentEditorPage` checks before auto-creating one section per document-
// type field, and a page is supposed to open as a blank sheet — the New
// Document modal says so in as many words. Setting it here is how that promise
// is kept; without it the first person to open the page would silently accrue
// a set of invisible section objects in the CRDT.

import { useEffect, useSyncExternalStore } from 'react';
import { useYjsDoc } from '@connorhoehn/realtime-modules/client';
import { useWebSocketContext } from '../../../contexts/WebSocketContext';
import type { DocumentInfo } from '../../../hooks/useDocuments';
import {
  completeCanvasSeed,
  getCanvasSeeds,
  type SeedShape,
  subscribeCanvasSeeds,
} from './canvasSeedQueue';

/** Schema version that means "this document is a page". Mirrors `CANVAS_SCHEMA_VERSION`. */
const CANVAS_SCHEMA_VERSION = 2;

/** Give up rather than hold a subscription open forever on a document that never syncs. */
const SYNC_TIMEOUT_MS = 15_000;

function CanvasSeeder({ doc, shape }: { doc: DocumentInfo; shape: SeedShape }) {
  const { ws, onMessage } = useWebSocketContext();
  const { ydoc, synced } = useYjsDoc({ documentId: doc.id, ws, onMessage });

  useEffect(() => {
    if (!synced || !ydoc) return;

    const yMeta = ydoc.getMap('meta');
    // Idempotent: a reconnect that re-fires `synced`, or a second host, must
    // not write twice. (The write itself is last-write-wins anyway, but not
    // writing is cheaper and keeps the update log clean.)
    if (yMeta.get('schemaVersion') === CANVAS_SCHEMA_VERSION) {
      completeCanvasSeed(doc.id);
      return;
    }

    ydoc.transact(() => {
      // The metadata a document normally receives when its section template is
      // applied. The header reads `meta.title` from the CRDT, not from the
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
      // A page starts blank — no sections are created for it.
      yMeta.set('templateApplied', true);
      // The one thing that distinguishes a diagram from a page. An explicit
      // marker rather than inferring it later from "the body is exactly one
      // diagram macro": the body arrives over CRDT sync, so that inference is
      // UNKNOWN for the first frames, and treating unknown as "no" would flash a
      // normal page and thrash the sidebar on every open. Meta arrives with the
      // document, so the marker is known before the first paint.
      if (shape === 'diagram') yMeta.set('docShape', 'diagram');
      // Last, and in the same transaction as everything above.
      yMeta.set('schemaVersion', CANVAS_SCHEMA_VERSION);
    });

    completeCanvasSeed(doc.id);
  }, [synced, ydoc, doc, shape]);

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

export default function CanvasSeedHost() {
  const seeds = useSyncExternalStore(subscribeCanvasSeeds, getCanvasSeeds, getCanvasSeeds);

  return (
    <>
      {seeds.map(({ doc, shape }) => (
        <CanvasSeeder key={doc.id} doc={doc} shape={shape} />
      ))}
    </>
  );
}
