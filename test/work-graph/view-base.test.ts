import { hashViewBase } from '../../src/work-graph/viewBase';

describe('view base hash (NFR #85)', () => {
  it('matches the platform copy byte for byte (same vector in platform-api src/work-graph/__tests__/viewBase.test.ts)', () => {
    expect(hashViewBase({
      organizationId: 'dev-org', viewerId: 'dev-frank', personId: 'dev-connor',
      day: '2026-09-23', timezone: 'America/New_York', watermark: 42,
    }, '{"efforts":[]}')).toBe('D8Nh9fdeLnkp3gCYOGuD_RHZJDVI_yfxvTWRnbxtkMA');
  });
});
