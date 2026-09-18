// frontend/src/components/pipelines/nodes/join/JoinConfig.tsx
//
// Config panel for Join nodes. See PIPELINES_PLAN.md §18.10.
//
// The current-input count is read from the definition's edges. It used to be
// the literal string "TBD" with a note saying it would be derived "once the
// canvas is connected" — which never happened, so a connected join still
// reported TBD. The panel is handed only `data`, which carries no node id, but
// it renders for the SELECTED node, so the editor context has the id it needs.

import { useContext, useMemo } from 'react';
import type { CSSProperties } from 'react';
import type { JoinNodeData, JoinMode, JoinMergeStrategy } from '../../../../types/pipeline';
import { PipelineEditorContext } from '../../context/PipelineEditorContext';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface JoinConfigProps {
  data: JoinNodeData;
  onChange: (patch: Partial<JoinNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const requiredDot: CSSProperties = { color: '#dc2626', marginLeft: 4 };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiary, marginTop: 2 };

// Written from the executor's own firing predicate and merge, because the
// question these settings actually raise is what happens to the branches that
// did not arrive, and what happens when two of them set the same key. The old
// hints answered neither — and `array-collect` named a context key,
// `joinInputs`, that the executor has never written.
const MODE_OPTIONS: Array<{ value: JoinMode; label: string; hint: string }> = [
  {
    value: 'all',
    label: 'All',
    hint: 'Waits for every branch wired in to report. A branch that fails still counts as reported, so one failure cannot hang the join.',
  },
  {
    value: 'any',
    label: 'Any',
    hint: 'Fires on the first branch to succeed and does not wait for the rest. If every branch reports and all of them failed, it fires anyway so the failure is visible.',
  },
  {
    value: 'n_of_m',
    label: 'N of M',
    hint: 'Fires once N branches have succeeded. Gives up as soon as too few are left for N to be reachable.',
  },
];

// Only the branches that SUCCEEDED are merged, whichever strategy is chosen.
const STRATEGY_OPTIONS: Array<{ value: JoinMergeStrategy; label: string; hint: string }> = [
  {
    value: 'deep-merge',
    label: 'Deep merge',
    hint: 'Combines the branches key by key, descending into nested objects. When two set the same key, the later branch wins.',
  },
  {
    value: 'array-collect',
    label: 'Array collect',
    hint: 'Keeps the branches separate as a list at context.joined — nothing is overwritten, and you index into it downstream.',
  },
  {
    value: 'last-writer-wins',
    label: 'Last writer wins',
    hint: 'Top-level keys only: each branch replaces the whole value the one before it set. Simplest, and loses nested detail.',
  },
];

export default function JoinConfig({ data, onChange }: JoinConfigProps) {
  // The panel renders for the SELECTED node, so `selectedNodeId` is this join.
  // Config components are handed only `data`, which carries no id — and without
  // an id this box could only ever say "TBD", which is what it shipped saying.
  const editor = useContext(PipelineEditorContext);
  const incoming = useMemo(() => {
    const id = editor?.selectedNodeId;
    const edges = editor?.definition?.edges;
    if (!id || !edges) return null;
    return edges.filter((e) => e.target === id).length;
  }, [editor?.selectedNodeId, editor?.definition?.edges]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Mode */}
      <div>
        <label style={labelStyle}>Mode<span style={requiredDot}>●</span></label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
          {MODE_OPTIONS.map(opt => (
            <label
              key={opt.value}
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: colors.textPrimary, cursor: 'pointer' }}
            >
              <input
                type="radio"
                name="join-mode"
                checked={data.mode === opt.value}
                onChange={() => onChange({ mode: opt.value })}
              />
              {opt.label}
              <span style={{ color: colors.textTertiary, fontSize: 11 }}>— {opt.hint}</span>
            </label>
          ))}
        </div>

        {data.mode === 'n_of_m' && (
          <div style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ ...labelStyle, fontSize: 11 }}>N</label>
              <input
                type="number"
                min={1}
                style={{ ...fieldStyle, width: 80 }}
                value={data.n ?? 1}
                onChange={(e) => onChange({ n: Math.max(1, parseInt(e.target.value, 10) || 1) })}
              />
            </div>
            {/* A lone "N" next to a number box says nothing about what it
                counts, and M is never named anywhere on the panel. */}
            <div style={helpStyle}>
              How many branches must succeed before this join fires. M is the
              number of branches wired into it — set N higher than that and the
              executor treats it as all of them.
            </div>
          </div>
        )}
      </div>

      {/* Merge strategy */}
      <div>
        <label style={labelStyle}>Merge strategy<span style={requiredDot}>●</span></label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
          {STRATEGY_OPTIONS.map(opt => (
            <label
              key={opt.value}
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: colors.textPrimary, cursor: 'pointer' }}
            >
              <input
                type="radio"
                name="join-merge"
                checked={data.mergeStrategy === opt.value}
                onChange={() => onChange({ mergeStrategy: opt.value })}
              />
              {opt.label}
              <span style={{ color: colors.textTertiary, fontSize: 11 }}>— {opt.hint}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Current inputs (read-only) */}
      <div
        style={{
          padding: 8,
          background: colors.surfaceInset,
          border: `1px solid ${colors.border}`,
          borderRadius: 6,
          fontSize: 12,
          color: colors.textSecondary,
        }}
      >
        Current inputs: <strong data-testid="join-input-count">{incoming ?? '—'}</strong>
        <div style={helpStyle}>
          {incoming == null
            ? 'Counted from the edges into this node once the canvas is loaded.'
            : incoming === 0
              ? 'Nothing is wired into this join yet, so it has nothing to wait for and the run will stop here.'
              : data.mode === 'n_of_m' && (data.n ?? 1) > incoming
                ? `Waiting for ${data.n} of them, which is more than are connected — this join can never fire.`
                : 'Counted from the edges into this node.'}
        </div>
      </div>
    </div>
  );
}
