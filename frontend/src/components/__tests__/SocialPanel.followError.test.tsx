// A follow the server refused has to say so where the button was pressed.
//
// It used to render at the very bottom of the page — below the whole
// followers list, outside the panel — in a plain div with no role. So the
// message was both off-screen and unannounced.
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SocialGraphPanel, publicProfileToUserProfile } from '../SocialPanel';

afterEach(cleanup);

const panel = (error?: string | null) => render(
  <MemoryRouter>
    <SocialGraphPanel
      followers={[]} following={[]} friends={[]}
      followStates={{}} onFollowChange={vi.fn()} error={error}
    />
  </MemoryRouter>,
);

describe('SocialGraphPanel — a follow that failed', () => {
  it('says nothing when nothing has failed', () => {
    panel();
    expect(screen.queryByTestId('social-graph-error')).toBeNull();
  });

  it('announces the reason above the tabs', () => {
    panel('Already following');
    const alert = screen.getByTestId('social-graph-error');
    expect(alert).toHaveTextContent('Already following');
    expect(alert).toHaveAttribute('role', 'alert');
  });

  it('sits before the tablist, not after the list', () => {
    panel('Already following');
    const alert = screen.getByTestId('social-graph-error');
    const tabs = screen.getByRole('tablist');
    // DOCUMENT_POSITION_FOLLOWING === the tablist comes after the alert.
    expect(alert.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------

// "This profile is private." was printed for two different facts: somebody who
// chose to hide, and somebody who has simply never filled anything in. The API
// falls back to `private` when no profile row exists, so the second was being
// reported as the first — a claim about a decision that was never made.
describe('SocialGraphPanel — what a row says about someone with no bio', () => {
  const row = (p: { userId: string; displayName: string; visibility: 'public' | 'private'; hasProfile?: boolean }) => {
    const user = publicProfileToUserProfile(
      { ...p, avatarUrl: '' },
      'following',
      () => p.displayName,
    );
    return render(
      <MemoryRouter>
        <SocialGraphPanel
          followers={[user]} following={[]} friends={[]}
          followStates={{}} onFollowChange={vi.fn()}
        />
      </MemoryRouter>,
    );
  };

  it('says a person has not set one up, rather than calling them private', () => {
    row({ userId: 'ghost', displayName: 'Ghost', visibility: 'private', hasProfile: false });
    expect(screen.getByText(/set up a profile yet/i)).toBeTruthy();
    expect(screen.queryByText(/This profile is private/i)).toBeNull();
  });

  it('still says private for somebody who chose it', () => {
    row({ userId: 'hidden', displayName: 'Hidden', visibility: 'private', hasProfile: true });
    expect(screen.getByText(/This profile is private/i)).toBeTruthy();
  });

  it('assumes a profile exists when the API does not say — older servers', () => {
    row({ userId: 'old', displayName: 'Old', visibility: 'private' });
    expect(screen.getByText(/This profile is private/i)).toBeTruthy();
  });
});
