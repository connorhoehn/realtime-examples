import { describe, it, expect } from 'vitest';
import { chatCommandsToComposer, mergeChatCommands, type ChatCommand } from '@connorhoehn/ui-components/social';
import { buildAppChatCommands, normalizeCard, triggerSlug } from '..';
import { makeCtx, makeDeps } from './fixtures';

describe('buildAppChatCommands', () => {
  it('registers the whole vocabulary, documents first, the call and the agent loop last', () => {
    const triggers = buildAppChatCommands(makeDeps().deps).map((c) => c.trigger);
    expect(triggers).toEqual(['/doc', '/open', '/create', '/share', '/transform', '/summarize', '/diagram', '/deck', '/call', '/agent']);
  });

  it('drops every document command where the host ships chat without documents', () => {
    // `/agent` survives both: an agent loop plans and runs in a cloud
    // workspace of its own and needs nothing from this deployment.
    expect(buildAppChatCommands(makeDeps({ docsDomain: null }).deps).map((c) => c.trigger)).toEqual(['/call', '/agent']);
    expect(buildAppChatCommands(makeDeps({ docsDomain: null, startCall: undefined }).deps).map((c) => c.trigger)).toEqual(['/agent']);
  });

  it('reads as the composer will: document-scoped commands disabled with the reason until a document is open', () => {
    const commands = buildAppChatCommands(makeDeps().deps);
    const closed = chatCommandsToComposer(commands, makeCtx('').ctx);
    const byTrigger = Object.fromEntries(closed.map((c) => [c.trigger, c]));
    expect(byTrigger['/doc']!.disabled).toBe(true);
    expect(byTrigger['/doc']!.hint).toMatch(/open a document beside the chat/i);
    expect(byTrigger['/transform']!.disabled).toBe(true);
    expect(byTrigger['/open']!.disabled).toBeUndefined();
    expect(byTrigger['/call']!.disabled).toBeUndefined();
    // Nothing of `run` or `scope` leaks to the composer.
    expect('run' in byTrigger['/doc']!).toBe(false);

    const open = chatCommandsToComposer(commands, makeCtx('', { sidePanel: { current: { kind: 'document', id: 'd-road' }, open: () => {}, close: () => {} } }).ctx);
    expect(open.find((c) => c.trigger === '/doc')!.disabled).toBeUndefined();
  });

  it('offers /agent in the composer menu, named and hinted, and never disabled', () => {
    const row = chatCommandsToComposer(buildAppChatCommands(makeDeps().deps), makeCtx('').ctx)
      .find((c) => c.trigger === '/agent');
    expect(row).toBeDefined();
    expect(row!.label).toBe('Start an agent loop');
    expect(row!.hint).toBe('in a cloud computer · budgeted');
    // No scope: a loop needs no open document and no call.
    expect(row!.disabled).toBeUndefined();
  });

  it('an embedding project overrides by trigger and adds beside', () => {
    const search: ChatCommand = { trigger: '/search', label: 'Find people', run: async () => ({ kind: 'none' }) };
    const myDoc: ChatCommand = { trigger: '/DOC', label: 'Their doc', run: async () => ({ kind: 'none' }) };
    const merged = mergeChatCommands(buildAppChatCommands(makeDeps().deps), [search, myDoc]);
    expect(merged.map((c) => c.trigger)).toEqual(['/DOC', '/open', '/create', '/share', '/transform', '/summarize', '/diagram', '/deck', '/call', '/agent', '/search']);
    expect(merged[0]!.label).toBe('Their doc');
  });
});

describe('dispatch helpers', () => {
  it('slugs a trigger and lifts the server\'s agent into the card\'s name', () => {
    expect(triggerSlug('/Doc')).toBe('doc');
    const card = normalizeCard({ kind: 'agent-run', command: '/doc', agent: { userId: 'agent:haiku', displayName: 'Haiku' } }, { runId: 'r', pipelineId: 'p' });
    expect(card).toEqual({ kind: 'agent-run', command: '/doc', agent: { userId: 'agent:haiku', displayName: 'Haiku' }, runId: 'r', pipelineId: 'p', agentName: 'Haiku', agentUserId: 'agent:haiku' });
    // A card that already names the agent is left alone.
    expect(normalizeCard({ agentName: 'People graph', agent: { displayName: 'x' } }, { runId: 'r', pipelineId: 'p' }).agentName).toBe('People graph');
  });
});
