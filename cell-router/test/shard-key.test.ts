import * as jwt from 'jsonwebtoken';
import { extractShardKey, extractRawToken, DEFAULT_ORG_ID } from '../src/shard-key';

function tokenReq(claims: Record<string, unknown>, extraUrl = '') {
    const tok = jwt.sign(claims, 'dev-secret', { algorithm: 'HS256' });
    return {
        url: `/cell${extraUrl}`,
        headers: { 'sec-websocket-protocol': `bearer-token-v1, ${tok}` },
    };
}

describe('extractRawToken — mirrors gateway auth-middleware', () => {
    it('reads token from Sec-WebSocket-Protocol bearer-token-v1 marker', () => {
        const tok = jwt.sign({ sub: 'u1' }, 'k');
        const req = { url: '/cell', headers: { 'sec-websocket-protocol': `bearer-token-v1, ${tok}` } };
        expect(extractRawToken(req)).toBe(tok);
    });

    it('falls back to ?token= query param (deprecated path)', () => {
        const tok = jwt.sign({ sub: 'u1' }, 'k');
        const req = { url: `/cell?token=${tok}`, headers: {} };
        expect(extractRawToken(req)).toBe(tok);
    });

    it('returns undefined when no token present', () => {
        expect(extractRawToken({ url: '/cell', headers: {} })).toBeUndefined();
    });
});

describe('extractShardKey — org preferred', () => {
    it('uses custom:orgId claim when present (source=org)', () => {
        const r = extractShardKey(tokenReq({ sub: 'user-1', 'custom:orgId': 'acme-corp' }));
        expect(r).toEqual({ key: 'acme-corp', source: 'org' });
    });

    it('uses orgId claim', () => {
        const r = extractShardKey(tokenReq({ sub: 'user-1', orgId: 'acme' }));
        expect(r).toEqual({ key: 'acme', source: 'org' });
    });

    it('uses org_id claim', () => {
        const r = extractShardKey(tokenReq({ sub: 'user-1', org_id: 'acme2' }));
        expect(r).toEqual({ key: 'acme2', source: 'org' });
    });

    it('uses explicit ?org= override (covers SKIP_AUTH dev)', () => {
        const r = extractShardKey({ url: '/cell?org=beta-org', headers: {} });
        expect(r).toEqual({ key: 'beta-org', source: 'org' });
    });

    it('org claim wins over sub', () => {
        const r = extractShardKey(tokenReq({ sub: 'user-99', org: 'gamma' }));
        expect(r.source).toBe('org');
        expect(r.key).toBe('gamma');
    });
});

describe('extractShardKey — userId fallback (no org)', () => {
    it('falls back to JWT sub when no org claim (source=user)', () => {
        const r = extractShardKey(tokenReq({ sub: 'user-42' }));
        expect(r).toEqual({ key: 'user-42', source: 'user' });
    });

    it('falls back to ?userId= (SKIP_AUTH dev path)', () => {
        const r = extractShardKey({ url: '/cell?userId=dev-user-abc', headers: {} });
        expect(r).toEqual({ key: 'dev-user-abc', source: 'user' });
    });
});

describe('extractShardKey — anonymous default', () => {
    it('falls back to DEFAULT_ORG_ID with no token and no params', () => {
        const r = extractShardKey({ url: '/cell', headers: {} });
        expect(r).toEqual({ key: DEFAULT_ORG_ID, source: 'default' });
    });

    it('falls back to default on an undecodable token with no params', () => {
        const r = extractShardKey({
            url: '/cell',
            headers: { 'sec-websocket-protocol': 'bearer-token-v1, not-a-jwt' },
        });
        expect(r).toEqual({ key: DEFAULT_ORG_ID, source: 'default' });
    });

    it('handles malformed url gracefully', () => {
        const r = extractShardKey({ url: '::::', headers: {} });
        expect(r.source).toBe('default');
    });
});
