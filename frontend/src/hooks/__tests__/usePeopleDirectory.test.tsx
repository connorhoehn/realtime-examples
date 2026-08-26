// frontend/src/hooks/__tests__/usePeopleDirectory.test.tsx
//
// The people picker (/messages "New chat") offered two indistinguishable
// "Carol Johnson" rows in the 2026-08-25 audit — genuinely different subjects
// (`dev-carol` vs `dev-e2e-carol-zb6syn`) with nothing on screen to tell them
// apart. Two rules follow:
//   * per-run e2e identities are not real people and are not offered;
//   * when two real people DO share a name, the row says which is which.

import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { usePeopleDirectory } from '../usePeopleDirectory';
import { IdentityProvider } from '../../contexts/IdentityContext';
import { PresenceProvider } from '../../contexts/PresenceContext';
import type { PresenceUser } from '../usePresence';

function online(userId: string, displayName: string): PresenceUser {
  return { clientId: `ws-${userId}`, status: 'online', metadata: { userId, displayName } };
}

function wrapperFor(selfUserId: string, presenceUsers: PresenceUser[]) {
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(
      IdentityProvider,
      {
        value: {
          userId: selfUserId,
          displayName: 'Self',
          email: 'self@dev.local',
          idToken: null,
          avatarUrl: null,
        } as never,
      },
      React.createElement(
        PresenceProvider,
        {
          value: {
            presenceUsers,
            presenceSessions: presenceUsers,
            currentClientId: null,
            currentUserId: selfUserId,
            setTyping: () => {},
          },
        },
        children,
      ),
    );
}

describe('usePeopleDirectory', () => {
  it('does not offer per-run e2e identities to a real user', () => {
    const { result } = renderHook(() => usePeopleDirectory(), {
      wrapper: wrapperFor('dev-hank', [
        online('dev-carol', 'Carol Johnson'),
        online('dev-e2e-carol-zb6syn', 'Carol Johnson'),
      ]),
    });

    const ids = result.current.map((p) => p.userId);
    expect(ids).toContain('dev-carol');
    expect(ids).not.toContain('dev-e2e-carol-zb6syn');
  });

  it('still offers e2e peers when we ARE an e2e identity (specs need each other)', () => {
    const { result } = renderHook(() => usePeopleDirectory(), {
      wrapper: wrapperFor('dev-e2e-hank-zb6syn', [
        online('dev-e2e-carol-zb6syn', 'Carol Johnson'),
      ]),
    });

    expect(result.current.map((p) => p.userId)).toContain('dev-e2e-carol-zb6syn');
  });

  it('disambiguates two different people who share a display name', () => {
    const { result } = renderHook(() => usePeopleDirectory({ includeTestIdentities: true }), {
      wrapper: wrapperFor('dev-hank', [
        online('dev-carol', 'Carol Johnson'),
        online('dev-e2e-carol-zb6syn', 'Carol Johnson'),
      ]),
    });

    const carols = result.current.filter((p) => p.displayName.startsWith('Carol Johnson'));
    expect(carols).toHaveLength(2);
    expect(new Set(carols.map((c) => c.displayName)).size).toBe(2);
    expect(carols.map((c) => c.displayName).sort()).toEqual([
      'Carol Johnson (@carol)',
      'Carol Johnson (@e2e-carol-zb6syn)',
    ]);
  });

  it('leaves an unambiguous name untouched', () => {
    const { result } = renderHook(() => usePeopleDirectory(), {
      wrapper: wrapperFor('dev-hank', [online('dev-carol', 'Carol Johnson')]),
    });

    const carol = result.current.find((p) => p.userId === 'dev-carol');
    expect(carol?.displayName).toBe('Carol Johnson');
  });

  it('never lists the same userId twice', () => {
    const { result } = renderHook(() => usePeopleDirectory(), {
      wrapper: wrapperFor('dev-hank', [
        online('dev-carol', 'Carol Johnson'),
        // A second session of the same human, in case a caller passes the
        // raw per-session list rather than the collapsed one.
        { clientId: 'ws-2', status: 'online', metadata: { userId: 'dev-carol', displayName: 'Carol Johnson' } },
      ]),
    });

    const ids = result.current.map((p) => p.userId);
    expect(ids.length).toBe(new Set(ids).size);
  });
});
