// frontend/src/work-graph/ComputerLabView.tsx
//
// The activity panel's second body: this person's agent loops as a lab.
//
// The queue strip above lists the loops the day actually has — one card per
// run, newest first, exactly the rows `GET /api/agent-loops?person&day&timezone`
// returns. Picking one focuses its computer in the lab below, which is the
// whole relationship between the two: the strip is the list, the lab is the
// thing you work in.
//
// The provider is mounted with its own NETWORK OFF (`enabled={false}`,
// `useFixtures={false}`). The fleet is supplied here from the loop listing, and
// a provider left to poll `/api/devbox` would be asking a service this
// deployment does not expose — a 404 every five seconds per viewer — and, worse,
// `useFixtures` would fill the rail with invented boxes that look exactly like
// real ones. `canManage` is off for the same reason: there is no route behind
// create, rename or stop here, so those controls are not offered.

import { useEffect, useMemo, useState } from 'react';
import { ComputeProvider, ComputerLab } from '@connorhoehn/ui-components/compute';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuggestionCard,
} from '@connorhoehn/ui-components/shared';
import {
  computeStatusOfLoop,
  createAgentLoopComputeClient,
  loopCardMeta,
  useAgentLoopFleet,
} from './agentLoopFleet';

/** The status word a queue card wears, and its tone. */
const CARD_TONE: Record<string, 'info' | 'success' | 'danger' | 'neutral'> = {
  running: 'info',
  idle: 'success',
  error: 'danger',
  stopped: 'neutral',
  waiting: 'neutral',
};

export interface ComputerLabViewProps {
  idToken: string | null;
  personId: string;
  day: string;
  timezone: string;
  /** The run the reader arrived from, if any — the strip opens on it. */
  focusRunId?: string | null;
  className?: string;
}

export function ComputerLabView({
  idToken, personId, day, timezone, focusRunId = null, className,
}: ComputerLabViewProps) {
  const fleet = useAgentLoopFleet({ idToken, personId, day, timezone, enabled: true });
  const [selected, setSelected] = useState<string | null>(focusRunId);
  useEffect(() => { if (focusRunId) setSelected(focusRunId); }, [focusRunId]);

  // The newest loop, until the reader picks one. Not held as state on its own:
  // a default that outlived the list would focus a box the day no longer has.
  const focused = selected && fleet.loops.some((loop) => loop.runId === selected)
    ? selected
    : fleet.loops[0]?.runId ?? null;

  const client = useMemo(() => createAgentLoopComputeClient(idToken), [idToken]);

  if (fleet.loading && fleet.loops.length === 0) {
    return <LoadingState label="Reading this person’s loops…" testId="computer-lab-loading" />;
  }
  if (fleet.error && fleet.loops.length === 0) {
    return (
      <ErrorState
        title="The loops could not be read"
        description={fleet.error}
        actionLabel="Try again"
        onAction={fleet.refresh}
        testId="computer-lab-error"
      />
    );
  }
  if (fleet.loops.length === 0) {
    return (
      <EmptyState
        title="No agent loops today"
        description="A loop started from a conversation with /agent shows up here as its own computer."
        testId="computer-lab-empty"
      />
    );
  }

  return (
    <div className={className} data-testid="computer-lab-view">
      <div
        className="flex gap-2 overflow-x-auto border-b border-border bg-surface-hover/40 p-2"
        data-testid="computer-lab-queue"
      >
        {fleet.loops.map((loop) => {
          const status = computeStatusOfLoop(loop.status);
          return (
            <SuggestionCard
              key={loop.runId}
              reason={loop.label}
              title={loop.title}
              label={status}
              tone={CARD_TONE[status] ?? 'neutral'}
              meta={loopCardMeta(loop)}
              actionLabel={loop.runId === focused ? 'Focused' : 'Focus'}
              onSelect={() => setSelected(loop.runId)}
              className="w-[19rem] shrink-0"
              data-testid={`computer-lab-queue-card${loop.runId === focused ? '-focused' : ''}`}
            />
          );
        })}
      </div>
      <ComputeProvider
        client={client}
        computers={fleet.computers}
        useFixtures={false}
        enabled={false}
        pollIntervalMs={0}
        canManage={false}
      >
        <ComputerLab
          open
          variant="inline"
          chrome="app"
          onClose={() => undefined}
          focusComputerId={focused}
          className="min-h-0 flex-1"
        />
      </ComputeProvider>
    </div>
  );
}

export default ComputerLabView;
