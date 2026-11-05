// The document head's ⋯ file menu (the Documents mockup, 2026-09-24):
//
//   Rename… · Move to… · Make a copy…
//   Copy link
//   Create from this… › (Presentation… · Summary… · Action list… | Choose template…)
//   Run workflow… · Save as template…
//   Download as… › · Print… ⌘P
//   Move to trash
//
// Every row is a real path, never a side channel:
//   - Rename      the page's own rename (`updateMeta({ title })`).
//   - Move to…    the Documents folders tree → the folder store's move.
//   - Make a copy the gateway's `copyDocument` (server-side CRDT clone), filed
//                 in the same folder, then opened.
//   - Copy link   the document URL to the clipboard.
//   - Create from this › Presentation / Summary / Action list: a NEW document
//                 plus a RUN DRAFT on it naming this page as its source
//                 (`presentation-deck` / `document-summary` /
//                 `document-action-list`), opened with its Run draft pane —
//                 Prepare run and Dispatch go through the model gate like any
//                 other draft. This page is only ever read.
//   - Choose template… the `document-transform` pipeline into the chosen type.
//   - Run workflow… the pipeline catalog → the page's composer, chip set.
//   - Save as template… a document type named by the person, its fields the
//                 page's section headings.
//   - Download / Print the page's own exports.
//   - Move to trash  SOFT: the folder store's trash flag, confirmed in-page,
//                 with Undo; Restore lives in the Documents panel's Trash.
//
// Access: the page decides `canEdit` (owner/editor, not locked); reads —
// copy, link, create-from, download, print — need only that the page is open.

import { useCallback, useMemo, useState, type ReactElement } from 'react';
import {
  ConfirmDialog,
  Input,
  PickerDialog,
  useToastOptional,
  type PickerDialogOption,
} from '@connorhoehn/ui-components/shared';
import type { DocumentFileActions } from '@connorhoehn/ui-components/doc-editor';
import { usePipelineCatalog, putRunDraft } from '@connorhoehn/realtime-modules/client';
import { useNavigateOptional } from '../../hooks/useNavigateOptional';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { useDocumentTypes } from '../../hooks/useDocumentTypes';
import { makeEmptyField, type DocumentType } from '../../types/documentType';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { workflowChoices, type WorkflowChoice } from '../../chat/commands/workflowCommand';
import { useDocumentsTransport } from './brief/useBriefSections';
import { useDocumentAsideOptional } from './explorer/documentAside';
import { createPresentationRow, presentationOpenPath } from './useCreatePresentation';
import type { DocumentExportFormat } from './useDocumentActions';
import type { DocumentInfo } from '../../hooks/useDocuments';

/** The Run draft pane's panel id (useDocumentComposer's). */
const RUN_DRAFT_PANEL_ID = 'run-draft';

export const CREATE_FROM_PIPELINES = {
  presentation: 'presentation-deck',
  summary: 'document-summary',
  actionList: 'document-action-list',
} as const;

export interface UseDocumentFileMenuInput {
  documentId: string;
  title: string;
  /** The page's type name, when it has one (the template picker leaves it out). */
  typeName?: string;
  icon?: string;
  /** A page (canvas) or a diagram — decides which rows exist. */
  kind: 'page' | 'diagram' | 'legacy';
  /** Owner or editor, and not locked by the lifecycle. */
  canEdit: boolean;
  /** Why not, for the tooltip. */
  readOnlyReason: string;
  idToken: string | null;
  onRename?: (title: string) => void;
  onExport: (format: DocumentExportFormat) => void;
  /** The page composer takes the workflow (chip in the draft). */
  onRunWorkflow?: (choice: WorkflowChoice) => void;
  /** Runs the transform into a type (the page's existing pipeline path). */
  onTransform?: (type: DocumentType) => void;
  /** The page as markdown — Save as template reads its headings. */
  getMarkdown?: () => string;
}

type Dialog = null | 'rename' | 'move' | 'workflow' | 'template' | 'save-template' | 'trash';

