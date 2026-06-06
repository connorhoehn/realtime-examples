// frontend/src/components/pipelines/nodes/transform-geo/TransformGeoConfig.tsx
//
// Config panel for image:transform — chain editor for geometric ops.

import type { CSSProperties } from 'react';
import type { ImageTransformNodeData, GeometricOp, GeometricOpRotate } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface TransformGeoConfigProps {
  data: ImageTransformNodeData;
  onChange: (patch: Partial<ImageTransformNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

const SOURCE_IMAGE_SAMPLES = [
  '$.scatter.parentImageId',
  '$.trigger.imageRef',
  '$.steps.upload.output.imageId',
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

function defaultOp(opType: string): GeometricOp {
  switch (opType) {
    case 'rotate': return { op: 'rotate', degrees: 90 };
    case 'flip':   return { op: 'flip' };
    case 'flop':   return { op: 'flop' };
    default:       return { op: 'rotate', degrees: 90 };
  }
}

interface OpCardProps {
  op: GeometricOp;
  index: number;
  onUpdate: (op: GeometricOp) => void;
  onRemove: () => void;
}

function OpCard({ op, index, onUpdate, onRemove }: OpCardProps) {
  const cardStyle: CSSProperties = {
    border: `1px solid ${colors.border}`,
    borderRadius: 6,
    padding: 10,
    background: colors.surfaceInset,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  };
  const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8 };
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

  return (
    <div style={cardStyle} data-testid={`geo-op-card-${index}`}>
      <div style={rowStyle}>
        <span style={{ fontSize: 11, color: colors.textTertiaryStrong, fontWeight: 600, minWidth: 20 }}>
          {index + 1}.
        </span>
        <select
          style={{ ...fieldStyle, flex: 1 }}
          value={op.op}
          onChange={(e) => onUpdate(defaultOp(e.target.value))}
          aria-label={`Op ${index + 1} type`}
        >
          <option value="rotate">Rotate</option>
          <option value="flip">Flip (vertical)</option>
          <option value="flop">Flop (horizontal)</option>
        </select>
        <button type="button" onClick={onRemove} style={removeBtnStyle} aria-label={`Remove op ${index + 1}`}>
          ✕
        </button>
      </div>
      {op.op === 'rotate' && (
        <>
          <div style={rowStyle}>
            <label style={{ fontSize: 11, color: colors.textTertiaryStrong, minWidth: 60 }}>Degrees</label>
            <input
              type="number"
              min={-360}
              max={360}
              step={90}
              style={{ ...fieldStyle, width: 100 }}
              value={(op as GeometricOpRotate).degrees}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                onUpdate({ ...op, degrees: Number.isFinite(v) ? v : 90 } as GeometricOpRotate);
              }}
              aria-label="Rotation degrees"
            />
            <span style={{ fontSize: 11, color: colors.textTertiaryStrong }}>°</span>
          </div>
          <div style={rowStyle}>
            <label style={{ fontSize: 11, color: colors.textTertiaryStrong, minWidth: 60 }}>Background</label>
            <input
              type="text"
              spellCheck={false}
              style={{ ...fieldStyle, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
              value={(op as GeometricOpRotate).background ?? ''}
              onChange={(e) => onUpdate({ ...op, background: e.target.value.trim() || undefined } as GeometricOpRotate)}
              placeholder="#000000"
            />
          </div>
          <div>
            <label style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={(op as GeometricOpRotate).trimAfter ?? false}
                onChange={(e) => onUpdate({ ...op, trimAfter: e.target.checked } as GeometricOpRotate)}
                style={{ width: 14, height: 14, accentColor: colors.primary }}
              />
              Trim after rotate
            </label>
          </div>
        </>
      )}
    </div>
  );
}

export default function TransformGeoConfig({ data, onChange }: TransformGeoConfigProps) {
  const ops = data.operations ?? [];

  const updateOp = (index: number, op: GeometricOp) => {
    onChange({ operations: ops.map((o, i) => (i === index ? op : o)) });
  };

  const removeOp = (index: number) => {
    onChange({ operations: ops.filter((_, i) => i !== index) });
  };

  const addOp = () => {
    onChange({ operations: [...ops, { op: 'rotate', degrees: 90 }] });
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
        <label htmlFor="transform-geo-source-image-path" style={labelStyle}>
          Source image path <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional)</span>
        </label>
        <input
          id="transform-geo-source-image-path"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.sourceImagePath ?? ''}
          onChange={(e) => onChange({ sourceImagePath: e.target.value.trim() || undefined })}
          placeholder="$.trigger.imageRef"
        />
        <SamplePills samples={SOURCE_IMAGE_SAMPLES} onSelect={(v) => onChange({ sourceImagePath: v })} />
      </div>

      {/* Operations stack */}
      <div>
        <div style={{ ...labelStyle, marginBottom: 8 }}>
          Operations <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(applied top-to-bottom)</span>
        </div>
        {ops.length === 0 && (
          <div style={{ fontSize: 11, color: colors.textTertiaryStrong, marginBottom: 8, fontStyle: 'italic' }}>
            No operations — add at least one.
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {ops.map((op, idx) => (
            <OpCard
              key={idx}
              op={op}
              index={idx}
              onUpdate={(updated) => updateOp(idx, updated)}
              onRemove={() => removeOp(idx)}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={addOp}
          style={{ ...addBtnStyle, marginTop: ops.length > 0 ? 8 : 0 }}
          data-testid="add-geo-op-btn"
        >
          + Add operation
        </button>
        <div style={{ ...helpStyle, marginTop: 6 }}>
          Supported: Rotate (any angle), Flip (top-to-bottom mirror), Flop (left-to-right mirror).
        </div>
      </div>
    </div>
  );
}
