// frontend/src/components/pipelines/nodes/vision-tag/VisionTagConfig.tsx
//
// Config panel for image:vision-tag.

import type { CSSProperties } from 'react';
import { useState } from 'react';
import type { ImageVisionTagNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface VisionTagConfigProps {
  data: ImageVisionTagNodeData;
  onChange: (patch: Partial<ImageVisionTagNodeData>) => void;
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
  { value: 'claude-haiku-4-5',   label: 'Claude Haiku 4.5 (default — fast)' },
  { value: 'claude-sonnet-4-6',  label: 'Claude Sonnet 4.6 (more accurate)' },
];

export default function VisionTagConfig({ data, onChange }: VisionTagConfigProps) {
  const [newCandidate, setNewCandidate] = useState('');
  const candidateTags = data.candidateTags ?? [];

  const addCandidate = () => {
    const trimmed = newCandidate.trim();
    if (!trimmed || candidateTags.includes(trimmed)) return;
    onChange({ candidateTags: [...candidateTags, trimmed] });
    setNewCandidate('');
  };

  const removeCandidate = (idx: number) => {
    onChange({ candidateTags: candidateTags.filter((_, i) => i !== idx) });
  };

  const tagPillStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: 11,
    fontWeight: 600,
    background: colors.surfaceInset,
    border: `1px solid ${colors.border}`,
    borderRadius: 10,
    padding: '2px 8px',
    color: colors.textSecondary,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Image ref path */}
      <div>
        <label htmlFor="vision-tag-image-ref-path" style={labelStyle}>
          Image ref path
        </label>
        <input
          id="vision-tag-image-ref-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.imageRefPath ?? ''}
          onChange={(e) => onChange({ imageRefPath: e.target.value.trim() })}
          placeholder="$.trigger.imageRef"
        />
        <div style={helpStyle}>JSONPath to the imageId to tag. Required.</div>
        <SamplePills samples={IMAGE_REF_SAMPLES} onSelect={(v) => onChange({ imageRefPath: v })} />
      </div>

      {/* Candidate tags */}
      <div>
        <div style={labelStyle}>
          Candidate tags <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional — omit for open-vocabulary)</span>
        </div>
        {candidateTags.length > 0 && (
          <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {candidateTags.map((tag, idx) => (
              <span key={tag} style={tagPillStyle}>
                {tag}
                <button
                  type="button"
                  onClick={() => removeCandidate(idx)}
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, color: '#dc2626', fontFamily: 'inherit', fontSize: 11, lineHeight: 1 }}
                  aria-label={`Remove candidate tag ${tag}`}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
        <div style={{ marginTop: 6, display: 'flex', gap: 6 }}>
          <input
            type="text"
            spellCheck={false}
            style={{ ...fieldStyle, flex: 1 }}
            value={newCandidate}
            onChange={(e) => setNewCandidate(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCandidate(); } }}
            placeholder="Add candidate tag…"
          />
          <button
            type="button"
            onClick={addCandidate}
            style={{
              padding: '6px 12px',
              fontSize: 12,
              fontWeight: 600,
              background: colors.surfaceHover,
              color: colors.textSecondary,
              border: `1px solid ${colors.border}`,
              borderRadius: 6,
              cursor: 'pointer',
              fontFamily: 'inherit',
              flexShrink: 0,
            }}
          >
            Add
          </button>
        </div>
        <div style={helpStyle}>Restricts tagging to this vocabulary. Leave empty for open-ended tags.</div>
      </div>

      {/* Max tags */}
      <div>
        <label htmlFor="vision-tag-max-tags" style={labelStyle}>
          Max tags <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(default 10)</span>
        </label>
        <input
          id="vision-tag-max-tags"
          type="number"
          min={1}
          max={50}
          step={1}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.maxTags ?? 10}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            onChange({ maxTags: Number.isFinite(v) && v >= 1 ? v : 10 });
          }}
        />
      </div>

      {/* Model */}
      <div>
        <label htmlFor="vision-tag-model" style={labelStyle}>Model</label>
        <select
          id="vision-tag-model"
          style={{ ...fieldStyle, marginTop: 4, width: '100%' }}
          value={data.model ?? 'claude-haiku-4-5'}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {MODEL_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </div>

      {/* System prompt override */}
      <div>
        <label htmlFor="vision-tag-system-prompt" style={labelStyle}>
          System prompt override <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <textarea
          id="vision-tag-system-prompt"
          rows={3}
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box', resize: 'vertical' }}
          value={data.systemPrompt ?? ''}
          onChange={(e) => onChange({ systemPrompt: e.target.value || undefined })}
          placeholder="Leave blank to use the default tagging system prompt."
        />
      </div>

      {/* Max output tokens */}
      <div>
        <label htmlFor="vision-tag-max-output-tokens" style={labelStyle}>
          Max output tokens <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(default 256)</span>
        </label>
        <input
          id="vision-tag-max-output-tokens"
          type="number"
          min={64}
          max={4096}
          step={64}
          style={{ ...fieldStyle, marginTop: 4, width: '100%', boxSizing: 'border-box' }}
          value={data.maxOutputTokens ?? 256}
          onChange={(e) => {
            const v = parseInt(e.target.value, 10);
            onChange({ maxOutputTokens: Number.isFinite(v) && v > 0 ? v : 256 });
          }}
        />
      </div>
    </div>
  );
}
