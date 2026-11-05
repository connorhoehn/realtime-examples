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
//
// Migrated off inline styles onto ui-components form composites + Tailwind
// token classes, following TriggerConfig/LLMConfig/AgentConfig/TransformConfig.

import {
  Checkbox,
  Chip,
  FormField,
  Input,
  SectionLabel,
  Stack,
} from '@connorhoehn/ui-components/shared';
import type { RetryPolicy } from '../../../../types/pipeline';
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

export default function ServerStepConfig({ data, onChange }: ServerStepConfigProps) {
  const { describe } = useStepKinds();
  const info = data.type ? describe(data.type) : null;
  return (
    <Stack gap="md" className="px-4 py-3" data-testid="server-step-config">
      <div>
        <SectionLabel as="div">Step kind</SectionLabel>
        <div className="mt-1">
          <Chip mono data-testid="server-step-kind">{data.type ?? 'step'}</Chip>
        </div>
        <div className="mt-1 text-[11px] text-text-tertiary">
          Registered by the server. Its inputs and outputs are fixed by the executor; only the name, retries and whether it may be skipped are yours to set here.
        </div>
      </div>

      {info?.description && (
        <Stack gap="sm" data-testid="server-step-description">
          <p className="m-0 text-[12px] leading-relaxed text-text-secondary">{info.description}</p>
          {info.reads && (
            <div>
              <SectionLabel as="div">Reads</SectionLabel>
              <div className="text-[11px] text-text-secondary">{info.reads}</div>
            </div>
          )}
          {info.emits && (
            <div>
              <SectionLabel as="div">Emits</SectionLabel>
              <div className="text-[11px] text-text-secondary">{info.emits}</div>
            </div>
          )}
        </Stack>
      )}

      <FormField label="Name">
        {(wiring) => (
          <Input
            {...wiring}
            value={data.label ?? ''}
            onChange={(e) => onChange({ label: e.target.value })}
            aria-label="Step name"
          />
        )}
      </FormField>

      <label
        htmlFor="server-step-optional"
        className="flex cursor-pointer items-center gap-1.5 text-[13px] text-text-primary"
      >
        <Checkbox
          id="server-step-optional"
          checked={data.optional ?? false}
          onChange={(checked) => onChange({ optional: checked })}
        />
        Optional — the run continues if this step has nothing to do
      </label>

      <RetryPolicyEditor
        value={data.retryPolicy}
        onChange={(next) => onChange({ retryPolicy: next })}
      />
    </Stack>
  );
}
