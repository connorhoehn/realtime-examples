// frontend/src/editor/proposals/applyFieldChange.ts
//
// Apply a proposed change to a document SCALAR, with compare-and-set.
//
// WHY THIS EXISTS AT ALL
//
// The AI proposal for prose is a suggestion mark, and that is the right shape:
// accept and reject become ordinary ProseMirror steps, Yjs replicates them, and
// a stale diff solves itself because the marks are CRDT-resident and rebase with
// the text around them.
//
// But marks only cover PROSE. This document is three substrates:
//
//     prose          section Y.Map -> 'content' (Y.XmlFragment)   marks work
//     document meta  ydoc.getMap('meta')                          Y.Map scalar
//     section titles ydoc.getArray('sections') -> Y.Map            Y.Map scalar
//
// A ProseMirror mark cannot express "this Y.Map key should hold a different
// string". And the operator's own example — "update this document to have a
// different header" — is precisely a Y.Map scalar. So the case the feature was
// asked for is the one case marks do not cover, and this file is that path.
//
// WHY COMPARE-AND-SET AND NOT JUST SET
//
// A proposal is drafted against a value and accepted some time later. In between,
// anyone may have edited that value. Yjs will happily accept a blind `set` and
// converge on it — last write wins is a perfectly consistent outcome and also a
// silent data loss. The CRDT guarantees everyone agrees on the result; it
// promises nothing about the result being one a human intended.
//
// So the write is conditional on the value the proposal was drafted against
// still being there. A mismatch is not repaired, not merged, and not retried
// with the fresh value — it is refused and reported, because "the header changed
// since this was proposed" is a fact the person accepting needs to know.

import * as Y from 'yjs';

/** A typed change to one scalar. `from` is the compare half, not documentation. */
export interface FieldChange {
  /** `meta.<key>` or `sections.<sectionId>.title` */
  path: string;
  from: unknown;
  to: unknown;
}

export type FieldApplyResult =
  | { ok: true; observedFrom: unknown; wrote: unknown }
  /** The path names something this document does not have. */
  | { ok: false; reason: 'unresolved'; detail: string }
  /** Someone changed the value after the proposal was drafted. */
  | { ok: false; reason: 'stale'; observedFrom: unknown; expectedFrom: unknown }
  /** The document already holds the proposed value. Nothing to do. */
  | { ok: false; reason: 'noop'; observedFrom: unknown };

interface ScalarTarget {
  map: Y.Map<unknown>;
  key: string;
}

/**
 * Resolve a path to the Y.Map and key it addresses.
 *
 * Section titles live as a plain string key on the section's own Y.Map inside
 * `ydoc.getArray('sections')` — they are NOT prose and never were, which is why
 * a "rename this section" remark cannot be served by a suggestion mark either.
 */
export function resolveFieldTarget(ydoc: Y.Doc, path: string): ScalarTarget | null {
  if (path.startsWith('meta.')) {
    const key = path.slice('meta.'.length);
    if (!key || key.includes('.')) return null;
    return { map: ydoc.getMap('meta'), key };
  }

  const sectionMatch = /^sections\.(.+)\.title$/.exec(path);
  if (sectionMatch) {
    const sectionId = sectionMatch[1];
    const sections = ydoc.getArray<Y.Map<unknown>>('sections');
    for (let i = 0; i < sections.length; i += 1) {
      const section = sections.get(i);
      // A Y.Array can hold anything; a malformed entry must not throw here and
      // take the whole accept path down with it.
      if (section instanceof Y.Map && section.get('id') === sectionId) {
        return { map: section, key: 'title' };
      }
    }
    return null;
  }

  return null;
}

/**
 * Compare-and-set the scalar. Returns what happened; never throws on a
 * conflict.
 *
 * The read and the write share one `ydoc.transact`, so no local edit can
 * interleave between them. That is as strong as this can be made — a remote peer
 * committing concurrently is genuinely concurrent and Yjs will merge it by its
 * own rules, which is the correct behaviour for two humans editing at once. What
 * the compare defends against is the much more common and much worse case: a
 * proposal drafted minutes ago against a value that has since moved on.
 */
export function applyFieldChange(ydoc: Y.Doc, change: FieldChange): FieldApplyResult {
  const target = resolveFieldTarget(ydoc, change.path);
  if (!target) {
    return {
      ok: false,
      reason: 'unresolved',
      detail: `no field at "${change.path}" in this document`,
    };
  }

  let result: FieldApplyResult = {
    ok: false,
    reason: 'unresolved',
    detail: 'transaction did not run',
  };

  ydoc.transact(() => {
    const observedFrom = target.map.get(target.key);

    if (Object.is(observedFrom, change.to)) {
      result = { ok: false, reason: 'noop', observedFrom };
      return;
    }
    // Undefined and empty string are both "no title yet", and a proposal drafted
    // against one must not be refused because the document holds the other.
    const same =
      Object.is(observedFrom, change.from) ||
      ((observedFrom === undefined || observedFrom === '') &&
        (change.from === undefined || change.from === '' || change.from === null));

    if (!same) {
      result = {
        ok: false,
        reason: 'stale',
        observedFrom,
        expectedFrom: change.from,
      };
      return;
    }

    target.map.set(target.key, change.to);
    result = { ok: true, observedFrom, wrote: change.to };
  });

  return result;
}

/** Human-readable explanation, for the card that has to show the refusal. */
export function describeFieldApplyFailure(result: FieldApplyResult): string {
  if (result.ok) return '';
  if (result.reason === 'unresolved') return result.detail;
  if (result.reason === 'noop') return 'The document already says this.';
  return (
    `This was drafted against ${JSON.stringify(result.expectedFrom ?? '')}, ` +
    `but it now reads ${JSON.stringify(result.observedFrom ?? '')}. ` +
    `Re-draft the proposal so it applies to the current text.`
  );
}
