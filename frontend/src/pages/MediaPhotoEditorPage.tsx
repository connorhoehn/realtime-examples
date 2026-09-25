// frontend/src/pages/MediaPhotoEditorPage.tsx
//
// /media/:mediaId/edit — one photo from the catalog, in the editor: its set
// along the bottom, the photo before and after in the middle, and the edit as
// a preview until Keep. docs/design/media-photo-editor/PLAN.md.
//
// Lanes: E1 (this page, the frame, the canvas, the filmstrip); E2 mounts the
// right panel in `rightPanel`; E3 mounts the assistant composer in `composer`.
// Both take the one `edit` this page makes.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { EmptyState } from '@connorhoehn/ui-components';
import {
  PhotoCompareCanvas,
  PhotoEditorShell,
  PhotoEditorStatusBar,
  PhotoEditorTopBar,
  PhotoFilmstrip,
  type PhotoCompareLayout,
  type PhotoEditOp,
  setOpIn,
} from '@connorhoehn/ui-components/photo-editor';
import { useFullBleedRoute } from '../components/AppLayout';
import { useAuthedMediaSrc } from '../hooks/useAuthedAttachmentSrc';
import { usePhotoEdit } from '../hooks/usePhotoEdit';
import { PhotoAssistantComposerDock } from '../components/media/PhotoAssistantComposerDock';
import { usePhotoSet } from '../hooks/usePhotoSet';
import { PLATFORM_API_URL } from '../utils/platformApi';

/**
 * `?suggest=exposure:0.15,highlights:-12,shadows:18` proposes those ops once
 * the photo loads — the mockup's "3 suggested changes" state, for audits and
 * screenshots. `kind:value` per op; the value is the op's one number
 * (stops / amount / kelvin / multiplier / degrees / px).
 */
export function parseSuggest(raw: string | null): PhotoEditOp[] {
  if (!raw) return [];
  const field: Record<string, string> = {
    exposure: 'stops', temperature: 'kelvin', brightness: 'value', contrast: 'value', saturation: 'value', hue: 'degrees', blur: 'radiusPx',
    highlights: 'amount', shadows: 'amount', whites: 'amount', blacks: 'amount', vibrance: 'amount', tint: 'amount',
  };
  return raw.split(',').flatMap((part) => {
    const [kind, value] = part.split(':');
    const n = Number(value);
    return field[kind] && Number.isFinite(n) ? [{ kind, [field[kind]]: n } as PhotoEditOp] : [];
  });
}

const imageUrl = (imageId: string | null | undefined) => (imageId ? `${PLATFORM_API_URL}/api/images/${encodeURIComponent(imageId)}` : null);

export function MediaPhotoEditorPage() {
  const { mediaId } = useParams<{ mediaId: string }>();
  const navigate = useNavigate();
  const chrome = useFullBleedRoute();
  const edit = usePhotoEdit(mediaId);
  const set = usePhotoSet(mediaId);
  const src = useAuthedMediaSrc();
  const [layout, setLayout] = useState<PhotoCompareLayout>('split');
  const [compare, setCompare] = useState(true);
  const [params] = useSearchParams();
  const suggest = params.get('suggest');

  // The `?suggest=` proposal, once per photo, after its kept edits have loaded.
  const suggested = useRef<string | null>(null);
  const { propose, status, ops: keptOps } = edit;
  useEffect(() => {
    if (!suggest || status === 'loading' || !mediaId || suggested.current === mediaId) return;
    suggested.current = mediaId;
    const ops = parseSuggest(suggest);
    if (ops.length) propose(ops.reduce(setOpIn, keptOps), { source: 'assistant', summary: `${ops.length} suggested changes` });
  }, [suggest, status, mediaId, propose, keptOps]);

  const go = useCallback((id: string | undefined) => { if (id) navigate(`/media/${id}/edit`); }, [navigate]);
  const prev = set.index > 0 ? set.items[set.index - 1]?.fileId : undefined;
  const next = set.index >= 0 && set.index < set.items.length - 1 ? set.items[set.index + 1]?.fileId : undefined;

  // Keyboard: ←/→ between photos, P / X / U flag, ⌘Z / ⇧⌘Z undo / redo. Not while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.getAttribute('role') === 'slider')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) edit.redo(); else edit.undo(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft' && prev) go(prev);
      else if (e.key === 'ArrowRight' && next) go(next);
      else if (e.key === 'p') void edit.setPick('pick');
      else if (e.key === 'x') void edit.setPick('reject');
      else if (e.key === 'u') void edit.setPick(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [edit, prev, next, go]);

  // A kept version or a new flag changes this photo's filmstrip badge.
  const { refreshHeads } = set;
  useEffect(() => { refreshHeads(); }, [edit.currentVersion, edit.pick, refreshHeads]);

  const photoSrc = src(imageUrl(edit.original?.imageId));
  const name = edit.original?.name ?? '';

  return (
    <PhotoEditorShell
      data-testid="media-photo-editor"
      topBar={
        <PhotoEditorTopBar
          title={name || 'Loading…'}
          subtitle={set.items.length > 0 && set.index >= 0 ? `${set.index + 1} of ${set.items.length} suggested picks` : undefined}
          backLabel={set.title}
          onBack={() => navigate('/media')}
          onToggleSidebar={() => chrome.setSidebarOpen(!chrome.sidebarOpen)}
          sidebarOpen={chrome.sidebarOpen}
          onPrev={prev ? () => go(prev) : undefined}
          onNext={next ? () => go(next) : undefined}
          pick={edit.pick}
          onPickChange={(p) => void edit.setPick(p)}
          onUndo={edit.undo}
          onRedo={edit.redo}
          canUndo={edit.canUndo}
          canRedo={edit.canRedo}
          compareLayout={layout}
          onCompareLayoutChange={(l) => { setLayout(l); setCompare(true); }}
          moreSections={[{ items: [
            { label: 'Open in the catalog', onSelect: () => navigate('/media') },
            { label: 'Discard suggested changes', onSelect: edit.discard, danger: true },
          ] }]}
        />
      }
      canvas={
        edit.error && !edit.original ? (
          <EmptyState title="This photo could not be opened" description={edit.error} />
        ) : (
          <PhotoCompareCanvas
            className="flex-1"
            src={typeof photoSrc === 'string' ? photoSrc : null}
            ops={edit.effective}
            alt={name}
            compare={compare}
            onCompareChange={setCompare}
            layout={layout}
          />
        )
      }
      composer={<PhotoAssistantComposerDock edit={edit} onOpenRun={(runId) => navigate(`/pipelines/photo-adjust/runs/${encodeURIComponent(runId)}`)} />}
      filmstrip={
        <PhotoFilmstrip
          currentId={mediaId ?? null}
          onSelect={go}
          items={set.items.map((r) => ({
            id: r.fileId,
            thumbnailSrc: src(imageUrl(r.imageId)),
            label: r.relPath.slice(r.relPath.lastIndexOf('/') + 1),
            editCount: r.fileId === mediaId && edit.status !== 'loading' ? edit.ops.length : set.heads[r.fileId]?.editCount,
            pick: r.fileId === mediaId && edit.status !== 'loading' ? edit.pick : set.heads[r.fileId]?.pick,
          }))}
        />
      }
      statusBar={<PhotoEditorStatusBar previewing={edit.proposed !== null} saving={edit.status === 'saving'} applied={edit.ops.length > 0} />}
    />
  );
}

export default MediaPhotoEditorPage;
