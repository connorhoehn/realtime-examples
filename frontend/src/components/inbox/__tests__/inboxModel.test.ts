// The two claims this model exists to make, locked down.
//
//  1. A decision is not a task. It goes stale on the clock with nobody
//     acting, it is ranked by what is blocked behind it rather than by age,
//     and "expired" is a different fact from "overdue".
//  2. A decision with no write path offers no way to answer it. Not a
//     disabled button, not an empty handler — no choices at all, so a card
//     physically cannot draw a control that swallows an answer.

import { describe, expect, it } from 'vitest';
import type { ActivityEvent } from '../../../hooks/useActivityBus';
import {
  decisionFromHitlItem,
  decisionFromHitlMacro,
  decisionFromReviewRequest,
  decisionStaleness,
  decisionUrgency,
  inboxCounts,
  mentionsFromActivity,
  sortDecisions,
  sortTasks,
  taskFromAssignedItem,
  DECISION_SOURCES,
  HITL_ITEM_CATEGORY,
  type InboxDecision,
  type InboxTask,
} from '../inboxModel';

const NOW = Date.parse('2026-09-07T12:00:00.000Z');
const hours = (n: number) => new Date(NOW + n * 3_600_000).toISOString();

const decision = (over: Partial<InboxDecision> = {}): InboxDecision => ({
  kind: 'decision',
  id: 'review:doc-1:_doc:u-me',
  source: 'review-request',
  documentId: 'doc-1',
  documentTitle: 'Q3 Launch Plan',
  sectionId: null,
  createdAt: hours(-4),
  question: 'Does the rollout order look right?',
  context: '',
  askedByName: 'Ana Ruiz',
  askedBy: 'person',
  blocking: false,
  blockingWhat: '',
  dueDate: null,
  expiresAt: null,
  answerable: true,
  choices: [],
  acceptsComment: true,
  ...over,
});

describe('decisionStaleness', () => {
  it('reports nothing when there is no clock on it', () => {
    expect(decisionStaleness(decision(), NOW)).toBe('none');
  });

  it('flags a due date inside the day as due-soon, and past it as overdue', () => {
    expect(decisionStaleness(decision({ dueDate: hours(6) }), NOW)).toBe('due-soon');
    expect(decisionStaleness(decision({ dueDate: hours(-1) }), NOW)).toBe('overdue');
  });

  // The distinction the whole model turns on. A review somebody is late on is
  // still WANTED; only a declared expiry means the caller stopped waiting.
  it('never turns a passed due date into an expiry', () => {
    expect(decisionStaleness(decision({ dueDate: hours(-72) }), NOW)).toBe('overdue');
  });

  it('lets a passed expiry win over any due date', () => {
    expect(
      decisionStaleness(decision({ dueDate: hours(48), expiresAt: hours(-1) }), NOW),
    ).toBe('expired');
  });

  // Nobody performs this transition. That is the point: a task's status is
  // moved by its owner, a decision's staleness is moved by time passing.
  it('changes with the clock alone', () => {
    const d = decision({ expiresAt: hours(1) });
    expect(decisionStaleness(d, NOW)).toBe('none');
    expect(decisionStaleness(d, NOW + 2 * 3_600_000)).toBe('expired');
  });
});

describe('decisionUrgency / sortDecisions', () => {
  it('ranks a fresh blocking question above a week-old advisory one', () => {
    const blockingNow = decision({ id: 'a', blocking: true, createdAt: hours(-0.2) });
    const advisoryOld = decision({ id: 'b', blocking: false, createdAt: hours(-24 * 7) });
    expect(decisionUrgency(blockingNow, NOW)).toBeLessThan(decisionUrgency(advisoryOld, NOW));
    expect(sortDecisions([advisoryOld, blockingNow], NOW).map((d) => d.id)).toEqual(['a', 'b']);
  });

  it('sinks an expired decision below everything, without dropping it', () => {
    const expired = decision({ id: 'gone', blocking: true, expiresAt: hours(-1) });
    const ordinary = decision({ id: 'live' });
    const sorted = sortDecisions([expired, ordinary], NOW);
    expect(sorted.map((d) => d.id)).toEqual(['live', 'gone']);
  });

  it('breaks a tie by who has been waiting longest', () => {
    const older = decision({ id: 'older', blocking: true, createdAt: hours(-9) });
    const newer = decision({ id: 'newer', blocking: true, createdAt: hours(-1) });
    expect(sortDecisions([newer, older], NOW).map((d) => d.id)).toEqual(['older', 'newer']);
  });
});

