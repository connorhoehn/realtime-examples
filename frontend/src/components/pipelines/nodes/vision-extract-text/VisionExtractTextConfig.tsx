// frontend/src/components/pipelines/nodes/vision-extract-text/VisionExtractTextConfig.tsx
//
// Config panel for image:vision-extract-text (OCR).

import type { CSSProperties } from 'react';
import type { ImageVisionExtractTextNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface VisionExtractTextConfigProps {
  data: ImageVisionExtractTextNodeData;
  onChange: (patch: Partial<ImageVisionExtractTextNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const IMAGE_REF_SAMPLES = [
  '$.trigger.imageRef',
  '$.scatter.parentImageId',
  '$.steps.crop.output.imageId',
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
  { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (default — best OCR accuracy)' },
  { value: 'claude-haiku-4-5',  label: 'Claude Haiku 4.5 (faster, lower accuracy)' },
];

export default function VisionExtractTextConfig({ data, onChange }: VisionExtractTextConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Image ref path */}
      <div>
        <label htmlFor="vision-extract-text-image-ref-path" style={labelStyle}>
          Image ref path
        </label>
        <input
          id="vision-extract-text-image-ref-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.imageRefPath ?? ''}
          onChange={(e) => onChange({ imageRefPath: e.target.value.trim() })}
          placeholder="$.trigger.imageRef"
        />
        <div style={helpStyle}>JSONPath to the imageId to extract text from. Required.</div>
        <SamplePills samples={IMAGE_REF_SAMPLES} onSelect={(v) => onChange({ imageRefPath: v })} />
      </div>

      {/* Model */}
      <div>
        <label htmlFor="vision-extract-text-model" style={labelStyle}>Model</label>
        <select
          id="vision-extract-text-model"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.model ?? 'claude-sonnet-4-6'}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {MODEL_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
        <div style={helpStyle}>
          Defaults to Sonnet for best OCR accuracy. Switch to Haiku to reduce cost on high-volume runs.
        </div>
      </div>

      {/* System prompt override */}
      <div>
        <label htmlFor="vision-extract-text-system-prompt" style={labelStyle}>
          System prompt override <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <textarea
          id="vision-extract-text-system-prompt"
          rows={3}
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box', resize: 'vertical' }}
          value={data.systemPrompt ?? ''}
          onChange={(e) => onChange({ systemPrompt: e.target.value || undefined })}
          placeholder="Leave blank to use the default OCR system prompt."
        />
      </div>

      {/* Max output tokens */}
      <div>
        <label htmlFor="vision-extract-text-max-output-tokens" style={labelStyle}>
          Max output tokens <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(default 1024)</span>
        </label>
        <input
          id="vision-extract-text-max-output-tokens"
          type="number"
          min={64}
          max={8192}
          step={64}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.maxOutputTokens ?? 1024}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            onChange({ maxOutputTokens: Number.isFinite(v) && v > 0 ? v : 1024 });
          }}
        />
        <div style={helpStyle}>
          Increase for documents with large amounts of text. OCR output is verbatim so token budget matters.
        </div>
      </div>
    </div>
  );
}
