// frontend/src/components/pipelines/nodes/scatter/ScatterConfig.tsx
//
// Config panel for the Scatter node. Configures itemsPath (required),
// itemAlias (optional), and maxConcurrency (optional). Uses the same
// raw input/select pattern as the rest of the wsg-frontend config panels
// (no shared Input primitive — that's a Phase 5 cleanup).

import type { CSSProperties } from 'react';
import type { ScatterNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface ScatterConfigProps {
  data: ScatterNodeData;
  onChange: (patch: Partial<ScatterNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const requiredDot: CSSProperties = { color: '#dc2626', marginLeft: 4 };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };
const errorStyle: CSSProperties = { fontSize: 11, color: '#dc2626', marginTop: 2 };
const errorFieldStyle: CSSProperties = { ...fieldStyle, borderColor: '#dc2626' };

const ITEMS_PATH_SAMPLES = [
  '$.steps.visionAnalyze.output.extracted.regions',
  '$.steps.transform.output.items',
  '$.trigger.payload.records',
];

export default function ScatterConfig({ data, onChange }: ScatterConfigProps) {
  const pathMissing = !data.itemsPath?.trim();
  const pathMalformed = !!data.itemsPath && !data.itemsPath.startsWith('$.');

  const rawConcurrency = data.maxConcurrency ?? '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Items path */}
      <div>
        <label htmlFor="scatter-items-path" style={labelStyle}>
          Items path<span style={requiredDot}>●</span>
        </label>
        <input
          id="scatter-items-path"
          type="text"
          spellCheck={false}
          aria-invalid={pathMissing || pathMalformed ? 'true' : undefined}
          aria-describedby={
            pathMissing || pathMalformed ? 'scatter-items-path-error' : undefined
          }
          style={{
            ...(pathMissing || pathMalformed ? errorFieldStyle : fieldStyle),
            marginTop: 4,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
          value={data.itemsPath ?? ''}
          onChange={(e) => onChange({ itemsPath: e.target.value })}
          placeholder="$.steps.visionAnalyze.output.extracted.regions"
        />
        {pathMissing ? (
          <div id="scatter-items-path-error" role="alert" style={errorStyle}>
            Items path is required.
          </div>
        ) : pathMalformed ? (
          <div id="scatter-items-path-error" role="alert" style={errorStyle}>
            Path must start with <code>$.</code>
          </div>
        ) : (
          <div style={helpStyle}>
            JSONPath into context resolving to an array. Each element becomes
            one scatter arm, accessible as{' '}
            <code>{'$.scatter.' + (data.itemAlias ?? 'item')}</code> in
            downstream nodes.
          </div>
        )}
        <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {ITEMS_PATH_SAMPLES.map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => onChange({ itemsPath: sample })}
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

      {/* Item alias */}
      <div>
        <label htmlFor="scatter-item-alias" style={labelStyle}>
          Item alias{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional, default: item)
          </span>
        </label>
        <input
          id="scatter-item-alias"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4 }}
          value={data.itemAlias ?? ''}
          onChange={(e) =>
            onChange({ itemAlias: e.target.value.trim() || undefined })
          }
          placeholder="item"
        />
        <div style={helpStyle}>
          Key written to <code>{'$.scatter.<alias>'}</code> for each arm.
          Leave blank to use the server default (<code>item</code>).
        </div>
      </div>

      {/* Max concurrency */}
      <div>
        <label htmlFor="scatter-max-concurrency" style={labelStyle}>
          Max concurrency{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional, default: 4)
          </span>
        </label>
        <input
          id="scatter-max-concurrency"
          type="number"
          min={1}
          max={64}
          style={{ ...fieldStyle, marginTop: 4, width: 120 }}
          value={rawConcurrency}
          onChange={(e) => {
            const v = e.target.value;
            onChange({
              maxConcurrency:
                v === '' ? undefined : Math.max(1, parseInt(v, 10) || 1),
            });
          }}
          placeholder="4"
        />
        <div style={helpStyle}>
          Maximum number of arms executing concurrently. Higher values
          increase throughput but also platform-api CPU/memory load.
        </div>
      </div>
    </div>
  );
}
