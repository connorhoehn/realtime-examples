// frontend/src/components/pipelines/nodes/server-step/ServerStepConfig.tsx
//
// The config pane for a step kind the editor has no dedicated pane for.
//
// platform-api registers its own step kinds with the executor and ships
// definitions that use them — `recording:resolve`, `transcription:transcribe`,
// `document:apply`. Selecting one used to blank the whole panel: `CONFIGS`
// and `TYPE_META` are exhaustive over `NodeType` and nothing else, and the
// lookup came back undefined. A kind the editor cannot configure still has
// the three things every step has — a name, a retry policy, and whether the
// executor may skip it — and its kind is the one thing worth reading off it.

import type { CSSProperties } from 'react';
import type { RetryPolicy } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';
import RetryPolicyEditor from '../RetryPolicyEditor';
import { useStepKinds } from '../../hooks/useStepKinds';

export interface ServerStepData {
  type?: string;
  label?: string;
  optional?: boolean;
  retryPolicy?: RetryPolicy;
}

export interface ServerStepConfigProps {
  data: ServerStepData;
  onChange: (patch: Partial<ServerStepData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiary, marginTop: 2 };
/**
 * What the step does, when its handler says so.
 *
 * Every registered kind used to render the same paragraph — that it is
 * registered, and that its inputs and outputs are fixed. True of all 51 of
 * them, and so no help with any one of them: `document:review-plan` and
 * `catalog:upsert` described themselves identically. The server now carries a
 * description on the handler itself, and this is where it lands.
 */
const summaryStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: colors.textSecondary,
  margin: 0,
};
const ioLabelStyle: CSSProperties = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: 0.4,
  textTransform: 'uppercase',
  color: colors.textTertiary,
};
const ioValueStyle: CSSProperties = { fontSize: 11, color: colors.textSecondary };

const kindStyle: CSSProperties = {
  ...fieldStyle,
  marginTop: 4,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  color: colors.textSecondary,
  background: colors.surfacePanel,
};

export default function ServerStepConfig({ data, onChange }: ServerStepConfigProps) {
  const { describe } = useStepKinds();
  const info = data.type ? describe(data.type) : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }} data-testid="server-step-config">
      <div>
        <label style={labelStyle}>Step kind</label>
        <div style={kindStyle} data-testid="server-step-kind">{data.type ?? 'step'}</div>
        <div style={helpStyle}>
          Registered by the server. Its inputs and outputs are fixed by the executor; only the name, retries and whether it may be skipped are yours to set here.
        </div>
      </div>

      {info?.description && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="server-step-description">
          <p style={summaryStyle}>{info.description}</p>
          {info.reads && (
            <div>
              <div style={ioLabelStyle}>Reads</div>
              <div style={ioValueStyle}>{info.reads}</div>
            </div>
          )}
          {info.emits && (
            <div>
              <div style={ioLabelStyle}>Emits</div>
              <div style={ioValueStyle}>{info.emits}</div>
            </div>
          )}
        </div>
      )}

      <div>
        <label style={labelStyle}>Name</label>
        <input
          type="text"
          style={{ ...fieldStyle, marginTop: 4 }}
          value={data.label ?? ''}
          onChange={(e) => onChange({ label: e.target.value })}
          aria-label="Step name"
        />
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: colors.textPrimary, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={data.optional ?? false}
          onChange={(e) => onChange({ optional: e.target.checked })}
        />
        Optional — the run continues if this step has nothing to do
      </label>

      <RetryPolicyEditor
        value={data.retryPolicy}
        onChange={(next) => onChange({ retryPolicy: next })}
      />
    </div>
  );
}
