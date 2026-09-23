// scripts/seed/pageSnapshot.mjs
//
// Build a PAGE document's Y.Doc state for seed scripts.
//
// The sectioned document format is deprecated (see
// docs/design/documents-editor-handoff/DEPRECATION-sectioned-documents.md), so
// seeds create pages. A document with no `meta.schemaVersion` opens in the
// legacy sectioned editor; this writes the same meta keys the client's canvas
// seeder and platform-api's `ensureCanvasMeta` write (schemaVersion 2 …) plus a
// `body` fragment the page editor renders.
//
// Two ways to land it:
//   - over the gateway: `{ service: 'crdt', action: 'seedDocument', channel:
//     'doc:<id>', snapshot: pageSnapshotBase64(...), sourceRevision }` on a
//     freshly created (empty) document — the server accepts schemaVersion 2 only;
//   - straight into DDB-local: `gzippedPageSnapshot(...)` as a `crdt-snapshots`
//     row, ONLY when the document has no snapshot yet.

import * as Y from 'yjs';
import { gzipSync } from 'node:zlib';

export const CANVAS_SCHEMA_VERSION = 2;

/**
 * @param {{ id: string, title: string, createdBy: string, type?: string, createdAt?: string,
 *           blocks?: Array<{ heading?: string, level?: number, text?: string }> }} seed
 * @returns {Uint8Array} a full Yjs state update
 */
export function buildPageUpdate(seed) {
  const doc = new Y.Doc();
  doc.transact(() => {
    const meta = doc.getMap('meta');
    meta.set('id', seed.id);
    meta.set('title', seed.title);
    meta.set('sourceType', 'notes');
    meta.set('sourceId', '');
    meta.set('createdBy', seed.createdBy);
    meta.set('createdAt', seed.createdAt ?? new Date().toISOString());
    meta.set('aiModel', '');
    meta.set('status', 'draft');
    if (seed.type) meta.set('documentType', seed.type);
    meta.set('templateApplied', true);
    meta.set('schemaVersion', CANVAS_SCHEMA_VERSION);

    const body = doc.getXmlFragment('body');
    const nodes = [];
    for (const block of seed.blocks ?? []) {
      if (block.heading) {
        const h = new Y.XmlElement('heading');
        h.setAttribute('level', block.level ?? 2);
        h.insert(0, [new Y.XmlText(block.heading)]);
        nodes.push(h);
      }
      if (block.text) {
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText(block.text)]);
        nodes.push(p);
      }
    }
    if (nodes.length === 0) nodes.push(new Y.XmlElement('paragraph'));
    body.insert(0, nodes);
  });
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

export function pageSnapshotBase64(seed) {
  return Buffer.from(buildPageUpdate(seed)).toString('base64');
}

export function gzippedPageSnapshot(seed) {
  return gzipSync(Buffer.from(buildPageUpdate(seed)));
}
