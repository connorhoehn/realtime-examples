// frontend/src/chat/commands/deps.ts
//
// What the app's slash commands need from the page they run in, beyond the
// library's `ChatCommandContext` (channel, user, token, side panel, toast).
//
// Everything volatile is behind a function or a stable object so the command
// list itself can be built ONCE: a command whose closure captured
// `documents` by value would have to be rebuilt on every list change, and the
// composer's command bar would flicker with each.

import type { CreateDocumentMeta, DocumentInfo } from '../../hooks/useDocuments';
import type { DocumentType } from '../../types/documentType';
import type { ChatCommandContext } from '@connorhoehn/ui-components/social';

/** The slice of the documents domain the commands read and write. */
export interface ChatCommandDocsDomain {
  readonly documents: readonly DocumentInfo[];
  createDocument: (meta: CreateDocumentMeta) => void;
}

export interface AppChatCommandDeps {
  /** platform-api origin, for `POST /api/chat/commands/:trigger/run`. */
  apiBaseUrl: string;
  /** Null when the host ships chat without documents; every document command is then omitted. */
  docsDomain: ChatCommandDocsDomain | null;
  /** The document types a page can be created as. */
  loadTypes: () => DocumentType[];
  /** Starts this conversation's call. Absent when the page cannot call. */
  startCall?: (audioOnly: boolean) => void;
  /** Whether a call can start right now (a hangout provider, someone to call). Read at scope time. */
  canCall?: () => boolean;
  /** Posts a document into the conversation the way the Share button does. */
  shareDocument?: (documentId: string) => void;
  /** The conversation's human name ("#design", "Grace"), for titles the commands mint. */
  conversationName?: () => string;
  /**
   * This conversation's recordings, for `/deck --from transcript`.
   *
   * A function, like everything else volatile here, so the command list is
   * built once. Absent when the page has no call history to read — the
   * recording picker is then empty and `--from transcript` says so rather than
   * reaching for some other conversation's meeting.
   */
  loadRecordings?: () => Array<{ recordingId: string; label: string; hint?: string }>;
  /** How long to wait for the gateway to report a document this command asked to create. */
  createTimeoutMs?: number;
}

/** The document open beside the conversation, when the side panel shows one. */
export function openDocumentId(ctx: Pick<ChatCommandContext, 'sidePanel'>): string | null {
  const current = ctx.sidePanel.current;
  return current?.kind === 'document' && current.id ? current.id : null;
}

/**
 * Creates a document and resolves with what the gateway reports. The domain's
 * `createDocument` is fire-and-forget with an `onCreated` callback; a command
 * that needs the new id (to hand it to a pipeline) waits here, with a timeout
 * so a dead gateway fails the command instead of wedging it.
 */
export function createDocumentAndWait(deps: AppChatCommandDeps, meta: Omit<CreateDocumentMeta, 'onCreated'>): Promise<DocumentInfo> {
  const domain = deps.docsDomain;
  if (!domain) return Promise.reject(new Error('Documents are not available here'));
  const timeoutMs = deps.createTimeoutMs ?? 15_000;
  return new Promise<DocumentInfo>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`The document "${meta.title}" was not created in time`));
    }, timeoutMs);
    domain.createDocument({
      // Every command decides itself what to open (a side panel, or nothing for a
      // private summary); the domain's created-here navigation must stay out of it.
      open: false,
      ...meta,
      onCreated: (doc) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(doc);
      },
    });
  });
}

/**
 * The title to stamp on a run card for `documentId`: the domain's copy of the
 * document first, else the side panel's header when the open panel IS that
 * document (the editor's own chat has no documents domain, but its panel is
 * titled). Undefined when neither knows — the card then waits for the run's
 * live details.
 */
export function documentTitleFor(
  documents: readonly Pick<DocumentInfo, 'id' | 'title'>[] | undefined,
  documentId: string,
  ctx?: Pick<ChatCommandContext, 'sidePanel'>,
): string | undefined {
  const known = documents?.find((d) => d.id === documentId)?.title?.trim();
  if (known) return known;
  const current = ctx?.sidePanel.current;
  const fromPanel = current?.kind === 'document' && current.id === documentId ? current.title?.trim() : undefined;
  return fromPanel || undefined;
}

/** Top-k documents whose title contains `query`, most recently updated first. */
export function searchDocuments(documents: readonly DocumentInfo[], query: string, limit = 8): DocumentInfo[] {
  const q = query.trim().toLowerCase();
  return [...documents]
    .filter((d) => !q || d.title.toLowerCase().includes(q))
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
    .slice(0, limit);
}

/** The argument row for a document: id travels, the hint says what and when. */
export function documentArgumentItem(d: DocumentInfo): { id: string; label: string; hint?: string; icon?: string } {
  const when = d.updatedAt ? relativeDay(d.updatedAt) : '';
  const hint = [d.type && d.type !== 'custom' ? d.type : '', when].filter(Boolean).join(' · ');
  return { id: d.id, label: d.title || 'Untitled', ...(hint ? { hint } : {}), ...(d.icon ? { icon: d.icon } : {}) };
}

