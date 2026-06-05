// frontend/src/components/pipelines/nodes/vision/VisionConfig.tsx
//
// Right-panel config for the `image:vision-analyze` node. Mirror of
// LLMConfig in structure: model dropdown, prompt textarea + variable
// pills, image-ref jsonpath input, optional structured-output schema,
// collapsible Advanced for maxOutputTokens.

import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { ImageVisionAnalyzeNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface VisionConfigProps {
  data: ImageVisionAnalyzeNodeData;
  onChange: (patch: Partial<ImageVisionAnalyzeNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const requiredDot: CSSProperties = { color: '#dc2626', marginLeft: 4 };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };
const errorStyle: CSSProperties = { fontSize: 11, color: '#dc2626', marginTop: 2 };
const errorFieldStyle: CSSProperties = { ...fieldStyle, borderColor: '#dc2626' };

const VISION_MODELS = [
  'claude-opus-4-7',
  'claude-sonnet-4-6',
  'claude-haiku-4-5-20251001',
];

const REF_PATH_SAMPLES = [
  '$.trigger.imageRef',
  '$.trigger.image',
  '$.steps.upload.output.imageId',
];

function tryParseSchema(text: string): { ok: true; value: Record<string, unknown> | undefined } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: true, value: undefined };
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Schema must be a JSON object' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export default function VisionConfig({ data, onChange }: VisionConfigProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [schemaText, setSchemaText] = useState<string>(
    data.outputSchema ? JSON.stringify(data.outputSchema, null, 2) : '',
  );
  const [schemaErr, setSchemaErr] = useState<string | null>(null);

  const userMissing = !data.userPrompt?.trim();
  const refMissing = !data.imageRefPath?.trim();
  const refMalformed = !!data.imageRefPath && !data.imageRefPath.startsWith('$.');

  const onSchemaTextChange = (next: string) => {
    setSchemaText(next);
    const parsed = tryParseSchema(next);
    if (!parsed.ok) {
      setSchemaErr(parsed.error);
      return;
    }
    setSchemaErr(null);
    onChange({ outputSchema: parsed.value });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Model */}
      <div>
        <label htmlFor="vision-model" style={labelStyle}>Model</label>
        <select
          id="vision-model"
          style={{ ...fieldStyle, marginTop: 4 }}
          value={data.model ?? 'claude-sonnet-4-6'}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {VISION_MODELS.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <div style={helpStyle}>Anthropic Messages API. Requires ANTHROPIC_API_KEY on platform-api.</div>
      </div>

      {/* Image ref path */}
      <div>
        <label htmlFor="vision-image-ref-path" style={labelStyle}>Image reference path<span style={requiredDot}>●</span></label>
        <input
          id="vision-image-ref-path"
          type="text"
          spellCheck={false}
          aria-invalid={refMissing || refMalformed ? 'true' : undefined}
          aria-describedby={refMissing ? 'vision-image-ref-path-error' : refMalformed ? 'vision-image-ref-path-error' : undefined}
          style={{
            ...(refMissing || refMalformed ? errorFieldStyle : fieldStyle),
            marginTop: 4,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
          value={data.imageRefPath ?? ''}
          onChange={(e) => onChange({ imageRefPath: e.target.value })}
          placeholder="$.trigger.imageRef"
        />
        {refMissing ? (
          <div id="vision-image-ref-path-error" role="alert" style={errorStyle}>Image reference path is required.</div>
        ) : refMalformed ? (
          <div id="vision-image-ref-path-error" role="alert" style={errorStyle}>Path must start with <code>$.</code></div>
        ) : (
          <div style={helpStyle}>
            JSONPath into context. The value must be a string imageId
            or an object with an <code>imageId</code> field.
          </div>
        )}
        <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {REF_PATH_SAMPLES.map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => onChange({ imageRefPath: sample })}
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
              {sample}
            </button>
          ))}
        </div>
      </div>

      {/* User prompt */}
      <div>
        <label htmlFor="vision-user-prompt" style={labelStyle}>User prompt<span style={requiredDot}>●</span></label>
        <textarea
          id="vision-user-prompt"
          aria-invalid={userMissing ? 'true' : undefined}
          aria-describedby={userMissing ? 'vision-user-prompt-error' : undefined}
          style={{
            ...(userMissing ? errorFieldStyle : fieldStyle),
            marginTop: 4,
            minHeight: 80,
            resize: 'vertical',
            fontFamily: 'inherit',
          }}
          value={data.userPrompt}
          onChange={(e) => onChange({ userPrompt: e.target.value })}
        />
        {userMissing ? (
          <div id="vision-user-prompt-error" role="alert" style={errorStyle}>User prompt is required.</div>
        ) : (
          <div style={helpStyle}>
            Supports {'{{ context.* }}'} substitution. Describe what you
            want the model to extract or describe.
          </div>
        )}
      </div>

      {/* Output schema */}
      <div>
        <label htmlFor="vision-output-schema" style={labelStyle}>Output schema (optional)</label>
        <textarea
          id="vision-output-schema"
          aria-invalid={schemaErr ? 'true' : undefined}
          aria-describedby={schemaErr ? 'vision-output-schema-error' : undefined}
          style={{
            ...(schemaErr ? errorFieldStyle : fieldStyle),
            marginTop: 4,
            minHeight: 120,
            resize: 'vertical',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 11,
          }}
          value={schemaText}
          onChange={(e) => onSchemaTextChange(e.target.value)}
          placeholder={'{\n  "type": "object",\n  "properties": {\n    "caption": { "type": "string" },\n    "tags": { "type": "array", "items": { "type": "string" } }\n  }\n}'}
        />
        {schemaErr ? (
          <div id="vision-output-schema-error" role="alert" style={errorStyle}>Invalid JSON: {schemaErr}</div>
        ) : data.outputSchema ? (
          <div style={helpStyle}>Extract mode — model must return JSON matching this schema.</div>
        ) : (
          <div style={helpStyle}>Leave blank for caption mode (freeform analysis text).</div>
        )}
      </div>

      {/* Advanced */}
      <div>
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            fontFamily: 'inherit',
            fontSize: 12,
            fontWeight: 600,
            color: colors.textSecondary,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <span>{advancedOpen ? '▾' : '▸'}</span> Advanced
        </button>

        {advancedOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
            <div>
              <label htmlFor="vision-max-output-tokens" style={labelStyle}>Max output tokens</label>
              <input
                id="vision-max-output-tokens"
                type="number"
                min={1}
                max={8192}
                style={{ ...fieldStyle, marginTop: 4 }}
                value={data.maxOutputTokens ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({ maxOutputTokens: v === '' ? undefined : Math.max(1, parseInt(v, 10) || 0) });
                }}
              />
              <div style={helpStyle}>Caps the response length. Default 2048.</div>
            </div>

            <div>
              <label htmlFor="vision-system-prompt" style={labelStyle}>System prompt override (optional)</label>
              <textarea
                id="vision-system-prompt"
                style={{
                  ...fieldStyle,
                  marginTop: 4,
                  minHeight: 60,
                  resize: 'vertical',
                  fontFamily: 'inherit',
                }}
                value={data.systemPrompt ?? ''}
                onChange={(e) => onChange({ systemPrompt: e.target.value || undefined })}
                placeholder="Leave blank to use the canned vision system prompt."
              />
              <div style={helpStyle}>
                Schema instructions are auto-appended when an output
                schema is set — don't include them here.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
