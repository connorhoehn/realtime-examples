// A save the server refused must look nothing like a save it accepted.
//
// It used to look identical: `handleSave` had no catch, `updateProfile`
// caught its own rejection without rethrowing, and nobody read the hook's
// `error`. So a 500 dismissed the form, the card repainted from the
// unchanged server profile, and the edit vanished silently.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileCard } from '../SocialPanel';

afterEach(cleanup);

const grace = { id: 'dev-grace', displayName: 'Grace', bio: '', avatarUrl: null, visibility: 'public' as const };

const openEditor = (onSave: (u: unknown) => Promise<void>) =>
  render(<ProfileCard user={grace} isOwnProfile onSave={onSave} startEditing />);

const save = () => fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

describe('ProfileCard — a save that failed', () => {
  it('keeps the form open with the typed edit still in it', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Your profile could not be saved. (500)'));
    openEditor(onSave);
    fireEvent.change(screen.getByLabelText(/display name/i), { target: { value: 'Grace Hopper' } });
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    // Still editing, and the text is not thrown away — retrying is one click.
    expect(screen.getByLabelText(/display name/i)).toHaveValue('Grace Hopper');
  });

  it('says on the page that it did not save, and why', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Your profile could not be saved. (500)'));
    openEditor(onSave);
    save();
    const alert = await screen.findByTestId('profile-save-error');
    expect(alert).toHaveTextContent('could not be saved');
    expect(alert).toHaveAttribute('role', 'alert');
  });

  it('lets go of the Save button so the attempt can be repeated', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('nope'));
    openEditor(onSave);
    save();
    await screen.findByTestId('profile-save-error');
    const button = screen.getByRole('button', { name: /save changes/i });
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  });

  it('clears the warning once a retry succeeds, and closes', async () => {
    const onSave = vi.fn()
      .mockRejectedValueOnce(new Error('nope'))
      .mockResolvedValueOnce(undefined);
    openEditor(onSave);
    save();
    await screen.findByTestId('profile-save-error');
    save();
    await waitFor(() => expect(screen.queryByTestId('profile-save-error')).toBeNull());
    expect(screen.queryByLabelText(/display name/i)).toBeNull();
  });

  it('does not greet you with a stale warning when you reopen the editor', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('nope'));
    render(<ProfileCard user={grace} isOwnProfile onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: /edit profile/i }));
    save();
    await screen.findByTestId('profile-save-error');
    // Discard (nothing typed, so no confirmation), then edit again.
    fireEvent.click(screen.getByRole('button', { name: /discard/i }));
    fireEvent.click(screen.getByRole('button', { name: /edit profile/i }));
    expect(screen.queryByTestId('profile-save-error')).toBeNull();
  });

  it('survives a rejection that is not an Error', async () => {
    const onSave = vi.fn().mockRejectedValue('boom');
    openEditor(onSave);
    save();
    await waitFor(() =>
      expect(screen.getByTestId('profile-save-error')).toHaveTextContent('Could not save your profile.'));
  });
});
