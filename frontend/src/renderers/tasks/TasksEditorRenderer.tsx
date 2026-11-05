// frontend/src/renderers/tasks/TasksEditorRenderer.tsx
//
// Editor-mode renderer for sectionType='tasks'.
// Pure TODO list — no rich-text editor; items are added and edited inline.
//
// Styling: `InlinePlaceholder` (the "No items yet." line) + `Button`
// (variant="ghost", the dashed "+ Add item" action — matching
// ChecklistEditorRenderer/DecisionsEditorRenderer's add-button precedent)
// composites from ui-components, plus Tailwind v4 token classes — no
// inline `style={{...}}`. CRDT-bound onAddItem/onUpdateItem/onRemoveItem
// and all TaskList behaviour are unchanged.

import { useRef } from 'react';
import { Button, InlinePlaceholder } from '@connorhoehn/ui-components/shared';
import type { SectionRendererProps } from '../types';
import TaskList from '../../components/doc-editor/TaskList';

export default function TasksEditorRenderer({
  section,
  editable,
  onAddItem,
  onUpdateItem,
  onRemoveItem,
}: SectionRendererProps) {
  const focusLastItemRef = useRef(false);

  const handleAddItem = () => {
    onAddItem?.({
      text: '',
      status: 'pending',
      assignee: '',
      ackedBy: '',
      ackedAt: '',
      priority: 'medium',
      notes: '',
    });
    focusLastItemRef.current = true;
  };

  return (
    <div className="py-1">
      {section.items.length > 0 || editable ? (
        <TaskList
          items={section.items}
          editable={editable}
          onUpdateItem={(id, patch) => onUpdateItem?.(id, patch)}
          onRemoveItem={(id) => onRemoveItem?.(id)}
          focusLastItem={focusLastItemRef}
        />
      ) : null}

      {section.items.length === 0 && !editable && (
        <InlinePlaceholder size="sm">No items yet.</InlinePlaceholder>
      )}

      {editable && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleAddItem}
          className="mt-2 border border-dashed border-border-emphasis text-text-secondary"
        >
          + Add item
        </Button>
      )}
    </div>
  );
}