describe('decisionFromReviewRequest', () => {
  const wire = {
    documentId: 'doc-1',
    requestKey: '_doc:u-me',
    state: 'pending',
    required: true,
    requestedByName: 'Ana Ruiz',
    note: 'Can we ship Thursday?',
    dueDate: hours(-2),
    createdAt: hours(-30),
  };

  it('carries `required` through as blocking, and names what is blocked', () => {
    const d = decisionFromReviewRequest(wire, 'Q3 Launch Plan')!;
    expect(d.blocking).toBe(true);
    expect(d.blockingWhat).toBe('approval of this document');
    expect(d.question).toBe('Can we ship Thursday?');
  });

  // Crying "blocked" over everything is how a queue gets ignored.
  it('does not call an advisory request blocking', () => {
    const d = decisionFromReviewRequest({ ...wire, required: false }, 'Q3')!;
    expect(d.blocking).toBe(false);
    expect(d.blockingWhat).toBe('');
  });

  it('is answerable, with the literal states the endpoint accepts', () => {
    const d = decisionFromReviewRequest(wire, 'Q3')!;
    expect(d.answerable).toBe(true);
    expect(d.choices.map((c) => c.id)).toEqual(['approved', 'changes_requested']);
  });

  it('drops anything already answered or withdrawn', () => {
    expect(decisionFromReviewRequest({ ...wire, state: 'approved' }, 'Q3')).toBeNull();
    expect(decisionFromReviewRequest({ ...wire, state: 'withdrawn' }, 'Q3')).toBeNull();
  });

  // A review request has no expiry field, and inventing one from the due date
  // would tell somebody to stop trying on a question still being waited for.
  it('never expires', () => {
    const d = decisionFromReviewRequest(wire, 'Q3')!;
    expect(d.expiresAt).toBeNull();
    expect(decisionStaleness(d, NOW)).toBe('overdue');
  });
});

describe('decisionFromHitlMacro', () => {
  const ctx = { documentId: 'doc-7', documentTitle: 'Migration Plan' };
  const payload = {
    id: 'h-1',
    question: 'Should I proceed with the destructive migration?',
    context: 'About to drop 3 columns',
    askedBy: 'schema-agent',
  };

  // THE load-bearing assertion. A macro callout lives in a Y.Doc, nothing
  // outside an open editor can write one, and a control that appears to
  // dispatch an answer and does not is worse than no control. The defence is
  // structural: no choices means no control to draw.
  it('is not answerable and offers no choices', () => {
    const d = decisionFromHitlMacro(payload, ctx)!;
    expect(d.answerable).toBe(false);
    expect(d.choices).toEqual([]);
  });

  it('treats an agent that is still asking as blocked by definition', () => {
    const d = decisionFromHitlMacro(payload, ctx)!;
    expect(d.askedBy).toBe('agent');
    expect(d.blocking).toBe(true);
    expect(d.blockingWhat).toBe('an agent run');
  });

  it('expires when the agent declared it would stop waiting', () => {
    const d = decisionFromHitlMacro({ ...payload, expiresAt: hours(-1) }, ctx)!;
    expect(decisionStaleness(d, NOW)).toBe('expired');
  });

  it('retires itself once answered', () => {
    expect(decisionFromHitlMacro({ ...payload, answer: 'yes' }, ctx)).toBeNull();
  });
});

