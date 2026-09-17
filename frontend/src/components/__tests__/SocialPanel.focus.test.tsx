// Focus follows the form.
//
// Pressing "Edit profile" unmounts the button you just pressed. Focus fell to
// <body>: a whole form appeared with nothing announcing it, and the next Tab
// restarted at the top of the page instead of in the form. Closing it had the
// mirror problem.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileCard } from '../SocialPanel';

afterEach(cleanup);

const grace = { id: 'dev-grace', displayName: 'Grace', bio: '', avatarUrl: null, visibility: 'public' as const };

const editButton = () => screen.getByRole('button', { name: /edit profile/i });

describe('ProfileCard — where focus goes', () => {
  it('lands in the first field when the form opens', async () => {
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} />);
    fireEvent.click(editButton());
    await waitFor(() => expect(screen.getByLabelText(/display name/i)).toHaveFocus());
  });

  it('returns to the button you came in through when you discard', async () => {
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} />);
    fireEvent.click(editButton());
    await waitFor(() => expect(screen.getByLabelText(/display name/i)).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    await waitFor(() => expect(editButton()).toHaveFocus());
  });

  it('returns to it after a save the server accepted', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProfileCard user={grace} isOwnProfile onSave={onSave} />);
    fireEvent.click(editButton());
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(editButton()).toHaveFocus());
  });

  it('stays put when a save fails, because the form is still open', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('nope'));
    render(<ProfileCard user={grace} isOwnProfile onSave={onSave} />);
    fireEvent.click(editButton());
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await screen.findByTestId('profile-save-error');
    expect(screen.queryByRole('button', { name: /edit profile/i })).toBeNull();
    expect(screen.getByLabelText(/display name/i)).toBeInTheDocument();
  });

  it('grabs nothing on a brand-new account, where the form IS the page', () => {
    // Nothing was pressed to get here and there is no button to go back to;
    // stealing focus on load would move a reader who never asked to be moved.
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} startEditing />);
    expect(screen.getByLabelText(/display name/i)).not.toHaveFocus();
  });
});

// ---------------------------------------------------------------------------

// "Who can find you" is one question with two answers, and it announced as
// two unrelated toggle buttons under a nameless "group".
describe('ProfileCard — the visibility choice announces as one setting', () => {
  it('names the group with the label already on screen', () => {
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} startEditing />);
    expect(screen.getByRole('radiogroup', { name: 'Who can find you' })).toBeInTheDocument();
  });

  it('does not retype the wording — the name points at the visible label', () => {
    // Two copies of a sentence is how the visible and announced versions
    // drift apart; there must be exactly one.
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} startEditing />);
    const group = screen.getByRole('radiogroup', { name: 'Who can find you' });
    expect(group).not.toHaveAttribute('aria-label');
    expect(group).toHaveAttribute('aria-labelledby');
  });

  // It is ONE question with two answers: one tab stop, on the current answer.
  it('costs one tab stop and puts it on the answer in force', () => {
    render(<ProfileCard user={{ ...grace, visibility: 'private' }} isOwnProfile onSave={vi.fn()} startEditing />);
    const radios = screen.getAllByRole('radio');
    expect(radios.filter((r) => r.tabIndex === 0)).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'Private' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Private' }).tabIndex).toBe(0);
  });

  it('changes the answer with an arrow key', () => {
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} startEditing />);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Public' }), { key: 'ArrowRight' });
    expect(screen.getByRole('radio', { name: 'Private' })).toHaveAttribute('aria-checked', 'true');
  });
});
