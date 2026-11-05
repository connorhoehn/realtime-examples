// frontend/src/components/doc-editor/editorShellBinding.ts
//
// The contract between the Documents route (WS1) and the two editor surfaces
// that render inside the library `EditorShell`: the page editor (WS2,
// `DocumentEditorPage`) and the presentation editor (WS3,
// `PresentationDocumentPage` / `PresentationEditorPage`).
//
// ## Who owns what
//
// The ROUTE (`DocumentEditorRoute` in app/App.tsx) knows things neither page
// should re-derive: where the file sits (breadcrumbs), what it is called and
// how to rename it, what kind of file it is, who is in it, which shell tab the
// URL names. It publishes them here as `binding.shell`.
//
// The PAGE owns its surface and the slots only it can fill — the toolbar, the
// floating composer dock, head actions, the save state, a status pill — and
// what each non-Editor tab shows. Adopting the shell is therefore:
//
//   const binding = useEditorShellBinding();
//   ...
//   <EditorShell
//     {...binding?.shell}          // crumbs, title, rename, kind, people, tabs
//     title={binding?.shell.title ?? fallbackTitle}
//     saveState={saveState}
//     statusPill={<StatusPill … />}
//     headActions={…}
//     toolbar={binding?.activeTab === 'editor' ? <DocumentToolbar … /> : undefined}
//     footer={binding?.activeTab === 'editor' ? <FloatingComposerDock … /> : undefined}
//   >
//     {binding?.activeTab === 'versions' ? <VersionHistoryPanel … /> : surface}
//   </EditorShell>
//
// A page rendered outside the route (a test, an embed) gets `null` and keeps
// its own chrome.
//
// ## The workbench
//
// The right-hand `Workbench` is NOT inside `EditorShell`: it lives in the
// explorer's `ContextColumn`, one level up, so it survives switching between a
// page and a deck (§3.6 of REVIEW.md — no second right rail). The page talks to
// it through two calls on the binding:
//
//   openWorkbench('details')      open the column on the workbench, on a tab
//   reportTask(task | null)       the agent task this tab is running on the
//                                 file (WS4's `useDocumentTask`), shown as the
//                                 workbench's task card
//
// Both go through a tiny external store the explorer owns, NOT React state on
// the route: a page reporting its task on every render must not re-render the
// route that renders the page (that is a loop), and the workbench sits in a
// different subtree anyway.
//
// A deck's revise progress does NOT need `reportTask`: the workbench already
// listens to `pipeline:run:deck-revise:<id>` itself (`useDeckReviseStatus`),
// which also shows another tab's or another person's revise. `reportTask`
// wins when both exist, because this tab knows the instruction.

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { DEFAULT_EDITOR_SHELL_TABS, type EditorShellProps, type EditorShellTab } from '@connorhoehn/ui-components/doc-editor';
import type {
  AgentTaskStatus,
  BreadcrumbItem,
  FileKind,
  PresenceUser,
} from '@connorhoehn/ui-components/shared';
import type { WorkPerson } from '@connorhoehn/ui-components/shared';
import { useDocumentsDomainOptional } from '../../providers/DocumentsDomainProvider';
import { useOptionalIdentity } from '../../contexts/IdentityContext';
import { useCarryDevIdentity } from '../../utils/devIdentityLink';
import { useDocumentAsideOptional } from './explorer/documentAside';
import type { DocumentInfo } from './DocumentListPage';
import { usePeopleDirectory } from '../../hooks/usePeopleDirectory';
import { useDocumentFolders, useDocumentWork, type DocumentFolder, type UseDocumentWorkResult } from '@connorhoehn/realtime-modules/client';
import { PLATFORM_API_URL } from '../../utils/platformApi';
import { useDocumentsSessionEpoch, useDocumentsTransport } from './brief/useBriefSections';

const EMPTY_FOLDERS: DocumentFolder[] = [];

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

/**
 * The shell's tabs, in the URL as `?tab=`. Absent means `editor`, except on a
 * tracked work item, where it means `brief` (PLAN §1.5: Brief is the default
 * there, so the Editor tab is written out as `?tab=editor`).
 */
