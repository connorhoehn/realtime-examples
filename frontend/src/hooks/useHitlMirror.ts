// frontend/src/hooks/useHitlMirror.ts
//
// The host half of a `macro:hitl` callout: the thing that makes an agent's
// question in a document body visible — and answerable — from somewhere that
// has never opened the page.
//
// ===========================================================================
// Why this file has to exist at all
// ===========================================================================
//
// A callout lives in the document body, and the body is a Y.Doc. There is no
// server-side Y.Doc in this system: the gateway relays CRDT bytes opaquely and
// platform-api never materialises a document. So nothing that has not OPENED a
// page can read a callout in it, and scanning every document for callouts is
// O(all documents) of CRDT sync to draw one list. An inbox built on the body
// alone is empty by construction — which is exactly what `inboxModel`'s
// `DECISION_SOURCES['document-macro']` says, and why that lane refuses to draw
// an answer control.
//
// The fix is a MIRROR: the body keeps the record and a section-item row keyed
// on the callout's `id` carries the queryable half. `HITL_QUERYABILITY` in
// ui-components states the contract and its limits; this file is the code that
// keeps the two halves in step from the document side.
//
// ===========================================================================
// Which side wins — `HITL_CONVERGENCE`, applied
// ===========================================================================
//
// Two stores and no transaction between them, so they can disagree, and the
// rule is per-field rather than "newest wins":
//
//   BODY -> ROW, for the ask.  `projectCallout` is called by the macro
//   whenever a mirrored field moves — on insert, on a readdress, and when a
//   peer changes either through the CRDT. It runs on EVERY client that has the
//   page open, which is why the create is idempotent server-side: a projection
//   maintained by one designated client would stop being maintained the moment
//   that client closed the tab.
//
//   ROW -> BODY, for the answer, and only into an UNANSWERED body. Two ways
//   in: live, from the `section:item:answered` signal the answer endpoint
//   publishes to the document's channel, and on open, from `reconcile` — which
//   is what catches up a page that was answered while nobody had it open.
//
//   PAGE ANSWERS ARE PROVISIONAL. `mirrorAnswer` is the seam `HitlMacro`
//   treats as authoritative: the document edit lands first so the page is
//   responsive, and a refusal RETRACTS it and says why. The refusals are real
//   — the endpoint takes only the addressee, and only while the row is still
//   waiting — so this is the difference between a card that says an agent was
//   unblocked and one that was.
//
//   A DISAGREEMENT IS REPORTED, NEVER RESOLVED SILENTLY. A body carrying an
//   answer whose row is still waiting is a mirror write that never landed.
//   `reconcile` tries to repair it — the reader may well be the addressee, in
//   which case one POST fixes it — and when it cannot, it SAYS SO. Quietly
//   overwriting either side would make one of the two stores stop being
//   evidence.

import { useCallback, useEffect, useMemo, useRef } from 'react';

import { useToastOptional } from '@connorhoehn/ui-components/shared';
import {
  HITL_ITEM_CATEGORY,
  HITL_SENTINEL_SECTION,
  hitlMirrorRow,
  type HitlAnsweredEvent,
  type HitlCallout,
  type HitlMirrorResult,
  type HitlPerson,
} from '@connorhoehn/ui-components/diagram';

import { useOptionalIdentity } from '../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../utils/platformApi';
import type { GatewayMessage } from '../types/gateway';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * The narrow slice of the editor this hook drives.
 *
 * Structural rather than Tiptap's `Editor`, so nothing here pulls a second
 * `prosemirror-*` graph into the module and so the hook is testable without
 * building an editor. `answerHitl` is declared by `HitlMacro`.
 */
export interface HitlEditorLike {
  commands: {
    answerHitl: (params: {
      id: string;
      answer: string;
      answeredBy?: string;
      answeredAt?: string;
    }) => boolean;
  };
}

export interface UseHitlMirrorOptions {
  documentId: string;
  idToken: string | null;
  /** Everyone a callout on this page may be addressed to. */
  people: readonly HitlPerson[];
  /** The document channel's message tap, from the page's one subscription. */
  onMessage: (handler: (msg: GatewayMessage) => void) => () => void;
}

export interface HitlMirror {
  /** For `HitlMacroOptions.onCalloutChanged`. Body -> row, for the ask. */
  projectCallout: (callout: HitlCallout) => void;
  /** For `HitlMacroOptions.onAnswered`. The answer's authority, per the header. */
  mirrorAnswer: (event: HitlAnsweredEvent) => Promise<HitlMirrorResult>;
  /** For `HitlMacroOptions.people`. */
  people: () => readonly HitlPerson[];
  /** For `HitlMacroOptions.answeredBy`. */
  answeredBy: () => string;
  /**
   * Told when the canvas editor appears or goes away. Attaching triggers the
   * catch-up pass — an editor is the only thing that can write a body, so
   * there is nothing to reconcile until there is one.
   */
  attachEditor: (editor: HitlEditorLike | null) => void;
}

