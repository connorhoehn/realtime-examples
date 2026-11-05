// frontend/src/components/pipelines/stepOutputs/DeckCheckOutputCard.tsx
//
// The run detail card for the `check` step of a `deck-revise` run. The step
// measured the model's proposal against what the instruction counted — "one
// word shorter", "three bullets", "under 40 characters", "keep the title" —
// before and after, asked the model once more when it missed, and failed the
// run (`constraint-not-met`) when it still missed. This card shows the
// numbers, never the model's word for them.
//
// ## Honest states
//
// pending/running   → "Checking the edit…" (no numbers yet).
// failed            → "Edit not saved" and the step's error, verbatim: it
//                     lists the measurements ("Title has 3 words; before it
//                     had 3. Make it 2. Measured: Title: 3 → 3 words.").
// completed         → one chip per fact ("Title: 3 → 2 words"), "Asked the
//                     model again" when there was a second try, the asks it
//                     parsed, and the reconciled summary. Nothing countable
//                     → "Changed: slide 1 subtitle" (what moved, from the two
//                     specs); nothing moved at all → "Nothing to count".

import { Card, Chip, Inline, Stack, Text } from '@connorhoehn/ui-components/shared';
import type { DeckCheckStepOutput } from '../../../types/pipeline';

export interface DeckCheckOutputCardProps {
  output: DeckCheckStepOutput | null;
  state: 'pending' | 'running' | 'completed' | 'failed';
  error?: string | undefined;
  'data-testid'?: string;
}

export function DeckCheckOutputCard({
  output,
  state,
  error,
  'data-testid': testId = 'deck-check-output-card',
}: DeckCheckOutputCardProps) {
  if (state === 'failed') {
    return (
      <Card padding="md" data-testid={`${testId}-failed`}>
        <Stack gap="sm">
          <Chip tone="danger" size="sm">Edit not saved</Chip>
          <Text className="whitespace-pre-wrap break-words font-mono text-[12px] text-danger-fg">
            {error || 'The step failed and recorded no reason.'}
          </Text>
        </Stack>
      </Card>
    );
  }

  if (!output) {
    return (
      <Card padding="md" data-testid={`${testId}-pending`}>
        <Chip tone="neutral" size="sm">{state === 'running' ? 'Checking the edit…' : 'Not started'}</Chip>
      </Card>
    );
  }

  const asks = output.constraints.map((constraint) => constraint.phrase).filter(Boolean);

  return (
    <Card padding="md" data-testid={testId}>
      <Stack gap="sm">
        <Inline align="center" gap="xs" wrap>
          {output.facts.length > 0 ? (
            output.facts.map((fact) => (
              <Chip key={fact} tone="success" size="sm" data-testid={`${testId}-fact`}>{fact}</Chip>
            ))
          ) : (output.changes?.length ?? 0) > 0 ? (
            <Chip tone="neutral" size="sm" data-testid={`${testId}-changes`}>{`Changed: ${output.changes!.join(', ')}`}</Chip>
          ) : (
            <Chip tone="neutral" size="sm" data-testid={`${testId}-nothing`}>Nothing to count</Chip>
          )}
          {output.retried && (
            <Chip tone="warning" size="sm" data-testid={`${testId}-retried`}>Asked the model again</Chip>
          )}
        </Inline>
        {asks.length > 0 && (
          <Text className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-asks`}>
            {`Counted in the instruction: ${asks.map((ask) => `“${ask}”`).join(', ')}`}
          </Text>
        )}
        {output.summary && (
          <Text className="text-[13px] leading-[1.5] text-text-primary" data-testid={`${testId}-summary`}>
            {output.summary}
          </Text>
        )}
      </Stack>
    </Card>
  );
}

export default DeckCheckOutputCard;
