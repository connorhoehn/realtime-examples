// frontend/src/renderers/rich-text/RichTextEditorRenderer.tsx
//
// Editor-mode renderer for sectionType='rich-text'.
// Wraps TiptapEditor — no task list.

import type { SectionRendererProps } from '../types';
import { TiptapEditor } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { useSuggestionModeOptional } from '../../editor/suggestions/SuggestionModeContext';

export default function RichTextEditorRenderer({
  section,
  fragment,
  ydoc,
  provider,
  user,
  editable,
  onUpdateCursorInfo,
}: SectionRendererProps) {
  // Suggestion mode is opt-in: null when no provider is mounted, in which
  // case this is exactly the editor it has always been.
  const suggestions = useSuggestionModeOptional();

  if (!fragment || !ydoc) {
    return (
      <div style={{ color: '#94a3b8', fontStyle: 'italic', fontSize: 13, padding: '8px 0' }}>
        No content yet.
      </div>
    );
  }

  return (
    <TiptapEditor
      fragment={fragment}
      ydoc={ydoc}
      provider={provider ?? null}
      user={user ?? { name: 'Anonymous', color: '#6b7280' }}
      editable={editable}
      placeholder={section.placeholder ?? 'Write content...'}
      sectionId={section.id}
      onUpdateCursorInfo={onUpdateCursorInfo}
      // Read only at editor construction (schema-affecting), so the array's
      // identity is stable per document — see SuggestionModeProvider.
      {...(suggestions ? { extensions: suggestions.extensions } : {})}
    />
  );
}
