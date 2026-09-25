// PhotoAssistantComposerDock — the photo editor's assistant composer, pinned
// under the canvas (docs/design/media-photo-editor/PLAN.md, lane E3).
//
// The ui-components docked card in its `prompt` form: the head is "Assistant ▾",
// the "This photo" chip and an image button; the line is the command chip
// (`/adjust ▾`) and the instruction with inline `#` masks; the foot is
// "/ Commands", "# Context", the mic, "⌘ Return to send" and a round Send.
// Typing `#` opens the "Add context" card listing this photo's masks.
//
// Send is ALWAYS a pipeline run, never a model call from the page: a
// `photo-adjust` run (usePhotoAssistantRun) turns the instruction, the masks
// it references and the ops on screen into proposed ops, checked on the
// platform against the allowed kinds and bounds. The proposal lands in the
// editor as a preview (`edit.propose`) — the canvas shows it, the right panel
// marks what changed and offers Keep / Discard. Nothing is saved here.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, DropdownMenu, ChevronIcon, IconButton, ImageIcon, PeopleIcon, PersonIcon } from '@connorhoehn/ui-components';
import { ComposerDockPlacementContext, DictationButton, FloatingComposerDock } from '@connorhoehn/ui-components/doc-editor';
import {
  RichChatComposer,
  type ComposedMessage,
  type ComposerCommand,
  type ComposerStatus,
  type DocumentCandidate,
  type RichChatComposerHandle,
} from '@connorhoehn/ui-components/social/rich-composer';
import type { PhotoEditOp, PhotoMask } from '@connorhoehn/ui-components/photo-editor';
import { useTranscribeControl } from '../../hooks/useTranscribeControl';
import { usePhotoAssistantRun, type UsePhotoAssistantRunReturn } from '../../hooks/usePhotoAssistantRun';

/** What the dock needs from the page's one `usePhotoEdit`. */
export interface PhotoAssistantEdit {
  original: { fileId: string; name: string } | null;
  effective: PhotoEditOp[];
  masks: PhotoMask[];
  propose: (ops: PhotoEditOp[], meta?: { source?: 'user' | 'assistant'; summary?: string; runId?: string }) => void;
}

/** The editor's commands. Only /adjust has a pipeline today; the rest say so. */
export const PHOTO_COMMANDS: ComposerCommand[] = [
  { trigger: '/adjust', label: 'Adjust light and color', hint: 'Proposes Light and Color changes you keep or discard' },
  { trigger: '/crop', label: 'Crop and straighten', hint: 'Not wired to a pipeline yet — use Crop & Straighten', disabled: true },
  { trigger: '/heal', label: 'Heal a spot', hint: 'Not wired to a pipeline yet — use Healing', disabled: true },
  { trigger: '/mask', label: 'Make a mask', hint: 'Not wired to a pipeline yet — use Masks', disabled: true },
  { trigger: '/pick', label: 'Flag as a pick', hint: 'Not wired to a pipeline yet — press P', disabled: true },
];

const MASK_GROUP = 'Masks in this photo';
const PHOTO_REF_ID = 'this-photo';

function maskHint(mask: PhotoMask): string {
  if (mask.kind === 'people') return mask.subjects ? `${mask.subjects} subjects` : 'People mask';
  if (mask.kind === 'subject') return 'Subject mask';
  if (mask.kind === 'sky') return 'Sky mask';
  return 'Brush mask';
}

/** `/adjust Lift the shadows…` → `{ command: 'adjust', instruction: 'Lift the shadows…' }`. */
export function parsePhotoCommand(text: string): { command: string | null; instruction: string } {
  // The docked card is in Agent mode, which sends with an `/agent ` prefix for
  // the chat's router; this composer has no router, so it is dropped.
  const trimmed = text.trim().replace(/^\/agent\s+/i, '');
  const m = /^\/([a-z]+)\b\s*/i.exec(trimmed);
  if (!m) return { command: null, instruction: trimmed };
  return { command: m[1]!.toLowerCase(), instruction: trimmed.slice(m[0].length).trim() };
}

