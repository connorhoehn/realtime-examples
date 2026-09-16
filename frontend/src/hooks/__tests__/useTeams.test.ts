import { describe, expect, it } from 'vitest';
import { channelOf, findTeamChannel, type Team } from '../useTeams';

const teams: Team[] = [
  { teamId: 't1', slug: 'design', name: 'Design', visibility: 'org', channels: [
    { roomId: 'r1', slug: 'design-general', name: 'General' },
    { roomId: 'r2', slug: 'design-standups', name: 'Standups', channelPrivacy: 'private' },
  ] },
  { teamId: 't2', slug: 'ops', name: 'Ops', visibility: 'private', channels: [
    { roomId: 'r3', slug: 'ops-general', name: 'General' },
  ] },
];

describe('channelOf', () => {
  it('is the room chat channel, in one place', () => {
    expect(channelOf({ slug: 'design-general' })).toBe('room:design-general');
  });
});

describe('findTeamChannel', () => {
  it('finds which team a chat channel belongs to', () => {
    expect(findTeamChannel(teams, 'room:design-standups')?.team.name).toBe('Design');
    expect(findTeamChannel(teams, 'room:design-standups')?.channel.name).toBe('Standups');
    expect(findTeamChannel(teams, 'room:ops-general')?.team.teamId).toBe('t2');
  });
  it('answers null for a channel outside every team', () => {
    expect(findTeamChannel(teams, 'general')).toBeNull();
    expect(findTeamChannel(teams, 'room:table-test')).toBeNull();
  });
});
