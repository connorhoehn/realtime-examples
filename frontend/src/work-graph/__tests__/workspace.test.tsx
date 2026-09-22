import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorkGraphWorkspaceProvider, useWorkGraphWorkspace } from '../workspace';
import { workGraphCacheIdentity } from '../cacheIdentity';
import type { WorkReference } from '../contracts';

const reference = (id: string): WorkReference => ({ version: 1, personId: 'peer', day: '2026-09-20', timezone: 'UTC', target: { kind: 'node', id } });
const token = (claims: object) => `header.${btoa(JSON.stringify(claims))}.signature`;

describe('work graph workspace isolation', () => {
  it('preserves independent unsent references when switching conversations', () => {
    const { result } = renderHook(useWorkGraphWorkspace, { wrapper: WorkGraphWorkspaceProvider });
    act(() => result.current.selectConversation('general'));
    act(() => result.current.addReference(reference('first')));
    act(() => result.current.selectConversation('peer-dm'));
    expect(result.current.pendingReferences).toEqual([]);
    act(() => result.current.addReference(reference('second')));
    act(() => result.current.selectConversation('general'));
    expect(result.current.pendingReferences).toEqual([reference('first')]);
    act(() => result.current.selectConversation('peer-dm'));
    expect(result.current.pendingReferences).toEqual([reference('second')]);
  });

  it('an upload completion clears only its captured conversation and sent references', () => {
    const { result } = renderHook(useWorkGraphWorkspace, { wrapper: WorkGraphWorkspaceProvider });
    act(() => result.current.selectConversation('general'));
    act(() => result.current.addReference(reference('sent')));
    const clearAfterUpload = result.current.clearReferences;
    const sent = result.current.pendingReferences;
    act(() => result.current.addReference(reference('new-draft')));
    act(() => result.current.selectConversation('peer-dm'));
    act(() => result.current.addReference(reference('different-thread')));
    act(() => clearAfterUpload(undefined, sent));
    expect(result.current.pendingReferences).toEqual([reference('different-thread')]);
    act(() => result.current.selectConversation('general'));
    expect(result.current.pendingReferences).toEqual([reference('new-draft')]);
  });

  it('remembers the composer mode per conversation across a remount', () => {
    const view = renderHook(useWorkGraphWorkspace, { wrapper: WorkGraphWorkspaceProvider });
    expect(view.result.current.conversationState('general').composerMode).toBe('chat');

    act(() => view.result.current.setComposerMode('general', 'agent'));
    act(() => view.result.current.setComposerMode('peer-dm', 'terminal'));

    // Each conversation keeps its own mode: leaving one in Agent and coming
    // back to find it light again reads as the agent having been dismissed.
    expect(view.result.current.conversationState('general').composerMode).toBe('agent');
    expect(view.result.current.conversationState('peer-dm').composerMode).toBe('terminal');
    expect(view.result.current.conversationState('unvisited').composerMode).toBe('chat');

    // The page unmounts on every navigation; the store lives above the router.
    view.rerender();
    expect(view.result.current.conversationState('general').composerMode).toBe('agent');
  });

  it('leaves the rest of a conversation alone when only the mode changes', () => {
    const { result } = renderHook(useWorkGraphWorkspace, { wrapper: WorkGraphWorkspaceProvider });
    act(() => result.current.setReply('general', { messageId: 'm1', author: 'ada', text: 'quoted' }));
    act(() => result.current.setComposerMode('general', 'agent'));

    expect(result.current.conversationState('general').replyTo).toEqual({ messageId: 'm1', author: 'ada', text: 'quoted' });
    expect(result.current.conversationState('general').composerMode).toBe('agent');
  });

  it('keys views by viewer and organization while tolerating token refresh', () => {
    const original = workGraphCacheIdentity('me', token({ org_id: 'one', exp: 1 }));
    expect(workGraphCacheIdentity('me', token({ org_id: 'one', exp: 2 }))).toBe(original);
    expect(workGraphCacheIdentity('me', token({ org_id: 'two', exp: 2 }))).not.toBe(original);
    expect(workGraphCacheIdentity('other', token({ org_id: 'one', exp: 2 }))).not.toBe(original);
    expect(workGraphCacheIdentity('me', 'opaque-a')).not.toBe(workGraphCacheIdentity('me', 'opaque-b'));
    expect(workGraphCacheIdentity('me', 'opaque-a')).not.toContain('opaque-a');
    expect(workGraphCacheIdentity('me', token({ orgId: 'one', org_id: 'two' }))).toBe(original);
  });

  it('keeps the selection a link arrived with through the first write of anything else', () => {
    const { result } = renderHook(useWorkGraphWorkspace, { wrapper: WorkGraphWorkspaceProvider });
    const linked = { kind: 'node' as const, id: 'wg_node_deck', revisionId: 'v2', anchorId: 'slide-4' };
    expect(result.current.view('scope', linked).selection).toEqual(linked);

    // A viewport nudge and a follow-now tick both created the stored entry.
    // Neither is entitled to forget which node the link asked for.
    act(() => result.current.updateViewport('scope', { x: 1, y: 2, zoom: 1.5 }));
    expect(result.current.view('scope', linked).selection).toEqual(linked);
    act(() => result.current.updateWindow('scope', { start: 1, end: 2, following: true }));
    expect(result.current.view('scope', linked).selection).toEqual(linked);
    expect(result.current.view('scope', linked).viewport).toEqual({ x: 1, y: 2, zoom: 1.5 });

    // Clearing the selection is still a real choice, and it sticks.
    act(() => result.current.updateSelection('scope', null));
    act(() => result.current.updateViewport('scope', { x: 0, y: 0, zoom: 1 }));
    expect(result.current.view('scope', linked).selection).toBeNull();

    // A different scope keeps its own link selection.
    expect(result.current.view('other', null).selection).toBeNull();
  });

  it('retains rich drafts, files and reply targets independently and ignores obsolete clears', () => {
    const { result } = renderHook(useWorkGraphWorkspace, { wrapper: WorkGraphWorkspaceProvider });
    const first = { html: '<p><strong>Review</strong></p>', files: [new File(['deck'], 'review.pptx')] };
    const reply = { messageId: 'message-1', author: 'Ada', text: 'Thoughts?' };
    act(() => { result.current.updateDraft('general', first, undefined); result.current.setReply('general', reply); result.current.setSending('general', true); });
    expect(result.current.conversationState('peer-dm')).toEqual({ sending: false, replyTo: null, composerMode: 'chat' });
    const next = { html: '<p>Another thought</p>', files: first.files };
    act(() => result.current.updateDraft('general', next, first));
    act(() => result.current.updateDraft('general', { html: '', files: [] }, first));
    expect(result.current.conversationState('general')).toEqual({ draft: next, replyTo: reply, sending: true, composerMode: 'chat' });
    act(() => result.current.setReply('general', { ...reply, messageId: 'message-2' }));
    act(() => result.current.clearReply('general', reply));
    expect(result.current.conversationState('general').replyTo?.messageId).toBe('message-2');
  });
});
