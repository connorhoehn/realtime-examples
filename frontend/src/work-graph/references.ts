import type { WorkActivityPaneDetail, WorkActivityPaneRevision } from './panes';
import type { WorkGraphSelection, WorkReference } from './contracts';

/**
 * What the draft chip SAYS. Local to this browser and never sent: the wire
 * reference stays opaque so every reader resolves it against their own
 * authorization — a title travelling with it would leak whatever the sender
 * could see. These labels come from the same authorized snapshot the viewer is
 * already looking at, and exist only so the chip reads
 * "Sprint review · v2 · Slide 4" instead of "1 work reference".
 */
export interface WorkReferenceLabels {
  title?: string;
  revisionLabel?: string;
  anchorLabel?: string;
}

export function workReferenceLabels(
  selection: Exclude<WorkGraphSelection, null>,
  node: { title?: string } | undefined,
  detail: WorkActivityPaneDetail | undefined,
): WorkReferenceLabels | undefined {
  if (selection.kind !== 'node') return node?.title ? { title: node.title } : undefined;
  const revisions: WorkActivityPaneRevision[] = detail?.artifact?.revisions ?? [];
  const revision = selection.revisionId
    ? revisions.find((candidate) => candidate.id === selection.revisionId)
    : undefined;
  // "Slide 4", the way the pane's own navigator counts them — not the slide's
  // title. The chip has to be readable beside two other parts at the width of
  // a chat column, and the reader picked the slide by its number.
  const slide = selection.anchorId
    ? revision?.slides?.find((candidate) => candidate.id === selection.anchorId)
    : undefined;
  const anchor = slide
    ? `Slide ${slide.index}`
    : (selection.anchorId && revision?.anchorId === selection.anchorId ? revision.anchorLabel : undefined);
  const labels: WorkReferenceLabels = {
    ...(node?.title ? { title: node.title } : {}),
    ...(revision ? { revisionLabel: revision.label } : {}),
    ...(anchor ? { anchorLabel: anchor } : {}),
  };
  return Object.keys(labels).length > 0 ? labels : undefined;
}

/** "Sprint review · v2 · Slide 4", or as much of it as the snapshot knows. */
export function formatWorkReferenceLabel(labels: WorkReferenceLabels | undefined): string | null {
  const parts = [labels?.title, labels?.revisionLabel, labels?.anchorLabel]
    .filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export interface WorkGraphDraft {
  text: string;
  metadata: Record<string, unknown>;
}
export interface WorkGraphReferenceScope {
  personId: string;
  day: string;
  timezone: string;
  sessionId?: string;
}

export function createWorkReference(
  scope: WorkGraphReferenceScope,
  target: Exclude<WorkGraphSelection, null>,
  observedAt?: string,
): WorkReference {
  return {
    version: 1,
    personId: scope.personId,
    day: scope.day,
    timezone: scope.timezone,
    ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
    target,
    ...(observedAt ? { observedAt } : {}),
  };
}

/**
 * Adds an opaque reference to an unsent draft. Titles and source identifiers
 * are deliberately absent: every reader resolves the reference independently.
 */
export function insertWorkReferenceIntoDraft(
  draft: WorkGraphDraft,
  reference: WorkReference,
): WorkGraphDraft {
  const current = Array.isArray(draft.metadata.workReferences)
    ? draft.metadata.workReferences.filter(isWorkReference)
    : [];
  const key = referenceKey(reference);
  const references = current.some((candidate) => referenceKey(candidate) === key)
    ? current
    : [...current, reference];
  return { ...draft, metadata: { ...draft.metadata, workReferences: references } };
}

function referenceKey(reference: WorkReference): string {
  return JSON.stringify([
    reference.version,
    reference.personId,
    reference.day,
    reference.timezone,
    reference.sessionId ?? null,
    reference.target.kind,
    reference.target.id,
  ]);
}

export function isWorkReference(value: unknown): value is WorkReference {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const ref = value as Partial<WorkReference>;
  return ref.version === 1
    && typeof ref.personId === 'string'
    && typeof ref.day === 'string'
    && typeof ref.timezone === 'string'
    && ref.target !== null
    && typeof ref.target === 'object'
    && (ref.target.kind === 'node' || ref.target.kind === 'edge')
    && typeof ref.target.id === 'string';
}

export function workReferencesFromMetadata(metadata: Record<string, unknown> | undefined): WorkReference[] {
  if (!Array.isArray(metadata?.workReferences)) return [];
  return metadata.workReferences.filter(isWorkReference).slice(0, 100);
}

/** Stable chip identity for a pending reference: scope plus what it points at. */
export function workReferenceChipId(reference: WorkReference): string {
  return `${reference.personId}:${reference.target.kind}:${reference.target.id}`;
}