/** A `_macro` section item, as this hook reads one back. */
interface WireMacroItem {
  itemId?: string;
  text?: string;
  status?: string;
  category?: string;
  notes?: string;
  assignee?: string;
  assigneeId?: string;
  ackedBy?: string;
  ackedAt?: string;
}

/** Statuses a row is still waiting in. `open` is `createItem`'s default. */
const OPEN_STATUSES = new Set(['pending', 'open']);

function authHeaders(idToken: string): Record<string, string> {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` };
}

/** The server's own words when it sent any, else something honest. */
async function failureMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string; message?: string };
    return body.error ?? body.message ?? `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

export function useHitlMirror(options: UseHitlMirrorOptions): HitlMirror {
  const { documentId, idToken, people, onMessage } = options;

  // THE AUTH SUBJECT, and it is read from the identity context rather than
  // taken as a prop on purpose.
  //
  // `assignee` is written into the document body and mirrored into
  // `assigneeId`, and `GET /api/items/mine` is keyed on the caller's token
  // `sub`. Those two have to be the same identifier or the row lands in
  // nobody's inbox and the answer endpoint refuses the very person the callout
  // is addressed to — which is `ASSIGNEE_KEY_MISMATCH` in `inboxModel`, the
  // bug that used to make the whole task lane empty for everyone.
  //
  // The trap is one identifier away: `DocumentEditorPage`'s own `userId` prop
  // is `clientId`, a PER-TAB UUID, and it is what every other identity-shaped
  // value on that page is threaded from. Taking it here produced a row
  // addressed to a socket. Measured, in the browser: the row existed, carried
  // `assigneeId: 17dd0d9a-…`, and `/api/items/mine` returned `[]`.
  const identity = useOptionalIdentity();
  const userId = identity?.userId ?? '';

  const { toast } = useToastOptional() ?? {};

  // Everything below reads through refs rather than closing over props,
  // because the seams this returns are handed to a ProseMirror extension that
  // is CONFIGURED ONCE at editor construction: a callback holding the first
  // render's `idToken` would still be holding it after a token refresh.
  const documentIdRef = useRef(documentId);
  const idTokenRef = useRef(idToken);
  const userIdRef = useRef(userId);
  const peopleRef = useRef(people);
  const toastRef = useRef(toast);
  useEffect(() => {
    documentIdRef.current = documentId;
    idTokenRef.current = idToken;
    userIdRef.current = userId;
    peopleRef.current = people;
    toastRef.current = toast;
  });

  const editorRef = useRef<HitlEditorLike | null>(null);
  /** Every callout this page has drawn, newest reading, keyed by id. */
  const calloutsRef = useRef(new Map<string, HitlCallout>());
  /** id -> the row fields last successfully projected, so N tabs write once each. */
  const syncedRef = useRef(new Map<string, string>());
  /** id -> the projection currently in flight, so an answer can wait for it. */
  const pendingRef = useRef(new Map<string, Promise<void>>());

  const itemsUrl = useCallback(
    (suffix = '') =>
      `${PLATFORM_API_URL}/api/documents/${encodeURIComponent(
        documentIdRef.current,
      )}/sections/${encodeURIComponent(HITL_SENTINEL_SECTION)}/items${suffix}`,
    [],
  );

  /** Said once, where the reader is looking. Never swallowed into the console. */
  const report = useCallback((message: string) => {
    if (toastRef.current) toastRef.current(message, { type: 'error' });
    else console.warn('[hitl-mirror]', message);
  }, []);

  // ---- Body -> row ---------------------------------------------------------

  /**
   * Brings the row in line with the body.
   *
   * Deliberately says NOTHING about the answer. A locally-answered body fires
   * this too (the answer is a mirrored field, so the macro reports it), and
   * repairing from here would race the `mirrorAnswer` POST that is in flight
   * for that very answer. Repair belongs to `reconcile`, which runs when
   * nothing is in flight.
   */
  const projectCallout = useCallback(
    (callout: HitlCallout) => {
      calloutsRef.current.set(callout.id || `unkeyed:${callout.question}`, callout);

      const row = hitlMirrorRow(callout);
      // A callout with no id, or addressed to nobody. Both are legal in a body
      // and both are invisible outside it — see `hitlMirrorRow`. Writing a row
      // for one would put a question in nobody's inbox that nobody may answer.
      if (!row) return;
      const token = idTokenRef.current;
      if (!token) return;

      const signature = `${row.text} ${row.assigneeId}`;
      if (syncedRef.current.get(row.itemId) === signature) return;
      syncedRef.current.set(row.itemId, signature);

      const write = (async () => {
        try {
          const res = await fetch(itemsUrl(), {
            method: 'POST',
            headers: authHeaders(token),
            body: JSON.stringify({
              itemId: row.itemId,
              text: row.text,
              assigneeId: row.assigneeId,
              category: row.category,
            }),
          });
          if (!res.ok) throw new Error(await failureMessage(res, 'Could not mirror the callout'));

          // 201 created it; 200 means it was already there. An existing row
          // that disagrees with the body has to be corrected, because the body
          // owns the ask: a callout readdressed while this tab was closed
          // would otherwise sit in the old person's inbox forever.
          const existing = ((await res.json()) as { item?: WireMacroItem }).item ?? {};
          const drifted =
            (existing.text ?? '') !== row.text ||
            (existing.assigneeId ?? '') !== row.assigneeId;
          // Never "correct" a row that is already finished. Its text and
          // addressee are the record of what was actually answered.
          if (res.status === 200 && drifted && OPEN_STATUSES.has(existing.status ?? '')) {
            const patch = await fetch(itemsUrl(`/${encodeURIComponent(row.itemId)}`), {
              method: 'PATCH',
              headers: authHeaders(token),
              body: JSON.stringify({ text: row.text, assigneeId: row.assigneeId }),
            });
            if (!patch.ok) {
              throw new Error(await failureMessage(patch, 'Could not update the callout row'));
            }
          }
        } catch (err) {
          // Let the next change retry: a projection that failed must not be
          // remembered as done, or the callout stays invisible until someone
          // edits it again.
          syncedRef.current.delete(row.itemId);
          report(
            `This agent callout could not be published to the inbox, so nobody will see it there yet. ${
              (err as Error).message
            }`,
          );
        } finally {
          pendingRef.current.delete(row.itemId);
        }
      })();
      pendingRef.current.set(row.itemId, write);
    },
    [itemsUrl, report],
  );

  // ---- The page's answer, and whether it stuck -----------------------------

  const mirrorAnswer = useCallback(
    async (event: HitlAnsweredEvent): Promise<HitlMirrorResult> => {
      const row = hitlMirrorRow(event.callout);
      // No row is EXPECTED for this callout — it carries no id, or it is
      // addressed to nobody. Nothing outside the page is polling it, so the
      // document is the only reader and the answer has already landed. This is
      // the honest `ok`, and it is the same behaviour a host that passes no
      // `onAnswered` at all gets.
      if (!row) return { ok: true };

      const token = idTokenRef.current;
      if (!token) {
        return { ok: false, message: 'Not signed in, so the answer was not recorded.' };
      }

      // The row may still be being created — insert, then answer immediately.
      // Waiting on the projection is the difference between that and a 404
      // that retracts a perfectly good answer.
      await pendingRef.current.get(row.itemId)?.catch(() => undefined);

      try {
        const res = await fetch(itemsUrl(`/${encodeURIComponent(row.itemId)}/answer`), {
          method: 'POST',
          headers: authHeaders(token),
          body: JSON.stringify({ answer: event.answer }),
        });
        if (res.ok) return { ok: true };
        if (res.status === 404) {
          return {
            ok: false,
            message:
              'This callout has no row in the queue, so answering it here would not reach the ' +
              'agent. Reload the page to republish it, then answer again.',
          };
        }
        return { ok: false, message: await failureMessage(res, 'The answer was not recorded') };
      } catch (err) {
        return { ok: false, message: `The answer was not recorded: ${(err as Error).message}` };
      }
    },
    [itemsUrl],
  );

  // ---- Row -> body ---------------------------------------------------------

  /**
   * Writes an answer that was given elsewhere into the body.
   *
   * `answerHitl` refuses an already-answered body on purpose, so `false` here
   * means either "no such callout on this page" (normal — the signal is
   * channel-wide) or "the body already says something". Only the second is
   * worth reporting, and only when the two answers actually differ.
   */
  const applyAnswer = useCallback(
    (params: { id: string; answer: string; answeredBy?: string; answeredAt?: string }) => {
      const editor = editorRef.current;
      if (!editor) return;
      const applied = editor.commands.answerHitl(params);
      if (applied) return;
      const local = calloutsRef.current.get(params.id);
      if (!local || local.answer === null || local.answer === params.answer) return;
      report(
        `This page records "${local.answer}" for an agent question that was answered ` +
          `"${params.answer}" elsewhere. Both are kept; nothing was overwritten.`,
      );
    },
    [report],
  );

  /**
   * The catch-up pass, run when an editor attaches.
   *
   * Reads every mirrored row for this document once and settles the two
   * directions the live signal cannot cover: a row answered while nobody had
   * the page open, and a body answered whose mirror write never landed.
   */
  const reconcile = useCallback(async () => {
    const token = idTokenRef.current;
    if (!token || !documentIdRef.current) return;

    let rows: WireMacroItem[];
    try {
      const res = await fetch(itemsUrl(), { headers: authHeaders(token) });
      if (!res.ok) throw new Error(await failureMessage(res, 'Could not read the callout rows'));
      rows = ((await res.json()) as { items?: WireMacroItem[] }).items ?? [];
    } catch {
      // A read that failed is not a disagreement, and saying so would put a
      // banner in front of somebody every time the network hiccuped. The next
      // open tries again; the live signal covers everything from here on.
      return;
    }

    for (const row of rows) {
      if (row.category !== HITL_ITEM_CATEGORY) continue;
      const id = row.itemId;
      if (!id) continue;

      const answered = !OPEN_STATUSES.has(row.status ?? '') && Boolean(row.notes);
      if (answered) {
        applyAnswer({
          id,
          answer: row.notes ?? '',
          ...(row.ackedBy ? { answeredBy: row.ackedBy } : {}),
          ...(row.ackedAt ? { answeredAt: row.ackedAt } : {}),
        });
        continue;
      }

      // The other direction: the body carries an answer this row never got.
      // A mirror write that died between the two stores — the tab closed, the
      // network dropped — and the agent is still parked on a question that has
      // been answered on screen for days.
      const local = calloutsRef.current.get(id);
      if (!local || local.answer === null) continue;
      try {
        const res = await fetch(itemsUrl(`/${encodeURIComponent(id)}/answer`), {
          method: 'POST',
          headers: authHeaders(token),
          body: JSON.stringify({ answer: local.answer }),
        });
        if (res.ok) continue;
        // Repair refused. Almost always because the reader is not the person
        // the callout is addressed to, which is not theirs to fix — but it is
        // theirs to KNOW, because the page looks answered and the agent is not
        // unblocked.
        report(
          `An answer on this page was never recorded for the agent, and it could not be ` +
            `sent now: ${await failureMessage(res, 'the queue refused it')}. ` +
            `The person it is addressed to can answer it from their inbox.`,
        );
      } catch {
        // Offline. Not a disagreement worth a banner — the next open retries.
      }
    }
  }, [applyAnswer, itemsUrl, report]);

  const attachEditor = useCallback(
    (editor: HitlEditorLike | null) => {
      editorRef.current = editor;
      if (editor) void reconcile();
    },
    [reconcile],
  );

  // ---- The live half -------------------------------------------------------
  //
  // `POST …/answer` publishes `section:item:answered` to `doc:<documentId>`,
  // which reaches every open client as a `social:post` — the same envelope
  // `useDocumentItems` reads its section-item events out of. So an answer
  // given in an inbox appears in the body of an open page within a round trip,
  // without this hook polling anything.
  useEffect(() => {
    const unregister = onMessage((msg: GatewayMessage) => {
      if (msg.type !== 'social:post') return;
      const payload = msg.payload as Record<string, unknown> | undefined;
      if (!payload || payload.type !== 'section:item:answered') return;
      if (payload.documentId !== documentIdRef.current) return;
      const id = typeof payload.itemId === 'string' ? payload.itemId : '';
      const answer = typeof payload.answer === 'string' ? payload.answer : '';
      if (!id || !answer) return;
      applyAnswer({
        id,
        answer,
        ...(typeof payload.answeredBy === 'string' ? { answeredBy: payload.answeredBy } : {}),
        ...(typeof payload.answeredAt === 'string' ? { answeredAt: payload.answeredAt } : {}),
      });
    });
    return unregister;
  }, [onMessage, applyAnswer]);

  // Navigating to another document must not leave the previous one's
  // projections remembered as done — the ids are per-document and the row for
  // the same callout id in a different document is a different row.
  useEffect(() => {
    calloutsRef.current.clear();
    syncedRef.current.clear();
    pendingRef.current.clear();
  }, [documentId]);

  const peopleGetter = useCallback(() => peopleRef.current, []);
  const answeredByGetter = useCallback(() => userIdRef.current, []);

  return useMemo(
    () => ({
      projectCallout,
      mirrorAnswer,
      people: peopleGetter,
      answeredBy: answeredByGetter,
      attachEditor,
    }),
    [projectCallout, mirrorAnswer, peopleGetter, answeredByGetter, attachEditor],
  );
}

export default useHitlMirror;
