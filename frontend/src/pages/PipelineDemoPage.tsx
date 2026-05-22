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
    fetch(`${platformApi}/api/capabilities/pipelines`)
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
        headers: { 'Content-Type': 'application/json' },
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

  return (
    <div style={{ padding: '1.5rem', maxWidth: 960, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ marginBottom: '1.25rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.75rem' }}>
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>
          Pipeline Demo
        </h1>
        <p style={{ margin: '0.25rem 0 0', fontSize: 13, color: '#64748b' }}>
          Trigger a pipeline run and watch live execution events via WebSocket.
          Channel format: <code>pipeline:run:&#123;runId&#125;</code>
        </p>
        <p style={{ margin: '0.25rem 0 0', fontSize: 12, color: connectionState === 'connected' ? '#16a34a' : '#dc2626' }}>
          WS: {connectionState}
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
        {/* Left — pipeline list */}
        <section>
          <h3 style={{ margin: '0 0 0.5rem', fontSize: 14, fontWeight: 600, color: '#374151' }}>
            Available pipelines
          </h3>

          {fetchError && (
            <div style={{ fontSize: 13, color: '#dc2626', marginBottom: 8 }}>
              Failed to load: {fetchError}
            </div>
          )}

          {!fetchError && pipelines.length === 0 && (
            <p style={{ fontSize: 13, color: '#94a3b8' }}>
              No pipelines registered. Run <code>./scripts/seed-dev.sh</code> or check platform-api.
            </p>
          )}

          {pipelines.map(p => (
            <div
              key={p.name}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid #f1f5f9' }}
            >
              <span style={{ flex: 1, fontSize: 14, fontFamily: 'monospace', color: '#1e293b' }}>
                {p.name}
              </span>
              <button
                onClick={() => { void trigger(p.name); }}
                disabled={!p.enabled || triggering || connectionState !== 'connected'}
                style={{
                  padding: '4px 12px', fontSize: 12, fontWeight: 600,
                  background: p.enabled && !triggering && connectionState === 'connected' ? '#2563eb' : '#94a3b8',
                  color: '#fff', border: 'none', borderRadius: 5,
                  cursor: p.enabled && !triggering && connectionState === 'connected' ? 'pointer' : 'not-allowed',
                }}
              >
                {triggering ? 'Triggering…' : 'Trigger'}
              </button>
            </div>
          ))}

          {triggerError && (
            <div style={{ marginTop: 8, fontSize: 13, color: '#dc2626' }}>
              Trigger failed: {triggerError}
            </div>
          )}
        </section>

        {/* Right — live event stream */}
        <section>
          <h3 style={{ margin: '0 0 0.5rem', fontSize: 14, fontWeight: 600, color: '#374151' }}>
            {currentRunId
              ? <span>Run <code style={{ fontSize: 12 }}>{currentRunId}</code></span>
              : 'Click Trigger to see live events'}
          </h3>

          <div style={{
            border: '1px solid #e2e8f0', borderRadius: 8,
            padding: '0.75rem', height: 384, overflowY: 'auto',
            background: '#0f172a', fontFamily: 'monospace', fontSize: 12,
          }}>
            {events.length === 0 ? (
              <span style={{ color: '#64748b' }}>
                {currentRunId ? 'Waiting for events…' : '— no run active —'}
              </span>
            ) : (
              events.map((e, i) => (
                <div
                  key={i}
                  style={{
                    padding: '2px 0',
                    borderBottom: '1px solid #1e293b',
                    color: e.type.includes('completed') ? '#86efac'
                      : e.type.includes('started') ? '#93c5fd'
                      : e.type.includes('failed') ? '#fca5a5'
                      : '#e2e8f0',
                  }}
                >
                  <span style={{ color: '#64748b' }}>[{e.timestamp.substring(11, 19)}]</span>
                  {' '}
                  <strong>{e.type}</strong>
                  {e.stepId && <span style={{ color: '#fbbf24' }}> step={e.stepId}</span>}
                  {e.status && <span style={{ color: '#a78bfa' }}> status={e.status}</span>}
                </div>
              ))
            )}
          </div>

          {currentRunId && events.length > 0 && (
            <p style={{ margin: '0.5rem 0 0', fontSize: 11, color: '#94a3b8' }}>
              {events.length} event{events.length !== 1 ? 's' : ''} received
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page export
// ---------------------------------------------------------------------------

export function PipelineDemoPage() {
  return <PipelineDemoInner />;
}
