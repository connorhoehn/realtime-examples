// frontend/src/components/pipelines/stepOutputs/RunArtifactCards.tsx
//
// "What this run produced" — one card per agent-loop step that makes a real
// thing (a deck, a meeting, an agenda page).
//
// ## Why this is a run-level section and not a per-step panel
//
// The replay page's Steps tab is `StepTree`, a ui-components composite that
// owns its own row rendering and takes no per-step slot. Injecting a card into
// it would mean either forking it here (a hand-rolled step list, which the
// house rule forbids and which would drift from the library's fork nesting and
// retry affordances) or adding a render-prop to the library. Neither is worth
// it for this: the deck, the meeting and the agenda ARE the run's outputs, and
// a reader opening a finished run wants them together and at the top, not
// buried one expander deep in a list of eight steps.
//
// So the section sits above the step tabs and the step tree is untouched. When
// ui-components grows a per-step slot on `StepTree`, these cards are already
// standalone components and can move into it unchanged.
//
// ## Which steps get a card
//
// Discriminated on the step's OUTPUT shape, not on the node id — the node ids
// are `deck:s4` / `meeting:create:s1` in a generated pipeline but an author can
// name a node anything. A step still running has no output, so its kind comes
// from the node's `data.type` in the definition; that is what lets a running
// deck step show a skeleton instead of nothing.

import { useMemo } from 'react';
import { SectionLabel, Stack } from '@connorhoehn/ui-components';
import type { AgendaItem, PipelineRun, StepExecution } from '../../../types/pipeline';
import { asAgendaOutput, asDeckOutput, asMeetingOutput } from '../utils/agentLoopOutputs';
import DeckOutputCard from './DeckOutputCard';
import MeetingOutputCard from './MeetingOutputCard';
import AgendaOutputCard from './AgendaOutputCard';

/** The node kinds this section renders, and nothing else. */
const CARD_KINDS = new Set(['deck', 'meeting:create', 'agenda:write']);

export interface RunArtifactCardsProps {
  run: PipelineRun;
  /** `node.id → node.data`, from the run's definition. Supplies the kind and the inline agenda. */
  nodeDataMap?: Record<string, { type: string; data: Record<string, unknown> }> | undefined;
  idToken: string | null;
  /** Opens a document at `/documents/<id>`, carrying the caller's `?as=`. */
  onOpenDocument?: (documentId: string) => void;
  /** Opens a meeting room. */
  onOpenRoom?: (roomId: string, slug: string) => void;
  'data-testid'?: string;
}

/** A step's run state, narrowed to what the cards take. */
function cardState(step: StepExecution): 'pending' | 'running' | 'completed' | 'failed' {
  switch (step.status) {
    case 'completed': return 'completed';
    case 'running': return 'running';
    case 'failed':
    case 'cancelled': return 'failed';
    default: return 'pending';
  }
}

/** The inline agenda items a node carries, when it has any. Never invented. */
function inlineAgendaItems(data: Record<string, unknown> | undefined): AgendaItem[] | undefined {
  const agenda = data?.agenda;
  if (!agenda || typeof agenda !== 'object') return undefined;
  const items = (agenda as { items?: unknown }).items;
  if (!Array.isArray(items)) return undefined;
  return items.filter((item): item is AgendaItem =>
    !!item && typeof item === 'object' && typeof (item as AgendaItem).text === 'string');
}

export function RunArtifactCards({
  run,
  nodeDataMap,
  idToken,
  onOpenDocument,
  onOpenRoom,
  'data-testid': testId = 'run-artifact-cards',
}: RunArtifactCardsProps) {
  const rows = useMemo(() => {
    const steps = Object.values(run.steps).filter((s): s is StepExecution => s != null);
    return steps
      .map((step) => ({ step, kind: nodeDataMap?.[step.nodeId]?.type ?? '' }))
      // A kind the definition does not name is still rendered when its output
      // is unmistakable — a retried or resumed run can carry a step whose node
      // the definition fetch did not return.
      .filter(({ step, kind }) => CARD_KINDS.has(kind)
        || !!asDeckOutput(step.output) || !!asMeetingOutput(step.output) || !!asAgendaOutput(step.output))
      .sort((a, b) => {
        const at = a.step.startedAt ? Date.parse(a.step.startedAt) : 0;
        const bt = b.step.startedAt ? Date.parse(b.step.startedAt) : 0;
        return at - bt;
      });
  }, [run.steps, nodeDataMap]);

  if (rows.length === 0) return null;

  return (
    <Stack gap="sm" className="mb-4" data-testid={testId}>
      <SectionLabel as="div">What this run produced ({rows.length})</SectionLabel>
      {rows.map(({ step, kind }) => {
        const state = cardState(step);
        const error = step.error;
        const deck = asDeckOutput(step.output);
        const meeting = asMeetingOutput(step.output);
        const agenda = asAgendaOutput(step.output);

        if (deck || kind === 'deck') {
          return (
            <DeckOutputCard
              key={step.nodeId}
              output={deck}
              state={state}
              error={error}
              idToken={idToken}
              {...(onOpenDocument ? { onOpen: onOpenDocument } : {})}
              data-testid={`deck-output-card-${step.nodeId}`}
            />
          );
        }
        if (meeting || kind === 'meeting:create') {
          return (
            <MeetingOutputCard
              key={step.nodeId}
              output={meeting}
              state={state}
              error={error}
              {...(onOpenRoom
                ? { onOpenRoom: (out: NonNullable<typeof meeting>) => onOpenRoom(out.meetingId, out.slug) }
                : {})}
              data-testid={`meeting-output-card-${step.nodeId}`}
            />
          );
        }
        return (
          <AgendaOutputCard
            key={step.nodeId}
            output={agenda}
            state={state}
            error={error}
            items={inlineAgendaItems(nodeDataMap?.[step.nodeId]?.data)}
            {...(onOpenDocument ? { onOpen: onOpenDocument } : {})}
            data-testid={`agenda-output-card-${step.nodeId}`}
          />
        );
      })}
    </Stack>
  );
}

export default RunArtifactCards;
