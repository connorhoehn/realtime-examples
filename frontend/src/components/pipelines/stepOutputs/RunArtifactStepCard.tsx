// frontend/src/components/pipelines/stepOutputs/RunArtifactCards.tsx
//
// "What this step produced" — the card for one agent-loop step that makes a
// real thing (a deck, a meeting, an agenda page).
//
// ## Why this is a per-step card and not a run-level section
//
// It used to be a run-level section, stacked above the Steps tab, for one
// reason only: `StepTree` owned its own row rendering and took no per-step
// slot, so the only ways in were to fork the composite here (which the house
// rule forbids) or to add a render prop to the library. The section read
// badly — the output of step 4 sat above step 1, and the row that actually
// made the deck showed nothing but a duration.
//
// ui-components 2.353.0 added that slot: `StepTree renderStepDetail(step,
// stepId)` renders extra content inside a step's own row, under the summary
// and outside the disclosure (so it is visible without expanding). The cards
// were already standalone components, so they moved into it unchanged, and
// this module narrowed from "fold over the run" to "the card for this step,
// or nothing".
//
// ## Which steps get a card
//
// Discriminated on the step's OUTPUT shape, not on the node id — the node ids
// are `deck:s4` / `meeting:create:s1` in a generated pipeline but an author can
// name a node anything. A step still running has no output, so its kind comes
// from the node's `data.type` in the definition; that is what lets a running
// deck step show a skeleton instead of nothing.

import type { AgendaItem, StepExecution } from '../../../types/pipeline';
import { asAgendaOutput, asDeckCheckOutput, asDeckOutput, asDeckRevisionOutput, asMeetingOutput } from '../utils/agentLoopOutputs';
import DeckOutputCard from './DeckOutputCard';
import DeckCheckOutputCard from './DeckCheckOutputCard';
import DeckRevisionOutputCard from './DeckRevisionOutputCard';
import MeetingOutputCard from './MeetingOutputCard';
import AgendaOutputCard from './AgendaOutputCard';

/**
 * The node kinds this renders a card for, and nothing else. A kind the
 * definition does not name is still rendered when its output is unmistakable
 * — a retried or resumed run can carry a step whose node the definition fetch
 * did not return.
 */
// `deck:revise-write` is the `write` step of a `deck-revise` run (a composer
// edit run as a pipeline); its card shows the slides that edit changed.
// `deck:revise-check` is that run's `check` step: what the instruction counted,
// measured before and after.
const CARD_KINDS = new Set(['deck', 'deck:revise-check', 'deck:revise-write', 'meeting:create', 'agenda:write']);

export interface RunArtifactStepCardProps {
  /** The step to render the output of. */
  step: StepExecution;
  /** `node.id → node.data`, from the run's definition. Supplies the kind and the inline agenda. */
  nodeDataMap?: Record<string, { type: string; data: Record<string, unknown> }> | undefined;
  idToken: string | null;
  /** Opens a document at `/documents/<id>`, carrying the caller's `?as=`. */
  onOpenDocument?: (documentId: string) => void;
  /** Opens a meeting room. */
  onOpenRoom?: (roomId: string, slug: string) => void;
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

/**
 * Whether `step` produced something this module draws a card for.
 *
 * Separate from the component because `renderStepDetail` tests the RETURNED
 * NODE for null, and an element whose own render returns null is not null —
 * so returning `<RunArtifactStepCard>` unconditionally gave every step in the
 * tree an empty detail wrapper. Callers ask this first.
 */
export function hasRunArtifactCard(
  step: StepExecution,
  nodeDataMap?: RunArtifactStepCardProps['nodeDataMap'],
): boolean {
  const kind = nodeDataMap?.[step.nodeId]?.type ?? '';
  return CARD_KINDS.has(kind)
    || !!asDeckOutput(step.output)
    || !!asDeckRevisionOutput(step.output)
    || !!asDeckCheckOutput(step.output)
    || !!asMeetingOutput(step.output)
    || !!asAgendaOutput(step.output);
}

/**
 * The output card for `step`, or `null` when this step produced nothing this
 * module renders — which is the shape `renderStepDetail` asks for.
 */
export function RunArtifactStepCard({
  step,
  nodeDataMap,
  idToken,
  onOpenDocument,
  onOpenRoom,
}: RunArtifactStepCardProps) {
  const kind = nodeDataMap?.[step.nodeId]?.type ?? '';
  const deck = asDeckOutput(step.output);
  const deckRevision = asDeckRevisionOutput(step.output);
  const deckCheck = asDeckCheckOutput(step.output);
  const meeting = asMeetingOutput(step.output);
  const agenda = asAgendaOutput(step.output);

  if (!hasRunArtifactCard(step, nodeDataMap)) return null;

  const state = cardState(step);
  const error = step.error;

  if (deck || kind === 'deck') {
    return (
      <DeckOutputCard
        output={deck}
        state={state}
        error={error}
        idToken={idToken}
        {...(onOpenDocument ? { onOpen: onOpenDocument } : {})}
        data-testid={`deck-output-card-${step.nodeId}`}
      />
    );
  }
  if (deckRevision || kind === 'deck:revise-write') {
    return (
      <DeckRevisionOutputCard
        output={deckRevision}
        state={state}
        error={error}
        idToken={idToken}
        {...(onOpenDocument ? { onOpen: onOpenDocument } : {})}
        data-testid={`deck-revision-output-card-${step.nodeId}`}
      />
    );
  }
  if (deckCheck || kind === 'deck:revise-check') {
    return (
      <DeckCheckOutputCard
        output={deckCheck}
        state={state}
        error={error}
        data-testid={`deck-check-output-card-${step.nodeId}`}
      />
    );
  }
  if (meeting || kind === 'meeting:create') {
    return (
      <MeetingOutputCard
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
      output={agenda}
      state={state}
      error={error}
      items={inlineAgendaItems(nodeDataMap?.[step.nodeId]?.data)}
      {...(onOpenDocument ? { onOpen: onOpenDocument } : {})}
      data-testid={`agenda-output-card-${step.nodeId}`}
    />
  );
}

export default RunArtifactStepCard;
