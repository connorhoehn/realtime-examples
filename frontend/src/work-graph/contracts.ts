import type { ComponentType } from 'react';

/**
 * Structural seam for the frozen realtime-modules and ui-components contracts.
 *
 * The source checkouts at c646565 and 5d098e72 contain these contracts, but
 * their committed dist barrels do not. Keep this file type-only: the host can
 * delete it in favor of package imports once the coordinator installs builds
 * that actually export the work-graph surfaces.
 */

export type WorkGraphSelection =
  | { kind: 'node'; id: string }
  | { kind: 'edge'; id: string }
  | null;

export interface WorkGraphViewport {
  x: number;
  y: number;
  zoom: number;
}

export type WorkGraphCapability =
  | 'message'
  | 'view-document'
  | 'edit-document'
  | 'join-conversation'
  | 'join-meeting'
  | 'observe-terminal'
  | 'control-terminal'
  | 'view-transcript'
  | 'view-run'
  | 'dispatch-run';

export type WorkGraphNodeKind =
  | 'project'
  | 'terminal'
  | 'agent'
  | 'run'
  | 'document'
  | 'change'
  | 'conversation'
  | 'meeting'
  | 'transcript'
  | 'task';

export type WorkGraphStatus =
  | 'idle'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'error'
  | 'stopped'
  | 'stale';

export type WorkGraphDisclosure = 'existence' | 'summary' | 'details';

export interface ViewerWorkNode {
  id: string;
  kind: WorkGraphNodeKind;
  title: string;
  description?: string;
  status: WorkGraphStatus;
  disclosure: WorkGraphDisclosure;
  startedAt?: string;
  updatedAt: string;
  endedAt?: string;
  capabilities: WorkGraphCapability[];
  locked?: boolean;
}

export interface ViewerWorkEdge {
  id: string;
  fromId: string;
  toId: string;
  relation:
    | 'works-on'
    | 'runs-in'
    | 'operates-on'
    | 'produced'
    | 'edited'
    | 'attended'
    | 'discussed'
    | 'derived-from';
  label?: string;
  status: WorkGraphStatus;
  disclosure: WorkGraphDisclosure;
  startedAt?: string;
  updatedAt: string;
  endedAt?: string;
  capabilities: WorkGraphCapability[];
}

export interface WorkSourceStatus {
  source: 'cloud-compute' | 'local-compute' | 'document' | 'pipeline' | 'conversation' | 'meeting';
  health: 'available' | 'delayed' | 'disconnected' | 'authorization-unavailable';
  checkedAt: string;
  message?: string;
}

export interface WorkGraphSnapshot {
  schemaVersion: 1;
  scope: {
    personId: string;
    day: string;
    timezone: string;
    policyRevision: string;
  };
  revision: number;
  watermark: number;
  cursor: string;
  nodes: ViewerWorkNode[];
  edges: ViewerWorkEdge[];
  sources: WorkSourceStatus[];
  nextPageCursor?: string;
  partial: boolean;
}

export type WorkReferenceTarget = Exclude<WorkGraphSelection, null>;

export interface WorkReference {
  version: 1;
  personId: string;
  day: string;
  timezone: string;
  sessionId?: string;
  target: WorkReferenceTarget;
  eventId?: string;
  observedAt?: string;
}

export interface WorkReferenceResolution {
  reference: WorkReference;
  state: 'available' | 'unavailable';
  node?: ViewerWorkNode;
  edge?: ViewerWorkEdge;
}

export interface CollaborationRequest {
  schemaVersion: 1;
  id: string;
  organizationId: string;
  requesterId: string;
  ownerId: string;
  target: WorkReferenceTarget;
  capability: WorkGraphCapability;
  state: 'requested' | 'accepted' | 'declined' | 'expired' | 'revoked';
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  revision: number;
}

export type WorkGraphActionResponse =
  | {
    kind: 'route';
    capability: WorkGraphCapability;
    path: string;
  }
  | {
    kind: 'source-session';
    capability: WorkGraphCapability;
    sessionId: string;
    connectPath: string;
    expiresAt: string;
  };

export interface WorkGraphClientScope {
  viewerId: string;
  personId: string;
  day: string;
  timezone: string;
}

export interface WorkGraphSocketRequest {
  scope: WorkGraphClientScope;
  cursor: string;
  subscriptionGeneration: string;
  onMessage(message: unknown): void;
  onClose(): void;
  onError(): void;
}

export interface WorkGraphClientTransport {
  fetchSnapshot(request: { scope: WorkGraphClientScope; signal: AbortSignal }): Promise<unknown>;
  openWebSocket(request: WorkGraphSocketRequest): { close(): void };
}

export interface ClientWorkGraphState {
  scope: Omit<WorkGraphClientScope, 'viewerId'>;
  subscriptionGeneration: string;
  policyRevision?: string;
  watermark?: number;
  cursor?: string;
  nodes: Record<string, ViewerWorkNode>;
  edges: Record<string, ViewerWorkEdge>;
  sources: Record<string, WorkSourceStatus>;
  status: 'loading' | 'ready' | 'partial' | 'invalidated' | 'refetch-required';
  resetReason?: string;
}

export interface UseWorkGraphResult {
  graph: ClientWorkGraphState;
  status: ClientWorkGraphState['status'] | 'idle' | 'error';
  error: 'snapshot-unavailable' | 'invalid-snapshot' | 'stream-unavailable' | null;
  retry(): void;
}

export type UseWorkGraphHook = (options: {
  scope: WorkGraphClientScope;
  transport: WorkGraphClientTransport;
  enabled?: boolean;
}) => UseWorkGraphResult;

export interface WorkGraphComponentProps {
  nodes: ViewerWorkNode[];
  edges: ViewerWorkEdge[];
  selection: WorkGraphSelection;
  viewport: WorkGraphViewport;
  sources?: WorkSourceStatus[];
  state?: 'loading' | 'ready' | 'empty' | 'partial' | 'error';
  errorMessage?: string;
  className?: string;
  onSelectionChange(selection: WorkGraphSelection): void;
  onViewportChange(viewport: WorkGraphViewport): void;
  onRetry?: () => void;
  onOpen?: (selection: WorkReferenceTarget) => void;
  onReference?: (selection: WorkReferenceTarget) => void;
  onRequestCollaboration?: (selection: WorkReferenceTarget, capability: WorkGraphCapability) => void;
}

export type WorkGraphComponent = ComponentType<WorkGraphComponentProps>;
