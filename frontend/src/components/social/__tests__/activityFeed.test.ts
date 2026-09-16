// The Activity view as data: what is listed, in what order, under which day,
// leading where — and what the shelf badge counts.

import { describe, it, expect } from 'vitest';
import { buildActivityFeed, approvalIsMine, activityEventHref, formatRunDuration } from '../activityFeed';
import type { ActivityEvent } from '../../../hooks/useActivityBus';
import type { PendingApproval } from '../../pipelines/hooks/usePendingApprovals';
import type { CallLogEntry } from '../../../hooks/useCallLog';

const now = new Date('2026-09-10T15:00:00Z');
const today = (h: number) => `2026-09-10T${String(h).padStart(2, '0')}:00:00Z`;
const yesterday = (h: number) => `2026-09-09T${String(h).padStart(2, '0')}:00:00Z`;

const event = (over: Partial<ActivityEvent>): ActivityEvent => ({
  id: 'e1',
  eventType: 'doc.comment',
  detail: { documentId: 'doc-1', documentTitle: 'Launch plan' },
  timestamp: today(10),
  userId: 'bob',
  displayName: 'Bob Martinez',
  source: 'remote',
  ...over,
});

const approval = (over: Partial<PendingApproval>): PendingApproval => ({
  runId: 'run-1',
  pipelineId: 'pipe-1',
  stepId: 'approve',
  approvers: [],
  requestedAt: today(12),
  ...over,
});

const call = (over: Partial<CallLogEntry>): CallLogEntry => ({
  userId: 'grace',
  callId: 'call-1',
  direction: 'incoming',
  callerId: 'bob',
  callerName: 'Bob Martinez',
  targetUserIds: ['grace'],
  lobbyName: 'dm:bob:grace',
  audioOnly: true,
  outcome: 'missed',
  startedAt: today(11),
  ...over,
});

