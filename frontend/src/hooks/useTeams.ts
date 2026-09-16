// Teams and their channels — the MS-Teams shape, from platform-api.
//
// A team is a named group of people; a channel is a conversation inside it.
// A channel IS a room on the server (`room:<slug>` is its chat channel), so a
// channel keeps everything a room already does — membership, calls,
// recordings — and this hook only has to know the tree.
//
// `GET /api/teams` answers teams WITH their channels in one call, because the
// rail needs the whole tree to paint and a second round trip per team would
// show the teams before their contents.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

export type TeamVisibility = 'org' | 'private';
export type ChannelPrivacy = 'standard' | 'private';

export interface TeamChannel {
  roomId: string;
  slug: string;
  name: string;
  description?: string;
  channelPrivacy?: ChannelPrivacy;
  teamId?: string;
  lastActiveAt?: string;
}

export interface Team {
  teamId: string;
  slug: string;
  name: string;
  description?: string;
  visibility: TeamVisibility;
  role?: 'owner' | 'member';
  /** The caller's own favourite flag — carried on their membership row. */
  favorite?: boolean;
  channels: TeamChannel[];
}

/** The chat channel a team channel speaks on. One place, so nothing invents it. */
export function channelOf(channel: Pick<TeamChannel, 'slug'>): string {
  return `room:${channel.slug}`;
}

/** The team channel a chat channel belongs to, if any. */
export function findTeamChannel(teams: readonly Team[], chatChannel: string): { team: Team; channel: TeamChannel } | null {
  for (const team of teams) {
    for (const channel of team.channels) {
      if (channelOf(channel) === chatChannel) return { team, channel };
    }
  }
  return null;
}

async function call<T>(path: string, idToken: string | null, init?: RequestInit): Promise<T> {
  const res = await fetch(`${PLATFORM_API_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `The server answered ${res.status}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface UseTeamsResult {
  teams: Team[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
  createTeam: (input: { name: string; description?: string; visibility: TeamVisibility }) => Promise<Team>;
  createChannel: (teamId: string, input: { name: string; description?: string; privacy: ChannelPrivacy }) => Promise<TeamChannel>;
  addMember: (teamId: string, userId: string, names?: { displayName?: string; byName?: string }) => Promise<void>;
  leaveTeam: (teamId: string) => Promise<void>;
  setTeamFavorite: (teamId: string, next: boolean) => Promise<void>;
}

export function useTeams(idToken: string | null): UseTeamsResult {
  const [teams, setTeams] = useState<Team[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const idTokenRef = useRef(idToken);
  idTokenRef.current = idToken;

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!idToken) { setLoading(false); return; }
    let cancelled = false;
    void (async () => {
      try {
        const body = await call<{ teams?: Team[] }>('/api/teams', idTokenRef.current);
        if (cancelled) return;
        setTeams((body.teams ?? []).map((t) => ({ ...t, channels: t.channels ?? [] })));
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [idToken, tick]);

  const createTeam = useCallback(async (input: { name: string; description?: string; visibility: TeamVisibility }) => {
    const body = await call<{ team: Team; channels?: TeamChannel[] }>('/api/teams', idTokenRef.current, {
      method: 'POST',
      body: JSON.stringify(input),
    });
    const team: Team = { ...body.team, channels: body.channels ?? [] };
    setTeams((prev) => [team, ...prev]);
    return team;
  }, []);

  const createChannel = useCallback(async (teamId: string, input: { name: string; description?: string; privacy: ChannelPrivacy }) => {
    const body = await call<{ channel: TeamChannel }>(`/api/teams/${encodeURIComponent(teamId)}/channels`, idTokenRef.current, {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setTeams((prev) => prev.map((t) => (t.teamId === teamId ? { ...t, channels: [...t.channels, body.channel] } : t)));
    return body.channel;
  }, []);

  const addMember = useCallback(async (teamId: string, userId: string, names?: { displayName?: string; byName?: string }) => {
    await call<void>(`/api/teams/${encodeURIComponent(teamId)}/members`, idTokenRef.current, {
      method: 'POST',
      body: JSON.stringify({ userId, ...(names ?? {}) }),
    });
    refresh();
  }, [refresh]);

  const leaveTeam = useCallback(async (teamId: string) => {
    await call<void>(`/api/teams/${encodeURIComponent(teamId)}/members/me`, idTokenRef.current, { method: 'DELETE' });
    setTeams((prev) => prev.filter((t) => t.teamId !== teamId));
  }, []);

  const setTeamFavorite = useCallback(async (teamId: string, next: boolean) => {
    const body = await call<{ member: { favorite?: boolean } }>(`/api/teams/${encodeURIComponent(teamId)}/me`, idTokenRef.current, {
      method: 'PATCH',
      body: JSON.stringify({ favorite: next }),
    });
    const favorite = body.member.favorite ?? next;
    setTeams((prev) => prev.map((t) => (t.teamId === teamId ? { ...t, favorite } : t)));
  }, []);

  return useMemo(
    () => ({ teams, loading, error, refresh, createTeam, createChannel, addMember, leaveTeam, setTeamFavorite }),
    [teams, loading, error, refresh, createTeam, createChannel, addMember, leaveTeam, setTeamFavorite],
  );
}

export default useTeams;
