// What a reader may do on a document — the one place that decides it.
//
// The header used to offer Editing / Suggesting / Review / Read as four
// toggles, so anyone could pick a mode their access did not grant. The mode
// is a fact about the reader's access and the document's lifecycle; this
// derives it, and the header states it.
//
// There is no permissions store yet (the share dialog says so), so the only
// role the app can know is owner-or-not: the owner is `meta.createdBy` and
// everyone else who can reach the link edits. When roles arrive they plug in
// at `accessRoleOf`, and nothing else changes.

import type { DocumentMeta, ViewMode } from '../../types/document';
import type { DocumentLifecycleStatus } from '../../hooks/useDocumentLifecycle';
import type { DocumentModePillMode } from '@connorhoehn/ui-components/doc-editor';

export type AccessRole = 'owner' | 'editor' | 'commenter' | 'viewer';

export interface DocumentAccessMode {
  /** The surface the page renders. */
  mode: ViewMode;
  /** Edits are proposals rather than changes. Only meaningful with `mode: 'editor'`. */
  suggesting: boolean;
  /** What the header's pill says. */
  pill: DocumentModePillMode;
  /** Why — the pill's tooltip. */
  reason: string;
}

export function accessRoleOf(userId: string, meta: Pick<DocumentMeta, 'createdBy'> | null | undefined): AccessRole {
  if (meta?.createdBy && meta.createdBy === userId) return 'owner';
  return 'editor';
}

export function modeForAccess({ role, status }: { role: AccessRole; status: DocumentLifecycleStatus }): DocumentAccessMode {
  if (status === 'finalized') {
    return { mode: 'reader', suggesting: false, pill: 'read', reason: 'Finalized: this document is read only.' };
  }
  if (status === 'approved') {
    return { mode: 'reader', suggesting: false, pill: 'read', reason: 'Approved: this document is read only until it is reopened.' };
  }
  if (status === 'in_review') {
    return { mode: 'ack', suggesting: false, pill: 'review', reason: 'Under review: sections are acknowledged, not edited.' };
  }
  switch (role) {
    case 'owner':
      return { mode: 'editor', suggesting: false, pill: 'editing', reason: 'You own this document.' };
    case 'editor':
      return { mode: 'editor', suggesting: false, pill: 'editing', reason: 'You can edit this document.' };
    case 'commenter':
      return { mode: 'editor', suggesting: true, pill: 'suggesting', reason: 'You can suggest changes; your edits become proposals for the owner to accept.' };
    case 'viewer':
      return { mode: 'reader', suggesting: false, pill: 'read', reason: 'You can read this document.' };
  }
}

/** A `?mode=` deep link — a review request links straight into Review. Not a control. */
export function modeFromSearch(search: string): ViewMode | null {
  const m = new URLSearchParams(search).get('mode');
  return m === 'editor' || m === 'ack' || m === 'reader' ? m : null;
}
