// frontend/src/hooks/usePhotoSet.ts
//
// The set a photo belongs to in the editor — every representative frame in
// the same catalog folder, in shot order — plus each one's edit head (edit
// count and pick) for the filmstrip. docs/design/media-photo-editor/PLAN.md §1.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PhotoPick } from '@connorhoehn/ui-components/photo-editor';
import { useIdentityContext } from '../contexts/IdentityContext';
import { PLATFORM_API_URL } from '../utils/platformApi';
import { useMediaCatalog, type MediaCatalogRow } from './useMediaCatalog';

export interface PhotoSetHead { editCount: number; pick: PhotoPick }

export interface UsePhotoSetReturn {
  /** The folder's display title — "audit-new-york-walk" reads "New York walk". */
  title: string;
  items: MediaCatalogRow[];
  index: number;
  heads: Record<string, PhotoSetHead>;
  loading: boolean;
  refreshHeads: () => void;
}

export function folderOf(relPath: string): string {
  const i = relPath.lastIndexOf('/');
  return i >= 0 ? relPath.slice(0, i) : '';
}

/** "audit-new-york-walk" → "New York walk"; "2024/Trips/lisbon_day-2" → "Lisbon day 2". */
export function folderTitle(folder: string): string {
  const last = folder.split('/').filter(Boolean).pop() ?? '';
  const words = last.replace(/^audit-/, '').replace(/[-_]+/g, ' ').trim();
  if (!words) return 'All photos';
  const titled = words.replace(/\bnew york\b/i, 'New York');
  return titled[0].toUpperCase() + titled.slice(1);
}

export function usePhotoSet(mediaId: string | null | undefined): UsePhotoSetReturn {
  const { idToken } = useIdentityContext();
  const catalog = useMediaCatalog(idToken, 500);
  const [heads, setHeads] = useState<Record<string, PhotoSetHead>>({});
  const [headsKey, setHeadsKey] = useState(0);

  const current = catalog.items.find((r) => r.fileId === mediaId) ?? null;
  const folder = current ? folderOf(current.relPath) : null;

  const items = useMemo(() => {
    if (folder === null) return [];
    return catalog.items
      .filter((r) => folderOf(r.relPath) === folder && (r.isRepresentative || r.fileId === mediaId))
      .sort((a, b) => a.shotAt.localeCompare(b.shotAt) || a.relPath.localeCompare(b.relPath));
  }, [catalog.items, folder, mediaId]);

  const ids = items.map((r) => r.fileId).join(',');
  useEffect(() => {
    if (!ids) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/media/edits?fileIds=${encodeURIComponent(ids)}`, {
          headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
        });
        if (!res.ok) return; // no edits surface yet: no badges
        const body = (await res.json()) as { heads?: Array<{ fileId: string; editCount?: number; pick?: PhotoPick }> | Record<string, { editCount?: number; pick?: PhotoPick }> };
        const list = Array.isArray(body.heads)
          ? body.heads
          : Object.entries(body.heads ?? {}).map(([fileId, h]) => ({ fileId, ...h }));
        if (cancelled) return;
        setHeads(Object.fromEntries(list.map((h) => [h.fileId, { editCount: h.editCount ?? 0, pick: h.pick ?? null }])));
      } catch { /* badges are optional */ }
    })();
    return () => { cancelled = true; };
  }, [ids, idToken, headsKey]);

  return {
    title: folder === null ? 'Media' : folderTitle(folder),
    items,
    index: items.findIndex((r) => r.fileId === mediaId),
    heads,
    loading: catalog.loading,
    refreshHeads: useCallback(() => setHeadsKey((k) => k + 1), []),
  };
}
