import { afterEach, describe, expect, it, vi } from 'vitest';
import { grantCallGuests, guestsNeeded, joinInProgressAction } from '../callAdmission';

describe('joinInProgressAction — one rule for every Join on someone else\'s call', () => {
  it('a stale marker (the call is not live) rings instead of joining', () => {
    expect(joinInProgressAction('dm:carol:hank', 'hank', false)).toBe('ring');
    expect(joinInProgressAction('dm:carol:hank', 'bob', false)).toBe('ring');
  });
  it('a live private call you are named in: walk in', () => {
    expect(joinInProgressAction('dm:carol:hank', 'hank', true)).toBe('walk-in');
  });
  it('a live private call you are not named in: knock (dm:, and dmg: whose hash proves nothing)', () => {
    expect(joinInProgressAction('dm:carol:hank', 'bob', true)).toBe('knock');
    expect(joinInProgressAction('dmg:abc123', 'bob', true)).toBe('knock');
    expect(joinInProgressAction('dmg:abc123', 'carol', true)).toBe('knock');
  });
  it('an open lobby: walk in', () => {
    expect(joinInProgressAction('room:design', 'bob', true)).toBe('walk-in');
    expect(joinInProgressAction('global-hangout', 'bob', true)).toBe('walk-in');
  });
});

describe('grantCallGuests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('needs no grant for people the lobby names, or for an open lobby', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(guestsNeeded('dm:carol:hank', ['carol', 'bob'])).toEqual(['bob']);
    expect(await grantCallGuests('t', 'dm:carol:hank', ['carol'])).toBe(true);
    expect(await grantCallGuests('t', 'room:design', ['bob'])).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the outsiders as guests of the live call', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await grantCallGuests('tok', 'dm:carol:hank', ['bob', 'hank'])).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/video\/sessions\/guests$/);
    expect(JSON.parse(String(init.body))).toEqual({ lobbyName: 'dm:carol:hank', userIds: ['bob'] });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('a refused or failed grant is false, and no token is false', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    expect(await grantCallGuests('tok', 'dm:carol:hank', ['bob'])).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await grantCallGuests('tok', 'dm:carol:hank', ['bob'])).toBe(false);
    expect(await grantCallGuests(null, 'dm:carol:hank', ['bob'])).toBe(false);
  });
});
