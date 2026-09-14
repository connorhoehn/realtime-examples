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
const kindStyle: CSSProperties = {
  ...fieldStyle,
  marginTop: 4,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  color: colors.textSecondary,
  background: colors.surfacePanel,
};

export default function ServerStepConfig({ data, onChange }: ServerStepConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }} data-testid="server-step-config">
      <div>
        <label style={labelStyle}>Step kind</label>
        <div style={kindStyle} data-testid="server-step-kind">{data.type ?? 'step'}</div>
        <div style={helpStyle}>
          Registered by the server. Its inputs and outputs are fixed by the executor; only the name, retries and whether it may be skipped are yours to set here.
        </div>
      </div>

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
