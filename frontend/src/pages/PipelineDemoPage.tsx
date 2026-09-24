// frontend/src/pages/PipelineDemoPage.tsx
//
// Demo page: list available pipelines from platform-api, trigger a run, and
// stream live pipeline:event frames via the existing WebSocket connection.
//
// Frame format (from PipelineWsRouter.emitEvent / WebSocketEventAdapter):
//   { type: 'pipeline:event', eventType, payload, channel, seq?, emittedAt? }
//
// Route: /pipeline-demo

import { useState, useEffect } from 'react';
import { useWebSocketContext } from '../contexts/WebSocketContext';
import type { GatewayMessage } from '../types/gateway';
import {
  Button,
  Card,
  EmptyState,
  PageSection,
  Banner,
  Chip,
} from '@connorhoehn/ui-components/shared';
import { platformAuthHeaders } from '../api/platformAuth';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PipelineEntry {
  name: string;
  enabled: boolean;
}

interface PipelineEvent {
  type: string;
  runId: string;
  stepId?: string;
  status?: string;
  timestamp: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function eventChipTone(eventType: string): 'success' | 'info' | 'danger' | 'neutral' {
  if (eventType.includes('completed')) return 'success';
  if (eventType.includes('started')) return 'info';
  if (eventType.includes('failed')) return 'danger';
  return 'neutral';
}

// ---------------------------------------------------------------------------
// EventStream — TODO(ui-components): need <EventStream> primitive for
// streaming pipeline/log output. Using Card + scrollable code list for now.
// ---------------------------------------------------------------------------

function EventStream({ events, currentRunId }: { events: PipelineEvent[]; currentRunId: string | null }) {
  return (
    <Card className="h-90 overflow-y-auto p-3 bg-code-surface text-code-text font-mono text-xs">
      {events.length === 0 ? (
        <span className="text-code-muted">
          {currentRunId ? 'Waiting for events…' : '— no run active —'}
        </span>
      ) : (
        <ul className="list-none m-0 p-0 flex flex-col gap-0.5">
          {events.map((e, i) => (
            <li key={i} className="flex items-baseline gap-2 py-0.5 border-b border-code-border">
              <span className="text-code-muted shrink-0">
                [{e.timestamp.substring(11, 19)}]
              </span>
              <Chip tone={eventChipTone(e.type)} size="xs" mono>
                {e.type}
              </Chip>
              {e.stepId && (
                <span className="text-code-yellow">step={e.stepId}</span>
              )}
              {e.status && (
                <span className="text-code-mauve">status={e.status}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Inner panel — uses WebSocketContext (already provided by AppLayout)
// ---------------------------------------------------------------------------

function PipelineDemoInner() {
  const { sendMessage, onMessage, connectionState } = useWebSocketContext();

  const [pipelines, setPipelines] = useState<PipelineEntry[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [currentRunId, setCurrentRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<PipelineEvent[]>([]);
  const [triggering, setTriggering] = useState(false);
  const [triggerError, setTriggerError] = useState<string | null>(null);

  // Fetch pipeline list from platform-api on mount
  useEffect(() => {
    const platformApi = (import.meta as unknown as { env: Record<string, string | undefined> }).env.VITE_PLATFORM_API_URL ?? 'http://localhost:3001';
    fetch(`${platformApi}/api/capabilities/pipelines`, { headers: platformAuthHeaders() })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<{ pipelines?: PipelineEntry[] }>;
      })
      .then(data => setPipelines(data.pipelines ?? []))
      .catch((e: unknown) => {
        console.error('[pipeline-demo] Failed to fetch pipelines', e);
        setFetchError(e instanceof Error ? e.message : String(e));
      });
  }, []);

  // Subscribe to pipeline:run:<runId> channel and collect events
  useEffect(() => {
    if (!currentRunId || connectionState !== 'connected') return;

    const channel = `pipeline:run:${currentRunId}`;
    sendMessage({ service: 'pipeline', action: 'subscribe', channel });

    const off = onMessage((frame: GatewayMessage) => {
      if (frame.type !== 'pipeline:event' || frame.channel !== channel) return;
      setEvents(prev => [...prev, {
        type: (frame.eventType as string | undefined) ?? frame.type,
        runId: currentRunId,
        stepId: frame.stepId as string | undefined,
        status: (frame.payload as Record<string, unknown> | undefined)?.status as string | undefined,
        timestamp: (frame.emittedAt != null
          ? new Date(frame.emittedAt as number).toISOString()
          : typeof frame.timestamp === 'string'
            ? frame.timestamp
            : new Date().toISOString()),
      }]);
    });

    return () => {
      sendMessage({ service: 'pipeline', action: 'unsubscribe', channel });
      off();
    };
  }, [currentRunId, connectionState, sendMessage, onMessage]);

  async function trigger(pipelineName: string) {
    setTriggering(true);
    setTriggerError(null);
    try {
      const platformApi = (import.meta as unknown as { env: Record<string, string | undefined> }).env.VITE_PLATFORM_API_URL ?? 'http://localhost:3001';
      const res = await fetch(`${platformApi}/api/pipelines/${pipelineName}/runs`, {
        method: 'POST',
        headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ payload: { hello: 'world' } }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { runId?: string };
      if (!data.runId) throw new Error('No runId in response');
      setCurrentRunId(data.runId);
      setEvents([]);
    } catch (e: unknown) {
      setTriggerError(e instanceof Error ? e.message : String(e));
    } finally {
      setTriggering(false);
    }
  }

  const wsStatusChip = (
    <Chip tone={connectionState === 'connected' ? 'success' : 'danger'} size="sm">
      WS: {connectionState}
    </Chip>
  );

  return (
    <div className="p-6 max-w-6xl mx-auto">
      {/* Page header */}
      <PageSection
        title="Pipeline Demo"
        description={
          `Trigger a pipeline run and watch live execution events via WebSocket. ` +
          `Channel format: pipeline:run:{runId}`
        }
        actions={wsStatusChip}
        className="mb-6"
      >
        <div className="grid grid-cols-2 gap-6">
          {/* Left — pipeline list */}
          <section>
            <h3 className="text-sm font-semibold text-text-primary mb-2">
              Available pipelines
            </h3>

            {fetchError && (
              <Banner variant="error" title="Failed to load" className="mb-3">
                {fetchError}
              </Banner>
            )}

            {!fetchError && pipelines.length === 0 && (
              <EmptyState
                icon="🔧"
                title="No pipelines registered"
                body="Run ./scripts/seed-dev.sh or check platform-api."
              />
            )}

            {pipelines.length > 0 && (
              <Card className="divide-y divide-border-subtle">
                {pipelines.map(p => (
                  <div key={p.name} className="flex items-center gap-2 px-3 py-2">
                    <code className="flex-1 text-sm text-text-primary">{p.name}</code>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={!p.enabled || triggering || connectionState !== 'connected'}
                      onClick={() => { void trigger(p.name); }}
                    >
                      {triggering ? 'Triggering…' : 'Trigger'}
                    </Button>
                  </div>
                ))}
              </Card>
            )}

            {triggerError && (
              <Banner variant="error" title="Trigger failed" className="mt-3">
                {triggerError}
              </Banner>
            )}
          </section>

          {/* Right — live event stream */}
          <section>
            <h3 className="text-sm font-semibold text-text-primary mb-2">
              {currentRunId ? (
                <>Run <code className="text-xs">{currentRunId}</code></>
              ) : (
                'Click Trigger to see live events'
              )}
            </h3>

            <EventStream events={events} currentRunId={currentRunId} />

            {currentRunId && events.length > 0 && (
              <p className="mt-2 text-xs text-text-tertiary">
                {events.length} event{events.length !== 1 ? 's' : ''} received
              </p>
            )}
          </section>
        </div>
      </PageSection>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page export
// ---------------------------------------------------------------------------

export function PipelineDemoPage() {
  return <PipelineDemoInner />;
}
