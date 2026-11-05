// frontend/src/components/doc-editor/call/StartCallAside.tsx
//
// "Start a call" (mockup 01, SPEC §2.1) in the document's right column: UI
// `StartCallDrawer` bound to the people directory (presence), the review
// documents (host first, `+ Add` through the document picker), the device
// pre-check (`useMediaDevices`) and `useDocumentCall().start`.

import { useEffect, useMemo, useRef, useState } from 'react';
import { PickerDialog, useToastOptional } from '@connorhoehn/ui-components/shared';
import { StartCallDrawer } from '@connorhoehn/ui-components/video';
import type { Participant } from '../../../types/document';
import { useDocumentCallOptional } from './documentCallContext';
import {
  collaboratorRows,
  commitCallTitle,
  defaultCallTitle,
  inviteTargets,
  reviewDocumentItems,
  startDisabledReason,
  type Presence,
} from './documentCallModel';

export interface StartCallAsideProps {
  documentId: string;
  documentTitle: string;
  /** People in this document right now (idle → Away). */
  participants: readonly Participant[];
  /** Documents the reader can add to the review. */
  documents: readonly { id: string; title: string }[];
  /** Who shares this document (owner + editors); null while unknown → everyone in the directory. */
  collaboratorIds: readonly string[] | null;
  onManageAccess: () => void;
  onClose: () => void;
}

