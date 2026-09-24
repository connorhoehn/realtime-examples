import { describe, expect, it } from 'vitest';
import { commentsAwaitingVerdict, hasOpenAgentRequest } from '../useCommentSuggestionVerdicts';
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
