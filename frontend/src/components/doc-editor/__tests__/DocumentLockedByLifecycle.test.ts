// frontend/src/components/doc-editor/__tests__/DocumentLockedByLifecycle.test.ts
//
// WHERE read-only comes from, pinned.
//
// This is the last gate that read the Y.Doc. `isFinalized` was
// `meta.status === 'final'` — a CRDT scalar any connected client could set on
// itself over `crdt:update`, a path with no authorization at all — and it is
// the input to `editable` on the section list, on the canvas, on attachments
// and on work items. So the document that a client declared final was
// read-only, and the document the SERVER approved was not.
//
// The negative cases carry the weight here. A rule that locked `in_review`
// would stop reviewers doing the one thing review is for, and one that locked
// `changes_requested` would stop the author answering them.

import { describe, it, expect } from 'vitest';
import { isDocumentLocked } from '../DocumentEditorPage';
import type { DocumentLifecycleStatus } from '../../../hooks/useDocumentLifecycle';

describe('isDocumentLocked', () => {
  it('locks a finalized document', () => {
    // Terminal: no action leaves this state, for anyone.
    expect(isDocumentLocked('finalized')).toBe(true);
  });

  it('locks an approved document', () => {
    // Signed off. It comes back only through the server's `reopen`, which
    // arrives in lifecycleActions when the caller is allowed it.
    expect(isDocumentLocked('approved')).toBe(true);
  });

  it.each<DocumentLifecycleStatus>(['draft', 'in_review', 'changes_requested'])(
    'leaves %s editable — people are still expected to write in it',
    (status) => {
      expect(isDocumentLocked(status)).toBe(false);
    },
  );

  it('is editable before the lifecycle has loaded', () => {
    // The hook reports 'draft' until its first load lands. Erring towards
    // editable is deliberate: a spurious lock on a slow network is a worse lie
    // than a moment of optimism, and every write is authorized server-side.
    expect(isDocumentLocked('draft')).toBe(false);
  });
});