export function photoAssistantStatus(run: Pick<UsePhotoAssistantRunReturn, 'phase' | 'error' | 'result' | 'runId'>, notice: string | null, openRun: (runId: string) => void): ComposerStatus | null {
  if (notice) return { text: notice, tone: 'warning', 'data-testid': 'photo-assistant-status' };
  const action = run.runId ? { label: 'View run', onSelect: () => openRun(run.runId!), 'data-testid': 'photo-assistant-view-run' } : undefined;
  if (run.phase === 'starting') return { text: 'Starting the photo-adjust pipeline…', tone: 'info', 'data-testid': 'photo-assistant-status' };
  if (run.phase === 'running') return { text: 'photo-adjust is proposing changes…', tone: 'info', ...(action ? { action } : {}), 'data-testid': 'photo-assistant-status' };
  if (run.phase === 'failed') return { text: run.error ?? 'The run failed.', tone: 'danger', ...(action ? { action } : {}), 'data-testid': 'photo-assistant-status' };
  if (run.phase === 'done' && run.result) {
    const n = run.result.changes.length;
    return { text: `Preview · ${n} suggested ${n === 1 ? 'change' : 'changes'}${run.result.summary ? ` — ${run.result.summary.replace(/[.\s]+$/, '')}` : ''}. Keep or discard on the right.`, tone: 'success', ...(action ? { action } : {}), 'data-testid': 'photo-assistant-status' };
  }
  return null;
}

export interface PhotoAssistantComposerDockProps {
  edit: PhotoAssistantEdit;
  /** Opens a run on the Runs page. */
  onOpenRun?: (runId: string) => void;
  /** Tests inject the run. */
  run?: UsePhotoAssistantRunReturn;
  className?: string;
}