export type EditorShellTabId = 'brief' | 'editor' | 'comments' | 'versions' | 'history';
export const EDITOR_SHELL_TAB_IDS: readonly EditorShellTabId[] = ['brief', 'editor', 'comments', 'versions', 'history'];

export function parseEditorShellTab(value: string | null | undefined): EditorShellTabId {
  return EDITOR_SHELL_TAB_IDS.includes(value as EditorShellTabId) ? (value as EditorShellTabId) : 'editor';
}

/**
 * The tab the URL names for THIS document. `brief` exists only on a tracked
 * page or diagram; anywhere else it reads as the editor, so a stale link never
 * lands on a tab the surface does not draw.
 */
export function resolveEditorShellTab(value: string | null | undefined, opts: { tracked: boolean; kind: FileKind }): EditorShellTabId {
  const briefable = opts.tracked && opts.kind !== 'presentation';
  if (value == null || value === '') return briefable ? 'brief' : 'editor';
  const tab = parseEditorShellTab(value);
  return tab === 'brief' && !briefable ? 'editor' : tab;
}

/**
 * The page's tab row. An untracked document keeps the folders mockup's set —
 * Editor · Comments n · Versions · History (R3.4). A tracked work item gets the
 * detail mockup's — Brief · Page · Discussion n · Versions · Activity — where the
 * editor tab is named by kind and Comments/History are the same panes renamed.
 */
export function documentShellTabs(opts: { tracked: boolean; kind: FileKind; openComments?: number; activeTab?: EditorShellTabId }): EditorShellTab[] {
  const count = opts.openComments && opts.openComments > 0 ? { count: opts.openComments } : {};
  if (!opts.tracked || opts.kind === 'presentation') {
    return DEFAULT_EDITOR_SHELL_TABS.map((t) => (t.id === 'comments' ? { ...t, ...count } : { ...t }));
  }
  // The Work mockup's row is Brief · Discussion n · Activity. The page (or
  // diagram) and its versions open from ⋯, and their tab joins the row only
  // while it is the one showing — so the row never highlights a tab that is
  // not the content below it.
  const editorLabel = opts.kind === 'diagram' ? 'Diagram' : 'Page';
  return [
    { id: 'brief', label: 'Brief' },
    ...(opts.activeTab === 'editor' ? [{ id: 'editor', label: editorLabel }] : []),
    { id: 'comments', label: 'Discussion', ...count },
    ...(opts.activeTab === 'versions' ? [{ id: 'versions', label: 'Versions' }] : []),
    { id: 'history', label: 'Activity' },
  ];
}

