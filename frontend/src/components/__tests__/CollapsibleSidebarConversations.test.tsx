import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CollapsibleSidebar } from '../CollapsibleSidebar';

// Render the real ConversationList so duplicate React keys remain observable.
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function renderSidebar(conversations: Array<{ channel: string; peers: string[] }>) {
  const onOpenConversation = vi.fn();
  render(<CollapsibleSidebar
    currentChannel="general" userId="self" conversations={conversations}
    presenceUsers={[]} activityEvents={[]} documents={[]}
    onOpenDocument={vi.fn()} onOpenConversation={onOpenConversation}
  />);
  return onOpenConversation;
}

const dm = { channel: 'chat:dm:alice:self', peers: ['alice', 'self'] };

describe('sidebar conversation identity', () => {
  it('does not append channel-index entries as DMs or duplicate the current channel', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const open = renderSidebar([
      { channel: 'general', peers: ['self', 'alice'] },
      { channel: 'research', peers: ['self', 'bob'] }, dm,
    ]);
    expect(screen.getAllByTestId('conversation-row').map(r => r.getAttribute('data-channel')))
      .toEqual(['general', dm.channel]);
    fireEvent.click(screen.getByRole('button', { name: /general/i }));
    expect(open).toHaveBeenLastCalledWith('general', 'channel');
    fireEvent.click(screen.getByRole('button', { name: /alice/i }));
    expect(open).toHaveBeenLastCalledWith(dm.channel, 'dm');
    expect(errors.mock.calls.filter(args => String(args[0]).includes('same key'))).toEqual([]);
  });

  it('keeps direct and group conversations with different channels', () => {
    const group = { channel: 'chat:dmg:team', peers: ['self', 'alice', 'bob'] };
    renderSidebar([dm, group]);
    expect(screen.getAllByTestId('conversation-row').map(r => r.getAttribute('data-channel')))
      .toEqual(['general', dm.channel, group.channel]);
  });
});
