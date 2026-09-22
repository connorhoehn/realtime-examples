// frontend/src/components/shared/TagEditor.tsx
//
// Reusable tag input: a small text field plus a chip strip. Enter adds the
// current draft as a tag (trimmed, lowercased, duplicates dropped); clicking
// the × on a chip removes it. An optional `suggestions` prop renders a
// popover below the input showing the currently-unused suggestions that match
// the draft — click one to add it.

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Chip, Input, InlineMenu } from '@connorhoehn/ui-components';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TagEditorProps {
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalize(raw: string): string {
  return raw.trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function TagEditor({
  value,
  onChange,
  placeholder = 'add tag...',
  suggestions,
}: TagEditorProps) {
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const addTag = (raw: string) => {
    const normalized = normalize(raw);
    if (!normalized) return;
    if (value.includes(normalized)) {
      setDraft('');
      return;
    }
    onChange([...value, normalized]);
    setDraft('');
  };

  const removeTag = (tag: string) => {
    onChange(value.filter((t) => t !== tag));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTag(draft);
      return;
    }
    if (e.key === 'Backspace' && draft === '' && value.length > 0) {
      // Convenience: remove last tag when backspacing an empty input.
      e.preventDefault();
      removeTag(value[value.length - 1]);
    }
  };

  // Unused suggestions matching the current draft (case-insensitive substring).
  const shownSuggestions = useMemo(() => {
    if (!suggestions || suggestions.length === 0) return [];
    const q = draft.trim().toLowerCase();
    const used = new Set(value.map((t) => t.toLowerCase()));
    return suggestions
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0 && !used.has(s))
      .filter((s) => (q ? s.includes(q) : true))
      .slice(0, 12);
  }, [suggestions, value, draft]);

  const showPopover = focused && shownSuggestions.length > 0;

  return (
    <div className="relative flex flex-wrap items-center gap-1.5" data-testid="tag-editor">
      {value.map((tag) => (
        <Chip
          key={tag}
          tone="neutral"
          data-testid={`tag-chip-${tag}`}
          onRemove={() => removeTag(tag)}
          removeLabel={`Remove tag ${tag}`}
          removeTestId={`tag-chip-${tag}-remove`}
        >
          {tag}
        </Chip>
      ))}
      <div className="relative">
        <Input
          ref={inputRef}
          data-testid="tag-editor-input"
          type="text"
          size="sm"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            // Small delay so suggestion clicks register before the popover hides.
            setTimeout(() => setFocused(false), 120);
          }}
          placeholder={placeholder}
          className="!w-[140px] !min-w-[120px] text-xs"
        />
        <InlineMenu
          open={showPopover}
          onClose={() => setFocused(false)}
          trigger={inputRef}
          data-testid="tag-suggestions"
          aria-label="Tag suggestions"
          className="flex max-w-xs flex-wrap gap-1 p-1.5"
        >
          {shownSuggestions.map((s) => (
            <Button
              key={s}
              type="button"
              variant="ghost"
              size="sm"
              onMouseDown={(e) => {
                // Prevent the blur from firing before we handle the click.
                e.preventDefault();
              }}
              onClick={() => addTag(s)}
              className="border border-dashed border-border-emphasis bg-surface-hover px-2 py-0.5 text-[11px] font-semibold text-text-secondary"
            >
              + {s}
            </Button>
          ))}
        </InlineMenu>
      </div>
    </div>
  );
}
