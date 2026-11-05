// frontend/src/components/TabbedEventLog.tsx
//
// Dev panel that separates real-time WebSocket events by service type
// (Chat / Presence / Cursors / Reactions / System) so developers can inspect
// each service's traffic independently. Built on ui-components <Tabs> +
// <LogStream> primitives — no inline styles, no hand-rolled scroll/follow.

import { useMemo, useState } from 'react';
import { LogStream, Tabs, type LogLine, type TabItem } from '@connorhoehn/ui-components/shared';
import type { GatewayMessage } from '../types/gateway';

export interface LogEntry {
  id: string;
  direction: 'sent' | 'received';
  message: GatewayMessage | Record<string, unknown>;
  timestamp: string;
}

type Tab = 'Chat' | 'Presence' | 'Cursors' | 'Reactions' | 'System';

const TABS: Tab[] = ['Chat', 'Presence', 'Cursors', 'Reactions', 'System'];

function matchesTab(entry: LogEntry, tab: Tab): boolean {
  const type = entry.message.type;
  if (!type) return tab === 'System';
  switch (tab) {
    case 'Chat':
      return typeof type === 'string' && type.startsWith('chat:');
    case 'Presence':
      return type === 'presence';
    case 'Cursors':
      return type === 'cursor';
    case 'Reactions':
      return typeof type === 'string' && type.startsWith('reactions:');
    case 'System':
      return (
        type === 'error' ||
        type === 'session' ||
        (typeof type === 'string' &&
          !type.startsWith('chat:') &&
          type !== 'presence' &&
          type !== 'cursor' &&
          !type.startsWith('reactions:'))
      );
    default:
      return false;
  }
}

function toLogLine(entry: LogEntry): LogLine {
  return {
    id: entry.id,
    timestamp: new Date(entry.timestamp).toLocaleTimeString(),
    source: entry.direction === 'sent' ? 'SENT' : 'RECV',
    message: (
      <pre className="m-0 whitespace-pre-wrap break-all max-h-20 overflow-y-auto bg-transparent">
        {JSON.stringify(entry.message, null, 2)}
      </pre>
    ),
  };
}

interface Props {
  entries: LogEntry[];
}

export function TabbedEventLog({ entries }: Props) {
  const [activeTab, setActiveTab] = useState<Tab>('Chat');

  const tabCounts = useMemo(() => {
    const counts: Record<Tab, number> = {
      Chat: 0,
      Presence: 0,
      Cursors: 0,
      Reactions: 0,
      System: 0,
    };
    for (const entry of entries) {
      for (const tab of TABS) {
        if (matchesTab(entry, tab)) counts[tab]++;
      }
    }
    return counts;
  }, [entries]);

  const items: TabItem[] = useMemo(
    () =>
      TABS.map((tab) => ({
        id: tab,
        label: tab,
        badge: tabCounts[tab],
      })),
    [tabCounts],
  );

  const lines = useMemo(
    () => entries.filter((entry) => matchesTab(entry, activeTab)).map(toLogLine),
    [entries, activeTab],
  );

  return (
    <div className="border-t border-[var(--color-border)] pt-4 mt-4 flex flex-col gap-3">
      <Tabs
        items={items}
        value={activeTab}
        onValueChange={(id) => setActiveTab(id as Tab)}
        variant="segmented"
        size="sm"
        aria-label="Event log categories"
      />
      <LogStream
        lines={lines}
        title={`Event Log (${entries.length})`}
        showLevel={false}
        emptyMessage="No events yet."
        maxHeight="300px"
      />
    </div>
  );
}