function relativeDay(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const days = Math.floor((Date.now() - t) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days}d ago`;
  return new Date(t).toLocaleDateString();
}

/**
 * Resolves the document a command was aimed at.
 *
 * A picked argument is resolved by id ONLY, and never falls back to a title
 * guess — a menu pick that no longer resolves is a "this document is gone"
 * problem, not a "go search the raw text" one. `ctx.argumentText` for a pick
 * is just the row's label, echoed back into the composer text so the command
 * still parses (see `openCommand`'s and `useConversationComposer`'s pick paths); it
 * is never a second source of truth once an id was handed over.
 *
 * Only when nothing was picked — free text after the trigger — does this
 * fall back to matching that text against titles.
 */
export function resolveDocumentArgument(deps: AppChatCommandDeps, ctx: Pick<ChatCommandContext, 'argument' | 'argumentText'>, verb: string): DocumentInfo {
  const documents = deps.docsDomain?.documents ?? [];
  if (ctx.argument) {
    const picked = documents.find((d) => d.id === ctx.argument!.id);
    if (picked) return picked;
    // The id came from a menu (or a `#` reference resolved to one, see
    // `commandArgumentFromMessageDocuments`) — it is a real document that is
    // no longer in the list, not a typo. Say so in those words; searching
    // its LABEL against titles would be guessing with someone else's pick.
    throw new Error(`"${ctx.argument.label}" is not here anymore — pick another from the ${verb} menu`);
  }
  const text = ctx.argumentText.trim();
  if (!text) throw new Error(`Say which document to ${verb}: pick one from the menu or type its name`);
  const exact = documents.find((d) => d.title.toLowerCase() === text.toLowerCase());
  const match = exact ?? searchDocuments(documents, text, 1)[0];
  if (match) return match;
  // A leading "#" is what the composer's OWN `#document` reference renders
  // as plain text (RichChatComposer's `docref` node) — typing one instead of
  // picking from this command's own menu leaves no id behind, and no title
  // starts with "#". Naming that mismatch beats a bare "no such thing".
  if (text.startsWith('#')) {
    throw new Error(`No document called "${text}" — documents don't take a "#": pick one from the ${verb} menu, or type its title`);
  }
  throw new Error(`No document called "${text}"`);
}

/**
 * The argument a sent command should carry when its OWN menu was bypassed in
 * favour of the composer's inline `#document` reference — `/open #Roadmap`,
 * typed through the message-body mention rather than picked from `/open`'s
 * own argument menu. `RichChatComposer` does not know the two are the same
 * gesture (the mention is a plain text reference, not a command pick), so
 * `ComposedMessage.command.argument` comes back empty even though exactly
 * one document was referenced and it IS the whole argument.
 *
 * Only fires when the referenced document is the argument text verbatim
 * (`#<label>`, nothing else) — a `#Roadmap` sitting inside a longer typed
 * instruction is not a stand-in for the whole argument, and is left for the
 * command to read as free text.
 */
export function commandArgumentFromMessageDocuments(
  argumentText: string,
  documents: ReadonlyArray<{ id: string; label: string }> | undefined,
): { id: string; label: string } | undefined {
  if (!documents || documents.length !== 1) return undefined;
  const only = documents[0]!;
  return argumentText.trim() === `#${only.label}` ? only : undefined;
}

/** The type row for the argument menu; `blank` is the untyped page. */
export const BLANK_TYPE_ID = 'blank';

export function searchTypes(types: readonly DocumentType[], query: string, withBlank: boolean, limit = 8): Array<{ id: string; label: string; hint?: string; icon?: string }> {
  const q = query.trim().toLowerCase();
  const rows = types
    .filter((t) => !q || t.name.toLowerCase().includes(q))
    .slice(0, limit)
    .map((t) => ({ id: t.id, label: t.name, ...(t.description ? { hint: t.description } : {}), ...(t.icon ? { icon: t.icon } : {}) }));
  if (withBlank && (!q || 'blank page'.includes(q))) rows.unshift({ id: BLANK_TYPE_ID, label: 'Blank page', hint: 'No type', icon: '📄' });
  return rows;
}

/**
 * The type a command was aimed at: the picked argument, else the longest type
 * name the text starts with. Returns the type and the text left after it (the
 * title, for /create). `null` type means blank.
 */
export function resolveTypeArgument(deps: AppChatCommandDeps, ctx: Pick<ChatCommandContext, 'argument' | 'argumentText'>): { type: DocumentType | null; rest: string; picked: boolean } {
  const types = deps.loadTypes();
  const text = ctx.argumentText.trim();
  if (ctx.argument) {
    const label = ctx.argument.label.toLowerCase();
    const rest = text.toLowerCase().startsWith(label) ? text.slice(ctx.argument.label.length).trim() : text;
    if (ctx.argument.id === BLANK_TYPE_ID) return { type: null, rest, picked: true };
    const byId = types.find((t) => t.id === ctx.argument!.id);
    if (byId) return { type: byId, rest, picked: true };
  }
  const lower = text.toLowerCase();
  const match = [...types]
    .sort((a, b) => b.name.length - a.name.length)
    .find((t) => lower === t.name.toLowerCase() || lower.startsWith(`${t.name.toLowerCase()} `));
  if (match) return { type: match, rest: text.slice(match.name.length).trim(), picked: false };
  if (lower === 'blank page' || lower.startsWith('blank page ')) return { type: null, rest: text.slice('blank page'.length).trim(), picked: false };
  return { type: null, rest: text, picked: false };
}
