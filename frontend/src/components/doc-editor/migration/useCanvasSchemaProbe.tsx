// frontend/src/components/doc-editor/migration/useCanvasSchemaProbe.tsx
//
// One live ProseMirror schema, for a surface that has no document open.
//
// `materialize(schema, model)` does `Node.fromJSON(schema, …)`, and that schema
// has to be a LIVE editor's. Building one from `prosemirror-model` directly
// would put a second copy of that package in the module graph — the exact
// `instanceof` break the app's `optimizeDeps.exclude` entries exist to prevent.
// So the only honest way to get a schema is to mount an editor and ask it.
//
// The document page solves this with `CanvasDocumentView`'s `schemaProbe`: a
// hidden, read-only editor bound to the document's own (still empty) body. The
// bulk migration cannot reuse that, because it has no single document — so it
// mounts ONE probe against a throwaway in-memory Y.Doc and reuses the schema
// across every document in the run. A ProseMirror `Schema` is immutable and
// carries no document state, so one is genuinely enough.
//
// Read-only, no provider, `hidden`: the probe must not publish presence, must
// not accept a caret, and must not be reachable by tab.

import { useEffect, useMemo, useState } from 'react';
import * as Y from 'yjs';
import type { Editor } from '@tiptap/react';
import { TiptapEditor } from '@connorhoehn/ui-components/doc-editor';
import { CANVAS_EXTENSIONS } from './canvasExtensions';

export interface CanvasSchemaProbe {
  /** Null until the editor has started. Callers must wait. */
  schema: Editor['schema'] | null;
  /** Mount this somewhere in the tree. It renders nothing visible. */
  probe: React.ReactNode;
}

/**
 * @param active Mount the probe at all. False tears the throwaway Y.Doc down,
 *   so a closed dialog is not holding a ProseMirror editor open.
 */
export function useCanvasSchemaProbe(active: boolean): CanvasSchemaProbe {
  const [editor, setEditor] = useState<Editor | null>(null);

  // One Y.Doc per activation. Recreated (rather than reused) so a reopened
  // dialog cannot inherit a destroyed doc.
  const ydoc = useMemo(() => (active ? new Y.Doc() : null), [active]);
  useEffect(() => {
    if (!ydoc) return;
    return () => {
      ydoc.destroy();
    };
  }, [ydoc]);

  useEffect(() => {
    if (!active) setEditor(null);
  }, [active]);

  const probe = ydoc ? (
    <div hidden aria-hidden="true" data-testid="bulk-migration-schema-probe">
      <TiptapEditor
        fragment={ydoc.getXmlFragment('schema-probe')}
        ydoc={ydoc}
        provider={null}
        user={{ name: 'schema probe', color: '#888888' }}
        editable={false}
        extensions={CANVAS_EXTENSIONS}
        chrome="none"
        hideToolbar
        onEditorReady={(e) => setEditor((e as Editor | null) ?? null)}
      />
    </div>
  ) : null;

  return { schema: editor?.schema ?? null, probe };
}