function newDraftId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** Section headings (## / ###) of a page's markdown, in order, deduped — a template's fields. */
export function headingsOf(markdown: string): string[] {
  const out: string[] = [];
  for (const line of markdown.split('\n')) {
    const m = /^#{2,3}\s+(.+?)\s*#*$/.exec(line.trim());
    const name = m?.[1]?.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out.slice(0, 40);
}

export function documentUrl(documentId: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/documents/${encodeURIComponent(documentId)}`;
}

export function useDocumentFileMenu(input: UseDocumentFileMenuInput): { fileActions: DocumentFileActions; dialogs: ReactElement } {
  const { documentId, title, typeName, icon, kind, canEdit, readOnlyReason, idToken, onRename, onExport, onRunWorkflow, onTransform, getMarkdown } = input;
  const domain = useDocumentsDomainOptional();
  const { toast } = useToastOptional() ?? {};
  const navigate = useNavigateOptional();
  const aside = useDocumentAsideOptional();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const folders = domain?.folders ?? null;
  const label = title.trim() || 'Untitled';

  const open = useCallback((doc: Pick<DocumentInfo, 'id' | 'type'>, withRunDraft = false) => {
    if (withRunDraft) aside?.open(RUN_DRAFT_PANEL_ID);
    const q = doc.type ? `?type=${encodeURIComponent(doc.type)}` : '';
    navigate(`/documents/${encodeURIComponent(doc.id)}${q}`);
  }, [aside, navigate]);

  const fail = useCallback((what: string, err: unknown) => {
    toast?.(`${what} — ${err instanceof Error && err.message ? err.message : 'no answer from the server'}.`, { type: 'error' });
  }, [toast]);

  // ── Create from this › — a new document and a run draft reading this one ──
  const createFrom = useCallback(async (which: keyof typeof CREATE_FROM_PIPELINES) => {
    if (!idToken || !domain) return;
    setBusy(true);
    const pipelineId = CREATE_FROM_PIPELINES[which];
    const words = which === 'presentation' ? 'Presentation' : which === 'summary' ? 'Summary' : 'Action items';
    try {
      const target: DocumentInfo = which === 'presentation'
        ? await createPresentationRow({ createDocument: domain.createDocument }, `${label} — ${words}`)
        : await new Promise<DocumentInfo>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('the new page was not created in time')), 15_000);
          domain.createDocument({
            title: `${label} — ${words}`,
            type: 'page',
            shape: 'page',
            // Empty: the run is about to write it.
            bodyless: true,
            open: false,
            onCreated: (doc) => { clearTimeout(timer); resolve(doc); },
          });
        });
      // Filed beside its source, as a copy is.
      const folderId = folders?.folderOf(documentId) ?? null;
      if (folderId && folders) void folders.moveDocument(target.id, folderId);
      await putRunDraft(PLATFORM_API_URL, idToken, target.id, newDraftId(), {
        pipelineId,
        instruction: which === 'presentation'
          ? `A presentation of “${label}”.`
          : which === 'summary' ? `Summarize “${label}”.` : `List the action items in “${label}”.`,
        sources: [{ kind: 'document' as const, id: documentId }],
      });
      toast?.(`${words} draft ready — review it and press Prepare run. “${label}” is not changed.`, { type: 'success' });
      if (which === 'presentation') {
        aside?.open(RUN_DRAFT_PANEL_ID);
        navigate(presentationOpenPath(target.id, typeof window !== 'undefined' ? window.location.search : ''));
      } else {
        open({ id: target.id, type: target.type ?? 'page' }, true);
      }
    } catch (err) {
      fail(`Could not start the ${words.toLowerCase()}`, err);
    } finally {
      setBusy(false);
    }
  }, [idToken, domain, label, documentId, folders, toast, aside, navigate, open, fail]);

  // ── Make a copy ────────────────────────────────────────────────────────────
  const copy = useCallback(async () => {
    if (!domain?.copyDocument) return;
    setBusy(true);
    try {
      const doc = await domain.copyDocument(documentId);
      const folderId = folders?.folderOf(documentId) ?? null;
      if (folderId && folders) await folders.moveDocument(doc.id, folderId);
      toast?.(`Made “${doc.title}”.`, { type: 'success' });
      open(doc);
    } catch (err) {
      fail('Could not copy the document', err);
    } finally {
      setBusy(false);
    }
  }, [domain, documentId, folders, toast, open, fail]);

  // ── Move to trash (soft) ───────────────────────────────────────────────────
  const trash = useCallback(async () => {
    if (!folders) return;
    setDialog(null);
    const r = await folders.trashDocuments([documentId]);
    if (!r.ok) { toast?.(`Could not move “${label}” to the trash — ${r.message ?? r.code ?? 'refused'}.`, { type: 'error' }); return; }
    toast?.(`Moved “${label}” to the trash.`, {
      type: 'success',
      durationMs: 8000,
      actionLabel: 'Undo',
      onAction: () => {
        void folders.restoreDocuments([documentId]).then((back) => {
          if (back.ok) toast?.(`Restored “${label}”.`, { type: 'success' });
          else toast?.(`Could not restore “${label}” — ${back.message ?? back.code ?? 'refused'}.`, { type: 'error' });
        });
      },
    });
    navigate('/documents');
  }, [folders, documentId, label, toast, navigate]);

  const copyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(documentUrl(documentId));
      toast?.('Link copied', { type: 'success' });
    } catch {
      toast?.('Could not copy the link', { type: 'error' });
    }
  }, [documentId, toast]);

  // ── The rows ───────────────────────────────────────────────────────────────
  const signedOut = idToken ? undefined : 'Sign in to start a run.';
  const editReason = canEdit ? undefined : readOnlyReason;
  const page = kind === 'page';
  const fileActions = useMemo<DocumentFileActions>(() => {
    const act = (onSelect: () => void, reason?: string) => ({ onSelect, ...(reason ? { disabledReason: reason } : {}) });
    const busyReason = busy ? 'Working on the last one…' : undefined;
    return {
      ...(onRename ? { rename: act(() => { setNameDraft(label); setDialog('rename'); }, editReason) } : {}),
      move: act(() => setDialog('move'), editReason ?? (folders ? undefined : 'Folders are not available here.')),
      copy: act(() => void copy(), busyReason ?? (domain?.copyDocument ? undefined : 'Copying is not available here.')),
      copyLink: act(() => void copyLink()),
      ...(page ? {
        createFrom: {
          presentation: act(() => void createFrom('presentation'), signedOut ?? busyReason),
          summary: act(() => void createFrom('summary'), signedOut ?? busyReason),
          actionList: act(() => void createFrom('actionList'), signedOut ?? busyReason),
          ...(onTransform ? { chooseTemplate: act(() => setDialog('template'), signedOut) } : {}),
        },
      } : {}),
      ...(onRunWorkflow ? { runWorkflow: act(() => setDialog('workflow'), signedOut) } : {}),
      ...(page && getMarkdown ? { saveAsTemplate: act(() => { setNameDraft(label); setDialog('save-template'); }, signedOut) } : {}),
      downloads: [
        { id: 'markdown', label: 'Markdown (.md)', onSelect: () => onExport('markdown') },
        { id: 'pdf', label: 'PDF (.pdf)', onSelect: () => onExport('pdf') },
        { id: 'json', label: 'JSON (.json)', onSelect: () => onExport('json') },
      ],
      print: act(() => onExport('print')),
      trash: act(() => setDialog('trash'), editReason ?? (folders ? undefined : 'The trash is not available here.')),
    };
  }, [onRename, label, editReason, folders, copy, busy, domain?.copyDocument, copyLink, page, createFrom, signedOut, onTransform, onRunWorkflow, getMarkdown, onExport]);

  // ── The dialogs ────────────────────────────────────────────────────────────
  const folderOptions = useMemo<PickerDialogOption[]>(() => {
    if (dialog !== 'move' || !folders) return [];
    const current = folders.folderOf(documentId);
    const out: PickerDialogOption[] = [{ id: '__unfiled__', label: 'Unfiled', description: 'Out of every folder', ...(current ? {} : { disabled: true, disabledReason: 'It is not in a folder now' }) }];
    const walk = (nodes: typeof folders.tree) => {
      for (const n of nodes) {
        out.push({ id: n.id, label: n.name, depth: n.depth, ...(n.id === current ? { disabled: true, disabledReason: 'It is in this folder now' } : {}) });
        walk(n.children);
      }
    };
    walk(folders.tree);
    return out;
  }, [dialog, folders, documentId]);

  const commitRename = () => {
    const next = nameDraft.trim();
    setDialog(null);
    if (next && next !== title) onRename?.(next);
  };

  const dialogs = (
    <>
      <ConfirmDialog
        open={dialog === 'rename'}
        title="Rename"
        confirmLabel="Rename"
        confirmDisabled={!nameDraft.trim() || nameDraft.trim() === title}
        onConfirm={commitRename}
        onCancel={() => setDialog(null)}
      >
        <Input
          autoFocus
          aria-label="New name"
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitRename(); } }}
          data-testid="document-rename-input"
        />
      </ConfirmDialog>
      <PickerDialog
        open={dialog === 'move'}
        title={`Move “${label}” to`}
        confirmLabel="Move"
        options={folderOptions}
        loading={!!folders?.loading}
        emptyText="There are no folders yet — make one in the Documents panel."
        onCancel={() => setDialog(null)}
        onPick={(id) => {
          setDialog(null);
          if (!folders) return;
          const folderId = id === '__unfiled__' ? null : id;
          void folders.moveDocument(documentId, folderId).then((r) => {
            const where = folderId ? findName(folders.tree, folderId) : 'Unfiled';
            if (r.ok) toast?.(`Moved to ${where}.`, { type: 'success' });
            else toast?.(`Could not move it — ${r.message ?? r.code ?? 'refused'}.`, { type: 'error' });
          });
        }}
        data-testid="document-move-picker"
      />
      {dialog === 'workflow' && onRunWorkflow && (
        <WorkflowPicker
          idToken={idToken}
          fileKind={kind === 'diagram' ? 'diagram' : 'page'}
          onCancel={() => setDialog(null)}
          onPick={(choice) => { setDialog(null); onRunWorkflow(choice); }}
        />
      )}
      {dialog === 'template' && onTransform && (
        <TemplatePicker
          idToken={idToken}
          exclude={typeName}
          sourceLabel={label}
          onCancel={() => setDialog(null)}
          onPick={(type) => { setDialog(null); onTransform(type); }}
        />
      )}
      {dialog === 'save-template' && getMarkdown && (
        <SaveAsTemplate
          idToken={idToken}
          initialName={nameDraft}
          icon={icon}
          sourceLabel={label}
          getMarkdown={getMarkdown}
          onDone={() => setDialog(null)}
        />
      )}
      <ConfirmDialog
        open={dialog === 'trash'}
        tone="destructive"
        title={`Move “${label}” to the trash?`}
        body="It leaves the Documents list for everyone. Nothing is deleted: restore it from Trash in the Documents panel, or with Undo."
        confirmLabel="Move to trash"
        onConfirm={() => void trash()}
        onCancel={() => setDialog(null)}
      />
    </>
  );

  return { fileActions, dialogs };
}

function findName(tree: ReadonlyArray<{ id: string; name: string; children: ReadonlyArray<unknown> }>, id: string): string {
  for (const n of tree) {
    if (n.id === id) return `“${n.name}”`;
    const inner = findName(n.children as typeof tree, id);
    if (inner !== 'the folder') return inner;
  }
  return 'the folder';
}

/** The pipeline catalog as a picker; the choice goes to the page's composer. */
function WorkflowPicker({ idToken, fileKind, onPick, onCancel }: { idToken: string | null; fileKind: 'page' | 'diagram'; onPick: (choice: WorkflowChoice) => void; onCancel: () => void }) {
  const transport = useDocumentsTransport();
  const catalog = usePipelineCatalog({ apiBaseUrl: PLATFORM_API_URL, idToken, transport, enabled: true });
  const choices = useMemo(() => workflowChoices(catalog.summaries, fileKind), [catalog.summaries, fileKind]);
  return (
    <PickerDialog
      open
      title="Run a workflow on this page"
      body="Pick a pipeline; it goes into the composer below, where you say what it should do and prepare the run."
      confirmLabel="Use"
      options={choices.map((c) => ({ id: c.id, label: c.label, ...(c.hint ? { description: c.hint } : {}) }))}
      loading={catalog.loading}
      emptyText={catalog.error ? `Pipelines unavailable — ${catalog.error}` : 'No pipelines yet.'}
      searchPlaceholder="Search pipelines…"
      onCancel={onCancel}
      onPick={(id) => { const choice = choices.find((c) => c.id === id); if (choice) onPick(choice); }}
      data-testid="document-workflow-picker"
    />
  );
}

/** Templates (document types) as a picker; the choice runs the transform. */
function TemplatePicker({ idToken, exclude, sourceLabel, onPick, onCancel }: { idToken: string | null; exclude?: string; sourceLabel: string; onPick: (type: DocumentType) => void; onCancel: () => void }) {
  const { types, loading, error } = useDocumentTypes({ idToken });
  const shown = types.filter((t) => t.name !== exclude);
  return (
    <PickerDialog
      open
      title="Create from a template"
      body={`A new document under the template’s fields, built from “${sourceLabel}” by the transform pipeline. This one is not changed.`}
      confirmLabel="Create"
      options={shown.map((t) => ({ id: t.id, label: `${t.icon} ${t.name}`, ...(t.description ? { description: t.description } : {}) }))}
      loading={loading && shown.length === 0}
      emptyText={error ? `Templates unavailable — ${error}` : 'No templates yet — save one with “Save as template…”.'}
      searchPlaceholder="Search templates…"
      onCancel={onCancel}
      onPick={(id) => { const t = shown.find((x) => x.id === id); if (t) onPick(t); }}
      data-testid="document-template-picker"
    />
  );
}

/** Names the new template and saves it: one rich-text field per section heading. */
function SaveAsTemplate({ idToken, initialName, icon, sourceLabel, getMarkdown, onDone }: { idToken: string | null; initialName: string; icon?: string; sourceLabel: string; getMarkdown: () => string; onDone: () => void }) {
  const { createType } = useDocumentTypes({ idToken });
  const { toast } = useToastOptional() ?? {};
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    const headings = headingsOf(getMarkdown());
    const fields = (headings.length ? headings : ['Body']).map((heading) => ({ ...makeEmptyField('rich-text'), name: heading }));
    const outcome = await createType({ name: trimmed, description: `Saved from “${sourceLabel}”.`, icon: icon || '📄', fields });
    setSaving(false);
    onDone();
    if (outcome.status === 'synced') toast?.(`Saved the template “${trimmed}” (${fields.length} section${fields.length === 1 ? '' : 's'}).`, { type: 'success' });
    else if (outcome.status === 'offline') toast?.(`Saved “${trimmed}” on this browser only — the server could not be reached (${outcome.error}).`, { type: 'warning' });
    else toast?.(`The template was not saved — ${outcome.error}.`, { type: 'error' });
  };
  return (
    <ConfirmDialog
      open
      title="Save as template"
      body="Its sections become the template’s fields; a document made from it starts with them."
      confirmLabel={saving ? 'Saving…' : 'Save template'}
      confirmDisabled={!name.trim() || saving}
      onConfirm={() => void save()}
      onCancel={onDone}
    >
      <Input
        autoFocus
        aria-label="Template name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }}
        data-testid="document-template-name-input"
      />
    </ConfirmDialog>
  );
}
