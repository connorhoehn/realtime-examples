// Phase 51 / hub#71 — File Upload editor renderer.
//
// v1: stores the selected file as a data-URL in section.metadata so the
// content survives a save without an external storage pipeline. A future
// task can swap the data-URL for an S3-equivalent upload (LocalStack
// in dev). The reader component renders a download link from whatever
// is stored.
//
// Styling: `FileUploadDrop` (the drop zone) and `Button` (variant="link",
// the × remove action) composites from ui-components plus Tailwind v4 token
// classes — no inline `style={{...}}`.
//
// The drop zone was a hand-rolled `<label>` + hidden `<input type="file">`
// for one reason: `FileUploadDrop`'s own hidden input carried no
// data-testid (only `aria-hidden` / `tabIndex=-1`), and there is no
// cross-browser way to drive a real file picker, so
// `screen.getByTestId('file-upload-input-…')` in newSectionTypes.test.tsx
// had nothing to fire a `change` at. `inputTestId` (2.352.0) is that hook,
// and the zone now comes with drag-and-drop, which the `<label>` never had.
//
// Still NOT used: the `integrations/realtime-modules` `useFileUpload`
// wrapper drives a real upload flow, which would change persistence
// behaviour — this section intentionally stores a data-URL, not an
// uploaded-object reference. All data-testid attributes
// (`file-upload-editor-`, `file-upload-empty-`, `file-upload-input-`,
// `file-upload-remove-`) and the FileReader-based CRDT write via
// onUpdateSection are unchanged.

import { useState } from 'react';
import { Button, FileUploadDrop } from '@connorhoehn/ui-components/shared';
import type { SectionRendererProps } from '../types';

interface FileMeta {
  fileName?: string;
  fileDataUrl?: string;
  fileSize?: number;
}

function readMeta(section: SectionRendererProps['section']): FileMeta {
  const m = (section.metadata ?? {}) as FileMeta;
  return m;
}

export default function FileUploadEditorRenderer({
  section, editable, onUpdateSection,
}: SectionRendererProps) {
  const meta = readMeta(section);
  const [busy, setBusy] = useState(false);

  const handleFile = (file: File): void => {
    setBusy(true);
    const reader = new FileReader();
    reader.onload = () => {
      onUpdateSection?.({
        metadata: {
          ...(section.metadata ?? {}),
          fileName: file.name,
          fileDataUrl: typeof reader.result === 'string' ? reader.result : '',
          fileSize: file.size,
        },
      });
      setBusy(false);
    };
    reader.onerror = () => setBusy(false);
    reader.readAsDataURL(file);
  };

  const clear = (): void => {
    onUpdateSection?.({
      metadata: {
        ...(section.metadata ?? {}),
        fileName: undefined,
        fileDataUrl: undefined,
        fileSize: undefined,
      },
    });
  };

  return (
    <div data-testid={`file-upload-editor-${section.id}`}>
      {meta.fileName ? (
        <div className="flex items-center gap-2.5 rounded-md border border-border bg-surface-panel px-3 py-2 text-[13px]">
          <span className="text-base" aria-hidden="true">📎</span>
          <span className="flex-1 font-medium text-text-primary">{meta.fileName}</span>
          {typeof meta.fileSize === 'number' && (
            <span className="text-[11px] text-text-tertiary">
              {(meta.fileSize / 1024).toFixed(1)} kB
            </span>
          )}
          {editable && (
            <Button
              type="button"
              variant="link"
              size="sm"
              data-testid={`file-upload-remove-${section.id}`}
              onClick={clear}
              aria-label="Remove file"
              className="shrink-0 px-1.5 text-danger-fg hover:text-danger-fg"
            >
              ×
            </Button>
          )}
        </div>
      ) : (
        <FileUploadDrop
          data-testid={`file-upload-empty-${section.id}`}
          inputTestId={`file-upload-input-${section.id}`}
          disabled={!editable}
          label={busy ? 'Reading file…' : (section.placeholder ?? 'Click to upload a file')}
          onFiles={(files) => {
            const f = files[0];
            if (f) handleFile(f);
          }}
        />
      )}
    </div>
  );
}
