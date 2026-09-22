// Phase 51 / hub#71 — Diagram editor renderer.
//
// v1 stores the selected image as a data-URL in section.metadata. Same
// design as FileUpload but specialized to images: accepts image/* in
// the file input and renders a thumbnail preview when set.
//
// Styling: `Input` (alt-text field) + `Button` (variant="link", the
// textual "Remove" action) composites from ui-components plus Tailwind
// v4 token classes — no inline `style={{...}}`.
//
// The library's `DiagramCanvas`/`MermaidBlock`/`CodeBlock`/`CodeEditor`
// primitives were checked and don't fit: this section stores an uploaded
// raster/SVG image (`imageDataUrl`), not a text-based diagram source —
// there is no diagram grammar here to edit in a `CodeEditor` or fail to
// parse into an `InlineAlert`. `FileUploadDrop` was considered and NOT
// used for the same reason as FileUploadEditorRenderer: its hidden
// `<input type="file">` carries no data-testid, which would break
// `screen.getByTestId('diagram-input-...')` in newSectionTypes.test.tsx.
// All data-testid attributes (`diagram-editor-`, `diagram-image-`,
// `diagram-alt-`, `diagram-remove-`, `diagram-empty-`, `diagram-input-`)
// and the FileReader-based CRDT write via onUpdateSection are unchanged.

import { useState } from 'react';
import { Button, Input } from '@connorhoehn/ui-components';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { SectionRendererProps } from '../types';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

interface DiagramMeta {
  imageDataUrl?: string;
  alt?: string;
}

export default function DiagramEditorRenderer({
  section, editable, onUpdateSection,
}: SectionRendererProps) {
  const meta = (section.metadata ?? {}) as DiagramMeta;
  const [busy, setBusy] = useState(false);

  const handleFile = (file: File): void => {
    setBusy(true);
    const reader = new FileReader();
    reader.onload = () => {
      onUpdateSection?.({
        metadata: {
          ...(section.metadata ?? {}),
          imageDataUrl: typeof reader.result === 'string' ? reader.result : '',
          alt: meta.alt ?? file.name,
        },
      });
      setBusy(false);
    };
    reader.onerror = () => setBusy(false);
    reader.readAsDataURL(file);
  };

  const setAlt = (alt: string): void => {
    onUpdateSection?.({
      metadata: { ...(section.metadata ?? {}), alt },
    });
  };

  const clear = (): void => {
    onUpdateSection?.({
      metadata: { ...(section.metadata ?? {}), imageDataUrl: undefined, alt: undefined },
    });
  };

  return (
    <div data-testid={`diagram-editor-${section.id}`}>
      {meta.imageDataUrl ? (
        <div className="flex flex-col gap-2">
          <img
            data-testid={`diagram-image-${section.id}`}
            src={meta.imageDataUrl}
            alt={meta.alt ?? ''}
            className="max-h-[320px] max-w-full rounded-md border border-border"
          />
          {editable && (
            <div className="flex items-center gap-2">
              <Input
                type="text"
                data-testid={`diagram-alt-${section.id}`}
                value={meta.alt ?? ''}
                placeholder="Alt text"
                onChange={(e) => setAlt(e.target.value)}
                size="sm"
                className="flex-1"
              />
              <Button
                type="button"
                variant="link"
                size="sm"
                data-testid={`diagram-remove-${section.id}`}
                onClick={clear}
                className="shrink-0 text-danger-fg hover:text-danger-fg"
              >
                Remove
              </Button>
            </div>
          )}
        </div>
      ) : (
        <label
          data-testid={`diagram-empty-${section.id}`}
          className={cn(
            'block rounded-lg border border-dashed border-border-emphasis bg-surface-inset px-4 py-3.5 text-center text-[13px] text-text-secondary',
            editable ? 'cursor-pointer' : 'cursor-default',
          )}
        >
          {busy ? 'Reading image…' : (section.placeholder ?? 'Upload an image (PNG / JPG / SVG)')}
          <input
            type="file"
            accept="image/*"
            data-testid={`diagram-input-${section.id}`}
            disabled={!editable}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
        </label>
      )}
    </div>
  );
}
