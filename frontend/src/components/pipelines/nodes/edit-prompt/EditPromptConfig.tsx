// frontend/src/components/pipelines/nodes/edit-prompt/EditPromptConfig.tsx
//
// Config panel for image:edit-prompt (Nova Canvas inpaint).

import type { CSSProperties } from 'react';
import type { ImageEditPromptNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface EditPromptConfigProps {
  data: ImageEditPromptNodeData;
  onChange: (patch: Partial<ImageEditPromptNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const SOURCE_IMAGE_SAMPLES = [
  '$.scatter.parentImageId',
  '$.trigger.imageRef',
  '$.steps.upload.output.imageId',
];

const MASK_SAMPLES = [
  '$.steps.mask.output.imageId',
  '$.trigger.maskRef',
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

export default function EditPromptConfig({ data, onChange }: EditPromptConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="edit-prompt-source-image-path" style={labelStyle}>
          Source image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="edit-prompt-source-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) => onChange({ sourceImagePath: e.target.value.trim() || undefined })}
          placeholder="$.trigger.imageRef"
        />
        <SamplePills samples={SOURCE_IMAGE_SAMPLES} onSelect={(v) => onChange({ sourceImagePath: v })} />
      </div>

      {/* Mask image path */}
      <div>
        <label htmlFor="edit-prompt-mask-image-path" style={labelStyle}>
          Mask image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="edit-prompt-mask-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.maskImagePath ?? ''}
          onChange={(e) => onChange({ maskImagePath: e.target.value.trim() || undefined })}
          placeholder="$.steps.mask.output.imageId"
        />
        <div style={helpStyle}>
          JSONPath to a mask image. White pixels = edit region, black = preserve. Omit for outpainting.
        </div>
        <SamplePills samples={MASK_SAMPLES} onSelect={(v) => onChange({ maskImagePath: v })} />
      </div>

      {/* Prompt */}
      <div>
        <label htmlFor="edit-prompt-prompt" style={labelStyle}>Edit prompt</label>
        <textarea
          id="edit-prompt-prompt"
          rows={4}
          spellCheck={false}
          style={{
            ...fieldStyle,
            marginTop: 4,
            width: '100%',
            boxSizing: 'border-box',
            resize: 'vertical',
            minHeight: 80,
          }}
          value={data.prompt ?? ''}
          onChange={(e) => onChange({ prompt: e.target.value })}
          placeholder="Replace the background with a sunny beach"
        />
        <div style={helpStyle}>Describes what to generate in the masked region. Required.</div>
      </div>

      {/* Model */}
      <div>
        <label htmlFor="edit-prompt-model" style={labelStyle}>Model</label>
        <select
          id="edit-prompt-model"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.model ?? 'amazon.nova-canvas-v1:0'}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {MODEL_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </div>
    </div>
  );
}
