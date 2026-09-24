import { describe, expect, it } from 'vitest';
import { commentsAwaitingVerdict, hasOpenAgentRequest, rowsAwaitingVerdict, verdictSettled } from '../useCommentSuggestionVerdicts';
import { suggestionKeyRunId } from '../../../../editor/suggestions/runSuggestionKey';
import type { CommentThread } from '../../../../types/document';

const thread = (id: string, agentRequest?: CommentThread['agentRequest']): CommentThread => ({
  id, text: 't', userId: 'u', displayName: 'U', color: '#000', timestamp: 'x', parentCommentId: null, replies: [],
  ...(agentRequest ? { agentRequest } : {}),
});
const req = (runId: string, state: NonNullable<CommentThread['agentRequest']>['state'], suggestionKey?: string) => ({
  runId, pipelineId: 'document-agent-edit', state, resolveOnApply: true, ...(suggestionKey ? { suggestionKey } : {}),
});

describe('commentsAwaitingVerdict', () => {
  it('finds the roots whose run suggested under this key, once per run', () => {
    const comments = {
      '': [
        thread('a', req('run-1', 'suggested', 'agent:haiku@k1')),
        thread('b', req('run-2', 'suggested', 'agent:haiku@k2')),
        thread('c', req('run-3', 'accepted', 'agent:haiku@k1')),
        thread('d', req('run-4', 'pending')),
        thread('e'),
      ],
      s1: [thread('f', req('run-1', 'suggested', 'agent:haiku@k1'))],
    };
    expect(commentsAwaitingVerdict(comments, 'agent:haiku@k1')).toEqual([
      { runId: 'run-1', pipelineId: 'document-agent-edit', suggestionKey: 'agent:haiku@k1' },
    ]);
    expect(commentsAwaitingVerdict(comments, 'agent:haiku@nope')).toEqual([]);
  });
});

describe('hasOpenAgentRequest', () => {
  it('is true only while a thread waits on its run or its verdict', () => {
    expect(hasOpenAgentRequest({ '': [thread('a', req('r', 'pending'))] })).toBe(true);
    expect(hasOpenAgentRequest({ '': [thread('a', req('r', 'suggested', 'k'))] })).toBe(true);
    expect(hasOpenAgentRequest({ '': [thread('a', req('r', 'accepted', 'k')), thread('b')] })).toBe(false);
  });
});

// NFR #213 — two "Ask agent" runs in one minute on one page.
describe('per-run suggestion keys', () => {
  const A = 'agent:haiku~run-a@1790232612345';
  const B = 'agent:haiku~run-b@1790232632345';
  const rows = [
    { agentRequest: req('run-a', 'suggested', A) },
    { agentRequest: req('run-b', 'suggested', B) },
  ];

  it('parses the run out of the key; legacy and person keys name none', () => {
    expect(suggestionKeyRunId(A)).toBe('run-a');
    expect(suggestionKeyRunId('agent:haiku~run-a.2@5')).toBe('run-a');
    expect(suggestionKeyRunId('agent:haiku@1790232600000')).toBeNull();
    expect(suggestionKeyRunId('u-grace@1790232600000')).toBeNull();
  });

  it('accepting A reports only run A; rejecting B reports only run B', () => {
    expect(rowsAwaitingVerdict(rows, A)).toEqual([{ runId: 'run-a', pipelineId: 'document-agent-edit', suggestionKey: A }]);
    expect(rowsAwaitingVerdict(rows, B)).toEqual([{ runId: 'run-b', pipelineId: 'document-agent-edit', suggestionKey: B }]);
  });

  it('a run key matches its run while the row still says pending (reviewer beat the terminal event)', () => {
    expect(rowsAwaitingVerdict([{ agentRequest: req('run-a', 'pending') }, { agentRequest: req('run-b', 'pending') }], A))
      .toEqual([{ runId: 'run-a', pipelineId: 'document-agent-edit', suggestionKey: A }]);
  });

  it('a legacy key two runs share proves neither: nothing is settled', () => {
    const legacy = 'agent:haiku@1790232600000';
    expect(rowsAwaitingVerdict([{ agentRequest: req('run-a', 'suggested', legacy) }, { agentRequest: req('run-b', 'suggested', legacy) }], legacy)).toEqual([]);
    expect(rowsAwaitingVerdict([{ agentRequest: req('run-a', 'suggested', legacy) }], legacy)).toHaveLength(1);
  });

  it('verdictSettled: owed while the run waits, done once it is settled', () => {
    expect(verdictSettled(rows, A)).toBe(false);
    expect(verdictSettled([{ agentRequest: req('run-a', 'accepted', A) }, rows[1]!], A)).toBe(true);
  });
});
