// frontend/src/components/pipelines/nodes/generate/GenerateConfig.tsx
//
// Config panel for image:generate (Bedrock Titan).

import type { CSSProperties } from 'react';
import type { ImageGenerateNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface GenerateConfigProps {
  data: ImageGenerateNodeData;
  onChange: (patch: Partial<ImageGenerateNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const MODEL_OPTIONS = [
  { value: 'amazon.titan-image-generator-v2:0', label: 'Titan v2 (default)' },
  { value: 'amazon.titan-image-generator-v1',   label: 'Titan v1' },
];

export default function GenerateConfig({ data, onChange }: GenerateConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Prompt */}
      <div>
        <label htmlFor="generate-prompt" style={labelStyle}>Prompt</label>
        <textarea
          id="generate-prompt"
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
          placeholder="A photorealistic photograph of a golden retriever in a sunny meadow"
        />
        <div style={helpStyle}>Text description of the image to generate. Required.</div>
      </div>

      {/* Model */}
      <div>
        <label htmlFor="generate-model" style={labelStyle}>Model</label>
        <select
          id="generate-model"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.model ?? 'amazon.titan-image-generator-v2:0'}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {MODEL_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </div>

      {/* Dimensions */}
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <label htmlFor="generate-width" style={labelStyle}>Width (px)</label>
          <input
            id="generate-width"
            type="number"
            min={64}
            max={2048}
            step={64}
            style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
            value={data.width ?? 512}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({ width: Number.isFinite(v) && v > 0 ? v : 512 });
            }}
          />
        </div>
        <div style={{ flex: 1 }}>
          <label htmlFor="generate-height" style={labelStyle}>Height (px)</label>
          <input
            id="generate-height"
            type="number"
            min={64}
            max={2048}
            step={64}
            style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
            value={data.height ?? 512}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({ height: Number.isFinite(v) && v > 0 ? v : 512 });
            }}
          />
        </div>
      </div>

      {/* Seed */}
      <div>
        <label htmlFor="generate-seed" style={labelStyle}>
          Seed <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional — for reproducibility)</span>
        </label>
        <input
          id="generate-seed"
          type="number"
          min={0}
          step={1}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.seed ?? ''}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            onChange({ seed: Number.isFinite(v) && v >= 0 ? v : undefined });
          }}
          placeholder="random"
        />
      </div>

      {/* numImages */}
      <div>
        <label htmlFor="generate-num-images" style={labelStyle}>
          Number of images <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(fan-out when &gt; 1)</span>
        </label>
        <input
          id="generate-num-images"
          type="number"
          min={1}
          max={8}
          step={1}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.numImages ?? 1}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            onChange({ numImages: Number.isFinite(v) && v >= 1 ? Math.min(8, v) : 1 });
          }}
        />
        <div style={helpStyle}>
          When &gt; 1, the step fans out with one arm per image (like Scatter). Each arm carries one imageId.
        </div>
      </div>
    </div>
  );
}
