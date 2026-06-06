// frontend/src/components/pipelines/nodes/watermark/WatermarkConfig.tsx
//
// Config panel for image:watermark.

import type { CSSProperties } from 'react';
import type { ImageWatermarkNodeData, WatermarkGravity } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface WatermarkConfigProps {
  data: ImageWatermarkNodeData;
  onChange: (patch: Partial<ImageWatermarkNodeData>) => void;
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

const GRAVITY_OPTIONS: WatermarkGravity[] = [
  'northwest', 'north', 'northeast',
  'west', 'center', 'east',
  'southwest', 'south', 'southeast',
];

export default function WatermarkConfig({ data, onChange }: WatermarkConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="watermark-source-image-path" style={labelStyle}>
          Source image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="watermark-source-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) => onChange({ sourceImagePath: e.target.value.trim() || undefined })}
          placeholder="$.trigger.imageRef"
        />
        <SamplePills samples={SOURCE_IMAGE_SAMPLES} onSelect={(v) => onChange({ sourceImagePath: v })} />
      </div>

      {/* Overlay image id */}
      <div>
        <label htmlFor="watermark-overlay-image-id" style={labelStyle}>
          Overlay image ID
        </label>
        <input
          id="watermark-overlay-image-id"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.overlayImageId ?? ''}
          onChange={(e) => onChange({ overlayImageId: e.target.value.trim() })}
          placeholder="img_xxxxxxxx"
        />
        <div style={helpStyle}>
          The imageId of the watermark/overlay image already stored in the blob store. Required.
        </div>
      </div>

      {/* Gravity */}
      <div>
        <label htmlFor="watermark-gravity" style={labelStyle}>Gravity (placement)</label>
        <select
          id="watermark-gravity"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.gravity ?? 'southeast'}
          onChange={(e) => onChange({ gravity: e.target.value as WatermarkGravity })}
        >
          {GRAVITY_OPTIONS.map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
        <div style={helpStyle}>Where the overlay is placed on the source image. Default: southeast.</div>
      </div>

      {/* Opacity */}
      <div>
        <label htmlFor="watermark-opacity" style={labelStyle}>
          Opacity <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(0.0–1.0, default 1.0)</span>
        </label>
        <input
          id="watermark-opacity"
          type="number"
          min={0}
          max={1}
          step={0.05}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.opacity ?? 1}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onChange({ opacity: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1 });
          }}
        />
      </div>

      {/* Offsets */}
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <label htmlFor="watermark-offset-x" style={labelStyle}>Offset X (px)</label>
          <input
            id="watermark-offset-x"
            type="number"
            step={1}
            style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
            value={data.offsetX ?? ''}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({ offsetX: Number.isFinite(v) ? v : undefined });
            }}
            placeholder="0"
          />
        </div>
        <div style={{ flex: 1 }}>
          <label htmlFor="watermark-offset-y" style={labelStyle}>Offset Y (px)</label>
          <input
            id="watermark-offset-y"
            type="number"
            step={1}
            style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
            value={data.offsetY ?? ''}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({ offsetY: Number.isFinite(v) ? v : undefined });
            }}
            placeholder="0"
          />
        </div>
      </div>
    </div>
  );
}
