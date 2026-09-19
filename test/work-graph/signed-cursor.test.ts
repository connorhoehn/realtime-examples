import { WorkGraphCursorCodec, WorkGraphCursorError } from '../../src/work-graph/signedCursor';

const secret = 'test-only-work-graph-cursor-secret-32-bytes-long';
const scope = {
  organizationId: 'org-1',
  viewerId: 'viewer-1',
  personId: 'person-1',
  day: '2026-09-19',
  timezone: 'America/New_York',
  policyRevision: 'policy-1',
};

describe('WorkGraphCursorCodec', () => {
  let now: number;
  let codec: WorkGraphCursorCodec;

  beforeEach(() => {
    now = Date.parse('2026-09-19T16:00:00.000Z');
    codec = new WorkGraphCursorCodec({ secret, now: () => now });
  });

  it('round-trips the complete viewer/query/policy scope', () => {
    const token = codec.issue({ scope, watermark: 42, subscriptionGeneration: 'snapshot-generation' });
    expect(codec.verify(token, scope)).toMatchObject({ ...scope, watermark: 42 });
  });

  it('rejects payload and signature tampering', () => {
    const token = codec.issue({ scope, watermark: 42, subscriptionGeneration: 'generation-1' });
    const parts = token.split('.');
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    claims.viewerId = 'attacker';
    parts[1] = Buffer.from(JSON.stringify(claims)).toString('base64url');
    expect(() => codec.verify(parts.join('.'))).toThrow(WorkGraphCursorError);

    const changedSignature = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(() => codec.verify(changedSignature)).toThrow(WorkGraphCursorError);
  });

  it.each([
    ['viewerId', 'viewer-2'],
    ['organizationId', 'org-2'],
    ['personId', 'person-2'],
    ['day', '2026-09-18'],
    ['timezone', 'UTC'],
    ['policyRevision', 'policy-2'],
  ] as const)('rejects reuse under a different %s', (key, value) => {
    const token = codec.issue({ scope, watermark: 1, subscriptionGeneration: 'generation-1' });
    expect(() => codec.verify(token, { ...scope, [key]: value })).toThrow(
      expect.objectContaining({ reason: 'scope-mismatch' }),
    );
  });

  it('expires at the bounded 15-minute replay window', () => {
    const token = codec.issue({ scope, watermark: 1, subscriptionGeneration: 'generation-1' });
    now += 15 * 60 * 1_000;
    expect(() => codec.verify(token, scope)).toThrow(expect.objectContaining({ reason: 'expired' }));
  });
});
