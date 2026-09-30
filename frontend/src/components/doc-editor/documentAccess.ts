// What a reader may do on a document — the one place that decides it.
//
// The header used to offer Editing / Suggesting / Review / Read as four
// toggles, so anyone could pick a mode their access did not grant. The mode
// is a fact about the reader's access and the document's lifecycle; this
// derives it, and the header states it.
//
// The role follows the platform's `document:edit` rule — the owner, or a user
// in the document's `editors` — from what the page already has: the owner
// (`meta.createdBy`), the documents list's `editors` for this document, and
// the lifecycle read, whose 404 means the platform will not let this caller
// even `document:read` it (the dev gateway still serves the page). Anyone
// else who can reach the page reads it. Where the page cannot tell yet (the
// list has not loaded, no owner on record) it stays an editor: a spurious
// lock is a worse lie than a moment of optimism, and every write goes through
// the server anyway. When roles arrive they plug in at `accessRoleOf`.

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

export interface AccessEvidence {
  /**
   * Who the document is shared with for editing (the documents list's
   * `editors`, owner excluded). `[]` for a listed document shared with no one;
   * `null`/absent while the page cannot tell (no list, or not in it yet).
   */
  editors?: readonly string[] | null;
  /** The lifecycle read answered 404: the platform does not let this caller read the document. */
  lifecycleUnavailable?: boolean;
}

/**
 * The reader's role. `userIds` are every id the reader goes by (the page's
 * socket-scoped `userId` and the identity's person id — the owner is recorded
 * by the latter).
 */
export function accessRoleOf(
  userIds: string | readonly (string | null | undefined)[],
  meta: Pick<DocumentMeta, 'createdBy'> | null | undefined,
  evidence: AccessEvidence = {},
): AccessRole {
  const ids = (typeof userIds === 'string' ? [userIds] : userIds).filter((id): id is string => !!id);
  const owner = meta?.createdBy;
  if (owner && ids.includes(owner)) return 'owner';
  if (evidence.lifecycleUnavailable) return 'viewer';
  if (!owner || evidence.editors == null) return 'editor';
  return evidence.editors.some((id) => ids.includes(id)) ? 'editor' : 'viewer';
}

/** Whether the role may change the document's content — the platform's `document:edit`. */
export function roleCanEdit(role: AccessRole): boolean {
  return role === 'owner' || role === 'editor';
}

/** Agent mode's reason, for a reader: the agent edits the page, which a reader cannot. */
export const READER_AGENT_REASON = 'You can read this page — ask an editor to run the agent.';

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
