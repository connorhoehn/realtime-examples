// frontend/src/components/pipelines/nodes/action/ActionConfig.tsx
//
// Config panel for Action nodes. See PIPELINES_PLAN.md §18.10.
//
// Per-subtype config lives in `data.config` (Record<string, unknown>) —
// a simple key/value editor covers all five subtypes for Phase 1. Real
// per-subtype forms arrive in Phase 2 once action adapters are defined.
//
// Error handling surfaces three choices in the UI:
//   - Route to error handle → onError = 'route-error'
//   - Halt pipeline         → onError = 'fail-run'
//   - Retry N times         → onError = 'fail-run' with config.retryCount = N
// The runtime type only admits two onError values, so "Retry" is
// represented as a halt with an attached retry budget in config.
//
// Migrated off inline styles onto ui-components form composites +
// Tailwind token classes, following TriggerConfig, LLMConfig and
// AgentConfig. `ActionNodeData` (types/pipeline.ts) is the field
// vocabulary here — actionType, config, idempotent, idempotencyMode,
// onError, retryPolicy — unchanged by this migration. The "On error"
// three-way choice uses ui-components' `RadioGroup`, the same composite
// ApprovalConfig's timeout-action row uses, with its own caption above
// it rather than through FormField — same non-FormField-label pattern
// ApprovalConfig's "If timeout" caption uses, since RadioGroup owns its
// own option rendering and doesn't take FormField's single-control wiring.

import {
  Checkbox,
  FormField,
  Input,
  NumberInput,
  RadioGroup,
  Select,
  Stack,
  Textarea,
} from '@connorhoehn/ui-components/shared';
import type { ActionNodeData, ActionType } from '../../../../types/pipeline';
import RetryPolicyEditor from '../RetryPolicyEditor';

export interface ActionConfigProps {
  data: ActionNodeData;
  onChange: (patch: Partial<ActionNodeData>) => void;
}

const ACTION_OPTIONS: Array<{ value: ActionType; label: string }> = [
  { value: 'update-document', label: 'Update document' },
  { value: 'post-comment',    label: 'Post comment' },
  { value: 'notify',          label: 'Notify user' },
  { value: 'webhook',         label: 'Webhook' },
  { value: 'mcp-tool',        label: 'MCP tool' },
  { value: 'sync-back',       label: 'Sync back to source' },
];

interface FieldDef {
  key: string;
  label: string;
  placeholder: string;
  help?: string;
  multiline?: boolean;
}

const SUBTYPE_FIELD_DEFS: Record<ActionType, FieldDef[]> = {
  'update-document': [
    { key: 'documentId', label: 'Document ID', placeholder: '{{current}}', help: 'Use {{current}} for the triggering document' },
    { key: 'field', label: 'Field name', placeholder: 'e.g. status, tags' },
    { key: 'value', label: 'New value', placeholder: '{{context.steps.<id>.response}}', help: 'Supports {{context.*}} template variables' },
  ],
  'post-comment': [
    { key: 'documentId', label: 'Document ID', placeholder: '{{current}}', help: 'Use {{current}} for the triggering document' },
    { key: 'body', label: 'Comment body', placeholder: '{{context.steps.<id>.response}}', multiline: true, help: 'Supports {{context.*}} template variables' },
  ],
  'notify': [
    { key: 'channel', label: 'Channel / Room', placeholder: 'e.g. general, moderation', help: 'Room ID where the notification is posted' },
    { key: 'message', label: 'Message', placeholder: 'Flagged: {{context.steps.<id>.output.reason}}', multiline: true, help: 'Supports {{context.*}} template variables' },
  ],
  'webhook': [
    { key: 'url', label: 'URL', placeholder: 'https://...' },
    { key: 'method', label: 'Method', placeholder: 'POST' },
    { key: 'body', label: 'Body (JSON)', placeholder: '{"key": "{{context.value}}"}', multiline: true },
  ],
  'mcp-tool': [
    { key: 'toolName', label: 'Tool name', placeholder: 'e.g. search, summarize' },
    { key: 'input', label: 'Input (JSON)', placeholder: '{}', multiline: true },
  ],
  'sync-back': [
    { key: 'sourceId', label: 'Source ID', placeholder: 'e.g. drive-prod', help: 'Identifier of the external system to sync back to' },
    { key: 'documentId', label: 'Document ID', placeholder: 'e.g. doc-1234', help: 'Document to push back to that system' },
  ],
};

const ON_ERROR_OPTIONS: Array<{ value: 'route-error' | 'halt' | 'retry'; label: string; description?: string }> = [
  { value: 'route-error', label: 'Route to error handle' },
  { value: 'halt', label: 'Halt pipeline' },
  { value: 'retry', label: 'Retry', description: 'Retries a fixed number of times, then halts.' },
];

