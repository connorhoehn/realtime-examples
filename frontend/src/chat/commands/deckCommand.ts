// frontend/src/chat/commands/deckCommand.ts
//
// `/deck <what> [#doc …] [--from transcript] [--preview]` — a real `.pptx`,
// built by the `deck-generate` pipeline from material this conversation names.
//
// ## Why the client parses flags the server re-parses
//
// It does not parse them to decide anything: the server re-reads
// `argumentText` and its answer wins (LOOP-BRIEF §2). It reads them to know
// what the command NEEDS before sending — `--from transcript` needs a
// recording id, which only the client knows, because a recording belongs to a
// conversation and the server is handed a channel, not a call history. So
// `extra.recordingId` is the one thing this command contributes that the
// server could not work out for itself.
//
// ## The recording picker
//
// The argument menu lists THIS conversation's recordings, from the same
// `useChannelRecordings` the Calls tab renders. Picking one writes
// `--from transcript` into the draft and carries the id on send. A
// conversation with no recording offers none and says so — there is no
// account-wide fallback, because a deck built from someone else's meeting is
// not what "this conversation's transcript" means.
//
// ## `--preview` writes nothing
//
// The preview run persists nothing at all: it answers with a `deck-preview`
// card carrying a rendered thumbnail and the spec it drew. The card is held
// privately for the person who ran it, with "Save as document" as the act that
// makes it real — that is the only path from a preview to a stored deck.

import type { ChatCommand, ChatCommandContext, ChatCommandOutcome } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, createDocumentAndWait } from './deps';
import { dispatchServerCommand } from './dispatch';

/** One recording the picker can offer. */
export interface DeckRecordingOption {
  recordingId: string;
  label: string;
  hint?: string;
}

export interface ParsedDeckCommand {
  /** The instruction with the flags removed — what the deck is about. */
  prompt: string;
  preview: boolean;
  from?: 'transcript' | 'documents';
  /**
   * The recording, when `--from` named one directly as `recording:<id>` —
   * the token the picker inserts. Set alongside `from: 'transcript'`.
   */
  recordingId?: string;
}

/**
 * The same grammar `parseDeckCommand` implements on the server, read here only
 * to know what to SEND. Anything unrecognised stays in the prompt rather than
 * being dropped, so a typo reaches the server as text instead of vanishing.
 *
 * `--preview` and `--from` are recognised WHEREVER they fall in the text, not
 * only trailing — every word is scanned, so appending `--preview` after a
 * picked recording (or any other free text) still lands.
 */
export function parseDeckText(argumentText: string): ParsedDeckCommand {
  let preview = false;
  let from: ParsedDeckCommand['from'];
  let recordingId: string | undefined;
  const words = argumentText.trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    const lowered = word.toLowerCase();
    if (lowered === '--preview') { preview = true; continue; }
    if (lowered === '--from' || lowered.startsWith('--from=')) {
      const rawValue = lowered.startsWith('--from=') ? word.slice('--from='.length) : (words[index + 1] ?? '');
      const value = rawValue.toLowerCase();
      if (!lowered.startsWith('--from=')) index += 1;
      // `recording:<id>` is the machine token the picker writes — the id
      // rides the value itself, so which recording survives even if
      // `ctx.argument` does not (the draft was edited further after picking).
      const recordingMatch = /^recording:(.+)$/i.exec(rawValue);
      if (recordingMatch) { from = 'transcript'; recordingId = recordingMatch[1]; }
      else if (value.startsWith('transcript') || value.startsWith('recording') || value.startsWith('meeting')) from = 'transcript';
      else if (value) from = 'documents';
      continue;
    }
    kept.push(word);
  }
  return { prompt: kept.join(' ').trim(), preview, ...(from ? { from } : {}), ...(recordingId ? { recordingId } : {}) };
}

/**
 * "Sprint review — the release risks" → the deck's title and its subject.
 *
 * Only an em dash or en dash ends the title — NOT a bare colon. A colon shows
 * up in ordinary text that has nothing to do with naming a deck (a time like
 * "08:30 AM", a `key:value` option value) and splitting on it there truncates
 * the title mid-sentence. A title that really means "name: subject" keeps its
 * colon; there is no way to tell that case apart from a timestamp without
 * requiring the em/en dash instead, so this only recognises the dash.
 */
export function deckTitleFrom(prompt: string, conversationName?: string): string {
  const match = /^(.+?)\s*(?:—|–)\s*(.+)$/s.exec(prompt.trim());
  const named = match?.[1]?.trim();
  if (named) return named.slice(0, 120);
  const words = prompt.trim().split(/\s+/).slice(0, 8).join(' ');
  return (words || (conversationName ? `${conversationName} deck` : 'Presentation')).slice(0, 120);
}

/**
 * Which recording a `--from transcript` deck reads.
 *
 * The person's own pick first — it is the only unambiguous answer. Failing
 * that, the conversation's single recording, because "the transcript" has one
 * meaning when there is exactly one. With several and no pick, none: guessing
 * which meeting a deck is about is the error worth refusing.
 */
