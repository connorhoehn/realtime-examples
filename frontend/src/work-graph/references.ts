import type { WorkGraphSelection, WorkReference } from './contracts';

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
