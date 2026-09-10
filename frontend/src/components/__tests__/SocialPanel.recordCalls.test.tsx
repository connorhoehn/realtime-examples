// The DM recording consent lives on the profile form. Locks: the switch
// reflects the saved flag, flipping it reaches onSave as `recordCalls`, and
// the read view states the decision in words.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProfileCard } from '../SocialPanel';

afterEach(cleanup);

const grace = { id: 'dev-grace', displayName: 'Grace', bio: '', avatarUrl: null, visibility: 'public' as const };

describe('ProfileCard — Record my DM calls', () => {
  it('saves the consent flag with the rest of the profile', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProfileCard user={grace} isOwnProfile onSave={onSave} startEditing />);
    const toggle = screen.getByTestId('profile-record-calls');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ displayName: 'Grace', recordCalls: true });
  });

  it('starts from the saved flag and can turn it off', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ProfileCard user={{ ...grace, recordCalls: true }} isOwnProfile onSave={onSave} startEditing />);
    const toggle = screen.getByTestId('profile-record-calls');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ recordCalls: false });
  });

  it('tells the person which way the decision currently is', () => {
    const { unmount } = render(<ProfileCard user={{ ...grace, recordCalls: true }} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByTestId('profile-record-calls-state')).toHaveTextContent('Records DM calls');
    unmount();
    render(<ProfileCard user={grace} isOwnProfile onSave={vi.fn()} />);
    expect(screen.getByTestId('profile-record-calls-state')).toHaveTextContent('DM calls not recorded');
  });

  // Consent is the owner's; another person's card must not claim it either way.
  it('says nothing about recording on someone else\'s profile', () => {
    render(<ProfileCard user={grace} isOwnProfile={false} onSave={vi.fn()} />);
    expect(screen.queryByTestId('profile-record-calls-state')).not.toBeInTheDocument();
  });
});
