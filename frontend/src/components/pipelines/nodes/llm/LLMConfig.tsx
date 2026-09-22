// frontend/src/components/pipelines/nodes/llm/LLMConfig.tsx
//
// Config panel for LLM nodes. See PIPELINES_PLAN.md §18.10.
//
// Provider + model dropdowns, system prompt + user template with
// clickable variable pills (insert at cursor), and a collapsible
// Advanced section for temperature / maxTokens / streaming.

import { useState } from 'react';
import {
  Button,
  Checkbox,
  Disclosure,
  FormField,
  NumberInput,
  Select,
  SectionLabel,
  Slider,
  Stack,
  Textarea,
} from '@connorhoehn/ui-components';
import type { LLMNodeData, LLMProvider } from '../../../../types/pipeline';
import CodeEditor from '../../../shared/CodeEditor';
import RetryPolicyEditor from '../RetryPolicyEditor';

export interface LLMConfigProps {
  data: LLMNodeData;
  onChange: (patch: Partial<LLMNodeData>) => void;
}

const PROVIDER_OPTIONS: Array<{ value: LLMProvider; label: string }> = [
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'bedrock', label: 'Bedrock' },
  { value: 'claude-code', label: 'Claude Code (subprocess)' },
];

const MODELS_BY_PROVIDER: Record<LLMProvider, string[]> = {
  anthropic: [
    'claude-opus-4-7',
    'claude-sonnet-4-6',
    'claude-haiku-4-5-20251001',
  ],
  bedrock: [
    'claude-opus-4-7',
    'claude-sonnet-4-6',
    'claude-haiku-4-5-20251001',
  ],
  // CLI aliases — `claude --model sonnet` resolves to the latest of each tier
  // server-side, so we don't have to chase model-ID bumps in the frontend.
  'claude-code': [
    'opus',
    'sonnet',
    'haiku',
  ],
};

// Variables that actually exist at run time.
//
// These were `context.doc.body`, `context.doc.title` and
// `context.trigger.userId`. None of them is real: nothing in platform-api
// writes a `doc` or a `trigger` key, and these are CLICKABLE pills that paste
// straight into the prompt — so clicking one produced a template that
// substituted to nothing, silently, at run time.
//
// What is always true, from the executor's `accumulateContext`: every step's
// output is recorded under its own id at `context.steps.<id>`, and an output
// that is a plain object is also merged into the root. The real document
// pipelines therefore read `context.documentOutline`, `context.instruction`
// and `context.requestedByName` — root-merged keys from the steps before them.
//
// Beyond `context.steps` the keys depend on which steps run in THIS pipeline,
// so the list stays short and honest rather than long and invented.
const VARIABLES = [
  'context.steps',
  'context.documentOutline',
  'context.instruction',
  'context.requestedByName',
];

// Stand-ins for the preview only — shaped like what the real steps emit, so
// the preview shows the kind of value that will actually arrive.
const SAMPLE_CONTEXT: Record<string, string> = {
  'context.steps': '{"read": {"documentTitle": "Q3 audit"}}',
  'context.documentOutline': '1. Overview\n2. Findings\n3. Owners and dates',
  'context.instruction': 'Fill in the Name and Owner table',
  'context.requestedByName': 'Eve Thompson',
};

function resolveTemplate(template: string): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    return SAMPLE_CONTEXT[key] ?? `{{${key}}}`;
  });
}

