// frontend/src/components/pipelines/nodes/adjust-bw/AdjustBwConfig.tsx
//
// Config panel for the image:adjust-bw node. Configures sourceImagePath,
// algorithm, and contrast. Follows the raw input/select pattern used
// throughout wsg-frontend config panels.

import type { CSSProperties } from 'react';
import type { ImageAdjustBwNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface AdjustBwConfigProps {
  data: ImageAdjustBwNodeData;
  onChange: (patch: Partial<ImageAdjustBwNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const SOURCE_IMAGE_SAMPLES = [
  '$.scatter.parentImageId',
  '$.trigger.imageRef',
  '$.steps.upload.output.imageId',
];

function SamplePills({
  samples,
  onSelect,
}: {
  samples: string[];
  onSelect: (v: string) => void;
}) {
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

export default function AdjustBwConfig({ data, onChange }: AdjustBwConfigProps) {
  const algorithm = data.algorithm ?? 'luminosity';
  const contrast = data.contrast ?? 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="adjust-bw-source-image-path" style={labelStyle}>
          Source image path{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional)
          </span>
        </label>
        <input
          id="adjust-bw-source-image-path"
          type="text"
          spellCheck={false}
          style={{
            ...fieldStyle,
            marginTop: 4,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) =>
            onChange({ sourceImagePath: e.target.value.trim() || undefined })
          }
          placeholder="$.scatter.parentImageId"
        />
        <div style={helpStyle}>
          JSONPath to the imageId of the source image. Defaults server-side to{' '}
          <code>$.scatter.parentImageId</code>.
        </div>
        <SamplePills
          samples={SOURCE_IMAGE_SAMPLES}
          onSelect={(v) => onChange({ sourceImagePath: v })}
        />
      </div>

      {/* Algorithm */}
      <div>
        <label htmlFor="adjust-bw-algorithm" style={labelStyle}>
          Greyscale algorithm
        </label>
        <select
          id="adjust-bw-algorithm"
          style={{ ...fieldStyle, marginTop: 4 }}
          value={algorithm}
          onChange={(e) =>
            onChange({ algorithm: e.target.value as ImageAdjustBwNodeData['algorithm'] })
          }
        >
          <option value="luminosity">Luminosity — 0.21R + 0.72G + 0.07B (perceptually accurate)</option>
          <option value="average">Average — (R+G+B)/3 (fast, flat)</option>
          <option value="desaturate">Desaturate — (max+min)/2 (Lightness channel)</option>
        </select>
        <div style={helpStyle}>
          Controls how RGB channels are weighted when converting to greyscale.
        </div>
      </div>

      {/* Contrast */}
      <div>
        <label htmlFor="adjust-bw-contrast" style={labelStyle}>
          Contrast multiplier{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (default: 1)
          </span>
        </label>
        <input
          id="adjust-bw-contrast"
          type="number"
          min={0}
          max={4}
          step={0.05}
          style={{ ...fieldStyle, marginTop: 4, width: 120 }}
          value={contrast}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onChange({ contrast: Number.isFinite(v) ? Math.max(0, v) : 1 });
          }}
        />
        <div style={helpStyle}>
          Applied after greyscale conversion. 1 = no change, {'<'}1 = lower contrast,
          {' >'}1 = higher contrast. Range 0–4.
        </div>
      </div>
    </div>
  );
}