/** A work item's type as its crumb-line chip: "story" → "Story". */
export function workItemTypeLabel(type: string | undefined | null): string | undefined {
  const t = type?.trim();
  if (!t) return undefined;
  return t.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** A short, copyable key for a work item: the first block of its id ("25c9b3fa"). */
export function workItemKey(documentId: string): string {
  return documentId.split('-')[0] || documentId;
}

/** The workbench's tabs. */
export type WorkbenchTabId = 'comments' | 'activity' | 'details';

/** The `ContextColumn` panel id the workbench is registered under. */
export const WORKBENCH_PANEL_ID = 'workbench';

// ---------------------------------------------------------------------------
// File kind
// ---------------------------------------------------------------------------

/**
 * What a document record IS, as the explorer, the shell and the workbench
 * draw it. One `documents` table with a `type` field; only `presentation` is a
 * different surface (a DeckSpec, not a CRDT page). Every other type — "Bug
 * Report", "Retrospective", untyped — is a page.
 */
export function fileKindOf(type: string | null | undefined): FileKind {
  if (type === 'presentation') return 'presentation';
  // The New Document modal files a whiteboard under the "Diagram" type.
  if (type?.trim().toLowerCase() === 'diagram') return 'diagram';
  return 'page';
}

// ---------------------------------------------------------------------------
// Agent task (WS4 fills this in)
// ---------------------------------------------------------------------------

export interface DocumentTaskReport {
  /** "Tighten the bullets on slide 2". */
  title: string;
  status: AgentTaskStatus;
  /** What it is doing now — "Writing the edit". Phase only; no invented percentage. */
  phase?: string;
  /** A REAL percentage when the run reports one (steps done / total). */
  percent?: number;
  /** ms since epoch. The workbench formats "Started 2m ago". */
  startedAt?: number;
  description?: string;
  /** Stops the run. Omit when it cannot be stopped — no dead button is drawn. */
  onStop?: () => void;
  /** Where "Open run" goes. Omit for none. */
  runHref?: string;
}

// ---------------------------------------------------------------------------
// The workbench store (owned by DocumentExplorer)
// ---------------------------------------------------------------------------

/** A reported task as the workbench stores it: the handler is kept aside, see `stop`. */
export type StoredDocumentTask = Omit<DocumentTaskReport, 'onStop'> & { canStop: boolean };

/** What the page says the file IS once its body loads — the list record cannot tell. */
export interface ReportedFileKind {
  kind: FileKind;
  /** A finer name for the Details tab — "Sectioned document (legacy)", "Excalidraw diagram". */
  label?: string;
}

export interface WorkbenchState {
  tab: WorkbenchTabId;
  /** documentId → what the open page reported it is. */
  kinds: Readonly<Record<string, ReportedFileKind>>;
  /** documentId → the task a page reported for it. */
  tasks: Readonly<Record<string, StoredDocumentTask>>;
  /**
   * documentId → open (unresolved) comment threads the page holds. The folded
   * column's Comments icon carries it as a badge and the Comments tab as a
   * count, so a thread that needs someone shows while the page has the width.
   */
  openComments: Readonly<Record<string, number>>;
}

export interface WorkbenchStore {
  get(): WorkbenchState;
  subscribe(listener: () => void): () => void;
  setTab(tab: WorkbenchTabId): void;
  reportTask(documentId: string, task: DocumentTaskReport | null): void;
  /** Calls the NEWEST `onStop` the page reported — never a stale closure. */
  stop(documentId: string): void;
  reportFileKind(documentId: string, kind: ReportedFileKind | null): void;
  /** How many comment threads on the file are open. Idempotent; `null` when the page leaves. */
  reportOpenComments(documentId: string, count: number | null): void;
}

export function createWorkbenchStore(initialTab: WorkbenchTabId = 'details'): WorkbenchStore {
  let state: WorkbenchState = { tab: initialTab, tasks: {}, kinds: {}, openComments: {} };
  const listeners = new Set<() => void>();
  // Handlers change identity on every render of the page that reports them;
  // keeping them out of the snapshot is what lets `sameTask` skip a no-op
  // report without holding on to an old closure.
  const stopHandlers = new Map<string, () => void>();
  const set = (next: WorkbenchState) => {
    if (next === state) return;
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setTab(tab) {
      if (state.tab !== tab) set({ ...state, tab });
    },
    reportTask(documentId, task) {
      const current = state.tasks[documentId];
      if (!task) {
        stopHandlers.delete(documentId);
        if (!current) return;
        const { [documentId]: _gone, ...rest } = state.tasks;
        set({ ...state, tasks: rest });
        return;
      }
      const { onStop, ...rest } = task;
      if (onStop) stopHandlers.set(documentId, onStop);
      else stopHandlers.delete(documentId);
      const stored: StoredDocumentTask = { ...rest, canStop: !!onStop };
      if (current && sameTask(current, stored)) return;
      set({ ...state, tasks: { ...state.tasks, [documentId]: stored } });
    },
    stop(documentId) {
      stopHandlers.get(documentId)?.();
    },
    reportFileKind(documentId, kind) {
      const current = state.kinds[documentId];
      if (!kind) {
        if (!current) return;
        const { [documentId]: _gone, ...rest } = state.kinds;
        set({ ...state, kinds: rest });
        return;
      }
      if (current && current.kind === kind.kind && current.label === kind.label) return;
      set({ ...state, kinds: { ...state.kinds, [documentId]: kind } });
    },
    reportOpenComments(documentId, count) {
      const current = state.openComments[documentId];
      if (count == null) {
        if (current === undefined) return;
        const { [documentId]: _gone, ...rest } = state.openComments;
        set({ ...state, openComments: rest });
        return;
      }
      if (current === count) return;
      set({ ...state, openComments: { ...state.openComments, [documentId]: count } });
    },
  };
}

/** Field-wise equality, so a page may report on every render without churn. */
function sameTask(a: StoredDocumentTask, b: StoredDocumentTask): boolean {
  return a.title === b.title && a.status === b.status && a.phase === b.phase && a.percent === b.percent
    && a.startedAt === b.startedAt && a.description === b.description && a.runHref === b.runHref
    && a.canStop === b.canStop;
}

export const WorkbenchStoreContext = createContext<WorkbenchStore | null>(null);

const EMPTY_STATE: WorkbenchState = { tab: 'details', tasks: {}, kinds: {}, openComments: {} };
const noopSubscribe = () => () => {};

/** What the folded side column badges for ONE file: its task and its open comment count. */
export interface WorkbenchAttention {
  task: StoredDocumentTask | undefined;
  openComments: number | undefined;
}

/**
 * The explorer's narrow view of one file's attention. Two stable snapshots
 * (the stored task object is replaced only when a report changes it; the
 * count is a number), so the route re-renders on a real change and never on
 * the page's every task report or a workbench tab switch.
 */
export function useWorkbenchAttention(store: WorkbenchStore | null, documentId: string | null): WorkbenchAttention {
  const task = useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    () => (store && documentId ? store.get().tasks[documentId] : undefined),
    () => undefined,
  );
  const openComments = useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    () => (store && documentId ? store.get().openComments[documentId] : undefined),
    () => undefined,
  );
  return { task, openComments };
}