export default function LLMConfig({ data, onChange }: LLMConfigProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const systemMissing = !data.systemPrompt?.trim();
  const userMissing   = !data.userPromptTemplate?.trim();

  // Switching provider resets the model to the provider's first option if
  // the current model isn't valid for the new provider.
  const setProvider = (provider: LLMProvider) => {
    const models = MODELS_BY_PROVIDER[provider];
    const model = models.includes(data.model) ? data.model : models[0];
    onChange({ provider, model });
  };

  return (
    <Stack gap="md" className="px-4 py-3">
      {/* Provider */}
      <FormField label="Provider" required>
        {(wiring) => (
          <Select
            {...wiring}
            value={data.provider}
            onChange={(e) => setProvider(e.target.value as LLMProvider)}
            options={PROVIDER_OPTIONS}
          />
        )}
      </FormField>

      {/* Model */}
      <FormField label="Model" required>
        {(wiring) => (
          <Select
            {...wiring}
            value={data.model}
            onChange={(e) => onChange({ model: e.target.value })}
            options={MODELS_BY_PROVIDER[data.provider].map(m => ({ value: m, label: m }))}
          />
        )}
      </FormField>

      {/* System prompt */}
      <FormField
        label="System prompt"
        required
        error={systemMissing ? 'System prompt is required.' : undefined}
        hint={systemMissing ? undefined : "Sets the model's role and constraints."}
      >
        {(wiring) => (
          <Textarea
            {...wiring}
            rows={4}
            invalid={systemMissing}
            value={data.systemPrompt}
            onChange={(e) => onChange({ systemPrompt: e.target.value })}
          />
        )}
      </FormField>

      {/* User prompt template */}
      <FormField
        label="User prompt template"
        required
        error={userMissing ? 'User prompt template is required.' : undefined}
        hint={
          userMissing ? undefined : (
            // `hint` takes a ReactNode as of 2.351.0, so the substitution
            // token reads as the code it is.
            <>
              Supports <code>{'{{ context.* }}'}</code> substitution — click a pill
              above to insert.
            </>
          )
        }
      >
        {/*
          CodeEditor (frontend/src/components/shared/CodeEditor.tsx) predates
          FormField's wiring contract and doesn't accept an external id or
          aria-describedby, so the label association FormField normally wires
          up is lost here — it already carries its own aria-label below.
          Out of scope for this migration (CodeEditor isn't part of the 17
          style={{ }} sites being moved off inline styles in this file).
        */}
        {() => (
          <CodeEditor
            value={data.userPromptTemplate}
            onChange={(next) => onChange({ userPromptTemplate: next })}
            language="template"
            variables={VARIABLES}
            minLines={6}
            aria-label="User prompt template"
          />
        )}
      </FormField>

      {/* Advanced — `variant="plain"` (ui-components 2.351.0) drops the card
          border and the tinted summary row, which is the borderless toggle
          this section had before it moved onto Disclosure. */}
      <Disclosure
        summary={<span className="text-[12px] font-semibold text-text-secondary">Advanced</span>}
        open={advancedOpen}
        onToggle={setAdvancedOpen}
        density="compact"
        variant="plain"
        summaryClassName="px-0"
        bodyClassName="px-0"
      >
        <Stack gap="md">
          <FormField label="Temperature" hint="0 = deterministic, 1 = creative.">
            {() => (
              <Slider
                value={data.temperature ?? 0.7}
                onChange={(v) => onChange({ temperature: v })}
                min={0}
                max={1}
                step={0.1}
                readout={(v) => v.toFixed(1)}
                aria-label="Temperature"
              />
            )}
          </FormField>

          <FormField label="Max tokens" hint="Upper bound on response length.">
            {(wiring) => (
              <NumberInput
                {...wiring}
                value={data.maxTokens}
                onChange={(v) => onChange({ maxTokens: Math.max(1, Math.round(v)) })}
                onClear={() => onChange({ maxTokens: undefined })}
                min={1}
              />
            )}
          </FormField>

          <FormField
            label="Streaming"
            hint="Stream tokens as they are generated."
            layout="inline"
          >
            {(wiring) => (
              <Checkbox
                id={wiring.id}
                aria-describedby={wiring['aria-describedby']}
                checked={data.streaming}
                onChange={(checked) => onChange({ streaming: checked })}
              />
            )}
          </FormField>

          {/* Retry policy (hub#1289). Currently consulted only by action
              nodes in distributed-core; LLM auto-retry awaits hub#1686. */}
          <RetryPolicyEditor
            value={data.retryPolicy}
            onChange={(next) => onChange({ retryPolicy: next })}
          />
        </Stack>
      </Disclosure>

      {/* Preview */}
      <Button variant="primary" size="sm" onClick={() => setPreviewOpen((v) => !v)} className="self-start">
        {previewOpen ? '▾' : '▶'} Preview with sample context
      </Button>

      {previewOpen && (
        <Stack gap="sm" className="rounded-lg border border-border bg-surface-inset p-3">
          <div>
            <SectionLabel as="div" className="mb-1">Resolved system prompt</SectionLabel>
            <pre className="m-0 max-h-[120px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-surface p-2 text-[12px] text-text-primary">
              {resolveTemplate(data.systemPrompt || '(empty)')}
            </pre>
          </div>
          <div>
            <SectionLabel as="div" className="mb-1">Resolved user prompt</SectionLabel>
            <pre className="m-0 max-h-[200px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-surface p-2 text-[12px] text-text-primary">
              {resolveTemplate(data.userPromptTemplate || '(empty)')}
            </pre>
          </div>
          <div className="text-[11px] text-text-tertiary">
            Sample values: {Object.keys(SAMPLE_CONTEXT).map(k => `{{${k}}}`).join(', ')}
          </div>
        </Stack>
      )}
    </Stack>
  );
}