export function recordingIdFor(
  picked: string | undefined,
  recordings: readonly DeckRecordingOption[],
): string | undefined {
  if (picked && recordings.some((item) => item.recordingId === picked)) return picked;
  if (picked) return undefined;
  return recordings.length === 1 ? recordings[0]!.recordingId : undefined;
}

/** The `#`-referenced documents on the draft, as the server reads them. */
function referencedDocuments(ctx: ChatCommandContext): Array<{ id: string; title: string }> {
  const references = (ctx as { documents?: Array<{ id?: unknown; title?: unknown }> }).documents;
  if (!Array.isArray(references)) return [];
  return references
    .filter((item): item is { id: string; title?: string } => typeof item?.id === 'string' && !!item.id)
    .map((item) => ({ id: item.id, title: typeof item.title === 'string' ? item.title : item.id }))
    .slice(0, 12);
}

export function deckCommand(deps: AppChatCommandDeps): ChatCommand {
  const recordings = () => deps.loadRecordings?.() ?? [];

  return {
    trigger: '/deck',
    label: 'Build a presentation',
    hint: '<what it is about> · #doc to cite · --from transcript · --preview',
    description:
      'Builds a real .pptx from what this conversation can cite: the documents you reference with #, '
      + 'and the meeting transcript when you say --from transcript. Add --preview to see the slides '
      + 'first — a preview stores nothing until you save it.',
    scope: () => !!deps.docsDomain,
    disabledHint: 'Documents are not available here',
    argument: {
      placeholder: 'pick a recording to build from, or just type what the deck is about',
      search: (query) => {
        const needle = query.trim().toLowerCase();
        return recordings()
          .filter((item) => !needle || item.label.toLowerCase().includes(needle))
          .map((item) => ({
            id: item.recordingId,
            // Inserted into the draft VERBATIM on pick — `ComposerArgumentItem`
            // has no separate insert-text field, so whatever goes here is what
            // lands in the message. It must be the token `parseDeckText`
            // understands, not the recording's display label: a label like
            // "Frank Davis · Sep 22, 08:30 AM" is ordinary prose to the
            // grammar — its colon truncates the title, and there is nothing
            // left in the text naming which recording was meant once the
            // picked argument metadata is gone. `hint` carries the
            // human-readable text for the row itself.
            label: `--from recording:${item.recordingId}`,
            icon: '🎙️',
            hint: item.hint ? `${item.label} · ${item.hint}` : item.label,
          }));
      },
      // The pick names the source; the person still says what the deck is
      // about, so it goes into the draft rather than sending it.
      onPick: () => 'insert',
    },
    async run(ctx): Promise<ChatCommandOutcome> {
      const parsed = parseDeckText(ctx.argumentText);
      const available = recordings();
      // The picker now inserts `--from recording:<id>` (see `argument.search`
      // above), so `parsed.recordingId` is the primary source. `ctx.argument`
      // is the fallback for anything that still hands over a bare picked id —
      // a picked id that names one of this conversation's recordings means
      // "from transcript" on its own, same as typing the flag.
      const pickedRecording = !!ctx.argument?.id
        && available.some((item) => item.recordingId === ctx.argument!.id);
      const wantsTranscript = parsed.from === 'transcript' || pickedRecording;
      const recordingId = wantsTranscript
        ? recordingIdFor(parsed.recordingId ?? ctx.argument?.id, available)
        : undefined;
      if (wantsTranscript && !recordingId) {
        throw new Error(available.length === 0
          ? 'This conversation has no recording to build a deck from'
          : 'Pick which recording the deck is about — type /deck and choose one');
      }

      const documents = referencedDocuments(ctx);
      const extra: Record<string, unknown> = {
        ...(recordingId ? { recordingId } : {}),
        ...(documents.length ? { documents } : {}),
      };

      // A preview writes nothing, so there is no document to create for it.
      if (parsed.preview) {
        const outcome = await dispatchServerCommand(deps.apiBaseUrl, ctx, '/deck', {
          text: ctx.argumentText,
          argumentText: ctx.argumentText,
          extra,
        }, `/deck ${ctx.argumentText.trim()}`);
        // `normalizeCard` stamps every card `kind: 'agent-run'` so the thread's
        // renderer can read it; the deck preview's own kind is kept beside it,
        // because what the host offers under this card — save it, look at it —
        // is not what it offers under a run.
        return outcome.kind === 'run'
          ? { ...outcome, visibility: 'private', card: { ...outcome.card, cardKind: 'deck-preview' } }
          : outcome;
      }

      const title = deckTitleFrom(parsed.prompt, deps.conversationName?.());
      const created = await createDocumentAndWait(deps, {
        title,
        type: 'presentation',
        icon: '📊',
        shape: 'presentation',
        channel: ctx.channel || undefined,
      });
      const outcome = await dispatchServerCommand(deps.apiBaseUrl, ctx, '/deck', {
        text: ctx.argumentText,
        argumentText: ctx.argumentText,
        documentId: created.id,
        documentTitle: created.title,
        extra,
      }, `/deck ${ctx.argumentText.trim()}`);
      ctx.sidePanel.open({ kind: 'document', id: created.id, title: created.title });
      return outcome;
    },
  };
}

export default deckCommand;
