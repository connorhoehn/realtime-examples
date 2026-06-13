// test/authz-org-boundary.test.js
//
// GAP B.1 — within-cell tenant isolation. A user may only touch channels owned
// by their own org; the org gate runs BEFORE the isAdmin shortcut so a global
// isAdmin can never reach another org's channels. Fail-OPEN on unprefixed
// channels and org-less tokens (back-compat).

const { checkChannelPermission, AuthzError } = require('../src/middleware/authz-middleware');
const { ErrorCodes } = require('../src/utils/error-codes');

const acme = { userId: 'u-acme', channels: ['org:acme:team:eng'], isAdmin: false, orgId: 'acme' };
const acmeAdmin = { ...acme, isAdmin: true };
const orgless = { userId: 'u-x', channels: ['org:beta:team:eng'], isAdmin: false, orgId: null };

describe('GAP B.1 org-boundary gate', () => {
    test('allows same-org channel (allowlisted)', () => {
        expect(checkChannelPermission(acme, 'org:acme:team:eng')).toBe(true);
    });

    test('DENIES cross-org channel even if allowlisted', () => {
        const u = { ...acme, channels: ['org:beta:team:eng'] };
        expect(() => checkChannelPermission(u, 'org:beta:team:eng')).toThrow(AuthzError);
        expect(() => checkChannelPermission(u, 'org:beta:team:eng'))
            .toThrow(expect.objectContaining({ code: ErrorCodes.AUTHZ_CHANNEL_DENIED }));
    });

    test('HEADLINE: cross-org admin is DENIED (global isAdmin no longer super-grants across orgs)', () => {
        expect(() => checkChannelPermission(acmeAdmin, 'org:beta:team:eng')).toThrow(AuthzError);
        expect(() => checkChannelPermission(acmeAdmin, 'org:beta:admin:config'))
            .toThrow(expect.objectContaining({ code: ErrorCodes.AUTHZ_CHANNEL_DENIED }));
    });

    test('same-org admin still works (admin: + isAdmin within own org)', () => {
        expect(checkChannelPermission(acmeAdmin, 'org:acme:admin:config')).toBe(true);
    });

    test('org-less token FAILS OPEN on an org-prefixed channel (no lockout)', () => {
        expect(checkChannelPermission(orgless, 'org:beta:team:eng')).toBe(true);
    });

    test('unprefixed (legacy) channel FAILS OPEN at the org gate (normal authz still applies)', () => {
        // channelOrg is null → org gate does not block; the user has the
        // unprefixed channel in its allowlist, so normal authz permits it.
        const u = { ...acme, channels: ['team:eng'] };
        expect(checkChannelPermission(u, 'team:eng')).toBe(true);
        // and the org gate still doesn't manufacture a cross-org denial for an
        // unprefixed channel the user does NOT have — it's an ordinary deny:
        expect(() => checkChannelPermission(u, 'team:other')).toThrow(AuthzError);
    });

    test('full-legacy (org-less user + unprefixed channel) is byte-identical to pre-B.1', () => {
        const legacy = { userId: 'u', channels: ['team:eng'], isAdmin: false };
        expect(checkChannelPermission(legacy, 'team:eng')).toBe(true);
        expect(() => checkChannelPermission(legacy, 'team:other')).toThrow(AuthzError);
    });

    test('public: channels stay globally accessible (above the gate, cross-org by design)', () => {
        expect(checkChannelPermission(acme, 'public:announce')).toBe(true);
        // even a public channel that happens to mention another org is allowed
        expect(checkChannelPermission(acme, 'public:beta-news')).toBe(true);
    });

    test('emits AuthorizationDenials metric on cross-org denial', () => {
        const metrics = { recordMetric: jest.fn() };
        expect(() => checkChannelPermission(
            { ...acme, channels: ['org:beta:x'] }, 'org:beta:x', null, metrics,
        )).toThrow(AuthzError);
        expect(metrics.recordMetric).toHaveBeenCalledWith('AuthorizationDenials', 1);
    });

    test('gate ordering: cross-org denial fires BEFORE the admin: shortcut', () => {
        // org:beta:admin:config would be allowed by the admin: branch for an
        // admin — the org gate must deny first.
        expect(() => checkChannelPermission(acmeAdmin, 'org:beta:admin:config'))
            .toThrow(expect.objectContaining({ code: ErrorCodes.AUTHZ_CHANNEL_DENIED }));
    });

    test('does NOT conflate a null user-org with the router default-org tenant', () => {
        const u = { userId: 'u', channels: ['org:default-org:x'], isAdmin: false, orgId: null };
        // null user-org fails open; it must NOT be treated as a member of default-org
        // (which would be a different, deny-able decision). Fail-open = allow here.
        expect(checkChannelPermission(u, 'org:default-org:x')).toBe(true);
    });
});