describe('buildActivityFeed', () => {
  it('folds approvals, missed calls and activity into one list, newest first, grouped by day', () => {
    const feed = buildActivityFeed({
      now,
      me: 'grace',
      events: [event({ id: 'e1', timestamp: today(10) }), event({ id: 'e2', timestamp: yesterday(9) })],
      approvals: [approval({})],
      missedCalls: [call({})],
    });
    expect(feed.days.map((d) => d.label)).toEqual(['Today', 'Yesterday']);
    // The approval is pinned above the days, with its decision on it.
    expect(feed.waiting.map((i) => i.kind)).toEqual(['approval']);
    expect(feed.waiting[0].approval).toEqual({ runId: 'run-1', stepId: 'approve', pipelineId: 'pipe-1' });
    expect(feed.days[0].items.map((i) => i.kind)).toEqual(['call', 'activity']);
    expect(feed.days[1].items.map((i) => i.id)).toEqual(['event:e2']);
    expect(feed.older).toBe(0);
  });

  it('badges only what is waiting on the person: approvals for them and unseen missed calls', () => {
    const feed = buildActivityFeed({
      now,
      me: 'grace',
      events: [event({}), event({ id: 'e2' })],
      approvals: [
        approval({ runId: 'mine', approvers: [{ type: 'user', value: 'grace' }] }),
        approval({ runId: 'theirs', approvers: [{ type: 'user', value: 'bob' }] }),
        approval({ runId: 'role', approvers: [{ type: 'role', value: 'reviewers' }] }),
      ],
      missedCalls: [call({ callId: 'seen', seenAt: today(12) }), call({ callId: 'unseen' })],
    });
    // Somebody else's approval is not listed at all.
    expect(feed.waiting.map((i) => i.id)).toEqual(['approval:mine:approve', 'approval:role:approve']);
    // 2 approvals + 1 unseen call; the seen call is listed but not counted.
    expect(feed.unread).toBe(3);
    expect(feed.days[0].items.find((i) => i.id === 'call:seen')?.unread).toBe(false);
  });

  it('leaves outgoing and answered calls to the Calls page', () => {
    const feed = buildActivityFeed({
      now, me: 'grace', events: [], approvals: [],
      missedCalls: [call({ direction: 'outgoing' }), call({ callId: 'c2', outcome: 'answered' })],
    });
    expect(feed.days).toEqual([]);
    expect(feed.unread).toBe(0);
  });

  it('says "You" for your own doings and a name, never an id, for anyone else', () => {
    const feed = buildActivityFeed({
      now,
      me: 'grace',
      events: [
        event({ id: 'a', userId: 'grace' }),
        event({ id: 'b', userId: 'bob', displayName: undefined }),
        event({ id: 'c', userId: 'zed', displayName: undefined }),
      ],
      approvals: [],
      missedCalls: [],
      nameFor: (id) => (id === 'bob' ? 'Bob Martinez' : undefined),
    });
    const titles = feed.days[0].items.map((i) => i.title);
    expect(titles[0]).toMatch(/^You /);
    expect(titles[1]).toMatch(/^Bob Martinez /);
    expect(titles[2]).toMatch(/^Someone /);
    expect(titles.join(' ')).not.toContain('zed');
  });

  it('every row leads to its source', () => {
    const feed = buildActivityFeed({
      now,
      me: 'grace',
      events: [
        event({ id: 'doc' }),
        event({ id: 'run', eventType: 'pipeline.run.completed', detail: { pipelineId: 'p', runId: 'r' } }),
        event({ id: 'chat', eventType: 'doc.share_to_room', detail: { channel: 'room:pipeline-live' } }),
        event({ id: 'nowhere', eventType: 'social.follow', detail: {} }),
      ],
      approvals: [approval({ pipelineId: 'p 1', runId: 'r/1' })],
      missedCalls: [call({})],
      conversationPath: (c) => `/social/chat/c/${c}`,
    });
    const href = Object.fromEntries([...feed.waiting, ...feed.days[0].items].map((i) => [i.id, i.href]));
    // A run opens BESIDE the chat — the Activity feed with the run panel next
    // to it when the event knows no conversation — never the pipeline page.
    expect(href['approval:r/1:approve']).toBe('/social/chat?panel=run:p+1:r%2F1');
    expect(href['call:call-1']).toBe('/social/calls');
    expect(href['event:doc']).toBe('/documents/doc-1');
    expect(href['run:r']).toBe('/social/chat?panel=run:p:r');
    expect(href['event:chat']).toBe('/social/chat/c/room:pipeline-live');
    expect(href['event:nowhere']).toBeUndefined();
  });

  it('caps at the most recent rows and counts the rest', () => {
    const events = Array.from({ length: 50 }, (_, i) =>
      event({ id: `e${i}`, timestamp: new Date(now.getTime() - i * 60_000).toISOString() }));
    const feed = buildActivityFeed({ now, me: 'grace', events, approvals: [], missedCalls: [], limit: 40 });
    expect(feed.days.reduce((n, d) => n + d.items.length, 0)).toBe(40);
    expect(feed.older).toBe(10);
  });

  it('drops rows whose timestamp cannot be placed on a day', () => {
    const feed = buildActivityFeed({
      now, me: 'grace', approvals: [], missedCalls: [],
      events: [event({ id: 'bad', timestamp: 'not a date' }), event({ id: 'ok' })],
    });
    expect(feed.days[0].items.map((i) => i.id)).toEqual(['event:ok']);
  });
});

describe('approvalIsMine', () => {
  it('counts an approval with no named approvers, a role, or me; not one naming only others', () => {
    expect(approvalIsMine(approval({ approvers: [] }), 'grace')).toBe(true);
    expect(approvalIsMine(approval({ approvers: [{ type: 'role', value: 'ops' }] }), 'grace')).toBe(true);
    expect(approvalIsMine(approval({ approvers: [{ type: 'user', value: 'grace' }] }), 'grace')).toBe(true);
    expect(approvalIsMine(approval({ approvers: [{ type: 'user', value: 'bob' }] }), 'grace')).toBe(false);
  });
});

describe('activityEventHref', () => {
  it('prefers the document over the pipeline over the channel', () => {
    const e = event({ detail: { documentId: 'd', pipelineId: 'p', runId: 'r', channel: 'c' } });
    expect(activityEventHref(e, (c) => `/chat/${c}`)).toBe('/documents/d');
    expect(activityEventHref(event({ detail: { pipelineId: 'p' } }))).toBe('/pipelines/p');
    // No way to address a channel → no link rather than a guessed one.
    expect(activityEventHref(event({ detail: { channel: 'c' } }))).toBeUndefined();
  });
});

