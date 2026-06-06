// frontend/src/components/pipelines/nodes/sharpen/SharpenConfig.tsx
//
// Config panel for image:sharpen.

import type { CSSProperties } from 'react';
import type { ImageSharpenNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface SharpenConfigProps {
  data: ImageSharpenNodeData;
  onChange: (patch: Partial<ImageSharpenNodeData>) => void;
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

export default function SharpenConfig({ data, onChange }: SharpenConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="sharpen-source-image-path" style={labelStyle}>
          Source image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="sharpen-source-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) => onChange({ sourceImagePath: e.target.value.trim() || undefined })}
          placeholder="$.trigger.imageRef"
        />
        <SamplePills samples={SOURCE_IMAGE_SAMPLES} onSelect={(v) => onChange({ sourceImagePath: v })} />
      </div>

      {/* Sigma */}
      <div>
        <label htmlFor="sharpen-sigma" style={labelStyle}>
          Sigma <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional, default 1)</span>
        </label>
        <input
          id="sharpen-sigma"
          type="number"
          min={0.01}
          max={10}
          step={0.1}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.sigma ?? ''}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onChange({ sigma: Number.isFinite(v) && v > 0 ? v : undefined });
          }}
          placeholder="1"
        />
        <div style={helpStyle}>
          Gaussian mask sigma. Higher = broader/stronger sharpening. Typical range: 0.5–3.
        </div>
      </div>

      {/* m1 */}
      <div>
        <label htmlFor="sharpen-m1" style={labelStyle}>
          m1 — flat area level <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="sharpen-m1"
          type="number"
          min={0}
          max={1000000}
          step={0.1}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.m1 ?? ''}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onChange({ m1: Number.isFinite(v) && v >= 0 ? v : undefined });
          }}
          placeholder="leave blank for default"
        />
        <div style={helpStyle}>Level of sharpening applied to flat (smooth) areas of the image.</div>
      </div>

      {/* m2 */}
      <div>
        <label htmlFor="sharpen-m2" style={labelStyle}>
          m2 — jagged area level <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="sharpen-m2"
          type="number"
          min={0}
          max={1000000}
          step={0.1}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.m2 ?? ''}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onChange({ m2: Number.isFinite(v) && v >= 0 ? v : undefined });
          }}
          placeholder="leave blank for default"
        />
        <div style={helpStyle}>Level of sharpening applied to jagged (edge) areas of the image.</div>
      </div>
    </div>
  );
}