/** The workbench state, re-rendering on change. A default when there is no store. */
export function useWorkbenchState(store: WorkbenchStore | null): WorkbenchState {
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? store.get : () => EMPTY_STATE,
    store ? store.get : () => EMPTY_STATE,
  );
}

const EMPTY_KINDS: WorkbenchState['kinds'] = {};

/**
 * Only what the open pages reported each file IS. The map is replaced only
 * when a report changes it, so a subscriber here does not re-render when a
 * task or the workbench tab changes — the route can read it without being
 * re-rendered by the page's every task report.
 */
export function useReportedFileKinds(store: WorkbenchStore | null): WorkbenchState['kinds'] {
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    () => (store ? store.get().kinds : EMPTY_KINDS),
    () => (store ? store.get().kinds : EMPTY_KINDS),
  );
}

/** The kind to draw for a record: what its open page reported, else its list type. */
export function fileKindFor(
  documentId: string | undefined,
  type: string | null | undefined,
  reported: WorkbenchState['kinds'],
): FileKind {
  return (documentId ? reported[documentId]?.kind : undefined) ?? fileKindOf(type);
}

// ---------------------------------------------------------------------------
// The binding
// ---------------------------------------------------------------------------

/** What the route fills in on `EditorShell`. Spread it, then add the page's slots. */
export type EditorShellSharedProps = Pick<
  EditorShellProps,
  'breadcrumbs' | 'title' | 'onTitleChange' | 'titleLabel' | 'kind' | 'participants' | 'meta' | 'tabs' | 'activeTab' | 'onTabChange' | 'label'
>;

export interface EditorShellBinding {
  documentId: string;
  kind: FileKind;
  /** The record's `type` ("presentation", "Bug Report", …). */
  documentType?: string;
  /** Spread onto `<EditorShell>`. `onTitleChange` is present only when a rename can be sent. */
  shell: EditorShellSharedProps;
  /** The shell tab the URL names. */
  activeTab: EditorShellTabId;
  /** Writes `?tab=` (replace, not push — a tab is not a place to go Back to). */
  setActiveTab: (tab: EditorShellTabId) => void;
  /** Opens the right-hand column on the workbench, optionally on a tab. */
  openWorkbench: (tab?: WorkbenchTabId) => void;
  /** The head's (i): opens the workbench, or folds the column when the workbench is what it shows. */
  toggleWorkbench: () => void;
  /** True while the column is open on the workbench (the (i) button's pressed state). */
  workbenchOpen: boolean;
  /**
   * The document's work fields (PLAN §2.1) — live, optimistic, re-read on
   * `doc:work_updated`. Null for a deck (the deck editor has no Brief).
   */
  work: UseDocumentWorkResult | null;
  /** True once the platform stores a work row for this document: the Brief tab and meta bar show. */
  tracked: boolean;
  /** The folder the file sits in, root first, each segment opening that folder in the explorer (R3.1). */
  path?: BreadcrumbItem[];
  /** The line under the title — the record's description. */
  subtitle?: string;
  /** A work item's crumb line: its parent item (the Work scope), when it has one. */
  workCrumbs?: BreadcrumbItem[];
  /** A work item's type chip ("Story"). */
  itemType?: string;
  /** A work item's short key. */
  itemKey?: string;
  /** The people directory as the meta bar's owner picker reads it. */
  people: WorkPerson[];
  /** Opens another document in the explorer (a linked item). */
  openDocument: (documentId: string, type?: string) => void;
  /** Opens an in-app path (`/documents/<id>?…`) — a page's "Sources:" reference (R5). */
  openPath: (path: string) => void;
  /** This tab's agent task on the file, or null when it ends. See `DocumentTaskReport`. */
  reportTask: (task: DocumentTaskReport | null) => void;
  /**
   * What the file is, once the page knows (a legacy sectioned document, an
   * Excalidraw diagram). The list record only carries `type`, so the explorer
   * and workbench otherwise call every non-deck a page. Idempotent.
   */
  reportFileKind: (kind: ReportedFileKind | null) => void;
  /** Open comment threads on the file, for the folded column's badge and the Comments tab's count. Idempotent. */
  reportOpenComments: (count: number | null) => void;
}

