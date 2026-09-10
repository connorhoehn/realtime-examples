// frontend/src/chat/commands/serverCommands.ts
//
// The commands platform-api LISTS, offered in the composer with no client
// code. A project that only adds a server plugin (`/search`, say) registers
// its trigger with the dispatcher; this hook reads that list and turns every
// trigger the app does not already spell into a generic `ChatCommand` whose
// `run` posts to the same `POST /api/chat/commands/:trigger/run` the app's
// own commands use, and whose card is what the thread posts.
//
// The app's vocabulary wins: a trigger the app defines (`/doc`) is skipped
// here, so the richer client-side command — argument menus, a title the
// command mints — is the one the composer offers.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ChatCommand } from '@connorhoehn/ui-components/social';
import type { DocumentInfo } from '../../hooks/useDocuments';
import { type ChatCommandDocsDomain, documentTitleFor, openDocumentId } from './deps';
import { dispatchServerCommand } from './dispatch';

/** One row of `GET /api/chat/commands`. */
export interface ServerChatCommandInfo {
  /** `/search` — with the slash; the dispatcher's path takes it without. */
  trigger: string;
  pipelineId: string;
  /** The long form; the menu's footer, and the row's fallback words. */
  description?: string;
  /** What the row says — "Find people". */
  label?: string;
  /** The row's second clause — "by what they know". */
  hint?: string;
  requires?: {
    /** The command edits or reads the document open beside the conversation. */
    document?: boolean;
    /** The command needs a picked argument. */
    argument?: boolean;
    /** The command needs text after the trigger. */
    argumentText?: boolean;
    /** Anything else the server wants back in the body's `extra`. */
    extra?: Record<string, unknown> | boolean;
  };
}

export interface ServerChatCommandsOptions {
  apiBaseUrl: string;
  /** Triggers the app already spells; a server row with one of these is skipped. */
  existing: ReadonlyArray<Pick<ChatCommand, 'trigger'>>;
  /**
   * Whether this deployment has documents at all. When it does not, rows that
   * `requires.document` are dropped for the same reason the app drops its own
   * document commands: a disabled row for a feature the host does not ship is
   * a promise, not a hint. Default true.
   */
  documentsAvailable?: boolean;
  /**
   * The documents the host knows, read at RUN time (a getter, so the command
   * list is not rebuilt as documents change). A command that runs on the open
   * document stamps its title on the card — `metadata.documentTitle` — since
   * the server only knows the id.
   */
  documents?: () => readonly DocumentInfo[];
}

export interface UseServerChatCommandsOptions {
  apiBaseUrl: string;
  idToken: string | null;
  deps: Pick<ServerChatCommandsOptions, 'existing' | 'documentsAvailable'> & {
    /** The page's documents domain, when it has one. Held in a ref: its identity churns with every document change and must not rebuild the list. */
    docsDomain?: ChatCommandDocsDomain | null;
  };
}

/** `/Doc` and `/doc` are the same trigger to the registry. */
const key = (trigger: string) => trigger.trim().toLowerCase().replace(/^\/?/, '/');

/** The rows of `GET /api/chat/commands`, or nothing when the body is not a list. */
export function parseServerChatCommands(body: unknown): ServerChatCommandInfo[] {
  const rows = (body as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(rows)) return [];
  return rows.filter((r): r is ServerChatCommandInfo =>
    !!r && typeof r === 'object' && typeof (r as { trigger?: unknown }).trigger === 'string' && typeof (r as { pipelineId?: unknown }).pipelineId === 'string');
}

/**
 * A generic command for one server row. The server's `label`/`hint` are the
 * row's words when it sent them; a row that only sent a description shows
 * that in the label slot (once — not repeated as the hint), and one that sent
 * nothing but a trigger shows the trigger.
 */
export function serverChatCommand(info: ServerChatCommandInfo, apiBaseUrl: string, documents?: () => readonly DocumentInfo[]): ChatCommand {
  const trigger = key(info.trigger);
  const requires = info.requires ?? {};
  const needsDocument = requires.document === true;
  const needsText = requires.argumentText === true || requires.argument === true;
  const label = info.label?.trim() || info.description?.trim() || trigger;
  const hint = info.hint?.trim() || (label === info.description?.trim() ? undefined : info.description?.trim());
  return {
    trigger,
    label,
    ...(hint ? { hint } : {}),
    ...(info.description ? { description: info.description } : {}),
    scope: needsDocument ? 'document-open' : 'always',
    ...(needsDocument ? { disabledHint: `Open a document beside the chat first — ${trigger} works on the document you are looking at` } : {}),
    async run(ctx) {
      const documentId = needsDocument ? openDocumentId(ctx) : null;
      if (needsDocument && !documentId) throw new Error(`Open a document beside the chat first — ${trigger} works on the document you are looking at.`);
      if (needsText && !ctx.argumentText.trim() && !ctx.argument) throw new Error(`Say what to ${trigger.slice(1)}: ${trigger} <text>`);
      const documentTitle = documentId ? documentTitleFor(documents?.(), documentId, ctx) : undefined;
      return dispatchServerCommand(apiBaseUrl, ctx, trigger, {
        text: ctx.text,
        ...(ctx.argument ? { argument: { id: ctx.argument.id, label: ctx.argument.label } } : {}),
        ...(documentId ? { documentId } : {}),
        ...(documentTitle ? { documentTitle } : {}),
        ...(requires.extra && typeof requires.extra === 'object' ? { extra: requires.extra } : {}),
      }, ctx.text);
    },
  };
}

