// frontend/src/components/pipelines/nodes/condition/ConditionConfig.tsx
//
// Config panel for Condition nodes. See PIPELINES_PLAN.md §18.10.
//
// Single-expression boolean branch. The optional label is surfaced on the
// node face on the canvas so the author can distinguish multiple branches.
//
// Migrated off inline styles onto ui-components form composites + Tailwind
// token classes, following TriggerConfig/LLMConfig/TransformConfig.

import { Button, FormField, Input, Stack } from '@connorhoehn/ui-components';
import type { ConditionNodeData } from '../../../../types/pipeline';
import CodeEditor from '../../../shared/CodeEditor';
import {
  isSupportedConditionExpression,
  CONDITION_GRAMMAR_HELP,
} from '../../validation/validatePipeline';

export interface ConditionConfigProps {
  data: ConditionNodeData;
  onChange: (patch: Partial<ConditionNodeData>) => void;
}

// Variables visible to boolean condition expressions.
const CONDITION_VARIABLES = ['context.trigger', 'context.steps'];

export default function ConditionConfig({ data, onChange }: ConditionConfigProps) {
  const expressionMissing = !data.expression?.trim();
  // Author-time mirror of the executor grammar. Anything the executor
  // would reject at run time ("Condition expression is not supported…")
  // is flagged inline here, exactly like the agent node's prompt error.
  const expressionUnsupported =
    !expressionMissing && !isSupportedConditionExpression(data.expression);

  return (
    <Stack gap="md" className="px-4 py-3">
      {/* Expression */}
      <FormField
        label="Expression"
        required
        error={
          expressionMissing
            ? 'Expression is required.'
            : expressionUnsupported
              ? `This expression is not supported by the executor and would fail at run time. ${CONDITION_GRAMMAR_HELP}`
              : undefined
        }
        hint={
          expressionMissing || expressionUnsupported ? undefined : (
            // The old example was `context.steps.classify.output.kind`. There
            // is no `.output` level: the executor does
            // `accumulateContext(node, context, outcome.output)` and stores
            // that under `steps[node.id]`, so the step's output IS
            // `context.steps.<id>`. Anyone who copied the shape got undefined
            // and a condition that silently took the false branch.
            <>
              e.g. context.steps.classify.kind === "approved" — a step&apos;s
              output sits directly under its id. An object result is also
              merged into the root, so context.safety.safe works too.
            </>
          )
        }
        hintTestId="condition-expression-error"
      >
        {/*
          CodeEditor (frontend/src/components/shared/CodeEditor.tsx) predates
          FormField's wiring contract and doesn't accept an external id or
          aria-describedby — it already carries its own aria-label. Same gap
          TransformConfig's expression field and LLMConfig's user-prompt
          field document.
        */}
        {() => (
          <CodeEditor
            value={data.expression}
            onChange={(next) => onChange({ expression: next })}
            language="javascript"
            variables={CONDITION_VARIABLES}
            aria-label="Condition expression"
          />
        )}
      </FormField>

      {/* Label */}
      <FormField
        label="Label (optional — shown on node face)"
        hint="A short name so this branch is easy to spot."
      >
        {(wiring) => (
          <Input
            {...wiring}
            value={data.label ?? ''}
            onChange={(e) => onChange({ label: e.target.value || undefined })}
            placeholder="Long summary?"
          />
        )}
      </FormField>

      <Button
        type="button"
        variant="primary"
        onClick={() => { /* Phase 1 stub — wired in Phase 3 */ }}
      >
        ▶ Preview with sample context
      </Button>
    </Stack>
  );
}