export const EditorShellBindingContext = createContext<EditorShellBinding | null>(null);

/** Null outside the Documents route — the page then keeps its own chrome. */
export function useEditorShellBinding(): EditorShellBinding | null {
  return useContext(EditorShellBindingContext);
}

// ---------------------------------------------------------------------------
// Building it (the route's half)
// ---------------------------------------------------------------------------

/** The folder a record is filed under in the explorer — its type, or "Untyped". */
export function folderLabelOf(doc: Pick<DocumentInfo, 'type'> | undefined): string | null {
  if (!doc) return null;
  return doc.type?.trim() || 'Untyped';
}

/**
 * The trail above the title: All documents / <type folder> / <ancestors…>.
 * The title itself is the shell's heading, so it is not repeated as the last
 * crumb. Ancestors are resolved from the same list the explorer draws, so the
 * trail and the tree cannot disagree; a cycle (a stale pair) stops the walk.
 */
export function documentBreadcrumbs(
  documents: readonly DocumentInfo[],
  documentId: string,
  link: (path: string) => BreadcrumbItem,
): BreadcrumbItem[] {
  const byId = new Map(documents.map((d) => [d.id, d]));
  const doc = byId.get(documentId);
  const crumbs: BreadcrumbItem[] = [{ ...link('/documents'), label: 'All documents' }];
  const folder = folderLabelOf(doc);
  if (folder) crumbs.push({ label: folder });
  const ancestors: DocumentInfo[] = [];
  const seen = new Set<string>([documentId]);
  let cursor = doc?.parentId ? byId.get(doc.parentId) : undefined;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    ancestors.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  for (const a of ancestors) {
    const q = a.type ? `?type=${encodeURIComponent(a.type)}` : '';
    crumbs.push({ ...link(`/documents/${encodeURIComponent(a.id)}${q}`), label: a.title || 'Untitled' });
  }
  return crumbs;
}

/**
 * The binding `DocumentEditorRoute` provides. Everything comes from state the
 * app already holds live — the documents list and presence on the gateway's
 * `crdt` service, the tab in the URL — so it adds no request of its own.
 */
