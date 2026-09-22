// frontend/src/components/pipelines/ImagePickerInput.tsx
//
// Combined image picker for trigger-input forms. Lets the user provide
// an image by:
//   - pasting a URL (POSTs /api/images/from-url server-side), OR
//   - picking a file from disk (POSTs /api/images with raw bytes).
//
// Both paths resolve to the same UploadedImage shape; the parent stores
// the result in trigger-input values so the rest of the Run flow can
// thread `{imageId, ...meta}` into `context.trigger.<key>`.
//
// Renders a thumbnail preview from imageDisplayUrl() once a value is
// committed.
//
// Migrated to ui-components composites + Tailwind token classes (repo
// CLAUDE.md frontend rule): `Input`/`Button` for the URL row, `FileUploadDrop`
// for the file picker (its own drag/drop + click-to-choose + validation
// banner replace the hand-rolled dropzone), and `Chip` for the imageId
// meta badge. No data-testid exists on this component today (unlike
// FileUploadEditorRenderer/DiagramEditorRenderer, which stuck with a raw
// `<input>` specifically to keep a testid FileUploadDrop's hidden input
// doesn't carry), so there's nothing here for FileUploadDrop's aria-hidden
// input to break.

import { useEffect, useState, type ClipboardEvent, type SyntheticEvent } from 'react';
import { Button, Chip, FileUploadDrop, Input } from '@connorhoehn/ui-components';
import { useIdentityContext } from '../../contexts/IdentityContext';
import {
  ALLOWED_MIME,
  ImageUploadError,
  uploadImage,
  uploadImageFromUrl,
  type UploadedImage,
} from '../../lib/imageUpload';
import { useAuthedImageUrl, TRANSPARENT_PIXEL } from '../../hooks/useAuthedAttachmentSrc';

export interface ImagePickerInputProps {
  /** Display name shown above the picker (the trigger context key). */
  label: string;
  /** Current resolved value, when one exists. */
  value: UploadedImage | null;
  /** Called once an upload (file or URL) resolves successfully. */
  onChange: (next: UploadedImage | null) => void;
  /** Optional autofocus for the URL input — first key in the form. */
  autoFocus?: boolean;
}

export default function ImagePickerInput({
  label,
  value,
  onChange,
  autoFocus,
}: ImagePickerInputProps) {
  const { idToken } = useIdentityContext();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Wave 11.4: thumb loading skeleton — true until onLoad or onError fires.
  const [thumbLoaded, setThumbLoaded] = useState(false);
  // platform-api's GET /api/images/:id is behind the app's global requireAuth
  // and a bare <img> sends no bearer, so this thumbnail 401s in any
  // authenticated deployment — visible locally only because dev runs
  // SKIP_AUTH=true.
  const getImageUrl = useAuthedImageUrl();
  const thumbSrc = value ? getImageUrl(value.imageId) : TRANSPARENT_PIXEL;

  const runUpload = async (action: () => Promise<UploadedImage>) => {
    setBusy(true);
    setError(null);
    setThumbLoaded(false);
    try {
      const result = await action();
      onChange(result);
      setUrl('');
    } catch (err) {
      if (err instanceof ImageUploadError) {
        setError(err.message);
      } else {
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFetchUrl = () => {
    if (!url.trim()) return;
    void runUpload(() => uploadImageFromUrl(url, { authToken: idToken ?? undefined }));
  };

  const handleFile = (file: File) => {
    void runUpload(() => uploadImage(file, { authToken: idToken ?? undefined }));
  };

  // Clipboard paste — Cmd/Ctrl-V anywhere in the modal lifts the
  // pasted image into the picker. Screenshots taken via the OS
  // capture tool (macOS Cmd+Shift+5, Win Snipping Tool) land on the
  // clipboard as `image/png`, so this turns the picker into a one-
  // shortcut workflow for "grab a screenshot and run it through".
  //
  // Strategy: capture-phase window listener gated by `!value` so we
  // don't intercept paste events when the user has already chosen
  // an image (avoids stealing focus + paste from other inputs).
  useEffect(() => {
    if (value || busy) return;
    const onPaste = (e: Event) => {
      const ce = e as unknown as ClipboardEvent;
      const items = (ce.clipboardData ?? (window as unknown as { clipboardData?: DataTransfer }).clipboardData)?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            handleFile(file);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste as unknown as EventListener, { capture: true });
    return () => {
      window.removeEventListener('paste', onPaste as unknown as EventListener, { capture: true });
    };
    // handleFile is stable per render of this component (depends on
    // idToken + runUpload which both close over current state); we
    // intentionally re-bind on value/busy changes so the gate works.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, busy]);

  return (
    <div className="flex flex-col gap-2 text-xs">
      <span className="font-semibold text-text-primary">{label}</span>

      {/* URL input + fetch button */}
      <div className="flex gap-1.5 items-stretch">
        <Input
          type="url"
          size="sm"
          spellCheck={false}
          placeholder="Paste an image URL (https://…)"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !busy && url.trim().length > 0) {
              e.preventDefault();
              handleFetchUrl();
            }
          }}
          className="flex-1"
          autoFocus={autoFocus}
          disabled={busy}
          data-autofocus={autoFocus ? true : undefined}
        />
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={handleFetchUrl}
          disabled={busy || url.trim().length === 0}
        >
          {busy ? 'Loading…' : 'Fetch'}
        </Button>
      </div>

      {/* OR — file drop / picker */}
      <FileUploadDrop
        accept={[...ALLOWED_MIME].join(',')}
        disabled={busy}
        label={busy ? 'Uploading…' : undefined}
        onFiles={(files) => {
          const file = files[0];
          if (file) handleFile(file);
        }}
      />

      <div className="text-[11px] text-text-tertiary">
        Accepts JPEG, PNG, or WebP. Server resizes to 1568px long edge and strips EXIF.
        Tip: <kbd>⌘V</kbd>/<kbd>Ctrl+V</kbd> pastes a screenshot from the clipboard.
      </div>
      {error && <div className="text-[11px] text-danger-fg">{error}</div>}

      {value && (
        <div className="mt-1 flex gap-2.5 items-start p-2 rounded-lg bg-surface-inset border border-border">
          {/* Wave 11.4: grey skeleton shown until image loads */}
          {!thumbLoaded && (
            <div aria-hidden="true" className="w-20 h-20 rounded-md shrink-0 bg-surface-hover animate-pulse" />
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={thumbSrc}
            alt="Uploaded preview"
            className={`w-20 h-20 object-cover rounded-md bg-black/5${thumbLoaded ? '' : ' hidden'}`}
            // The resolver answers with a transparent placeholder while the
            // authenticated fetch is in flight, and that placeholder fires
            // `load` too — so an unguarded handler hid the skeleton and
            // revealed one invisible pixel, which reads as a broken image.
            onLoad={() => { if (thumbSrc !== TRANSPARENT_PIXEL) setThumbLoaded(true); }}
            onError={(_e: SyntheticEvent<HTMLImageElement>) => setThumbLoaded(true)}
          />
          <div className="flex-1 flex flex-col gap-0.5 text-[11px] text-text-secondary font-mono break-all">
            <Chip mono size="xs">imageId: {value.imageId.slice(0, 18)}…</Chip>
            <span>
              {value.width} × {value.height} · {Math.ceil(value.sizeBytes / 1024)} KB · {value.mimeType}
            </span>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)} className="self-start">
            Clear
          </Button>
        </div>
      )}
    </div>
  );
}
