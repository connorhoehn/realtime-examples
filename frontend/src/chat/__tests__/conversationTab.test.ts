import { describe, expect, it } from 'vitest';
import { conversationTabToSearch, conversationViewFromTab } from '../conversationTab';

describe('the conversation view in the URL', () => {
  it('reads a view, and the chat for anything else', () => {
    expect(conversationViewFromTab('documents')).toBe('documents');
    expect(conversationViewFromTab('pins')).toBe('pins');
    expect(conversationViewFromTab(null)).toBe('chat');
    expect(conversationViewFromTab('nope')).toBe('chat');
  });

  // Files are listed inside Documents: the old link lands on the merged tab.
  it('resolves ?tab=files to Documents', () => {
    expect(conversationViewFromTab('files')).toBe('documents');
    expect(conversationTabToSearch('files', new URLSearchParams('as=alice')).toString()).toBe('as=alice&tab=documents');
  });

  it('drops the param for the chat and keeps the others', () => {
    expect(conversationTabToSearch('chat', new URLSearchParams('as=alice&tab=documents&panel=run:1')).toString()).toBe('as=alice&panel=run%3A1');
  });
});
