// frontend/src/hooks/usePhotoEdit.ts
//
// One photo's edit: the kept op list (the head version in platform-api's
// `media-edits` table), a proposed list that is only a preview until Keep, and
// session undo / redo over what the preview shows. The contract the editor's
// three lanes share — docs/design/media-photo-editor/PLAN.md §3–4. The page
// makes one of these and hands it to the right panel (E2) and the composer (E3).
//
// App glue over REST (`/api/media/edits…`), not a realtime hook: a version is
// written by Keep, and the live nudge when someone else keeps one comes from
// E2's `usePhotoEditLive`, which calls `reload()` here.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { effectiveOps, opIdentity, removeOpIn, setOpIn, type PhotoEditOp, type PhotoEditVersion, type PhotoMask, type PhotoPick } from '@connorhoehn/ui-components/photo-editor';
import { useIdentityContext } from '../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../utils/platformApi';
import type { MediaCatalogRow } from './useMediaCatalog';

export interface PhotoProposal {
  source: 'user' | 'assistant';
  summary?: string;
  runId?: string;
  /** One per proposal; Keep sends it so a replayed Keep answers the version it already wrote. */
  suggestionId: string;
  /** Identities (`kind:maskId`) whose op differs from the kept list. */
  changedKinds: string[];
}

export interface PhotoOriginal {
  fileId: string;
  name: string;
  /** The full-size image id (≤1568px), else the thumbnail's. */
  imageId: string | null;
  width: number | null;
  height: number | null;
}

export interface UsePhotoEditReturn {
  original: PhotoOriginal | null;
  ops: PhotoEditOp[];
  proposed: PhotoEditOp[] | null;
  effective: PhotoEditOp[];
  proposal: PhotoProposal | null;
  setOp: (op: PhotoEditOp) => void;
  removeOp: (kind: PhotoEditOp['kind'], maskId?: string) => void;
  propose: (ops: PhotoEditOp[], meta?: { source?: 'user' | 'assistant'; summary?: string; runId?: string }) => void;
  keep: () => Promise<void>;
  discard: () => void;
  restore: (version: number) => Promise<void>;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  history: PhotoEditVersion[];
  currentVersion: number;
  pick: PhotoPick;
  setPick: (p: PhotoPick) => Promise<void>;
  masks: PhotoMask[];
  status: 'loading' | 'clean' | 'previewing' | 'saving' | 'error';
  error: string | null;
  reload: () => void;
}

interface EditHead { currentVersion: number; editCount: number; pick: PhotoPick; masks?: PhotoMask[] }
interface EditsResponse { head: EditHead | null; versions: PhotoEditVersion[] }

/** Drafts survive leaving a photo and coming back, for the session. */
const drafts = new Map<string, { proposed: PhotoEditOp[]; proposal: PhotoProposal }>();

function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function changed(kept: readonly PhotoEditOp[], next: readonly PhotoEditOp[]): string[] {
  const keptBy = new Map(kept.map((o) => [opIdentity(o), JSON.stringify(o)]));
  const nextBy = new Map(next.map((o) => [opIdentity(o), JSON.stringify(o)]));
  const ids = new Set([...keptBy.keys(), ...nextBy.keys()]);
  return [...ids].filter((id) => keptBy.get(id) !== nextBy.get(id));
}

const sameOps = (a: readonly PhotoEditOp[], b: readonly PhotoEditOp[]) => JSON.stringify(effectiveOps(a)) === JSON.stringify(effectiveOps(b));