describe('taskFromAssignedItem', () => {
  const title = () => 'Retro';

  it('recovers the document id from the raw partition key', () => {
    const t = taskFromAssignedItem(
      { itemId: 'i-1', sectionKey: 'doc-9:_macro', text: 'Write the summary', status: 'pending' },
      title,
    )!;
    expect(t.documentId).toBe('doc-9');
    // Split on the FIRST colon only — a sentinel section id may contain one.
    expect(t.sectionId).toBe('_macro');
  });

  it('drops terminal rows, which are not waiting on anyone', () => {
    const base = { itemId: 'i-1', documentId: 'd', text: 'x' };
    expect(taskFromAssignedItem({ ...base, status: 'done' }, title)).toBeNull();
    expect(taskFromAssignedItem({ ...base, status: 'rejected' }, title)).toBeNull();
    expect(taskFromAssignedItem({ ...base, status: 'pending' }, title)).not.toBeNull();
  });
});

describe('sortTasks', () => {
  const task = (over: Partial<InboxTask>): InboxTask => ({
    kind: 'task',
    id: 't',
    source: 'assigned-item',
    documentId: 'd',
    documentTitle: 'D',
    sectionId: null,
    createdAt: hours(-1),
    itemId: 'i',
    text: 'do it',
    status: 'pending',
    priority: 'medium',
    dueDate: null,
    ...over,
  });

  // A different rule from decisions on purpose: nobody else's clock is
  // running on a task, so its OWNER's priority leads.
  it('leads with the owner’s own priority, then their own deadline', () => {
    const sorted = sortTasks([
      task({ id: 'low', priority: 'low' }),
      task({ id: 'high', priority: 'high' }),
      task({ id: 'mid-due', priority: 'medium', dueDate: hours(2) }),
      task({ id: 'mid', priority: 'medium' }),
    ]);
    expect(sorted.map((t) => t.id)).toEqual(['high', 'mid-due', 'mid', 'low']);
  });
});

describe('mentionsFromActivity', () => {
  const me = { userId: 'u-me', displayName: 'Eve Thompson' };
  const event = (over: Partial<ActivityEvent> = {}): ActivityEvent => ({
    id: 'e1',
    eventType: 'doc.mention',
    timestamp: hours(-1),
    source: 'remote',
    userId: 'u-ana',
    displayName: 'Ana Ruiz',
    detail: {
      documentId: 'doc-1',
      documentTitle: 'Q3 Launch Plan',
      sectionId: '',
      mentionedNames: ['Eve Thompson'],
      commentText: 'could you look at this?',
      authorName: 'Ana Ruiz',
    },
    ...over,
  });

  it('finds a mention of me in another document', () => {
    const [mention] = mentionsFromActivity([event()], me);
    expect(mention.documentId).toBe('doc-1');
    expect(mention.authorName).toBe('Ana Ruiz');
  });

  it('ignores a mention of somebody else', () => {
    expect(
      mentionsFromActivity([event({ detail: { ...event().detail, mentionedNames: ['Bo'] } })], me),
    ).toHaveLength(0);
  });

  // The publisher fires on the author's own client, so without this every
  // mention you WRITE lands in your own inbox.
  it('ignores my own event', () => {
    expect(mentionsFromActivity([event({ userId: 'u-me' })], me)).toHaveLength(0);
  });

  // One mention arrives twice — optimistically and as the server echo — with
  // different delivery ids. Keying on the fact is what stops a double row.
  it('collapses the optimistic copy and the server echo into one row', () => {
    const rows = mentionsFromActivity(
      [event({ id: 'local-1', source: 'local' }), event({ id: 'server-1' })],
      me,
    );
    expect(rows).toHaveLength(1);
  });

  it('ignores anything that is not a mention', () => {
    expect(mentionsFromActivity([event({ eventType: 'doc.add_item' })], me)).toHaveLength(0);
  });
});

