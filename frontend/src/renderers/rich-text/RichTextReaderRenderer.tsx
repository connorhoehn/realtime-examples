// frontend/src/renderers/rich-text/RichTextReaderRenderer.tsx
//
// Reader-mode renderer for sectionType='rich-text'.
// Shows read-only Tiptap content with a jump-to-editor link.
//
// Styling: `Prose` (the tinted callout wrapping the read-only Tiptap
// content — `tone="info"` matches the box's previous literal sky-blue
// palette) + `InlinePlaceholder` ("No content.") + `Button`
// (variant="link", "Edit in editor →") composites from ui-components,
// plus Tailwind v4 token classes for the callout's border/background — no
// inline `style={{...}}`.

import { Prose, InlinePlaceholder, Button } from '@connorhoehn/ui-components/shared';
import type { SectionRendererProps } from '../types';
import { TiptapEditor } from '@connorhoehn/realtime-modules/adapters/tiptap';

export default function RichTextReaderRenderer({
  section,
  fragment,
  ydoc,
  provider,
  onNavigateToEditor,
}: SectionRendererProps) {
  const hasContent = !!fragment && !!ydoc;

  return (
    <div>
      {hasContent ? (
        <Prose
          size="sm"
          tone="info"
          className="rounded-md border border-info-border border-l-[3px] border-l-info bg-info-bg px-3.5 py-2.5"
        >
          <TiptapEditor
            fragment={fragment}
            ydoc={ydoc}
            provider={provider ?? null}
            user={{ name: '', color: '#6b7280' }}
            editable={false}
            sectionId={section.id}
          />
        </Prose>
      ) : (
        <InlinePlaceholder size="sm">No content.</InlinePlaceholder>
      )}

      {onNavigateToEditor && (
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => onNavigateToEditor(section.id)}
          className="mt-2 px-0"
        >
          Edit in editor →
        </Button>
      )}
    </div>
  );
}
