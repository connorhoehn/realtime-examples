// frontend/src/hooks/useActionItemMirror.ts
//
// The host half of a `macro:action-items` checklist: the thing that makes work
// assigned inside a document body visible from the inbox, which has never
// opened that page.
//
// ===========================================================================
// Why this exists, and why it is not the HITL mirror
// ===========================================================================
//
// The shape of the problem is identical to `useHitlMirror`'s and is described
// in that file's header: a checklist lives in a Y.Doc, there is no server-side
// Y.Doc, and scanning every document for assigned work is O(all documents) of
// CRDT sync to draw one list. So the body keeps the record and a section-item
// row carries the queryable half.
//
// What is NOT identical is which half is authoritative, and that is why this
// is a separate file rather than another seam on the callout mirror:
//
//   A CALLOUT'S ROW owns whether an answer stuck. An agent is parked on it,
//   the answer endpoint is the only way to unpark them, and a page-side answer
//   is provisional until the row accepts it.
//
//   AN ACTION ITEM'S BODY owns everything, the tick included. Nothing is
//   waiting on the row: it is a projection so a person can FIND the work, and
//   the checkbox in the document is what says the work is done. So this file
//   never writes into the body, has no retract path and no reconcile pass — a
//   disagreement is settled by projecting the body over the row, always.
//
// The one thing it does share is the sentinel section rows are filed under
// (`MACRO_ITEM_SENTINEL_SECTION`) and the endpoint they are written to.

import { useCallback, useEffect, useRef } from 'react';

import { useToastOptional } from '@connorhoehn/ui-components/shared';
import {
  MACRO_ITEM_SENTINEL_SECTION,
  type ActionItemMirrorRow,
} from '@connorhoehn/ui-components/diagram';

import { PLATFORM_API_URL } from '../utils/platformApi';

export interface UseActionItemMirrorOptions {
  documentId: string;
  idToken: string | null;
}

export interface ActionItemMirror {
  /** For `ActionItemsMacroOptions.onItemChanged`. Body to row, for everything. */
  projectItem: (row: ActionItemMirrorRow) => void;
}

/** The fields this file reads back off a row it did not just create. */
interface WireMacroItem {
  itemId?: string;
  text?: string;
  assigneeId?: string;
  dueDate?: string | null;
  status?: string;
}

function authHeaders(idToken: string): Record<string, string> {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` };
}

async function failureMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string; message?: string };
    return body.error || body.message || `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

/** What the row's `status` should be for a given tick. */
const statusFor = (done: boolean): string => (done ? 'done' : 'pending');

export function useActionItemMirror(options: UseActionItemMirrorOptions): ActionItemMirror {
  const { documentId, idToken } = options;
  const { toast } = useToastOptional() ?? {};

  // Refs rather than closures, for the reason `useHitlMirror` documents: the
  // seam below is handed to a ProseMirror extension CONFIGURED ONCE at editor
  // construction, so a callback holding the first render's token would still
  // be holding it after a refresh.
  const documentIdRef = useRef(documentId);
  const idTokenRef = useRef(idToken);
  const toastRef = useRef(toast);
  useEffect(() => {
    documentIdRef.current = documentId;
    idTokenRef.current = idToken;
    toastRef.current = toast;
  });

  /** itemId to the fields last successfully projected, so N tabs write once each. */
  const syncedRef = useRef(new Map<string, string>());

  const itemsUrl = useCallback(
    (suffix = '') =>
      `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(
        documentIdRef.current,
      )}/sections/${encodeURIComponent(MACRO_ITEM_SENTINEL_SECTION)}/items${suffix}`,
    [],
  );

  const report = useCallback((message: string) => {
    if (toastRef.current) toastRef.current(message, { type: 'error' });
    else console.warn('[action-item-mirror]', message);
  }, []);

  const projectItem = useCallback(
    (row: ActionItemMirrorRow) => {
      const token = idTokenRef.current;
      if (!token) return;

      // Every field the row carries is in the signature, the tick included:
      // ticking is the change most worth propagating, because it is what takes
      // the item OUT of somebody's inbox.
      const signature = `${row.text} ${row.assigneeId} ${row.dueDate ?? ''} ${row.done}`;
      if (syncedRef.current.get(row.itemId) === signature) return;
      syncedRef.current.set(row.itemId, signature);

      void (async () => {
        try {
          const res = await fetch(itemsUrl(), {
            method: 'POST',
            headers: authHeaders(token),
            body: JSON.stringify({
              itemId: row.itemId,
              text: row.text,
              assigneeId: row.assigneeId,
              category: row.category,
              ...(row.dueDate ? { dueDate: row.dueDate } : {}),
            }),
          });
          if (!res.ok) {
            throw new Error(await failureMessage(res, 'Could not mirror the action item'));
          }

          // 201 created it. A brand-new row is `pending`, so a freshly
          // assigned item that is ALREADY ticked still needs the patch below.
          const existing = ((await res.json()) as { item?: WireMacroItem }).item ?? {};
          const current: WireMacroItem = res.status === 201 ? { status: 'pending' } : existing;
          const drifted =
            (current.text ?? row.text) !== row.text ||
            (current.assigneeId ?? row.assigneeId) !== row.assigneeId ||
            // `|| null`, not `?? null`: clearing a deadline PATCHes `''`
            // (absent is not a value the wire carries), so a row that has ever
            // had a date reads back as an empty string forever and `??` would
            // call that drift on every projection.
            (current.dueDate || null) !== row.dueDate ||
            (current.status ?? '') !== statusFor(row.done);
          if (!drifted) return;

          // The body wins, every field, every time — see the header. An
          // `acked` row is the one exception worth naming: acknowledging is
          // the person saying "seen", and projecting `pending` back over it
          // would make the inbox nag them again for no reason.
          const status = current.status === 'acked' && !row.done ? undefined : statusFor(row.done);
          const patch = await fetch(itemsUrl(`/${encodeURIComponent(row.itemId)}`), {
            method: 'PATCH',
            headers: authHeaders(token),
            body: JSON.stringify({
              text: row.text,
              assigneeId: row.assigneeId,
              dueDate: row.dueDate ?? '',
              ...(status ? { status } : {}),
            }),
          });
          if (!patch.ok) {
            throw new Error(await failureMessage(patch, 'Could not update the action item row'));
          }
        } catch (err) {
          // Forget it, so the next change retries. A projection that failed
          // must never be remembered as done, or the item stays invisible to
          // the person it was given to until somebody edits it again.
          syncedRef.current.delete(row.itemId);
          report(err instanceof Error ? err.message : 'Could not mirror the action item');
        }
      })();
    },
    [itemsUrl, report],
  );

  return { projectItem };
}

export default useActionItemMirror;