export default function ActionConfig({ data, onChange }: ActionConfigProps) {
  const fieldDefs = SUBTYPE_FIELD_DEFS[data.actionType];
  const config = data.config ?? {};
  const retryCount = typeof config.retryCount === 'number' ? config.retryCount : 3;

  // Map the UI three-way selection from the stored shape.
  const onErrorUI: 'route-error' | 'halt' | 'retry' =
    data.onError === 'route-error' ? 'route-error'
    : typeof config.retryCount === 'number' ? 'retry'
    : 'halt';

  const setConfigField = (key: string, value: unknown) => {
    onChange({ config: { ...config, [key]: value } });
  };

  const setOnErrorUI = (ui: 'route-error' | 'halt' | 'retry') => {
    if (ui === 'route-error') {
      const { retryCount: _rc, ...rest } = config;
      onChange({ onError: 'route-error', config: rest });
    } else if (ui === 'halt') {
      const { retryCount: _rc, ...rest } = config;
      onChange({ onError: 'fail-run', config: rest });
    } else {
      onChange({ onError: 'fail-run', config: { ...config, retryCount } });
    }
  };

  return (
    <Stack gap="md" className="px-4 py-3" data-testid="action-config">
      {/* Action type */}
      <FormField label="Action type" required>
        {(wiring) => (
          <Select
            {...wiring}
            value={data.actionType}
            onChange={(e) => onChange({ actionType: e.target.value as ActionType, config: {} })}
            options={ACTION_OPTIONS}
          />
        )}
      </FormField>

      {/* Per-subtype fields */}
      <div>
        {/*
          Not a SectionLabel — that composite is always uppercase with wide
          tracking, and this caption sits inline with the sentence-case
          FormField labels around it. Matches ApprovalConfig's "If timeout"
          caption for the same reason.
        */}
        <div className="text-[12px] font-medium text-text-primary">Configuration</div>
        <Stack gap="sm" className="mt-1">
          {fieldDefs.map((fd) => (
            <FormField key={fd.key} label={fd.label} hint={fd.help}>
              {(wiring) =>
                fd.multiline ? (
                  <Textarea
                    {...wiring}
                    rows={2}
                    placeholder={fd.placeholder}
                    value={typeof config[fd.key] === 'string' ? (config[fd.key] as string) : ''}
                    onChange={(e) => setConfigField(fd.key, e.target.value)}
                  />
                ) : (
                  <Input
                    {...wiring}
                    type="text"
                    placeholder={fd.placeholder}
                    value={typeof config[fd.key] === 'string' ? (config[fd.key] as string) : ''}
                    onChange={(e) => setConfigField(fd.key, e.target.value)}
                  />
                )
              }
            </FormField>
          ))}
        </Stack>
      </div>

      {/* Idempotent
          The executor never reads `idempotent`. It derives a dedup key from
          `idempotencyMode` alone, and with that field unset there is NO dedup
          gate: the action fires again on every retry. Ticking this box used to
          store the flag and leave the mode undefined, while the select below
          rendered `?? 'per-step'` and told the reader "fire once regardless of
          retries". For a post-comment or a notify, that reads as a promise not
          to duplicate and was the opposite of what ran.

          So the box now writes the mode it claims, and unticking clears it. */}
      <div>
        <label
          htmlFor="action-idempotent"
          className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-text-primary"
        >
          <Checkbox
            id="action-idempotent"
            checked={!!data.idempotent}
            onChange={(checked) =>
              onChange(
                checked
                  ? { idempotent: true, idempotencyMode: data.idempotencyMode ?? 'per-step' }
                  : { idempotent: false, idempotencyMode: undefined },
              )
            }
          />
          Idempotent
        </label>
        <div className="mt-1 text-[11px] text-neutral">
          Safe to run twice. Leave this off and the action fires again on every
          retry — which is what you want for a PUT and not for a comment.
        </div>
      </div>

      {/* Idempotency mode — visible only when idempotent is checked */}
      {data.idempotent && (
        <FormField
          label="Dedup scope"
          hint={
            (data.idempotencyMode ?? 'per-step') === 'per-step'
              ? 'One key for the whole step, so every retry of it is deduplicated against the first. Best for a comment or a notification, where a second one is a bug.'
              : 'A fresh key each attempt, so a retry can fire the action again. Only deduplicates a repeat dispatch inside one attempt. Best for a PUT that is safe to repeat.'
          }
        >
          {(wiring) => (
            <Select
              {...wiring}
              value={data.idempotencyMode ?? 'per-step'}
              onChange={(e) => onChange({ idempotencyMode: e.target.value as 'per-attempt' | 'per-step' })}
              options={[
                { value: 'per-step', label: 'Per step — fire once regardless of retries' },
                { value: 'per-attempt', label: 'Per attempt — fire once per retry window' },
              ]}
            />
          )}
        </FormField>
      )}

      {/* Retry policy (hub#1289) — canonical retryPolicy field, separate from
          the legacy config.retryCount UI below. */}
      <RetryPolicyEditor
        value={data.retryPolicy}
        onChange={(next) => onChange({ retryPolicy: next })}
      />

      {/* On error */}
      <div>
        <div className="text-[12px] font-medium text-text-primary">On error</div>
        <div className="mt-1">
          <RadioGroup
            name="action-on-error"
            value={onErrorUI}
            onChange={setOnErrorUI}
            options={ON_ERROR_OPTIONS}
          />
        </div>
        {onErrorUI === 'retry' && (
          <div className="mt-2 pl-6">
            <FormField label="Retry limit" hint="Number of attempts before the step halts.">
              {(wiring) => (
                <NumberInput
                  {...wiring}
                  value={retryCount}
                  onChange={(n) => onChange({ onError: 'fail-run', config: { ...config, retryCount: Math.max(1, n) } })}
                  min={1}
                />
              )}
            </FormField>
          </div>
        )}
      </div>
    </Stack>
  );
}
