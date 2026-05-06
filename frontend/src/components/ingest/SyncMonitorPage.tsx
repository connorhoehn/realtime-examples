// frontend/src/components/ingest/SyncMonitorPage.tsx
//
// Live visualization of active syncs with progress bars and event log stream.
// Subscribes to ingest:progress WebSocket channel for real-time updates.

import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

interface SyncProgress {
  sourceId: string;
  sourceName: string;
  status: 'active' | 'completed' | 'error';
  filesFound: number;
  filesFetched: number;
  filesMapped: number;
  filesMaterialized: number;
  filesTriggered: number;
  errors: number;
  startedAt: string;
}

interface IngestEvent {
  type: string;
  timestamp: string;
  [key: string]: any;
}

export const SyncMonitorPage: React.FC = () => {
  const [activeSyncs, setActiveSyncs] = useState<Map<string, SyncProgress>>(new Map());
  const [events, setEvents] = useState<IngestEvent[]>([]);
  const [autoScroll, setAutoScroll] = useState(true);
  const eventsEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // TODO: Connect to WebSocket ingest:progress channel
    // For now, placeholder empty state

    // Example WebSocket subscription (pseudo-code):
    // ws.subscribe('ingest:progress', (event: IngestEvent) => {
    //   handleIngestEvent(event);
    // });

    return () => {
      // TODO: Unsubscribe from WebSocket
    };
  }, []);

  useEffect(() => {
    if (autoScroll && eventsEndRef.current) {
      eventsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [events, autoScroll]);

  const handleIngestEvent = (event: IngestEvent) => {
    setEvents((prev) => [...prev, event]);

    // Update sync progress based on event type
    if (event.type === 'sync.started') {
      setActiveSyncs((prev) => {
        const next = new Map(prev);
        next.set(event.sourceId, {
          sourceId: event.sourceId,
          sourceName: event.sourceName || event.sourceId,
          status: 'active',
          filesFound: event.fileCount || 0,
          filesFetched: 0,
          filesMapped: 0,
          filesMaterialized: 0,
          filesTriggered: 0,
          errors: 0,
          startedAt: event.timestamp,
        });
        return next;
      });
    } else if (event.type === 'sync.completed') {
      setActiveSyncs((prev) => {
        const next = new Map(prev);
        const sync = next.get(event.sourceId);
        if (sync) {
          next.set(event.sourceId, { ...sync, status: 'completed' });
        }
        return next;
      });
    } else if (event.type === 'sync.file.fetched') {
      setActiveSyncs((prev) => {
        const next = new Map(prev);
        const sync = next.get(event.sourceId);
        if (sync) {
          next.set(event.sourceId, { ...sync, filesFetched: sync.filesFetched + 1 });
        }
        return next;
      });
    }
  };

  const getProgressPercentage = (sync: SyncProgress): number => {
    if (sync.filesFound === 0) return 0;
    return Math.round((sync.filesMaterialized / sync.filesFound) * 100);
  };

  return (
    <div className="container mx-auto p-6">
      <div className="mb-6">
        <h1 className="text-3xl font-bold mb-2">Sync Monitor</h1>
        <p className="text-gray-600">Real-time sync progress and event stream</p>
      </div>

      {/* Active Syncs */}
      <div className="bg-white rounded-lg shadow p-6 mb-6">
        <h2 className="text-xl font-semibold mb-4">Active Syncs</h2>
        {activeSyncs.size === 0 ? (
          <p className="text-gray-500">No active syncs</p>
        ) : (
          <div className="space-y-4">
            {Array.from(activeSyncs.values()).map((sync) => (
              <div key={sync.sourceId} className="border border-gray-200 rounded p-4">
                <div className="flex justify-between items-center mb-2">
                  <div className="font-medium">{sync.sourceName}</div>
                  <div className="text-sm text-gray-600">{getProgressPercentage(sync)}%</div>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2 mb-2">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                    style={{ width: `${getProgressPercentage(sync)}%` }}
                  />
                </div>
                <div className="text-sm text-gray-600">
                  Fetched: {sync.filesFetched} | Mapped: {sync.filesMapped} |
                  Materialized: {sync.filesMaterialized} | Errors: {sync.errors}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Event Log */}
      <div className="bg-white rounded-lg shadow p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-semibold">Event Log</h2>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="rounded"
            />
            Auto-scroll
          </label>
        </div>
        <div className="border border-gray-200 rounded p-4 h-96 overflow-y-auto font-mono text-xs">
          {events.length === 0 ? (
            <div className="text-gray-500 text-center py-8">No events yet</div>
          ) : (
            events.map((event, idx) => (
              <div key={idx} className="mb-1">
                <span className="text-gray-500">
                  {new Date(event.timestamp).toLocaleTimeString()}
                </span>{' '}
                <span className="text-blue-600">{event.type}</span>{' '}
                <span className="text-gray-700">{JSON.stringify(event).substring(0, 100)}</span>
              </div>
            ))
          )}
          <div ref={eventsEndRef} />
        </div>
      </div>
    </div>
  );
};