export function PhotoAssistantComposerDock({ edit, onOpenRun, run: injected, className }: PhotoAssistantComposerDockProps) {
  const own = usePhotoAssistantRun();
  const run = injected ?? own;
  const composerRef = useRef<RichChatComposerHandle | null>(null);
  const [photoInContext, setPhotoInContext] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  const onText = useCallback((text: string) => composerRef.current?.insertText(text), []);
  const transcribe = useTranscribeControl({ onText });
  const stopRef = useRef(transcribe.stop);
  stopRef.current = transcribe.stop;
  useEffect(() => () => stopRef.current(), []);

  // A finished run's proposal goes to the editor ONCE, as a preview.
  const applied = useRef<string | null>(null);
  const { propose } = edit;
  useEffect(() => {
    const r = run.result;
    if (run.phase !== 'done' || !r || applied.current === r.runId) return;
    applied.current = r.runId;
    propose(r.proposedOps, { source: 'assistant', summary: r.summary, runId: r.runId });
  }, [run.phase, run.result, propose]);

  // Leaving the photo drops the last run's line: it was about that photo.
  const fileId = edit.original?.fileId ?? null;
  const { reset } = run;
  useEffect(() => { reset(); setNotice(null); setPhotoInContext(true); }, [fileId, reset]);

  const masksRef = useRef(edit.masks);
  masksRef.current = edit.masks;
  const searchContext = useCallback((query: string): DocumentCandidate[] => {
    const q = query.trim().toLowerCase();
    return masksRef.current
      .filter((m) => !q || m.label.toLowerCase().includes(q) || m.kind.includes(q))
      .map((m) => ({
        id: m.maskId,
        label: m.label,
        hint: maskHint(m),
        group: MASK_GROUP,
        glyph: m.kind === 'people' ? <PeopleIcon size={22} /> : <PersonIcon size={22} />,
      }));
  }, []);

  const onSend = useCallback(async (message: ComposedMessage): Promise<boolean> => {
    setNotice(null);
    const { command, instruction } = parsePhotoCommand(message.text);
    const cmd = command ?? 'adjust';
    const known = PHOTO_COMMANDS.find((c) => c.trigger === `/${cmd}`);
    if (!known) { setNotice(`/${cmd} is not a photo command — try /adjust.`); return false; }
    if (known.disabled) { setNotice(`${known.trigger}: ${known.hint}`); return false; }
    if (!instruction) { setNotice('Say what to change after /adjust.'); return false; }
    if (!edit.original) { setNotice('The photo is still loading.'); return false; }
    if (!photoInContext) { setNotice('The assistant edits this photo — add “This photo” back to send.'); return false; }
    const maskIds = new Set(edit.masks.map((m) => m.maskId));
    const referencedMaskIds = (message.documents ?? []).map((d) => d.id).filter((id) => maskIds.has(id));
    const id = await run.start({
      fileId: edit.original.fileId,
      instruction,
      command: cmd,
      masks: edit.masks,
      referencedMaskIds,
      currentOps: edit.effective,
    });
    return id !== null;
  }, [edit.original, edit.masks, edit.effective, photoInContext, run]);

  const openRun = useCallback((runId: string) => onOpenRun?.(runId), [onOpenRun]);
  const status = photoAssistantStatus(run, notice, openRun);
  const busy = run.phase === 'starting' || run.phase === 'running';

  const references = useMemo(() => (photoInContext ? [{ id: PHOTO_REF_ID, label: 'This photo', title: edit.original?.name ?? 'This photo' }] : []), [photoInContext, edit.original?.name]);

  const modeSelect = (
    <DropdownMenu
      trigger={<span className="inline-flex items-center gap-2">Assistant<ChevronIcon size={14} aria-hidden="true" /></span>}
      triggerLabel="Composer mode: Assistant"
      triggerTestId="photo-composer-mode"
      triggerClassName="h-7 rounded-md border border-border bg-surface-inset px-2.5 text-sm font-medium text-text-primary"
      align="start"
      sections={[{
        items: [{ label: 'Assistant', description: 'Proposes changes through the photo-adjust pipeline; you keep or discard them', active: true, onSelect: () => composerRef.current?.focus() }],
      }]}
    />
  );

  return (
    <ComposerDockPlacementContext.Provider value="pinned">
      <FloatingComposerDock
        label="Photo assistant"
        {...(className ? { className } : {})}
        data-testid="photo-composer-dock"
        composer={(
          <RichChatComposer
            ref={composerRef}
            onSend={onSend}
            mode="agent"
            onModeChange={() => { /* one mode: Send starts a photo-adjust run */ }}
            modeControl="menu"
            toolbar="prompt"
            hideModeMenu
            backdropTone="none"
            layout="auto"
            working={busy}
            status={status}
            sendShortcut="mod-enter"
            modeRowStart={modeSelect}
            references={references}
            onRemoveReference={() => setPhotoInContext(false)}
            {...(!photoInContext ? { referencesAction: <Button variant="ghost" size="sm" onClick={() => setPhotoInContext(true)} data-testid="photo-composer-add-photo">+ This photo</Button> } : {})}
            modeRowEnd={(
              <IconButton
                size="sm"
                aria-label="Add a mask as context"
                title="Add a mask as context"
                onClick={() => composerRef.current?.insertText('#')}
                data-testid="photo-composer-image"
              >
                <ImageIcon size={18} />
              </IconButton>
            )}
            commands={PHOTO_COMMANDS}
            onSearchDocuments={searchContext}
            documentMenu={{ title: 'Add context', emptyLabel: edit.masks.length ? 'No mask matches' : 'This photo has no masks yet — add one in Masks' }}
            defaultCommand="/adjust"
            modePlaceholders={{ chat: '', agent: 'Describe the change — # adds a mask', terminal: '' }}
            submitLabel="Send"
            allowAttachments={false}
            toolbarExtras={(
              <DictationButton
                state={transcribe.state}
                micActive={transcribe.micActive}
                {...(!transcribe.connected && transcribe.supported ? { unavailableReason: 'Dictation needs you signed in and connected' } : {})}
                onStart={transcribe.start}
                onStop={transcribe.stop}
                data-testid="photo-composer-mic"
              />
            )}
            data-testid="photo-composer"
          />
        )}
      />
    </ComposerDockPlacementContext.Provider>
  );
}

export default PhotoAssistantComposerDock;