export function StartCallAside({ documentId, documentTitle, participants, documents, collaboratorIds, onManageAccess, onClose }: StartCallAsideProps) {
  const ctx = useDocumentCallOptional();
  const { toast } = useToastOptional() ?? {};
  const [title, setTitle] = useState(() => defaultCallTitle(documentTitle));
  const [media, setMedia] = useState<'video' | 'audio'>('video');
  const [extraDocs, setExtraDocs] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [ring, setRing] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [cameraOn, setCameraOn] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const titleOf = (id: string) => (id === documentId ? documentTitle : documents.find((d) => d.id === id)?.title);
  const [hostIncluded, setHostIncluded] = useState(true);
  const docItems = reviewDocumentItems({ documentIds: [...(hostIncluded ? [documentId] : []), ...extraDocs], hostDocumentId: documentId, titleOf });

  const directory = ctx?.directory ?? [];
  const selfUserId = ctx?.selfUserId ?? null;
  // In the share list's order (the mockup: Alice, Frank, Bob, Carol), not presence order.
  const ordered = useMemo(() => {
    if (!collaboratorIds) return directory;
    const byId = new Map(directory.map((p) => [p.userId, p]));
    return collaboratorIds.map((id) => byId.get(id)).filter((p): p is NonNullable<typeof p> => !!p);
  }, [directory, collaboratorIds]);
  const allRows = useMemo(() => collaboratorRows(ordered.map((p) => {
    // Awareness carries a per-tab id; the directory the stable person id — match either, or the name.
    const here = participants.find((x) => x.userId === p.userId || x.displayName === p.displayName);
    const presence: Presence = here ? (here.idle ? 'away' : 'online') : p.online ? 'online' : 'offline';
    return { userId: p.userId, displayName: p.displayName, avatarUrl: p.avatarUrl, color: p.color, presence };
  }), selfUserId), [ordered, participants, selfUserId]);
  const q = query.trim().toLowerCase();
  const rows = q ? allRows.filter((r) => r.name.toLowerCase().includes(q)) : allRows;
  const nameOf = (id: string) => allRows.find((r) => r.userId === id)?.name ?? id;

  const permission = ctx?.devices.permission ?? { microphone: 'prompt' as const, camera: 'prompt' as const };
  // Nothing else asks the browser, and "prompt" keeps Start call disabled:
  // ask once when the drawer opens (the browser shows its own prompt).
  const requestPermission = ctx?.devices.requestPermission;
  const needsAsk = permission.microphone === 'prompt' || permission.camera === 'prompt';
  const asked = useRef(false);
  useEffect(() => {
    if (!needsAsk || asked.current || !requestPermission) return;
    asked.current = true;
    void requestPermission(['audio', 'video']).catch(() => { /* denied: the pre-check row says so */ });
  }, [needsAsk, requestPermission]);
  const effectiveCamera = media === 'video' && cameraOn;
  const disabledReason = startDisabledReason({
    title,
    permission: permission.microphone === 'prompt' || (effectiveCamera && permission.camera === 'prompt') ? 'prompt' : 'granted',
    micOn,
    cameraOn: effectiveCamera,
    starting,
  });

  const start = async () => {
    if (!ctx) return;
    setStarting(true);
    setError(null);
    try {
      const ids = docItems.map((d) => d.id);
      await ctx.call.start({
        title: commitCallTitle(title, documentTitle),
        media,
        documentIds: ids,
        documentTitles: Object.fromEntries(docItems.map((d) => [d.id, d.title])),
        targetUserIds: inviteTargets(selected, ring),
        ...(message.trim() ? { message: message.trim() } : {}),
        ring,
        micOn,
        cameraOn: effectiveCamera,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const copyLink = async () => {
    const link = ctx?.call.inviteLink || `${window.location.origin}/documents/${encodeURIComponent(documentId)}`;
    try { await navigator.clipboard.writeText(link); toast?.('Invite link copied', { type: 'info' }); }
    catch { toast?.('Could not copy the link', { type: 'error' }); }
  };

  const pickable = documents.filter((d) => (d.id === documentId ? !hostIncluded : !extraDocs.includes(d.id)));

  return (
    <>
      <StartCallDrawer
        open
        docked
        onClose={onClose}
        title={title}
        onTitleChange={(t) => setTitle(commitCallTitle(t, documentTitle))}
        media={media}
        onMediaChange={setMedia}
        documents={{
          items: docItems,
          onRemove: (id) => (id === documentId ? setHostIncluded(false) : setExtraDocs((prev) => prev.filter((x) => x !== id))),
          onAdd: () => setPickerOpen(true),
        }}
        onManageAccess={onManageAccess}
        people={{
          query,
          onQueryChange: setQuery,
          chips: selected.map((id) => ({ userId: id, name: nameOf(id) })),
          onRemoveChip: (id) => setSelected((prev) => prev.filter((x) => x !== id)),
          collaborators: {
            title: 'Document collaborators',
            rows,
            selected,
            onToggle: (id, next) => setSelected((prev) => (next ? [...new Set([...prev, id])] : prev.filter((x) => x !== id))),
            loading: !ctx,
            emptyLabel: q ? 'No one matches' : 'No one else has this document open',
            footnote: 'Offline people can use the invite link.',
          },
        }}
        message={message}
        onMessageChange={setMessage}
        messageMaxLength={280}
        ring={ring}
        onRingChange={setRing}
        precheck={{
          micOn,
          cameraOn: effectiveCamera,
          showCamera: media === 'video',
          permission,
          onToggleMic: () => setMicOn((v) => !v),
          onToggleCamera: () => setCameraOn((v) => !v),
          onOpenSettings: () => ctx?.dispatchSurface({ type: 'settings', tab: 'audio-video' }),
        }}
        selectedCount={selected.length}
        onCopyLink={() => { void copyLink(); }}
        onStart={() => { void start(); }}
        starting={starting}
        {...(disabledReason && !starting ? { startDisabledReason: disabledReason } : {})}
        {...(error ? { error: { message: `Could not start the call — ${error}`, onRetry: () => { void start(); } } } : {})}
        data-testid="start-call-drawer"
      />
      <PickerDialog
        open={pickerOpen}
        title="Add a document to the review"
        options={pickable.map((d) => ({ id: d.id, label: d.title || 'Untitled document' }))}
        confirmLabel="Add"
        searchPlaceholder="Find a document"
        emptyText="No other documents"
        onPick={(id) => { if (id === documentId) setHostIncluded(true); else setExtraDocs((prev) => [...prev, id]); setPickerOpen(false); }}
        onCancel={() => setPickerOpen(false)}
        data-testid="start-call-document-picker"
      />
    </>
  );
}

export default StartCallAside;
