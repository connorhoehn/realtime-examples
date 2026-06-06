// frontend/src/components/pipelines/nodes/variation/VariationConfig.tsx
//
// Config panel for image:variation (Nova Canvas).

import type { CSSProperties } from 'react';
import type { ImageVariationNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface VariationConfigProps {
  data: ImageVariationNodeData;
  onChange: (patch: Partial<ImageVariationNodeData>) => void;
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

const MODEL_OPTIONS = [
  { value: 'amazon.nova-canvas-v1:0', label: 'Nova Canvas v1 (default)' },
];

export default function VariationConfig({ data, onChange }: VariationConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="variation-source-image-path" style={labelStyle}>
          Source image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="variation-source-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) => onChange({ sourceImagePath: e.target.value.trim() || undefined })}
          placeholder="$.trigger.imageRef"
        />
        <SamplePills samples={SOURCE_IMAGE_SAMPLES} onSelect={(v) => onChange({ sourceImagePath: v })} />
      </div>

      {/* Model */}
      <div>
        <label htmlFor="variation-model" style={labelStyle}>Model</label>
        <select
          id="variation-model"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.model ?? 'amazon.nova-canvas-v1:0'}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {MODEL_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </div>

      {/* numVariations */}
      <div>
        <label htmlFor="variation-num-variations" style={labelStyle}>
          Number of variations <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(fan-out)</span>
        </label>
        <input
          id="variation-num-variations"
          type="number"
          min={1}
          max={8}
          step={1}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.numVariations ?? 1}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            onChange({ numVariations: Number.isFinite(v) && v >= 1 ? Math.min(8, v) : 1 });
          }}
        />
        <div style={helpStyle}>
          Always fans out — each variation becomes a separate arm downstream.
        </div>
      </div>

      {/* Similarity */}
      <div>
        <label htmlFor="variation-similarity" style={labelStyle}>
          Similarity <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(0.0–1.0, default 0.7)</span>
        </label>
        <input
          id="variation-similarity"
          type="number"
          min={0}
          max={1}
          step={0.05}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.similarity ?? 0.7}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onChange({ similarity: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.7 });
          }}
        />
        <div style={helpStyle}>
          0 = very different, 1 = nearly identical. 0.7 is a good starting point.
        </div>
      </div>
    </div>
  );
}
