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

import { useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type CSSProperties, type DragEvent, type SyntheticEvent } from 'react';
import { useIdentityContext } from '../../contexts/IdentityContext';
import { colors } from '../../constants/styles';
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

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  fontSize: 12,
};

const labelStyle: CSSProperties = {
  fontWeight: 600,
  color: colors.textPrimary,
};

const helpStyle: CSSProperties = {
  fontSize: 11,
  color: colors.textTertiary,
};

const errorStyle: CSSProperties = {
  fontSize: 11,
  color: '#dc2626',
};

const inputRowStyle: CSSProperties = {
  display: 'flex',
  gap: 6,
  alignItems: 'stretch',
};

const urlInputStyle: CSSProperties = {
  flex: 1,
  padding: '6px 8px',
  borderRadius: 6,
  border: `1px solid ${colors.border}`,
  fontSize: 12,
  fontFamily: 'inherit',
  background: colors.surface,
  color: colors.textPrimary,
};

const fetchBtnStyle = (disabled: boolean): CSSProperties => ({
  padding: '6px 12px',
  fontSize: 12,
  fontWeight: 600,
  borderRadius: 6,
  border: `1px solid ${disabled ? colors.border : '#646cff'}`,
  background: disabled ? colors.surfaceInset : '#646cff',
  color: disabled ? colors.textTertiary : '#fff',
  cursor: disabled ? 'not-allowed' : 'pointer',
  fontFamily: 'inherit',
});

const dropZoneStyle = (hover: boolean): CSSProperties => ({
  marginTop: 4,
  padding: '14px 12px',
  borderRadius: 8,
  border: `1px dashed ${hover ? '#646cff' : colors.border}`,
  background: hover ? '#eef2ff' : colors.surfaceInset,
  color: colors.textSecondary,
  textAlign: 'center',
  cursor: 'pointer',
  fontSize: 12,
});

const thumbWrapStyle: CSSProperties = {
  marginTop: 4,
  display: 'flex',
  gap: 10,
  alignItems: 'flex-start',
  padding: 8,
  borderRadius: 8,
  background: colors.surfaceInset,
  border: `1px solid ${colors.border}`,
};

const thumbStyle: CSSProperties = {
  width: 80,
  height: 80,
  objectFit: 'cover',
  borderRadius: 6,
  background: '#0001',
};

const metaStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  fontSize: 11,
  color: colors.textSecondary,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  wordBreak: 'break-all',
};

const clearBtnStyle: CSSProperties = {
  alignSelf: 'flex-start',
  padding: '4px 8px',
  fontSize: 11,
  fontWeight: 600,
  borderRadius: 4,
  border: `1px solid ${colors.border}`,
  background: 'transparent',
  color: colors.textSecondary,
  cursor: 'pointer',
  fontFamily: 'inherit',
};

export default function ImagePickerInput({
  label,
  value,
  onChange,
  autoFocus,
}: ImagePickerInputProps) {
  const { idToken } = useIdentityContext();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dropHover, setDropHover] = useState(false);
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

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    // Reset the file input so picking the same file twice re-fires the change.
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDropHover(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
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
    <div style={wrapStyle}>
      <span style={labelStyle}>{label}</span>

      {/* URL input + fetch button */}
      <div style={inputRowStyle}>
        <input
          type="url"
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
          style={urlInputStyle}
          autoFocus={autoFocus}
          disabled={busy}
          data-autofocus={autoFocus ? true : undefined}
        />
        <button
          type="button"
          onClick={handleFetchUrl}
          disabled={busy || url.trim().length === 0}
          style={fetchBtnStyle(busy || url.trim().length === 0)}
        >
          {busy ? 'Loading…' : 'Fetch'}
        </button>
      </div>

      {/* OR — file drop / picker */}
      <div
        onClick={() => fileInputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dropHover) setDropHover(true);
        }}
        onDragLeave={() => setDropHover(false)}
        onDrop={handleDrop}
        style={dropZoneStyle(dropHover)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
      >
        {busy ? 'Uploading…' : 'or drop an image here / click to choose a file'}
        <input
          ref={fileInputRef}
          type="file"
          accept={[...ALLOWED_MIME].join(',')}
          onChange={handleFileInput}
          style={{ display: 'none' }}
        />
      </div>

      <div style={helpStyle}>
        Accepts JPEG, PNG, or WebP. Server resizes to 1568px long edge and strips EXIF.
        Tip: <kbd>⌘V</kbd>/<kbd>Ctrl+V</kbd> pastes a screenshot from the clipboard.
      </div>
      {error && <div style={errorStyle}>{error}</div>}

      {value && (
        <div style={thumbWrapStyle}>
          {/* Wave 11.4: grey skeleton shown until image loads */}
          {!thumbLoaded && (
            <div
              aria-hidden="true"
              style={{
                ...thumbStyle,
                background: colors.surfaceHover,
                animation: 'pulse 1.5s ease-in-out infinite',
                flexShrink: 0,
              }}
            />
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={thumbSrc}
            alt="Uploaded preview"
            style={{ ...thumbStyle, display: thumbLoaded ? undefined : 'none' }}
            // The resolver answers with a transparent placeholder while the
            // authenticated fetch is in flight, and that placeholder fires
            // `load` too — so an unguarded handler hid the skeleton and
            // revealed one invisible pixel, which reads as a broken image.
            onLoad={() => { if (thumbSrc !== TRANSPARENT_PIXEL) setThumbLoaded(true); }}
            onError={(_e: SyntheticEvent<HTMLImageElement>) => setThumbLoaded(true)}
          />
          <div style={metaStyle}>
            <span>imageId: {value.imageId.slice(0, 18)}…</span>
            <span>
              {value.width} × {value.height} · {Math.ceil(value.sizeBytes / 1024)} KB · {value.mimeType}
            </span>
          </div>
          <button type="button" onClick={() => onChange(null)} style={clearBtnStyle}>
            Clear
          </button>
        </div>
      )}
    </div>
  );
}