describe('inboxCounts', () => {
  // A badge nobody can drive to zero by working is a badge that stops meaning
  // anything — so expired rows are listed but never counted.
  it('excludes expired decisions from every count', () => {
    const counts = inboxCounts(
      [
        decision({ id: 'live', blocking: true }),
        decision({ id: 'dead', blocking: true, expiresAt: hours(-1) }),
      ],
      NOW,
    );
    expect(counts.decisions).toBe(1);
    expect(counts.blocking).toBe(1);
    expect(counts.total).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The mirror row — the same callout, answerable, and knowing LESS
// ---------------------------------------------------------------------------

const HITL_ROW = {
  itemId: 'hitl-9',
  sectionKey: 'doc-7:_macro',
  category: HITL_ITEM_CATEGORY,
  status: 'pending',
  text: 'Should I drop the legacy columns?',
  assigneeId: 'u-me',
  createdAt: '2026-09-01T00:00:00.000Z',
};

const title = (id: string) => (id === 'doc-7' ? 'Migration Plan' : '');

describe('decisionFromHitlItem', () => {
  it('is answerable, and says which endpoint says so', () => {
    const d = decisionFromHitlItem(HITL_ROW, title)!;
    expect(d.answerable).toBe(true);
    expect(DECISION_SOURCES['hitl-item'].writePath).toContain('/answer');
    expect(d.source).toBe('hitl-item');
  });

  it('carries NO choices and NO expiry, because a section item has no field for either', () => {
    const d = decisionFromHitlItem(HITL_ROW, title)!;
    // Empty, not defaulted: the surface draws prose, which is exactly what the
    // endpoint accepts. Named buttons here would be inventing the ask.
    expect(d.choices).toEqual([]);
    expect(d.acceptsComment).toBe(true);
    // Null means UNKNOWN. The row cannot know the asker gave up, so nothing
    // here may claim it is still live either — `decisionStaleness` reads
    // "none", which draws no chip at all.
    expect(d.expiresAt).toBeNull();
    expect(decisionStaleness(d)).toBe('none');
  });

  it('splits documentId and the sentinel section out of the raw partition key', () => {
    const d = decisionFromHitlItem(HITL_ROW, title)!;
    expect(d.documentId).toBe('doc-7');
    expect(d.sectionId).toBe('_macro');
    expect(d.documentTitle).toBe('Migration Plan');
    // The id the answer path slices the item id back out of, and the same
    // shape `decisionFromHitlMacro` mints so the two can be deduped.
    expect(d.id).toBe('hitl:doc-7:hitl-9');
    expect(decisionFromHitlMacro(
      { id: 'hitl-9', question: 'q' },
      { documentId: 'doc-7', documentTitle: 'Migration Plan' },
    )!.id).toBe(d.id);
  });

  it('refuses rows that are not callouts, and callouts that are no longer waiting', () => {
    expect(decisionFromHitlItem({ ...HITL_ROW, category: undefined }, title)).toBeNull();
    expect(decisionFromHitlItem({ ...HITL_ROW, status: 'done' }, title)).toBeNull();
    expect(decisionFromHitlItem({ ...HITL_ROW, status: 'rejected' }, title)).toBeNull();
    expect(decisionFromHitlItem({ ...HITL_ROW, text: '' }, title)).toBeNull();
    // `open` is what `createItem` defaults to, and it means waiting.
    expect(decisionFromHitlItem({ ...HITL_ROW, status: 'open' }, title)).not.toBeNull();
  });
});

describe('taskFromAssignedItem and the callout row', () => {
  it('refuses a mirrored callout — acknowledging is not answering', () => {
    expect(taskFromAssignedItem(HITL_ROW, title)).toBeNull();
    // Everything else on the same query is still a task.
    expect(
      taskFromAssignedItem({ ...HITL_ROW, category: 'task' }, title),
    ).not.toBeNull();
  });
});
