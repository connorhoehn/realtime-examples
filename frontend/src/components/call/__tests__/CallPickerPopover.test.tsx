// frontend/src/components/call/__tests__/CallPickerPopover.test.tsx
//
// Two things this picker must never get wrong:
//   * it may only claim what presence actually knows — connected vs not.
//     Offline rows are dimmed because a ring reaches nobody; nothing here
//     is allowed to invent an "idle" state, because no such signal exists.
//   * "on a call" is an ANNOTATION, not a block — clicking a busy person
//     is how you knock into their call.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { CallPickerPopover } from '../CallPickerPopover';
import { IdentityProvider } from '../../../contexts/IdentityContext';
import { PresenceProvider } from '../../../contexts/PresenceContext';
import type { PresenceUser } from '../../../hooks/usePresence';

function online(userId: string, displayName: string): PresenceUser {
  return { clientId: `ws-${userId}`, status: 'online', metadata: { userId, displayName } };
}

const onCallUser = vi.fn();
const onCallUsers = vi.fn();
const onOpenHangout = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  onCallUser.mockClear();
  onCallUsers.mockClear();
  onOpenHangout.mockClear();
  onClose.mockClear();
});

function renderPicker(
  presenceUsers: PresenceUser[],
  inCall: Map<string, { lobbyName: string; callId: string }> = new Map(),
) {
  const trigger = { current: document.createElement('button') };
  document.body.appendChild(trigger.current);
  return render(
    <IdentityProvider
      value={{
        userId: 'dev-hank',
        displayName: 'Hank',
        email: 'hank@dev.local',
        idToken: null,
        avatarUrl: null,
      } as never}
    >
      <PresenceProvider
        value={{
          presenceUsers,
          presenceSessions: presenceUsers,
          currentClientId: null,
          currentUserId: 'dev-hank',
          setTyping: () => {},
        }}
      >
        <CallPickerPopover
          open
          onClose={onClose}
          trigger={trigger}
          inCallUserCalls={inCall}
          onCallUser={onCallUser}
          onCallUsers={onCallUsers}
          onOpenHangout={onOpenHangout}
        />
      </PresenceProvider>
    </IdentityProvider>,
  );
}

function row(name: string): HTMLElement {
  return screen
    .getAllByTestId('invite-candidate')
    .find((r) => within(r).queryByText(new RegExp(name, 'i')))!;
}

describe('CallPickerPopover', () => {
  it('is a popover, not a modal — one surface, dismissible, under the modal layer', () => {
    renderPicker([online('dev-alice', 'Alice Chen')]);
    const panel = screen.getByTestId('call-picker');
    expect(panel).toHaveAttribute('role', 'dialog');
    // z 9500: below Modal's 10000, so a call toast can still land on top
    // rather than stacking a second modal (the operator's hard constraint).
    expect(panel.style.zIndex).toBe('9500');
  });

  it('dims offline people and says "Offline" — never a made-up idle state', () => {
    renderPicker([online('dev-alice', 'Alice Chen')]);
    // dev-carol comes from the static directory, i.e. NOT in the presence
    // roster, i.e. genuinely not connected.
    const carol = row('Carol');
    expect(carol).toBeDisabled();
    expect(carol).toHaveTextContent('Offline');
    expect(carol).not.toHaveTextContent('In call');
    expect(carol).not.toHaveTextContent(/idle|away/i);
  });

  it('annotates who is already on a call WITHOUT blocking them', () => {
    renderPicker(
      [online('dev-alice', 'Alice Chen')],
      new Map([['dev-alice', { lobbyName: 'dm:dev-alice:dev-bob', callId: 'c1' }]]),
    );
    const alice = row('Alice');
    expect(alice).toHaveTextContent('On a call');
    // Still pickable: callUser() routes this into knock / join-in-progress.
    expect(alice).not.toBeDisabled();
  });

  it('one selection rings that person; the Audio toggle rides along', () => {
    renderPicker([online('dev-alice', 'Alice Chen')]);
    // Audio/Video is one choice, so its segments are radios (2.317.0).
    fireEvent.click(screen.getByRole('radio', { name: 'Audio' }));
    fireEvent.click(row('Alice'));
    const confirm = screen.getByTestId('call-picker-people-confirm');
    expect(confirm).toHaveTextContent('Call 1 person');
    fireEvent.click(confirm);
    expect(onCallUser).toHaveBeenCalledWith('dev-alice', 'Alice Chen', true);
    expect(onCallUsers).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('several selections open one group lobby, video by default', () => {
    renderPicker([online('dev-alice', 'Alice Chen'), online('dev-bob', 'Bob Martinez')]);
    fireEvent.click(row('Alice'));
    fireEvent.click(row('Bob'));
    fireEvent.click(screen.getByTestId('call-picker-people-confirm'));
    expect(onCallUsers).toHaveBeenCalledWith(
      expect.arrayContaining([
        { userId: 'dev-alice', displayName: 'Alice Chen' },
        { userId: 'dev-bob', displayName: 'Bob Martinez' },
      ]),
      false,
    );
  });

  it('keeps the old ambient hangout reachable', () => {
    renderPicker([online('dev-alice', 'Alice Chen')]);
    fireEvent.click(screen.getByTestId('call-picker-open-hangout'));
    expect(onOpenHangout).toHaveBeenCalledWith(false);
  });
});
