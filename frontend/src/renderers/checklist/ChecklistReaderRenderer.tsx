// frontend/src/renderers/checklist/ChecklistReaderRenderer.tsx
//
// Read-mode renderer for checklist documents: optional rich-text intro,
// a completion bar, and the item list with reader-side checkboxes.
//
// Styling: `Checkbox` + `ProgressBar` composites from ui-components,
// Tailwind v4 token classes everywhere else — no inline `style={{...}}`,
// matching the ReaderSectionCard migration pattern (3bce8b72).
//
// The done-count / percent label row stays hand-written text (not
// `ProgressBar`'s own built-in label) because the original colors the
// percentage green only once every item is done, and `ProgressBar` always
// renders its ratio/percent side in the same neutral tone — using its
// built-in label would drop that signal. `EmptyState` was considered for
// "No items." but its smallest size still reserves a minimum block height
// and a glyph, which would change this compact section's layout; the
// original is a single italic line, so it stays plain text with token
// classes rather than reaching for a composite that doesn't fit.

import type { SectionRendererProps } from '../types';
import type { TaskItem } from '../../types/document';
import { TiptapEditor } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { Checkbox, ProgressBar, Inline } from '@connorhoehn/ui-components';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export default function ChecklistReaderRenderer({
  section,
  fragment,
  ydoc,
  provider,
  onUpdateItem,
  onNavigateToEditor,
}: SectionRendererProps) {
  const items = section.items;
  const total = items.length;
  const doneCount = items.filter(i => i.status === 'done').length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  const complete = pct === 100;

  return (
    <div>
      {fragment && ydoc && (
        <div className="mb-2.5">
          <TiptapEditor
            fragment={fragment}
            ydoc={ydoc}
            provider={provider ?? null}
            user={{ name: '', color: 'var(--color-text-secondary, #6b7280)' }}
            editable={false}
            sectionId={section.id}
          />
        </div>
      )}

      {total > 0 && (
        <div className="mb-2.5">
          <div className="flex justify-between mb-1">
            <span className="text-[11px] font-semibold text-text-secondary">{doneCount} / {total} done</span>
            <span className={cn('text-[11px] font-semibold', complete ? 'text-success-fg' : 'text-text-secondary')}>{pct}%</span>
          </div>
          <ProgressBar
            value={doneCount}
            max={total}
            size="sm"
            color={complete ? 'var(--color-success)' : 'var(--color-info)'}
            aria-label="Checklist progress"
          />
        </div>
      )}

      {total === 0 ? (
        <div className="text-text-tertiary italic text-[13px]">No items.</div>
      ) : (
        <div>
          {items.map((item: TaskItem) => {
            const done = item.status === 'done';
            return (
              <Inline
                key={item.id}
                gap="sm"
                align="center"
                wrap={false}
                className="py-[5px] border-b border-border-subtle"
              >
                <Checkbox
                  checked={done}
                  onChange={() => onUpdateItem?.(item.id, { status: done ? 'pending' : 'done' })}
                  disabled={!onUpdateItem}
                  aria-label={item.text || 'Untitled'}
                  className="accent-success shrink-0"
                />
                <span className={cn(
                  'text-[13px] flex-1 leading-[1.4]',
                  done ? 'text-text-tertiary line-through' : 'text-text-primary',
                )}>
                  {item.text || <span className="text-text-disabled italic">Untitled</span>}
                </span>
              </Inline>
            );
          })}
        </div>
      )}

      {onNavigateToEditor && (
        <button
          type="button"
          onClick={() => onNavigateToEditor(section.id)}
          className="mt-2 bg-transparent border-none text-info-fg text-xs cursor-pointer p-0 font-[inherit]"
        >
          Edit in editor →
        </button>
      )}
    </div>
  );
}
