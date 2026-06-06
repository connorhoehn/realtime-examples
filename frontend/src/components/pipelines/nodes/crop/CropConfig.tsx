// frontend/src/components/pipelines/nodes/crop/CropConfig.tsx
//
// Config panel for the image:crop node. Configures sourceImagePath,
// bboxPath, and the materialize toggle. All three have server-side
// defaults so every field is optional in the UI; the help copy surfaces
// those defaults clearly.
//
// Mirrors the raw input/select pattern used throughout wsg-frontend
// config panels — no shared Input primitive (Phase 5 cleanup).

import type { CSSProperties } from 'react';
import type { ImageCropNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface CropConfigProps {
  data: ImageCropNodeData;
  onChange: (patch: Partial<ImageCropNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const SOURCE_IMAGE_SAMPLES = [
  '$.scatter.parentImageId',
  '$.trigger.imageRef',
  '$.steps.upload.output.imageId',
];

const BBOX_SAMPLES = [
  '$.scatter.item.bbox',
  '$.steps.visionAnalyze.output.extracted.regions[0].bbox',
  '$.trigger.payload.bbox',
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

export default function CropConfig({ data, onChange }: CropConfigProps) {
  const materialize = data.materialize !== false; // default: true

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="crop-source-image-path" style={labelStyle}>
          Source image path{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional)
          </span>
        </label>
        <input
          id="crop-source-image-path"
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
          <code>$.scatter.parentImageId</code> (the image that the scatter's
          parent step analyzed).
        </div>
        <SamplePills
          samples={SOURCE_IMAGE_SAMPLES}
          onSelect={(v) => onChange({ sourceImagePath: v })}
        />
      </div>

      {/* Bbox path */}
      <div>
        <label htmlFor="crop-bbox-path" style={labelStyle}>
          Bounding-box path{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional)
          </span>
        </label>
        <input
          id="crop-bbox-path"
          type="text"
          spellCheck={false}
          style={{
            ...fieldStyle,
            marginTop: 4,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
          value={data.bboxPath ?? ''}
          onChange={(e) =>
            onChange({ bboxPath: e.target.value.trim() || undefined })
          }
          placeholder="$.scatter.item.bbox"
        />
        <div style={helpStyle}>
          JSONPath to a bbox object{' '}
          <code>{'{ x, y, width, height }'}</code> in pixels. Defaults
          server-side to <code>$.scatter.item.bbox</code> — the bbox
          attached to each scatter arm item.
        </div>
        <SamplePills
          samples={BBOX_SAMPLES}
          onSelect={(v) => onChange({ bboxPath: v })}
        />
      </div>

      {/* Materialize toggle */}
      <div>
        <label
          htmlFor="crop-materialize"
          style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 8 }}
        >
          <input
            id="crop-materialize"
            type="checkbox"
            checked={materialize}
            onChange={(e) => onChange({ materialize: e.target.checked })}
            style={{ width: 14, height: 14, accentColor: colors.primary }}
          />
          Persist crop to blob store
        </label>
        <div style={helpStyle}>
          When enabled (default), the cropped image is saved to the
          ImageBlobStore and an <code>imageId</code> is written to the step
          output. Disable for ephemeral in-memory crops that are immediately
          consumed by the next step.
        </div>
      </div>
    </div>
  );
}