describe('approval rows', () => {
  it('reads back what the person typed: the command and its instruction, then the pipeline\'s name', () => {
    const feed = buildActivityFeed({
      now, me: 'grace', events: [], missedCalls: [],
      approvals: [
        approval({ runId: 'r1', pipelineId: 'document-agent-edit', runContext: { instruction: 'delete the second paragraph' }, requestedBy: 'Bob' }),
        approval({ runId: 'r2', pipelineId: 'call-transcription', stepName: 'Review' }),
      ],
      pipelineNameFor: (id) => ({ 'document-agent-edit': 'Document agent edit', 'call-transcription': 'Call transcription' })[id],
      commandFor: (id) => (id === 'document-agent-edit' ? '/doc' : undefined),
    });
    expect(feed.waiting.map((i) => i.title)).toEqual([
      'Waiting for your approval: /doc delete the second paragraph',
      'Waiting for your approval: Call transcription',
    ]);
    expect(feed.waiting[0].meta).toBe('Document agent edit · asked by Bob');
    expect(feed.waiting[1].meta).toBe('Call transcription · Review');
  });
});

describe('pipeline runs are one row each', () => {
  const started = (runId: string, pipelineId: string, over: Partial<ActivityEvent> = {}) =>
    event({ id: `s-${runId}`, eventType: 'pipeline.run.started', detail: { runId, pipelineId, triggeredBy: { userId: 'grace' } }, timestamp: today(9), userId: 'grace', displayName: 'Grace', source: 'local', ...over });
  const completed = (runId: string, durationMs: number) =>
    event({ id: `c-${runId}`, eventType: 'pipeline.run.completed', detail: { runId, durationMs }, timestamp: today(9), userId: 'grace', source: 'local' });
  const names = (id: string) => ({ 'document-agent-edit': 'Document agent edit', 'call-transcription': 'Call transcription' })[id];

  it('collapses started + completed into one row, in the pipeline\'s name and in seconds', () => {
    const feed = buildActivityFeed({
      now, me: 'grace', approvals: [], missedCalls: [], pipelineNameFor: names,
      events: [completed('r1', 7173), started('r1', 'document-agent-edit')],
    });
    expect(feed.days[0].items).toHaveLength(1);
    expect(feed.days[0].items[0].title).toBe('Your Document agent edit run finished in 7s');
    expect(feed.days[0].items[0].href).toBe('/social/chat?panel=run:document-agent-edit:r1');
    expect(feed.days[0].items[0].title).not.toMatch(/ms/);
  });

  it('says who started a run only when it is not the viewer', () => {
    const feed = buildActivityFeed({
      now, me: 'grace', approvals: [], missedCalls: [], pipelineNameFor: names,
      events: [
        started('mine', 'call-transcription'),
        started('bobs', 'call-transcription', { userId: 'bob', displayName: 'Bob Martinez', source: 'remote', detail: { runId: 'bobs', pipelineId: 'call-transcription', triggeredBy: { userId: 'bob' } } }),
        event({ id: 'c-bobs', eventType: 'pipeline.run.completed', detail: { runId: 'bobs', durationMs: 72_000 }, userId: 'bob', displayName: 'Bob Martinez' }),
      ],
    });
    const titles = feed.days[0].items.map((i) => i.title).sort();
    expect(titles).toEqual([
      'Bob Martinez’s Call transcription run finished in 1m 12s',
      'You started a Call transcription run',
    ]);
  });

  it('a failed run says so and keeps the producer\'s error as the second line', () => {
    const feed = buildActivityFeed({
      now, me: 'grace', approvals: [], missedCalls: [], pipelineNameFor: names,
      events: [started('r9', 'document-agent-edit'), event({ id: 'f', eventType: 'pipeline.run.failed', detail: { runId: 'r9', error: 'model timed out' }, userId: 'grace' })],
    });
    expect(feed.days[0].items[0].title).toBe('Your Document agent edit run failed');
    expect(feed.days[0].items[0].meta).toBe('model timed out');
  });

  it('states the outcome as a field, so a view need not read it out of the sentence', () => {
    const outcomes = (events: ActivityEvent[]) => {
      const feed = buildActivityFeed({ now, me: 'grace', approvals: [], missedCalls: [], pipelineNameFor: names, events });
      return feed.days.flatMap((d) => d.items).map((i) => [i.id, i.outcome]);
    };
    const ended = (runId: string, eventType: string) =>
      event({ id: `x-${runId}`, eventType, detail: { runId }, userId: 'grace', source: 'local' });

    expect(outcomes([started('r1', 'document-agent-edit'), completed('r1', 1000)])).toEqual([['run:r1', 'succeeded']]);
    expect(outcomes([started('r2', 'document-agent-edit'), ended('r2', 'pipeline.run.failed')])).toEqual([['run:r2', 'failed']]);
    expect(outcomes([started('r3', 'document-agent-edit'), ended('r3', 'pipeline.run.cancelled')])).toEqual([['run:r3', 'cancelled']]);
    // Started and nothing since — as far as this client saw.
    expect(outcomes([started('r4', 'document-agent-edit')])).toEqual([['run:r4', 'running']]);
    // Blocked on a person is not "in progress".
    expect(outcomes([started('r5', 'document-agent-edit'), ended('r5', 'pipeline.approval.requested')])).toEqual([['run:r5', 'waiting']]);

    // A failure beats the start it came from: both events, one failed row.
    expect(outcomes([ended('r6', 'pipeline.run.failed'), started('r6', 'document-agent-edit')])).toEqual([['run:r6', 'failed']]);
  });

  it('reads a run by its LATEST terminal event, not a fixed failed > cancelled > completed order — so a retry under the same runId reports its own outcome', () => {
    const rowsFor = (events: ActivityEvent[]) =>
      buildActivityFeed({ now, me: 'grace', approvals: [], missedCalls: [], pipelineNameFor: names, events })
        .days.flatMap((d) => d.items);

    // Attempt 1 fails; the run is retried under the same runId; attempt 2
    // succeeds. One row, and it reads as the outcome that is actually true
    // now — not stuck on the first attempt's failure.
    const retriedThenSucceeded = rowsFor([
      started('r20', 'document-agent-edit', { timestamp: today(9) }),
      event({ id: 'f20', eventType: 'pipeline.run.failed', detail: { runId: 'r20', error: 'model timed out' }, timestamp: today(10), userId: 'grace', source: 'local' }),
      started('r20', 'document-agent-edit', { id: 's20b', timestamp: today(11) }),
      event({ id: 'c20', eventType: 'pipeline.run.completed', detail: { runId: 'r20', durationMs: 2000 }, timestamp: today(12), userId: 'grace', source: 'local' }),
    ]);
    expect(retriedThenSucceeded).toHaveLength(1);
    expect(retriedThenSucceeded[0].outcome).toBe('succeeded');
    expect(retriedThenSucceeded[0].title).toBe('Your Document agent edit run finished in 2s');
    // The fold can honestly count the failed attempts it saw for this runId
    // (every one of them necessarily happened before this completion, since
    // completion is the latest event) — so the row says so.
    expect(retriedThenSucceeded[0].meta).toBe('Succeeded after 1 earlier failure');

    // The reverse: it completed, then failed later under the same runId —
    // the row is a failure, not stuck on the earlier success.
    const completedThenFailed = rowsFor([
      started('r21', 'document-agent-edit', { timestamp: today(9) }),
      event({ id: 'c21', eventType: 'pipeline.run.completed', detail: { runId: 'r21', durationMs: 2000 }, timestamp: today(10), userId: 'grace', source: 'local' }),
      event({ id: 'f21', eventType: 'pipeline.run.failed', detail: { runId: 'r21', error: 'downstream 500' }, timestamp: today(11), userId: 'grace', source: 'local' }),
    ]);
    expect(completedThenFailed).toHaveLength(1);
    expect(completedThenFailed[0].outcome).toBe('failed');
    expect(completedThenFailed[0].meta).toBe('downstream 500');

    // Failed, then retried and currently running again with no terminal
    // event yet: the row says it is running. A terminal event does not
    // outrank a start that is more recent than it.
    const failedThenRunning = rowsFor([
      started('r22', 'document-agent-edit', { timestamp: today(9) }),
      event({ id: 'f22', eventType: 'pipeline.run.failed', detail: { runId: 'r22', error: 'model timed out' }, timestamp: today(10), userId: 'grace', source: 'local' }),
      started('r22', 'document-agent-edit', { id: 's22b', timestamp: today(11) }),
    ]);
    expect(failedThenRunning).toHaveLength(1);
    expect(failedThenRunning[0].outcome).toBe('running');
    expect(failedThenRunning[0].title).toBe('You started a Document agent edit run');
    expect(failedThenRunning[0].meta).toBeUndefined();

    // Failed, retried, and the retry is itself waiting on an approval: the
    // stale first-attempt failure does not win over the run's current state.
    const failedThenAwaitingAgain = rowsFor([
      started('r23', 'document-agent-edit', { timestamp: today(9) }),
      event({ id: 'f23', eventType: 'pipeline.run.failed', detail: { runId: 'r23', error: 'model timed out' }, timestamp: today(10), userId: 'grace', source: 'local' }),
      started('r23', 'document-agent-edit', { id: 's23b', timestamp: today(11) }),
      event({ id: 'a23', eventType: 'pipeline.approval.requested', detail: { runId: 'r23', stepId: 'approve' }, timestamp: today(12), userId: 'grace', source: 'local' }),
    ]);
    expect(failedThenAwaitingAgain).toHaveLength(1);
    expect(failedThenAwaitingAgain[0].outcome).toBe('waiting');
    expect(failedThenAwaitingAgain[0].title).toBe('You started a Document agent edit run');
    expect(failedThenAwaitingAgain[0].meta).toBe('Waiting for approval');
  });

  it('breaks an exact timestamp tie between terminal events deterministically, and never lets a missing timestamp outrank a real one', () => {
    const rowsFor = (events: ActivityEvent[]) =>
      buildActivityFeed({ now, me: 'grace', approvals: [], missedCalls: [], pipelineNameFor: names, events })
        .days.flatMap((d) => d.items);

    // Two terminal events at the exact same millisecond: not resolvable by
    // recency, so it falls back to the same bias single-attempt code used —
    // failed reads as the more consequential fact.
    const exactTie = rowsFor([
      started('r24', 'document-agent-edit', { timestamp: today(9) }),
      event({ id: 'f24', eventType: 'pipeline.run.failed', detail: { runId: 'r24', error: 'tied' }, timestamp: today(10), userId: 'grace', source: 'local' }),
      event({ id: 'c24', eventType: 'pipeline.run.completed', detail: { runId: 'r24', durationMs: 500 }, timestamp: today(10), userId: 'grace', source: 'local' }),
    ]);
    expect(exactTie).toHaveLength(1);
    expect(exactTie[0].outcome).toBe('failed');

    // A completed event with no readable timestamp cannot beat a failed
    // event with a real one, even though it was folded in after it — an
    // event we cannot place in time never outranks one we can.
    const missingTimestampLoses = rowsFor([
      started('r25', 'document-agent-edit', { timestamp: today(9) }),
      event({ id: 'f25', eventType: 'pipeline.run.failed', detail: { runId: 'r25', error: 'real failure' }, timestamp: today(10), userId: 'grace', source: 'local' }),
      event({ id: 'c25', eventType: 'pipeline.run.completed', detail: { runId: 'r25', durationMs: 500 }, timestamp: 'not a date', userId: 'grace', source: 'local' }),
    ]);
    expect(missingTimestampLoses).toHaveLength(1);
    expect(missingTimestampLoses[0].outcome).toBe('failed');
  });

  it('does not repeat an approval request that is already listed under Waiting on you', () => {
    const feed = buildActivityFeed({
      now, me: 'grace', missedCalls: [],
      approvals: [approval({ runId: 'r1', pipelineId: 'document-agent-edit' })],
      events: [event({ id: 'a', eventType: 'pipeline.approval.requested', detail: { runId: 'r1', stepId: 'approve' }, userId: 'grace' })],
    });
    expect(feed.waiting).toHaveLength(1);
    expect(feed.days).toEqual([]);
  });
});

describe('formatRunDuration', () => {
  it('speaks in seconds and minutes, never milliseconds', () => {
    expect(formatRunDuration(7173)).toBe('7s');
    expect(formatRunDuration(420)).toBe('under a second');
    expect(formatRunDuration(72_000)).toBe('1m 12s');
    expect(formatRunDuration(120_000)).toBe('2m');
  });
});