export function useDocumentEditorShellBinding(
  documentId: string | undefined,
  documentType: string | undefined,
  /** The stable person id (`cognitoSub`) — `createdBy` holds it. */
  personId: string,
): EditorShellBinding | null {
  const domain = useDocumentsDomainOptional();
  const aside = useDocumentAsideOptional();
  const store = useContext(WorkbenchStoreContext);
  const identity = useOptionalIdentity();
  const navigate = useNavigate();
  const withIdentity = useCarryDevIdentity();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');

  const documents = domain?.documents;
  const presence = documentId ? domain?.presence[documentId] : undefined;
  const updateDocumentMeta = domain?.updateDocumentMeta;
  const listed = documentId ? documents?.find((d) => d.id === documentId) : undefined;
  // A legacy sectioned document or an Excalidraw board is only known once
  // its body loads; the page reports it (`reportFileKind`) and the shell's
  // mark follows.
  const reportedKinds = useReportedFileKinds(store);
  const kind = fileKindFor(documentId, documentType ?? listed?.type, reportedKinds);

  // The work row (platform-api `document-work`). A deck has no Brief, so no read.
  const transport = useDocumentsTransport();
  const work = useDocumentWork(documentId ?? null, {
    apiBaseUrl: PLATFORM_API_URL,
    idToken: identity?.idToken ?? null,
    transport,
    enabled: !!documentId && kind !== 'presentation',
  });
  const tracked = kind !== 'presentation' && !!work.work?.tracked;
  const activeTab = resolveEditorShellTab(rawTab, { tracked, kind });

  const setActiveTab = useCallback((tab: EditorShellTabId) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      // The default tab is not written: `brief` on a tracked item, `editor` elsewhere.
      if (tab === (tracked ? 'brief' : 'editor')) next.delete('tab');
      else next.set('tab', tab);
      return next;
    }, { replace: true });
  }, [setSearchParams, tracked]);

  const link = useCallback((path: string): BreadcrumbItem => {
    const href = withIdentity(path);
    return {
      label: '',
      href,
      onClick: (event) => { event.preventDefault(); navigate(href); },
    };
  }, [navigate, withIdentity]);

  const breadcrumbs = useMemo(
    () => (documentId && documents ? documentBreadcrumbs(documents, documentId, link) : undefined),
    [documents, documentId, link],
  );

  // Where the file lives (R1 folders): root first, each segment opening that
  // folder in the explorer. Unfiled documents have no path.
  // The domain's store when there is one — one subscription for the page.
  const domainFolders = domain?.folders;
  const sessionEpoch = useDocumentsSessionEpoch();
  const ownFolders = useDocumentFolders({ transport, sessionEpoch, enabled: !!documentId && !!transport && !domainFolders, ...(identity?.userId ? { currentUserId: identity.userId } : {}) });
  const folders = domainFolders ?? ownFolders;
  const folderId = documentId ? folders.folderOf(documentId) : null;
  const folderPath = folderId ? folders.pathOf(folderId) : EMPTY_FOLDERS;
  // Keyed by ids and names: `pathOf` hands back a new array every render.
  const pathKey = folderPath.map((f) => `${f.id}\u0000${f.name}`).join('\u0001');
  const path = useMemo<BreadcrumbItem[] | undefined>(() => (pathKey
    ? pathKey.split('\u0001').map((entry) => {
      const [id, name] = entry.split('\u0000') as [string, string];
      return { ...link(`/documents?folder=${encodeURIComponent(id)}`), label: name };
    })
    : undefined), [pathKey, link]);

  const participants = useMemo<PresenceUser[] | undefined>(() => {
    if (!presence) return undefined;
    const others = new Map(presence
      .filter((user) => user.userId && user.userId !== identity?.userId)
      .map((user) => [user.userId, user]));
    return [...others.values()].map((user) => ({
      id: user.userId,
      name: user.displayName,
      color: user.color,
      ...(user.idle !== undefined ? { idle: user.idle } : {}),
      ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
    }));
  }, [presence, identity?.userId]);

  // Rename is the gateway's `updateDocumentMeta` (title is on its allowlist and
  // the change is broadcast to every node). Offered only for a record the
  // viewer can see in the list, and for a deck only to its owner — the same
  // rule the deck's Save follows.
  const canRename = !!listed && !!updateDocumentMeta && (kind !== 'presentation' || listed.createdBy === personId);
  const onTitleChange = useMemo(() => {
    if (!canRename || !documentId || !updateDocumentMeta) return undefined;
    return (title: string) => {
      const next = title.trim();
      if (next && next !== listed?.title) updateDocumentMeta(documentId, { title: next });
    };
  }, [canRename, documentId, updateDocumentMeta, listed?.title]);

  // `createdByName` rides the same `documentList` frame but is not on the
  // domain's type (it is a per-process wire sidecar, null after a gateway
  // restart and on every replica but the one that created the document). So
  // the byline falls back to the people directory for `createdBy` — the
  // explorer's owner column does the same — rather than vanishing (live
  // 2026-09-23: "Owned by Frank Davis" disappeared after a gateway rollout).
  const directory = usePeopleDirectory({ includeSelf: true });
  const owner = (listed as { createdByName?: string | null } | undefined)?.createdByName?.trim()
    || (listed?.createdBy ? directory.find((person) => person.userId === listed.createdBy)?.displayName?.trim() : undefined)
    || undefined;

  // A work item's description is its subtitle (the Work mockup: "Service-by-
  // service migration"). A plain file shows none (the Folders mockup: title
  // row, then the save state) — a type's boilerplate description such as
  // "Project documents" is not the document's subtitle.
  const subtitle = tracked ? listed?.description?.trim() || undefined : undefined;
  const parentDoc = tracked && listed?.parentId ? documents?.find((d) => d.id === listed.parentId) : undefined;
  const workCrumbs = useMemo<BreadcrumbItem[] | undefined>(() => {
    if (!parentDoc) return undefined;
    const q = parentDoc.type ? `?type=${encodeURIComponent(parentDoc.type)}` : '';
    return [{ ...link(`/documents/${encodeURIComponent(parentDoc.id)}${q}`), label: parentDoc.title || 'Untitled' }];
  }, [parentDoc, link]);
  const itemType = tracked ? workItemTypeLabel(listed?.type) : undefined;
  const people = useMemo<WorkPerson[]>(() => directory.map((person) => ({
    id: person.userId,
    name: person.displayName,
    ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
  })), [directory]);
  const openDocument = useCallback((id: string, type?: string) => {
    const q = type ? `?type=${encodeURIComponent(type)}` : '';
    navigate(withIdentity(`/documents/${encodeURIComponent(id)}${q}`));
  }, [navigate, withIdentity]);
  const openPath = useCallback((path: string) => navigate(withIdentity(path)), [navigate, withIdentity]);
  const workbenchOpen = !!aside && !aside.collapsed && aside.activeId === WORKBENCH_PANEL_ID;

  return useMemo<EditorShellBinding | null>(() => {
    if (!documentId) return null;
    return {
      documentId,
      kind,
      ...(documentType ?? listed?.type ? { documentType: documentType ?? listed?.type } : {}),
      shell: {
        title: listed?.title ?? '',
        kind,
        titleLabel: kind === 'presentation' ? 'Presentation name' : kind === 'diagram' ? 'Diagram name' : 'Page name',
        label: kind === 'presentation' ? 'Presentation editor' : kind === 'diagram' ? 'Diagram editor' : 'Page editor',
        tabs: documentShellTabs({ tracked, kind, activeTab }),
        activeTab,
        onTabChange: (id: string) => setActiveTab(parseEditorShellTab(id)),
        ...(breadcrumbs ? { breadcrumbs } : {}),
        ...(participants && participants.length > 0 ? { participants } : {}),
        ...(owner ? { meta: `Owned by ${owner}` } : {}),
        ...(onTitleChange ? { onTitleChange } : {}),
      },
      activeTab,
      setActiveTab,
      openWorkbench: (tab) => {
        if (tab) store?.setTab(tab);
        aside?.open(WORKBENCH_PANEL_ID);
      },
      toggleWorkbench: () => {
        if (workbenchOpen) aside?.close();
        else aside?.open(WORKBENCH_PANEL_ID);
      },
      workbenchOpen,
      people,
      openDocument,
      openPath,
      work: kind === 'presentation' ? null : work,
      tracked,
      ...(path ? { path } : {}),
      ...(subtitle ? { subtitle } : {}),
      ...(workCrumbs ? { workCrumbs } : {}),
      ...(itemType ? { itemType } : {}),
      ...(tracked ? { itemKey: workItemKey(documentId) } : {}),
      reportTask: (task) => store?.reportTask(documentId, task),
      reportFileKind: (reported) => store?.reportFileKind(documentId, reported),
      reportOpenComments: (count) => store?.reportOpenComments(documentId, count),
    };
  }, [documentId, kind, documentType, listed?.type, listed?.title, owner, activeTab, setActiveTab, breadcrumbs, participants, onTitleChange, store, aside, workbenchOpen, work, tracked, path, subtitle, workCrumbs, itemType, people, openDocument, openPath]);
}
