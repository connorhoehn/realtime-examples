// frontend/src/components/doc-editor/call/documentCallContext.ts
//
// The document call as the rest of the app reads it. `DocumentCallController`
// (mounted once, app-wide, inside `HangoutDomainProvider`) owns the one
// `useDocumentCall` and publishes it here, so the toolbar's Call button, the
// document head's `Call · N` / `Join · N`, the dock, the drawers and the
// incoming popover all read one answer — and the call survives moving between
// documents (PLAN §8 risk 5).
//
// Kept apart from the controller so `HangoutDomainProvider` can import the
// report channel without importing the controller's own dependencies.

import { createContext, useContext, type Dispatch } from 'react';
import type { ActiveSession } from '../../../contexts/activeSession';
import type {
  DocumentCallAwarenessParticipant,
  UseAudioVideoSettingsResult,
  UseDocumentCallResult,
  UseIncomingDocumentCallsResult,
  UseMediaDevicesResult,
} from '@connorhoehn/realtime-modules/client/video';
import type { PersonEntry } from '../../../hooks/usePeopleDirectory';
import type { DocumentCallMediaReport } from './DocumentCallMediaSession';
import type { LocalPublishState, PublishChangeControl } from '../../hangout/usePublishControl';
import type {
  CallSurfaceAction,
  CallSurfaceState,
  DocumentCallStateLike,
  HeaderCallAction,
} from './documentCallModel';

/** What only the open document page knows, reported to the controller. */
export interface DocumentCallPageReport {
  documentId: string;
  title: string;
  /** The page's Y awareness, for follow locations. */
  awareness: DocumentCallAwarenessParticipant[];
  /** Y.Doc meta writer (`activeCallSessionId`). */
  updateMeta?: (partial: { activeCallSessionId: string }) => void;
  /** Titles the page can resolve (the documents list), for the review rows. */
  titleOf: (documentId: string) => string | undefined;
}

export interface DocumentCallContextValue {
  /** The document the route shows, or null off a document. */
  routeDocumentId: string | null;
  selfUserId: string;
  /** The call, joined or not, and where it is (SPEC §5.3 `useDocumentCall`). */
  state: DocumentCallStateLike;
  /** The full RM hook result. */
  call: UseDocumentCallResult;
  av: UseAudioVideoSettingsResult;
  devices: UseMediaDevicesResult;
  incoming: UseIncomingDocumentCallsResult;
  /** The LVS session while joined (tiles' streams). */
  media: DocumentCallMediaReport | null;
  /** Our own publishing: view-only since the host revoked it, or granted back and not started yet. */
  publish: LocalPublishState;
  /** The host's confirmed "Make view only" / "Allow to publish" (`useDocumentCall` revokePublish / grantPublish). */
  publishChange: PublishChangeControl;
  /** Everyone the app knows, self included, with presence. */
  directory: PersonEntry[];
  reportPage: (report: DocumentCallPageReport | null) => void;
  page: DocumentCallPageReport | null;
  /** Hand the call's media to the global overlay (dock / panel ⤢). */
  popOut: () => void;
  poppedOut: boolean;
  /** This browser joined, or tried to join, the call (the dock shows it connecting, ended or failed). */
  hadJoined: boolean;
  /** This browser was actually in the call (the error banner reads "Lost the call", not "Couldn't join"). */
  everInCall: boolean;
  dismissDock: () => void;
  /** People on the call: the in-call roster when joined, else the live gateway roster. */
  othersCount: number;
  /** userId → order first seen in the call (join order). */
  joinSeq: ReadonlyMap<string, number>;
  /** True while this browser is in a document call. */
  inDocumentCall: boolean;
  /** The head's action for the route's document. */
  header: HeaderCallAction;
  /** The top bar's label ("Start call" / "In call" / "Call"). */
  toolbarLabel: string;
  /** Which right-column drawer is showing. */
  surface: CallSurfaceState;
  dispatchSurface: Dispatch<CallSurfaceAction>;
  /** The head's button was pressed: start, open the panel, or join. */
  onHeaderAction: () => void;
  /**
   * The top bar's button was pressed. Returns false when there is nothing
   * document-shaped to do (off a document, no document call) so the toolbar
   * falls back to its own picker.
   */
  onToolbarAction: () => boolean;
  /** The top bar's Call button, for the incoming popover's anchor. */
  setToolbarAnchor: (el: HTMLElement | null) => void;
  toolbarAnchor: HTMLElement | null;
}

export const DocumentCallContext = createContext<DocumentCallContextValue | null>(null);

/** Null outside the app shell (component tests, embeds): callers keep their old behaviour. */
export function useDocumentCallOptional(): DocumentCallContextValue | null {
  return useContext(DocumentCallContext);
}

/**
 * The controller reports the document call up to `HangoutDomainProvider`, so
 * `useActiveSession()` — and with it the global discovery / resume / presence
 * paths — sees a document call exactly like an overlay call, and the app keeps
 * one call per browser.
 */
export interface DocumentCallReport {
  /** The call as an ActiveSession while this browser is in it; null otherwise. */
  session: (session: ActiveSession | null) => void;
  /** The lobby of the document call this browser knows about (joined or not), so the header chip can skip it. */
  lobby: (lobbyName: string | null) => void;
}
export const DocumentCallSessionReportContext = createContext<DocumentCallReport | null>(null);