export function usePhotoEdit(mediaId: string | null | undefined): UsePhotoEditReturn {
  const { idToken } = useIdentityContext();
  const [row, setRow] = useState<MediaCatalogRow | null>(null);
  const [head, setHead] = useState<EditHead | null>(null);
  const [history, setHistory] = useState<PhotoEditVersion[]>([]);
  const [proposed, setProposed] = useState<PhotoEditOp[] | null>(null);
  const [proposal, setProposal] = useState<PhotoProposal | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Undo / redo walk snapshots of the effective list (what Preview shows).
  const past = useRef<PhotoEditOp[][]>([]);
  const future = useRef<PhotoEditOp[][]>([]);
  const [, bump] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);

  const api = useCallback(async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${PLATFORM_API_URL}/api/media${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}), ...(init?.headers ?? {}) },
    });
    if (!res.ok) throw Object.assign(new Error(`${init?.method ?? 'GET'} ${path} ${res.status}`), { status: res.status });
    return (res.status === 204 ? null : await res.json()) as T;
  }, [idToken]);

  const currentVersion = head?.currentVersion ?? 0;
  const ops = useMemo<PhotoEditOp[]>(() => history.find((v) => v.version === currentVersion)?.ops ?? [], [history, currentVersion]);

  // Load the photo and its edits. A missing edits surface (404 / 501) is "no edits yet".
  useEffect(() => {
    if (!mediaId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    past.current = []; future.current = [];
    const draft = drafts.get(mediaId);
    setProposed(draft?.proposed ?? null);
    setProposal(draft?.proposal ?? null);
    void (async () => {
      try {
        const file = await api<MediaCatalogRow>(`/catalog/files/${encodeURIComponent(mediaId)}`);
        if (cancelled) return;
        setRow(file);
        try {
          const edits = await api<EditsResponse>(`/edits/${encodeURIComponent(mediaId)}`);
          if (cancelled) return;
          setHead(edits.head);
          setHistory(edits.versions ?? []);
        } catch (err) {
          const status = (err as { status?: number }).status;
          if (status !== 404 && status !== 501) throw err;
          if (!cancelled) { setHead(null); setHistory([]); }
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [mediaId, api, reloadKey]);

  const effective = proposed ?? ops;

  /** Move the preview to `next`, recording the step for undo. Back at the kept list = nothing proposed. */
  const moveTo = useCallback((next: PhotoEditOp[], meta?: Partial<PhotoProposal>) => {
    if (!mediaId) return;
    past.current.push(effective);
    future.current = [];
    if (sameOps(next, ops)) {
      setProposed(null); setProposal(null); drafts.delete(mediaId);
    } else {
      const p: PhotoProposal = {
        source: meta?.source ?? proposal?.source ?? 'user',
        summary: meta?.summary ?? proposal?.summary,
        runId: meta?.runId ?? proposal?.runId,
        suggestionId: meta?.suggestionId ?? proposal?.suggestionId ?? newId(),
        changedKinds: changed(ops, next),
      };
      setProposed(next); setProposal(p); drafts.set(mediaId, { proposed: next, proposal: p });
    }
    bump((n) => n + 1);
  }, [mediaId, effective, ops, proposal]);

  const setOp = useCallback((op: PhotoEditOp) => moveTo(setOpIn(effective, op)), [moveTo, effective]);
  const removeOp = useCallback((kind: PhotoEditOp['kind'], maskId?: string) => moveTo(removeOpIn(effective, kind, maskId)), [moveTo, effective]);
  const propose = useCallback((next: PhotoEditOp[], meta?: { source?: 'user' | 'assistant'; summary?: string; runId?: string }) => {
    // An assistant suggestion is a new proposal: its own suggestion id.
    moveTo(next, { source: meta?.source ?? 'assistant', summary: meta?.summary, runId: meta?.runId, suggestionId: newId() });
  }, [moveTo]);

  const discard = useCallback(() => {
    if (!mediaId || !proposed) return;
    past.current.push(effective);
    future.current = [];
    setProposed(null); setProposal(null); drafts.delete(mediaId);
    bump((n) => n + 1);
  }, [mediaId, proposed, effective]);

  const step = useCallback((from: React.MutableRefObject<PhotoEditOp[][]>, to: React.MutableRefObject<PhotoEditOp[][]>) => {
    if (!mediaId) return;
    const snap = from.current.pop();
    if (!snap) return;
    to.current.push(effective);
    if (sameOps(snap, ops)) { setProposed(null); setProposal(null); drafts.delete(mediaId); }
    else {
      const p: PhotoProposal = { source: proposal?.source ?? 'user', summary: proposal?.summary, runId: proposal?.runId, suggestionId: proposal?.suggestionId ?? newId(), changedKinds: changed(ops, snap) };
      setProposed(snap); setProposal(p); drafts.set(mediaId, { proposed: snap, proposal: p });
    }
    bump((n) => n + 1);
  }, [mediaId, effective, ops, proposal]);
  const undo = useCallback(() => step(past, future), [step]);
  const redo = useCallback(() => step(future, past), [step]);

  const writeVersion = useCallback(async (body: Record<string, unknown>) => {
    if (!mediaId) return;
    setSaving(true);
    setError(null);
    try {
      const out = await api<{ head: EditHead; version: PhotoEditVersion }>(`/edits/${encodeURIComponent(mediaId)}/versions`, {
        method: 'POST',
        body: JSON.stringify({ parentVersion: currentVersion || null, ...body }),
      });
      setHead(out.head);
      setHistory((h) => [out.version, ...h.filter((v) => v.version !== out.version.version)]);
      setProposed(null); setProposal(null); drafts.delete(mediaId);
      past.current = []; future.current = [];
    } catch (err) {
      setError((err as Error).message);
      if ((err as { status?: number }).status === 409) setReloadKey((k) => k + 1);
    } finally {
      setSaving(false);
    }
  }, [mediaId, api, currentVersion]);

  const keep = useCallback(async () => {
    if (!proposed || !proposal) return;
    const n = proposal.changedKinds.length;
    await writeVersion({
      ops: effectiveOps(proposed),
      suggestionId: proposal.suggestionId,
      source: proposal.source,
      summary: proposal.summary ?? `${n} change${n === 1 ? '' : 's'}`,
      ...(proposal.runId ? { runId: proposal.runId } : {}),
    });
  }, [proposed, proposal, writeVersion]);

  const restore = useCallback(async (version: number) => {
    const v = history.find((h) => h.version === version);
    if (!v) return;
    await writeVersion({ ops: v.ops, suggestionId: newId(), source: 'user', summary: `Restored version ${version}` });
  }, [history, writeVersion]);

  const setPick = useCallback(async (p: PhotoPick) => {
    if (!mediaId) return;
    const prev = head;
    setHead((h) => ({ currentVersion: h?.currentVersion ?? 0, editCount: h?.editCount ?? 0, masks: h?.masks, pick: p }));
    try {
      await api(`/edits/${encodeURIComponent(mediaId)}/pick`, { method: 'PUT', body: JSON.stringify({ pick: p }) });
    } catch (err) {
      setHead(prev);
      setError((err as Error).message);
    }
  }, [mediaId, api, head]);

  const original = useMemo<PhotoOriginal | null>(() => row && {
    fileId: row.fileId,
    name: basename(row.relPath),
    imageId: (row as MediaCatalogRow & { previewImageId?: string | null }).previewImageId ?? row.imageId,
    width: row.width,
    height: row.height,
  }, [row]);

  return {
    original,
    ops,
    proposed,
    effective,
    proposal,
    setOp,
    removeOp,
    propose,
    keep,
    discard,
    restore,
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    history,
    currentVersion,
    pick: head?.pick ?? null,
    setPick,
    masks: head?.masks ?? [],
    status: error ? 'error' : loading ? 'loading' : saving ? 'saving' : proposed ? 'previewing' : 'clean',
    error,
    reload: () => setReloadKey((k) => k + 1),
  };
}
