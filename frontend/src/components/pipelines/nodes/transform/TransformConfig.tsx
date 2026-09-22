// frontend/src/components/pipelines/nodes/transform/TransformConfig.tsx
//
// Config panel for Transform nodes. See PIPELINES_PLAN.md §18.10.
//
// Radio for transform type (JSONPath / Template / JavaScript), a mono
// expression editor, an optional outputKey, and a visual-only
// "sample input | sample output" preview area (not yet implemented).
//
// Migrated off inline styles onto ui-components form composites + Tailwind
// token classes, following TriggerConfig/LLMConfig/AgentConfig.

import { FormField, Input, RadioGroup, Stack, Textarea } from '@connorhoehn/ui-components';
import type { RadioOption } from '@connorhoehn/ui-components';
import type { TransformNodeData, TransformType } from '../../../../types/pipeline';
import CodeEditor from '../../../shared/CodeEditor';
import RetryPolicyEditor from '../RetryPolicyEditor';

export interface TransformConfigProps {
  data: TransformNodeData;
  onChange: (patch: Partial<TransformNodeData>) => void;
}

// Variables available to Transform expressions. Rendered as clickable pills
// above the CodeEditor so authors can insert without typing dot paths by hand.
const TRANSFORM_VARIABLES = ['context', 'context.steps', 'context.trigger'];

const TYPE_OPTIONS: RadioOption<TransformType>[] = [
  { value: 'jsonpath',   label: 'JSONPath' },
  { value: 'template',   label: 'Template' },
  { value: 'javascript', label: 'JavaScript' },
];

export default function TransformConfig({ data, onChange }: TransformConfigProps) {
  const expressionMissing = !data.expression?.trim();
  const expressionHint = expressionMissing
    ? undefined
    : data.transformType === 'jsonpath'
      ? 'e.g. $.items[?(@.status == "active")]'
      : data.transformType === 'template'
        ? 'Mustache-style: {{ context.doc.title }}'
        : 'return ctx.items.filter(x => x.active)';

  return (
    <Stack gap="md" className="px-4 py-3">
      {/* Type */}
      <FormField label="Type" required>
        {/* RadioGroup owns its own option ids and has no single `id` prop
            for FormField's wiring to target — ignored here the same way
            AgentConfig ignores it for CodeEditor. */}
        {() => (
          <RadioGroup
            name="transform-type"
            value={data.transformType}
            onChange={(v) => onChange({ transformType: v })}
            options={TYPE_OPTIONS}
          />
        )}
      </FormField>

      {/* Expression */}
      <FormField
        label="Expression"
        required
        error={expressionMissing ? 'Expression is required.' : undefined}
        hint={expressionHint}
      >
        {/*
          CodeEditor (frontend/src/components/shared/CodeEditor.tsx) predates
          FormField's wiring contract and doesn't accept an external id or
          aria-describedby — it already carries its own aria-label. Same gap
          LLMConfig's user-prompt-template field and AgentConfig's task
          prompt document; out of scope for this migration.
        */}
        {() => (
          <CodeEditor
            value={data.expression}
            onChange={(next) => onChange({ expression: next })}
            language={data.transformType === 'javascript' ? 'javascript' : 'jsonpath'}
            variables={TRANSFORM_VARIABLES}
            aria-label="Transform expression"
          />
        )}
      </FormField>

      {/* Output key */}
      <div>
        {/*
          Both halves checked against the executor's own merge. The second
          sentence is the one that matters: "merges into root context" is
          true only for a plain object, and a transform that returns a list
          is the ordinary case for this node. Without a key, that list is
          reachable only at context.steps.<id>, and whoever wrote
          {{ context.activeItems }} downstream gets nothing back.

          Rendered as two separate hint lines rather than one combined
          FormField hint: the conditional sentence goes in FormField's own
          `hint`, and the always-true sentence stays a standalone element
          below it. Combining them into one node would put both sentences'
          text in the same DOM node's content, and the existing tests
          (transformOutputHint.test.tsx) query each sentence independently
          via getByText — a shared container would make both queries match
          more than one element.
        */}
        <FormField
          label="Output key (optional)"
          hint={
            data.outputKey
              ? `Writes the result to context.${data.outputKey}.`
              : 'With no key, an object result merges into the root context — but a list or a single value does not, and is reachable only at context.steps.<this step>. Name a key if the result is not an object.'
          }
        >
          {(wiring) => (
            <Input
              {...wiring}
              value={data.outputKey ?? ''}
              onChange={(e) => onChange({ outputKey: e.target.value || undefined })}
              placeholder="activeItems"
            />
          )}
        </FormField>
        <div className="mt-1 text-[11px] text-neutral">
          Either way the result is always recorded at context.steps.{'<this step>'}.
        </div>
      </div>

      {/* Retry policy (hub#1289) */}
      <RetryPolicyEditor
        value={data.retryPolicy}
        onChange={(next) => onChange({ retryPolicy: next })}
      />

      {/* Preview area (not yet implemented) */}
      <div>
        {/* Not SectionLabel — that composite is always uppercase with wide
            tracking, and this caption sits inline with the sentence-case
            labels throughout the rest of this panel (same call ApprovalConfig
            makes for its "If timeout" caption). Styled to match the
            Disclosure summary weight used in LLMConfig's Advanced section. */}
        <div className="text-[12px] font-semibold text-text-secondary">Preview</div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <FormField label="Sample input">
            {(wiring) => (
              <Textarea
                {...wiring}
                disabled
                rows={4}
                className="font-mono text-[11px]"
                placeholder='{ "items": [...] }'
              />
            )}
          </FormField>
          <FormField label="Sample output">
            {(wiring) => (
              <Textarea
                {...wiring}
                disabled
                rows={4}
                className="font-mono text-[11px]"
                placeholder="(preview not yet available)"
              />
            )}
          </FormField>
        </div>
      </div>
    </Stack>
  );
}
