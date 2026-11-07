'use strict';

const { applySecurityHeaders, API_CSP } = require('../src/security-headers');

function run(req, env = {}) {
    const prev = process.env.TRUST_PROXY;
    if (env.TRUST_PROXY !== undefined) process.env.TRUST_PROXY = env.TRUST_PROXY; else delete process.env.TRUST_PROXY;
    const headers = {};
    applySecurityHeaders(req, { setHeader: (k, v) => { headers[k] = v; }, removeHeader: jest.fn() });
    if (prev === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = prev;
    return headers;
}

describe('applySecurityHeaders', () => {
    it('sets the base header set', () => {
        const h = run({ headers: {} });
        expect(h['X-Content-Type-Options']).toBe('nosniff');
        expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
        expect(h['X-Frame-Options']).toBe('DENY');
        expect(h['Content-Security-Policy']).toBe(API_CSP);
        expect(h['Permissions-Policy']).toContain('camera=()');
        expect(h['Strict-Transport-Security']).toBeUndefined();
    });

    it('sends HSTS over TLS or behind a trusted proxy', () => {
        expect(run({ headers: {}, socket: { encrypted: true } })['Strict-Transport-Security']).toContain('max-age');
        expect(run({ headers: { 'x-forwarded-proto': 'https' } }, { TRUST_PROXY: '1' })['Strict-Transport-Security']).toContain('max-age');
        expect(run({ headers: { 'x-forwarded-proto': 'https' } })['Strict-Transport-Security']).toBeUndefined();
    });
});
