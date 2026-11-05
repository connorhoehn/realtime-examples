// frontend/src/components/pipelines/stepOutputs/AgendaOutputCard.tsx
//
// The run detail card for an `agenda:write` step's output.
//
// ## Why the excerpt comes from the node, not the output
//
// `agenda:write` emits `itemCount` but NOT `items[]` (see
// platform-api/src/loop/agendaStepHandler.ts's return). So the step output
// alone cannot say what the agenda actually said — only how many lines it had.
//
// There were three ways to answer that, and two of them are worse:
//
//   1. Fetch the page body to excerpt it. A second authorized request per
//      card, against a document whose body is a CRDT, to render three lines
//      of text that the run already had in hand a moment earlier.
//   2. Show nothing but the count. True, and useless: "3 items" is not an
//      agenda.
//   3. Excerpt the node's own `agenda.items` when the node carries one.
//
// This card does (3), and labels it: when the items come from the node they
// are the pinned agenda the step was handed, which on the fixture path is
// exactly what was written to the page. When the node has no inline agenda —
// the model path, where the draft arrived through context — the card says the
// items are on the page and offers to open it, rather than guessing.
//
// The real fix is upstream: if the handler emitted the items it wrote, this
// card would read them from the output like every other field. Noted rather
// than worked around in a way that fabricates.
//
// ## written: 'row-only' is the state worth catching
//
// It is a COMPLETED step that produced an empty page. Rendered as a warning
// chip with the handler's own notice, because a deck step downstream will cite
// that page as a source.

import {
  Button,
  Card,
  Chip,
  Inline,
  Prose,
  SkeletonCard,
  Stack,
  Text,
} from '@connorhoehn/ui-components/shared';
import type { AgendaItem, AgendaStepOutput } from '../../../types/pipeline';

export interface AgendaOutputCardProps {
  output: AgendaStepOutput | null;
  state: 'pending' | 'running' | 'completed' | 'failed';
  error?: string | undefined;
  /**
   * The items from the node's own inline `agenda`, when it had one. Absent
   * means the agenda came through context and only the page has it.
   */
  items?: readonly AgendaItem[] | undefined;
  /** Opens the page. Omitted, no button is drawn. */
  onOpen?: (documentId: string) => void;
  'data-testid'?: string;
}

/** How many items the excerpt shows before it defers to the page. */
const EXCERPT_ITEMS = 3;

export function AgendaOutputCard({
  output,
  state,
  error,
  items,
  onOpen,
  'data-testid': testId = 'agenda-output-card',
}: AgendaOutputCardProps) {
  if (state === 'failed') {
    return (
      <Card padding="md" data-testid={`${testId}-failed`}>
        <Stack gap="sm">
          <Chip tone="danger" size="sm">Agenda failed</Chip>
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
        <Stack gap="sm">
          <Chip tone="neutral" size="sm">{state === 'running' ? 'Writing agenda…' : 'Agenda not started'}</Chip>
          <SkeletonCard width="100%" height="72px" rounded="lg" />
        </Stack>
      </Card>
    );
  }

  const excerpt = (items ?? []).slice(0, EXCERPT_ITEMS);
  const remaining = output.itemCount - excerpt.length;

  return (
    <Card padding="md" data-testid={testId}>
      <Stack gap="sm">
        <Inline align="center" gap="sm" wrap>
          <Text className="text-[13px] font-semibold text-text-primary" data-testid={`${testId}-title`}>
            {output.title}
          </Text>
          {onOpen && (
            <div className="ml-auto">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onOpen(output.documentId)}
                data-testid={`${testId}-open`}
              >
                Open page
              </Button>
            </div>
          )}
        </Inline>

        <Inline align="center" gap="sm" wrap>
          <Chip tone="neutral" size="sm">
            {output.itemCount} item{output.itemCount === 1 ? '' : 's'}
          </Chip>
          <Chip
            tone={output.written === 'document' ? 'success' : 'warning'}
            size="sm"
            data-testid={`${testId}-written`}
          >
            {output.written === 'document' ? 'Page written' : 'Row only — page is empty'}
          </Chip>
          {output.owners.length > 0 && (
            <Chip tone="info" size="sm" data-testid={`${testId}-owners`}>
              {output.owners.join(', ')}
            </Chip>
          )}
        </Inline>

        {excerpt.length > 0 ? (
          <Prose size="sm" data-testid={`${testId}-excerpt`}>
            <ol>
              {excerpt.map((item, i) => (
                <li key={`${i}-${item.text}`}>
                  {item.text}
                  {item.owner ? ` — ${item.owner}` : ''}
                  {item.minutes != null ? ` (${item.minutes}m)` : ''}
                </li>
              ))}
            </ol>
            {remaining > 0 && <p>…and {remaining} more on the page.</p>}
          </Prose>
        ) : (
          <Text className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-no-excerpt`}>
            {`The agenda was drafted into the run's context rather than pinned on the step, so its wording lives on the page. Open it to read the ${output.itemCount} item${output.itemCount === 1 ? '' : 's'}.`}
          </Text>
        )}

        {output.notices?.map((line) => (
          <Text key={line} className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-notice`}>
            {line}
          </Text>
        ))}
      </Stack>
    </Card>
  );
}

export default AgendaOutputCard;
