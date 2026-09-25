// frontend/src/components/doc-editor/call/DocumentCallAsideHost.tsx
//
// Puts the document call's right-column surface — the start drawer, call
// settings, or the call side panel — into the explorer's ContextColumn.
//
// The controller (app-wide) says WHICH surface is showing; this component,
// rendered by the document page inside the explorer, registers the `call`
// panel, opens the column to it when a surface is asked for, folds it when the
// surface closes, and portals the surface into the column's dock. The page can
// remount on navigation; the surface state cannot, so the panel comes back on
// the next document (mockup 06: "the panel survives navigating").

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CALL_ASIDE_PANEL_ID, useDocumentAsideOptional } from '../explorer/documentAside';
import { callEntry } from '../explorer/workbenchEntries';
import { useDocumentCallOptional } from './documentCallContext';
import { inCallCount } from './documentCallModel';
import StartCallAside from './StartCallAside';
import CallSettingsAside from './CallSettingsAside';
import DocumentCallAside from './DocumentCallAside';
import type { Participant } from '../../../types/document';

export interface DocumentCallAsideHostProps {
  documentId: string;
  documentTitle: string;
  /** People in this document now (the start drawer's Away). */
  participants: readonly Participant[];
  /** Documents the reader can add to a review. */
  documents: readonly { id: string; title: string }[];
  /** Who shares the document (owner + editors), or null while unknown. */
  collaboratorIds: readonly string[] | null;
  /** `Manage` / `Manage access`: the document's share dialog. */
  onManageAccess: () => void;
}

export function DocumentCallAsideHost({ documentId, documentTitle, participants, documents, collaboratorIds, onManageAccess }: DocumentCallAsideHostProps) {
  const aside = useDocumentAsideOptional();
  const ctx = useDocumentCallOptional();
  const surface = ctx?.surface.surface ?? null;
  const inCall = ctx?.inDocumentCall ?? false;
  const count = ctx ? inCallCount(ctx.state.participants) : 0;
  const dispatch = ctx?.dispatchSurface;

  // Registered while there is something to show: a surface asked for, or a call to return to.
  const register = aside?.registerPanel;
  const wanted = surface !== null || inCall;
  const entry = callEntry({ surface, inCall, participantCount: count });
  useEffect(() => {
    if (!register || !wanted || !dispatch) return;
    return register({
      id: CALL_ASIDE_PANEL_ID,
      label: entry.label,
      icon: entry.icon,
      // The drawers bring their own header and close; the column takes their width.
      chrome: 'bare',
      width: surface === 'start' ? 'drawer-wide' : 'drawer',
      ...(entry.badge ? { badge: entry.badge } : {}),
      onOpen: () => dispatch({ type: 'open', surface: inCall ? 'panel' : 'start' }),
    });
    // `entry.icon` is a fresh element each render; label and badge carry its identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [register, wanted, dispatch, entry.label, entry.badge, inCall, surface]);

  // A surface asked for opens the column to it; a surface closed folds the
  // column if it was showing the call (and leaves it alone otherwise).
  const openColumn = aside?.open;
  const closeColumn = aside?.close;
  const activeId = aside?.activeId ?? null;
  const collapsed = aside?.collapsed ?? true;
  const prevSurface = useRef<typeof surface>(null);
  useEffect(() => {
    const was = prevSurface.current;
    prevSurface.current = surface;
    if (surface !== null && surface !== was) openColumn?.(CALL_ASIDE_PANEL_ID);
    if (surface === null && was !== null && activeId === CALL_ASIDE_PANEL_ID && !collapsed) closeColumn?.();
  }, [surface, openColumn, closeColumn, activeId, collapsed]);

  // The reader folded the column or switched tabs away from a start drawer:
  // that is a close. The in-call panel only hides — the call goes on.
  const showing = !collapsed && activeId === CALL_ASIDE_PANEL_ID;
  const wasShowing = useRef(false);
  useEffect(() => {
    const was = wasShowing.current;
    wasShowing.current = showing;
    if (was && !showing && surface === 'start') dispatch?.({ type: 'close' });
  }, [showing, surface, dispatch]);

  const host = aside?.hosts[CALL_ASIDE_PANEL_ID] ?? null;
  if (!ctx || !host || surface === null) return null;
  const close = () => ctx.dispatchSurface({ type: 'close' });
  const content = surface === 'start'
    ? <StartCallAside documentId={documentId} documentTitle={documentTitle} participants={participants} documents={documents} collaboratorIds={collaboratorIds} onManageAccess={onManageAccess} onClose={close} />
    : surface === 'settings'
      ? <CallSettingsAside initialTab={ctx.surface.settingsTab} onDone={() => ctx.dispatchSurface({ type: 'settings-done' })} />
      : <DocumentCallAside documents={documents} onManageAccess={onManageAccess} onClose={close} />;
  return createPortal(content, host);
}

export default DocumentCallAsideHost;
