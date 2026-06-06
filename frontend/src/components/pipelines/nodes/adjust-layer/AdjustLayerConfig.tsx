// frontend/src/components/pipelines/nodes/adjust-layer/AdjustLayerConfig.tsx
//
// Config panel for the image:adjust-layer node. Uses a stacked layer editor:
// a list of cards each with a `kind` select + relevant numeric input, plus
// add/remove buttons. Follows the raw input/select pattern used throughout
// wsg-frontend config panels.
//
// TODO (Phase 5): add drag-reorder of layer cards.

import type { CSSProperties } from 'react';
import type { ImageAdjustLayerNodeData, AdjustLayer } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface AdjustLayerConfigProps {
  data: ImageAdjustLayerNodeData;
  onChange: (patch: Partial<ImageAdjustLayerNodeData>) => void;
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

type LayerKind = AdjustLayer['kind'];

const KIND_LABELS: Record<LayerKind, string> = {
  brightness: 'Brightness',
  contrast:   'Contrast',
  saturation: 'Saturation',
  hue:        'Hue',
  blur:       'Blur',
};

function defaultLayerForKind(kind: LayerKind): AdjustLayer {
  switch (kind) {
    case 'brightness': return { kind, value: 1 };
    case 'contrast':   return { kind, value: 1 };
    case 'saturation': return { kind, value: 1 };
    case 'hue':        return { kind, degrees: 0 };
    case 'blur':       return { kind, radiusPx: 1 };
  }
}

interface LayerCardProps {
  layer: AdjustLayer;
  index: number;
  onUpdate: (patch: AdjustLayer) => void;
  onRemove: () => void;
}

function LayerCard({ layer, index, onUpdate, onRemove }: LayerCardProps) {
  const cardStyle: CSSProperties = {
    border: `1px solid ${colors.border}`,
    borderRadius: 6,
    padding: 10,
    background: colors.surfaceInset,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  };

  const rowStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  };

  const removeBtnStyle: CSSProperties = {
    marginLeft: 'auto',
    padding: '2px 8px',
    fontSize: 11,
    fontWeight: 600,
    background: 'transparent',
    color: '#dc2626',
    border: '1px solid transparent',
    borderRadius: 4,
    cursor: 'pointer',
    fontFamily: 'inherit',
    flexShrink: 0,
  };

  const handleKindChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newKind = e.target.value as LayerKind;
    onUpdate(defaultLayerForKind(newKind));
  };

  let valueInput: React.ReactElement;
  switch (layer.kind) {
    case 'brightness':
    case 'contrast':
    case 'saturation':
      valueInput = (
        <input
          type="number"
          min={0}
          max={4}
          step={0.05}
          style={{ ...fieldStyle, width: 100 }}
          value={layer.value}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onUpdate({ kind: layer.kind, value: Number.isFinite(v) ? Math.max(0, v) : 1 });
          }}
          aria-label={`${layer.kind} value`}
        />
      );
      break;
    case 'hue':
      valueInput = (
        <input
          type="number"
          min={-360}
          max={360}
          step={1}
          style={{ ...fieldStyle, width: 100 }}
          value={layer.degrees}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onUpdate({ kind: 'hue', degrees: Number.isFinite(v) ? v : 0 });
          }}
          aria-label="hue degrees"
        />
      );
      break;
    case 'blur':
      valueInput = (
        <input
          type="number"
          min={0}
          max={50}
          step={0.5}
          style={{ ...fieldStyle, width: 100 }}
          value={layer.radiusPx}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onUpdate({ kind: 'blur', radiusPx: Number.isFinite(v) ? Math.max(0, v) : 1 });
          }}
          aria-label="blur radius px"
        />
      );
      break;
  }

  const unitLabel = layer.kind === 'hue'
    ? '°'
    : layer.kind === 'blur'
      ? 'px'
      : '×';

  return (
    <div style={cardStyle} data-testid={`layer-card-${index}`}>
      <div style={rowStyle}>
        <span style={{ fontSize: 11, color: colors.textTertiaryStrong, fontWeight: 600, minWidth: 20 }}>
          {index + 1}.
        </span>
        <select
          style={{ ...fieldStyle, flex: 1 }}
          value={layer.kind}
          onChange={handleKindChange}
          aria-label={`Layer ${index + 1} kind`}
        >
          {(Object.keys(KIND_LABELS) as LayerKind[]).map((k) => (
            <option key={k} value={k}>{KIND_LABELS[k]}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={onRemove}
          style={removeBtnStyle}
          aria-label={`Remove layer ${index + 1}`}
        >
          ✕
        </button>
      </div>
      <div style={rowStyle}>
        {valueInput}
        <span style={{ fontSize: 11, color: colors.textTertiaryStrong }}>{unitLabel}</span>
      </div>
    </div>
  );
}

export default function AdjustLayerConfig({ data, onChange }: AdjustLayerConfigProps) {
  const layers = data.layers ?? [];

  const updateLayer = (index: number, patch: AdjustLayer) => {
    const next = layers.map((l, i) => (i === index ? patch : l));
    onChange({ layers: next });
  };

  const removeLayer = (index: number) => {
    onChange({ layers: layers.filter((_, i) => i !== index) });
  };

  const addLayer = () => {
    onChange({ layers: [...layers, defaultLayerForKind('brightness')] });
  };

  const addBtnStyle: CSSProperties = {
    padding: '6px 12px',
    fontSize: 12,
    fontWeight: 600,
    background: colors.surfaceHover,
    color: colors.textSecondary,
    border: `1px solid ${colors.border}`,
    borderRadius: 6,
    cursor: 'pointer',
    fontFamily: 'inherit',
    width: '100%',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Source image path */}
      <div>
        <label htmlFor="adjust-layer-source-image-path" style={labelStyle}>
          Source image path{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (optional)
          </span>
        </label>
        <input
          id="adjust-layer-source-image-path"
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
          JSONPath to the imageId of the source image.
        </div>
        <SamplePills
          samples={SOURCE_IMAGE_SAMPLES}
          onSelect={(v) => onChange({ sourceImagePath: v })}
        />
      </div>

      {/* Layer stack editor */}
      <div>
        <div style={{ ...labelStyle, marginBottom: 8 }}>
          Adjustment layers{' '}
          <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>
            (applied top-to-bottom)
          </span>
        </div>
        {layers.length === 0 && (
          <div
            style={{
              fontSize: 11,
              color: colors.textTertiaryStrong,
              marginBottom: 8,
              fontStyle: 'italic',
            }}
          >
            No layers configured — add at least one.
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {layers.map((layer, idx) => (
            <LayerCard
              key={idx}
              layer={layer}
              index={idx}
              onUpdate={(patch) => updateLayer(idx, patch)}
              onRemove={() => removeLayer(idx)}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={addLayer}
          style={{ ...addBtnStyle, marginTop: layers.length > 0 ? 8 : 0 }}
          data-testid="add-layer-btn"
        >
          + Add layer
        </button>
      </div>
    </div>
  );
}
