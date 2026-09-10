// frontend/src/providers/PipelinesDomainProvider.tsx
//
// Pipelines domain provider — extracted from AppLayout (Wave C3).
//
// Owns every pipelines-domain concern that used to live inline in the
// AppLayout orchestration hub:
//   - <EventStreamProvider> + <PipelineRunsProvider> mounts (single shared
//     runs store for the whole app — the cross-pipeline approvals page and
//     the document-trigger hook both read it).
//   - WebSocket pipeline source (useWebSocketPipelineEvents → dispatchEnvelope).
//   - Activity-bus → pipeline trigger wiring (useDocumentTriggers).
//   - Webhook trigger wiring (useWebhookTriggers).
//   - Pipeline-run → activity-bus relay (usePipelineActivityRelay).
//   - Pending-approvals count (usePendingApprovals).
//   - Pipeline index (localStorage/remote list, read once on mount).
//
// The app shell only needs two small values back (thin bridge):
//   - pendingApprovalsCount → badge in the pipelines sub-nav
//   - pipelineIndex → sidebar "Pipelines" section
//
// Mounted globally (around the whole layout) rather than on the /pipelines
// subtree because the domain feeds the global shell (sidebar + badge) and
// the document/webhook triggers must fire regardless of the active route.

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { EventStreamProvider, useEventStreamContext } from '../components/pipelines/context/EventStreamContext';
import { PipelineRunsProvider } from '../components/pipelines/context/PipelineRunsContext';
import { useDocumentTriggers } from '../components/pipelines/hooks/useDocumentTriggers';
import { useWebhookTriggers } from '../components/pipelines/hooks/useWebhookTriggers';
import { usePendingApprovals } from '../components/pipelines/hooks/usePendingApprovals';
import { usePipelineActivityRelay } from '../components/pipelines/hooks/usePipelineActivityRelay';
import { useWebSocketPipelineEvents } from '../components/pipelines/context/WebSocketEventAdapter';
import { type PipelineIndexEntry } from '../components/pipelines/persistence/pipelineStorage';
import { listPipelines } from '../components/pipelines/persistence/pipelineStorageRemote';
import type { ActivityEvent } from '../hooks/useActivityBus';

// ---------------------------------------------------------------------------
// Context (thin bridge for the app shell)
// ---------------------------------------------------------------------------

export interface PipelinesDomainValue {
  /** Cross-pipeline pending-approvals count — badged in the sub-nav. */
  pendingApprovalsCount: number;
  /** Pipeline index — drives the sidebar "Pipelines" section. */
  pipelineIndex: PipelineIndexEntry[];
}

const PipelinesDomainContext = createContext<PipelinesDomainValue | null>(null);

/** The same value, or `null` outside the provider — for surfaces that only get BETTER with it. */
export function usePipelinesDomainOptional(): PipelinesDomainValue | null {
  return useContext(PipelinesDomainContext);
}

export function usePipelinesDomain(): PipelinesDomainValue {
  const ctx = useContext(PipelinesDomainContext);
  if (!ctx) throw new Error('usePipelinesDomain must be used within <PipelinesDomainProvider>');
  return ctx;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface PipelinesDomainProviderProps {
  /** Activity bus events — cross-domain coupling: doc.finalize /
   * doc.comment / doc.add_item events fire matching pipeline triggers. */
  activityEvents: ActivityEvent[];
  /** Activity bus publisher — pipeline run-lifecycle events are mirrored
   * onto the bus so they show up in BigBrotherPanel / ActivityFeed. */
  activityPublish: (eventType: string, detail: Record<string, unknown>) => void;
  children: ReactNode;
}

/**
 * Wraps children in the pipelines event-stream + runs providers so the
 * cross-pipeline approvals page and the document-trigger hook can share a
 * single runs store for the whole app. Events are sourced from the gateway
 * WS bridge — there is no other producer.
 */
export function PipelinesDomainProvider({ activityEvents, activityPublish, children }: PipelinesDomainProviderProps) {
  return (
    <EventStreamProvider>
      <PipelineRunsProvider>
        <PipelinesDomainInner activityEvents={activityEvents} activityPublish={activityPublish}>
          {children}
        </PipelinesDomainInner>
      </PipelineRunsProvider>
    </EventStreamProvider>
  );
}

function PipelinesDomainInner({ activityEvents, activityPublish, children }: PipelinesDomainProviderProps) {
  // Pipeline index — read from localStorage on mount.
  const [pipelineIndex, setPipelineIndex] = useState<PipelineIndexEntry[]>([]);
  useEffect(() => {
    void listPipelines().then(setPipelineIndex);
  }, []);

  // Wire the activity bus to pipeline triggers (PIPELINES_PLAN.md §5.1).
  // Fires once per new doc.finalize / doc.comment / doc.add_item event
  // against any published pipeline whose triggerBinding matches.
  useDocumentTriggers(activityEvents);

  // Webhook variant — listens for `pipeline.webhook.triggered` events on the
  // EventStream and fires runs whose triggerBinding matches by webhookPath.
  useWebhookTriggers();

  // WebSocket pipeline source — the only event producer. Subscribes to
  // 'pipeline:all' on the gateway and forwards decoded envelopes to
  // EventStreamContext. Mounted here because this is the first component
  // inside both <WebSocketProvider> and <EventStreamProvider>, and it
  // covers all routes (editor + observability + approvals).
  const { dispatchEnvelope } = useEventStreamContext();
  useWebSocketPipelineEvents({
    channel: 'pipeline:all',
    onEvent: (env) => dispatchEnvelope(env),
    enabled: true,
  });

  // Cross-pipeline pending-approvals count — badged in the sub-nav.
  const pendingApprovals = usePendingApprovals();
  const pendingApprovalsCount = pendingApprovals.length;

  // Mirror pipeline run-lifecycle events onto the activity bus so they show
  // up in BigBrotherPanel / ActivityFeed / ActivityPanel alongside doc.* and
  // social.* entries. No-op when the event source is the gateway (the bridge
  // publishes directly in that mode — see usePipelineActivityRelay).
  usePipelineActivityRelay(activityPublish);

  return (
    <PipelinesDomainContext.Provider value={{ pendingApprovalsCount, pipelineIndex }}>
      {children}
    </PipelinesDomainContext.Provider>
  );
}
