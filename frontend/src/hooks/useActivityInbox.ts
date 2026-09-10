// useActivityInbox — the data behind the chat's Activity view.
//
// Nothing here is a new subscription. The activity bus is the app's (one
// hydrate, one gateway channel, owned by App and handed down through the
// layout's outlet context); approvals come from the same hook the pipelines
// pages and the sub-nav badge read; missed calls from the same call log the
// Calls page lists. This folds them, via `buildActivityFeed`, and re-asks the
// two REST sources on a slow clock so a row does not sit on "waiting for your
// approval" after somebody else approved it.

import { useEffect, useMemo } from 'react';
import type { ActivityEvent } from './useActivityBus';
import { usePendingApprovalsState } from '../components/pipelines/hooks/usePendingApprovals';
import { useCallLog } from './useCallLog';
import { buildActivityFeed, type ActivityFeed } from '../components/social/activityFeed';

export interface UseActivityInboxOptions {
  idToken: string | null;
  /** The signed-in person. */
  me: string;
  activityEvents: readonly ActivityEvent[];
  nameFor?: (userId: string) => string | undefined;
  pipelineNameFor?: (pipelineId: string) => string | undefined;
  commandFor?: (pipelineId: string) => string | undefined;
  conversationPath?: (channel: string) => string;
  /** How often the missed-call list is re-asked. Default 60s; 0 disables. */
  refreshMs?: number;
}

export interface ActivityInbox extends ActivityFeed {
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useActivityInbox({
  idToken,
  me,
  activityEvents,
  nameFor,
  pipelineNameFor,
  commandFor,
  conversationPath,
  refreshMs = 60_000,
}: UseActivityInboxOptions): ActivityInbox {
  const approvals = usePendingApprovalsState();
  const calls = useCallLog(idToken, 'missed');

  useEffect(() => {
    if (!refreshMs || !idToken) return;
    const t = window.setInterval(() => {
      calls.refresh();
      approvals.retry();
    }, refreshMs);
    return () => window.clearInterval(t);
    // The two refreshers are stable callbacks; re-arming on them would only
    // reset the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshMs, idToken]);

  const feed = useMemo(
    () =>
      buildActivityFeed({
        events: activityEvents,
        approvals: approvals.approvals,
        missedCalls: calls.calls,
        me,
        nameFor,
        pipelineNameFor,
        commandFor,
        conversationPath,
      }),
    [activityEvents, approvals.approvals, calls.calls, me, nameFor, pipelineNameFor, commandFor, conversationPath],
  );

  return {
    ...feed,
    loading: approvals.isLoading || calls.loading,
    // The approvals fetch falls back to the run store on its own; only the
    // call log has a failure worth a sentence.
    error: calls.error,
    refresh: () => {
      calls.refresh();
      approvals.retry();
    },
  };
}
