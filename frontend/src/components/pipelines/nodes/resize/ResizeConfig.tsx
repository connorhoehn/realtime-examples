// frontend/src/components/pipelines/nodes/resize/ResizeConfig.tsx
//
// Config panel for the image:resize node.

import type { CSSProperties } from 'react';
import type { ImageResizeNodeData, ResizeFit } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface ResizeConfigProps {
  data: ImageResizeNodeData;
  onChange: (patch: Partial<ImageResizeNodeData>) => void;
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

const FIT_OPTIONS: ResizeFit[] = ['cover', 'contain', 'fill', 'inside', 'outside'];

export default function ResizeConfig({ data, onChange }: ResizeConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="resize-source-image-path" style={labelStyle}>
          Source image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="resize-source-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) => onChange({ sourceImagePath: e.target.value.trim() || undefined })}
          placeholder="$.trigger.imageRef"
        />
        <SamplePills samples={SOURCE_IMAGE_SAMPLES} onSelect={(v) => onChange({ sourceImagePath: v })} />
      </div>

      {/* Width / Height */}
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <label htmlFor="resize-width" style={labelStyle}>Width (px)</label>
          <input
            id="resize-width"
            type="number"
            min={1}
            step={1}
            style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
            value={data.width ?? ''}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({ width: Number.isFinite(v) && v > 0 ? v : undefined });
            }}
            placeholder="e.g. 512"
          />
        </div>
        <div style={{ flex: 1 }}>
          <label htmlFor="resize-height" style={labelStyle}>Height (px)</label>
          <input
            id="resize-height"
            type="number"
            min={1}
            step={1}
            style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
            value={data.height ?? ''}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({ height: Number.isFinite(v) && v > 0 ? v : undefined });
            }}
            placeholder="e.g. 512"
          />
        </div>
      </div>

      {/* Fit mode */}
      <div>
        <label htmlFor="resize-fit" style={labelStyle}>Fit mode</label>
        <select
          id="resize-fit"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.fit ?? 'cover'}
          onChange={(e) => onChange({ fit: e.target.value as ResizeFit })}
        >
          {FIT_OPTIONS.map((f) => (
            <option key={f} value={f}>{f}</option>
          ))}
        </select>
        <div style={helpStyle}>
          How the image is fit into the target dimensions. <code>cover</code> (default) crops; <code>contain</code> letterboxes; <code>fill</code> stretches.
        </div>
      </div>

      {/* Without enlargement */}
      <div>
        <label htmlFor="resize-without-enlargement" style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            id="resize-without-enlargement"
            type="checkbox"
            checked={data.withoutEnlargement ?? false}
            onChange={(e) => onChange({ withoutEnlargement: e.target.checked })}
            style={{ width: 14, height: 14, accentColor: colors.primary }}
          />
          Do not enlarge if already smaller than target
        </label>
      </div>

      {/* Background colour */}
      <div>
        <label htmlFor="resize-background" style={labelStyle}>
          Background colour <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional, for contain / fill)</span>
        </label>
        <input
          id="resize-background"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.background ?? ''}
          onChange={(e) => onChange({ background: e.target.value.trim() || undefined })}
          placeholder="#ffffff"
        />
        <div style={helpStyle}>
          Hex colour used to fill letterbox padding. Only applies when fit is <code>contain</code> or <code>fill</code>.
        </div>
      </div>
    </div>
  );
}
