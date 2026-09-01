// frontend/src/components/doc-editor/canvas/legacyDocModel.ts
//
// The legacy sectioned document, as the `DocModel` a canvas conversion starts
// from.
//
// The transform itself is `migrateLegacyDocument` in
// `distributed-core/applications/document` — a pure data→data function that
// cannot touch a Y.Doc. What lives here is the one thing the chassis refuses to
// know: how to turn a section's rich-text `Y.XmlFragment` into canvas blocks.
// That needs ProseMirror, which is an application concern, so the chassis takes
// it as the `prose` callback and this file supplies it.

import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { pmToDocModel, type PmNode } from '@connorhoehn/realtime-modules/adapters/tiptap';
import {
  migrateLegacyDocument,
  type LegacyDocument,
  type MigrationResult,
} from 'distributed-core/applications/document';
import type * as Y from 'yjs';
import type { DocumentMeta, Section } from '../../../types/document';

/**
 * Meta keys that describe the EDITOR's state rather than the document, so they
 * must not become front matter on the page. `title` is excluded by the chassis
 * already (it becomes the H1); these are ours.
 */
const EXCLUDE_META_KEYS = ['templateApplied', 'activeCallSessionId', 'schemaVersion'] as const;

export interface BuildLegacyModelOptions {
  meta: DocumentMeta | null;
  sections: readonly Section[];
  /** The page's `getSectionFragment` — the live prose per section. */
  getSectionFragment: (sectionId: string) => Y.XmlFragment | null | undefined;
}

/**
 * Reads the legacy substrate and returns the canvas model plus the migration
 * report.
 *
 * Nothing here writes: the caller hands the model to `materialize()`, which is
 * what performs the single Y.js transaction. Calling this twice is free, which
 * is why the pane can compute it on every render without a guard.
 */
export function buildLegacyCanvasModel({
  meta,
  sections,
  getSectionFragment,
}: BuildLegacyModelOptions): MigrationResult {
  const legacy: LegacyDocument = {
    meta: (meta ?? {}) as unknown as LegacyDocument['meta'],
    sections: sections.map((s) => ({
      id: s.id,
      type: s.type,
      title: s.title,
      sectionType: s.sectionType,
      collapsed: s.collapsed,
      placeholder: s.placeholder,
      metadata: s.metadata as LegacySectionMetadata,
      items: (s.items ?? []) as unknown as LegacySectionItems,
    })),
  };

  return migrateLegacyDocument(legacy, {
    excludeMetaKeys: EXCLUDE_META_KEYS,
    prose: (sectionId) => {
      const fragment = getSectionFragment(sectionId);
      // `undefined` means "this section has no prose", which the report counts
      // under `sectionsWithoutProse`. An empty array would claim the section
      // had content that converted to nothing.
      if (!fragment || fragment.length === 0) return undefined;
      const pm = yXmlFragmentToProsemirrorJSON(fragment) as PmNode;
      const model = pmToDocModel(pm, {});
      return model.content.length > 0 ? model.content : undefined;
    },
  });
}

/** `LegacySection['items']`, restated so the cast above has a name. */
type LegacySectionItems = NonNullable<NonNullable<LegacyDocument['sections']>[number]['items']>;
type LegacySectionMetadata = NonNullable<LegacyDocument['sections']>[number]['metadata'];