/** The server's rows as commands, minus every trigger the app already defines. */
export function serverChatCommands(rows: readonly ServerChatCommandInfo[], opts: ServerChatCommandsOptions): ChatCommand[] {
  const taken = new Set(opts.existing.map((c) => key(c.trigger)));
  const documentsAvailable = opts.documentsAvailable ?? true;
  const out: ChatCommand[] = [];
  for (const row of rows) {
    const k = key(row.trigger);
    if (taken.has(k)) continue;
    if (!documentsAvailable && row.requires?.document === true) continue;
    taken.add(k);
    out.push(serverChatCommand(row, opts.apiBaseUrl, opts.documents));
  }
  return out;
}

/** `GET {apiBaseUrl}/api/chat/commands` — the dispatcher's list. */
export async function fetchServerChatCommands(apiBaseUrl: string, idToken: string, signal?: AbortSignal): Promise<ServerChatCommandInfo[]> {
  const res = await fetch(`${apiBaseUrl}/api/chat/commands`, { headers: { Authorization: `Bearer ${idToken}` }, signal });
  if (!res.ok) throw new Error(`Could not list chat commands (${res.status})`);
  return parseServerChatCommands(await res.json());
}

/**
 * The server-listed commands as a stable array for `useRegisterChatCommands`.
 * Fetched once per token; empty until it lands, empty when there is no token
 * or the list cannot be read (a composer without `/search` is not a broken
 * composer, and the app's own commands are unaffected).
 */
export function useServerChatCommands({ apiBaseUrl, idToken, deps }: UseServerChatCommandsOptions): ChatCommand[] {
  const [rows, setRows] = useState<ServerChatCommandInfo[]>([]);
  useEffect(() => {
    if (!idToken) { setRows([]); return; }
    const ctrl = new AbortController();
    fetchServerChatCommands(apiBaseUrl, idToken, ctrl.signal)
      .then((list) => { if (!ctrl.signal.aborted) { setRows(list); publishRows(list); } })
      .catch(() => { if (!ctrl.signal.aborted) setRows([]); });
    return () => ctrl.abort();
  }, [apiBaseUrl, idToken]);
  const { existing, documentsAvailable, docsDomain } = deps;
  const docsDomainRef = useRef(docsDomain); docsDomainRef.current = docsDomain;
  return useMemo(
    () => serverChatCommands(rows, { apiBaseUrl, existing, documentsAvailable, documents: () => docsDomainRef.current?.documents ?? [] }),
    [rows, apiBaseUrl, existing, documentsAvailable],
  );
}

// ---------------------------------------------------------------------------
// Which command starts which pipeline — the server's list, read back.
//
// `ChatCommand` (ui-components) has no pipelineId, and the app defines `/doc`
// itself so the server's `/doc` row never becomes a command here at all. But
// an approval row wants to read back what the person TYPED — "/doc delete the
// second paragraph" — and the server's list is the one place that pairs a
// trigger with its pipeline. The rows are kept as fetched, before any
// filtering, in a tiny store any surface can subscribe to. One fetch, no
// second list, and a row that lands later re-renders whoever asked.
// ---------------------------------------------------------------------------

let serverRows: readonly ServerChatCommandInfo[] = [];
const rowListeners = new Set<() => void>();
function publishRows(rows: readonly ServerChatCommandInfo[]): void {
  serverRows = rows;
  for (const l of rowListeners) l();
}
function subscribeRows(l: () => void): () => void {
  rowListeners.add(l);
  return () => { rowListeners.delete(l); };
}

/** `pipelineId → "/trigger"` from the last server list fetched by `useServerChatCommands`. */
export function useServerCommandTriggers(): (pipelineId: string) => string | undefined {
  const rows = useSyncExternalStore(subscribeRows, () => serverRows, () => serverRows);
  return useMemo(() => {
    const byPipeline = new Map(rows.map((r) => [r.pipelineId, r.trigger] as const));
    return (pipelineId: string) => byPipeline.get(pipelineId);
  }, [rows]);
}

export default useServerChatCommands;
