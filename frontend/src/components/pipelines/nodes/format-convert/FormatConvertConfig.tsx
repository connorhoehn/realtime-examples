// frontend/src/components/pipelines/nodes/format-convert/FormatConvertConfig.tsx
//
// Config panel for image:format-convert.

import type { CSSProperties } from 'react';
import type { ImageFormatConvertNodeData, ImageFormat } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface FormatConvertConfigProps {
  data: ImageFormatConvertNodeData;
  onChange: (patch: Partial<ImageFormatConvertNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const SOURCE_IMAGE_SAMPLES = [
  '$.scatter.parentImageId',
  '$.trigger.imageRef',
  '$.steps.upload.output.imageId',
];

function SamplePills({ samples, onSelect }: { samples: string[]; onSelect: (v: string) => void }) {
  return (
    <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
      {samples.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onSelect(s)}
          style={{
            fontSize: 10,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            background: colors.surfaceInset,
            border: `1px solid ${colors.border}`,
            color: colors.textSecondary,
            borderRadius: 4,
            padding: '2px 6px',
            cursor: 'pointer',
          }}
        >
          {s}
        </button>
      ))}
    </div>
  );
}

const FORMAT_OPTIONS: { value: ImageFormat; label: string }[] = [
  { value: 'jpeg', label: 'JPEG' },
  { value: 'png',  label: 'PNG' },
  { value: 'webp', label: 'WebP' },
  { value: 'avif', label: 'AVIF' },
];

export default function FormatConvertConfig({ data, onChange }: FormatConvertConfigProps) {
  const isLossyFormat = data.format === 'jpeg' || data.format === 'webp' || data.format === 'avif';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="format-convert-source-image-path" style={labelStyle}>
          Source image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="format-convert-source-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) => onChange({ sourceImagePath: e.target.value.trim() || undefined })}
          placeholder="$.trigger.imageRef"
        />
        <SamplePills samples={SOURCE_IMAGE_SAMPLES} onSelect={(v) => onChange({ sourceImagePath: v })} />
      </div>

      {/* Format */}
      <div>
        <label htmlFor="format-convert-format" style={labelStyle}>Output format</label>
        <select
          id="format-convert-format"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.format ?? 'jpeg'}
          onChange={(e) => onChange({ format: e.target.value as ImageFormat })}
        >
          {FORMAT_OPTIONS.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>

      {/* Quality (lossy formats) */}
      {isLossyFormat && (
        <div>
          <label htmlFor="format-convert-quality" style={labelStyle}>
            Quality{' '}
            <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(1–100, default 80)</span>
          </label>
          <input
            id="format-convert-quality"
            type="number"
            min={1}
            max={100}
            step={1}
            style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
            value={data.quality ?? 80}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({ quality: Number.isFinite(v) ? Math.min(100, Math.max(1, v)) : 80 });
            }}
          />
          <div style={helpStyle}>Higher = better quality, larger file. 80 is a good default.</div>
        </div>
      )}

      {/* Lossless (webp/avif only) */}
      {(data.format === 'webp' || data.format === 'avif') && (
        <div>
          <label htmlFor="format-convert-lossless" style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              id="format-convert-lossless"
              type="checkbox"
              checked={data.lossless ?? false}
              onChange={(e) => onChange({ lossless: e.target.checked })}
              style={{ width: 14, height: 14, accentColor: colors.primary }}
            />
            Lossless encoding
          </label>
          <div style={helpStyle}>
            Overrides quality when enabled. Produces larger files with no compression artefacts.
          </div>
        </div>
      )}

      {/* Strip metadata */}
      <div>
        <label htmlFor="format-convert-strip-metadata" style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            id="format-convert-strip-metadata"
            type="checkbox"
            checked={data.stripMetadata ?? false}
            onChange={(e) => onChange({ stripMetadata: e.target.checked })}
            style={{ width: 14, height: 14, accentColor: colors.primary }}
          />
          Strip EXIF and metadata
        </label>
        <div style={helpStyle}>
          Removes camera EXIF, GPS, copyright tags etc. Reduces file size; recommended for web delivery.
        </div>
      </div>
    </div>
  );
}
