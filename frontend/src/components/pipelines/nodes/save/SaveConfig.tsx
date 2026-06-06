// frontend/src/components/pipelines/nodes/save/SaveConfig.tsx
//
// Config panel for the image:save node. Configures sourceImagePath and
// filenameTemplate. Follows the raw input pattern used throughout
// wsg-frontend config panels. Quick-fill pills for common template vars.
//
// TODO: delete after ui-components SDK swap stabilises.
// The ported version lives at @connorhoehn/ui-components/pipelines.

import type { CSSProperties } from 'react';
import type { ImageSaveNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface SaveConfigProps {
  data: ImageSaveNodeData;
  onChange: (patch: Partial<ImageSaveNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const SOURCE_IMAGE_SAMPLES = [
  '$.scatter.parentImageId',
  '$.trigger.imageRef',
  '$.steps.crop.output.imageId',
];

const FILENAME_TEMPLATE_SAMPLES = [
  '{{scatter.item.label}}',
  '{{scatter.index}}',
  '{{scatter.parentImageId}}',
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

export default function SaveConfig({ data, onChange }: SaveConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="save-source-image-path" style={labelStyle}>
          Source image path{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional)
          </span>
        </label>
        <input
          id="save-source-image-path"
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
          JSONPath to the imageId to save. Defaults server-side to{' '}
          <code>$.scatter.parentImageId</code>.
        </div>
        <SamplePills
          samples={SOURCE_IMAGE_SAMPLES}
          onSelect={(v) => onChange({ sourceImagePath: v })}
        />
      </div>

      {/* Filename template */}
      <div>
        <label htmlFor="save-filename-template" style={labelStyle}>
          Filename template{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional)
          </span>
        </label>
        <input
          id="save-filename-template"
          type="text"
          spellCheck={false}
          style={{
            ...fieldStyle,
            marginTop: 4,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
          value={data.filenameTemplate ?? ''}
          onChange={(e) =>
            onChange({ filenameTemplate: e.target.value.trim() || undefined })
          }
          placeholder="crop-{{scatter.index}}.png"
        />
        <div style={helpStyle}>
          Output filename. Supports{' '}
          <code>{'{{scatter.item.label}}'}</code>,{' '}
          <code>{'{{scatter.index}}'}</code>, and{' '}
          <code>{'{{scatter.parentImageId}}'}</code> substitutions. Default:{' '}
          <code>crop-{'{{scatter.index}}'}.png</code>.
        </div>
        <div style={{ marginTop: 6 }}>
          <div style={{ fontSize: 10, color: colors.textTertiaryStrong, marginBottom: 4 }}>
            Quick-fill variable:
          </div>
          <SamplePills
            samples={FILENAME_TEMPLATE_SAMPLES}
            onSelect={(v) => {
              const current = data.filenameTemplate ?? '';
              // Append the variable to the current value at the cursor
              // (since we have no ref, append at the end).
              onChange({ filenameTemplate: current + v });
            }}
          />
        </div>
      </div>
    </div>
  );
}
