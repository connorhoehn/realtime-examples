// frontend/src/components/pipelines/utils/agentLoopOutputs.ts
//
// Narrowing `step.output` (typed `unknown`) into the three agent-loop step
// output shapes, for the node faces and the run detail cards.
//
// Duck-typed on the fields the card actually reads, for the same reason
// `classifyStepOutput` is: the catalog of shapes is small, and a runtime
// validator would reject an output that gained a field on the server before
// this repo learned about it — which is the normal order of events here, and
// not a reason to render nothing.
//
// Each guard checks the fields that make the shape UNAMBIGUOUS, not every
// field on it. `deck` and `agenda:write` both carry `documentId` + `title` +
// `result.kind === 'document'`, so neither of those separates them: the deck
// is discriminated on `revisionId` + `slides`, the agenda on `itemCount` +
// `written`. Getting this wrong would render an agenda in a slide frame.

import type { DeckStepOutput, DeckCheckStepOutput, DeckRevisionStepOutput, MeetingStepOutput, AgendaStepOutput } from '../../../types/pipeline';
import { carryDevIdentity } from '../../../utils/devIdentityLink';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A `deck` step's output.
 *
 * `revisionId` + `slides[]` is the pair no other step emits. `slideCount`
 * alone would also match the revision-list rows the presentation page reads,
 * which are a different thing arriving through a different route.
 */
export function asDeckOutput(output: unknown): DeckStepOutput | null {
  if (!isRecord(output)) return null;
  if (typeof output.documentId !== 'string' || !output.documentId) return null;
  if (typeof output.revisionId !== 'string' || !output.revisionId) return null;
  if (!Array.isArray(output.slides)) return null;
  if (typeof output.slideCount !== 'number') return null;
  return output as unknown as DeckStepOutput;
}

/**
 * A `deck:revise-write` step's output (the `deck-revise` pipeline's `write`).
 *
 * Discriminated on a BOOLEAN `written` + `changedSlideIds[]` + the
 * `baseRevisionId` key. The agenda's `written` is a string, and the deck step
 * has `slides[]`, which this one never carries, so neither guard overlaps it.
 */
export function asDeckRevisionOutput(output: unknown): DeckRevisionStepOutput | null {
  if (!isRecord(output)) return null;
  if (typeof output.documentId !== 'string' || !output.documentId) return null;
  if (typeof output.written !== 'boolean') return null;
  if (!Array.isArray(output.changedSlideIds)) return null;
  if (!('baseRevisionId' in output)) return null;
  if (output.written && (typeof output.revisionId !== 'string' || !output.revisionId)) return null;
  return output as unknown as DeckRevisionStepOutput;
}

/**
 * A `deck:revise-check` step's output (the `deck-revise` pipeline's `check`).
 *
 * Discriminated on `facts[]` + `constraints[]` + a BOOLEAN `retried`, with no
 * `written` key (that is the write step's).
 */
export function asDeckCheckOutput(output: unknown): DeckCheckStepOutput | null {
  if (!isRecord(output)) return null;
  if (typeof output.documentId !== 'string' || !output.documentId) return null;
  if (!Array.isArray(output.facts) || !Array.isArray(output.constraints)) return null;
  if (typeof output.retried !== 'boolean') return null;
  if ('written' in output) return null;
  return output as unknown as DeckCheckStepOutput;
}

/**
 * A `meeting:create` step's output.
 *
 * Discriminated on `meetingId` + `calendar`. `calendar` is checked for
 * presence rather than for the literal `'none'`: if this deployment ever wires
 * a real calendar, the card should still render the meeting and report
 * whatever it now says, not fall back to raw JSON.
 */
export function asMeetingOutput(output: unknown): MeetingStepOutput | null {
  if (!isRecord(output)) return null;
  if (typeof output.meetingId !== 'string' || !output.meetingId) return null;
  if (typeof output.title !== 'string') return null;
  if (typeof output.calendar !== 'string') return null;
  return output as unknown as MeetingStepOutput;
}

/**
 * An `agenda:write` step's output.
 *
 * `written` is the load-bearing field — it is the difference between a page
 * with a body and an empty row — so a shape without it is not an agenda output
 * this card knows how to be honest about, and falls through to raw JSON.
 */
export function asAgendaOutput(output: unknown): AgendaStepOutput | null {
  if (!isRecord(output)) return null;
  if (typeof output.documentId !== 'string' || !output.documentId) return null;
  if (typeof output.itemCount !== 'number') return null;
  if (output.written !== 'document' && output.written !== 'row-only') return null;
  return output as unknown as AgendaStepOutput;
}

/**
 * The `?as=` dev-identity parameter, when the current URL carries one.
 *
 * Links out of a run card (to `/documents/<id>`, to a room) have to carry it
 * or they land as a different person than the one reading the run — which, for
 * a document behind a per-document policy, means landing on a refusal.
 * Returns '' when there is none, so callers can append unconditionally.
 */
export function asIdentitySuffix(search: string, existingQuery = false): string {
  const carried = carryDevIdentity('', search);
  if (!carried) return '';
  return existingQuery ? `&${carried.slice(1)}` : carried;
}
