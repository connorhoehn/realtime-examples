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
        // F23: this direction is now CLOSED under real auth. See the
        // dedicated describe block at the bottom of this file for the full
        // reasoning and for the SKIP_AUTH path, which stays open.
        const prev = process.env.SKIP_AUTH;
        process.env.SKIP_AUTH = 'true';
        try {
            expect(checkChannelPermission(orgless, 'org:beta:team:eng')).toBe(true);
        } finally {
            if (prev === undefined) delete process.env.SKIP_AUTH; else process.env.SKIP_AUTH = prev;
        }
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
        // The point of this test is that a null user-org is not silently read
        // as membership of `default-org` — the cell router's placement
        // fallback is not a tenant. That still holds; what changed (F23) is
        // the answer on the other side of it.
        const prev = process.env.SKIP_AUTH;
        const prevEnforce = process.env.WSG_ORG_GATE_ENFORCE;
        try {
            // Under real auth WITH the gate enforcing, an org-less token is
            // refused outright — the stronger form of "not a member of
            // default-org". (Enforcement is opt-in; see the shadow-mode block.)
            delete process.env.SKIP_AUTH;
            process.env.WSG_ORG_GATE_ENFORCE = 'true';
            expect(() => checkChannelPermission(u, 'org:default-org:x'))
                .toThrow(expect.objectContaining({ code: ErrorCodes.AUTHZ_CHANNEL_DENIED }));
            // Under SKIP_AUTH it is admitted by fail-open — still not by being
            // mistaken for a default-org member.
            process.env.SKIP_AUTH = 'true';
            expect(checkChannelPermission(u, 'org:default-org:x')).toBe(true);
        } finally {
            if (prev === undefined) delete process.env.SKIP_AUTH; else process.env.SKIP_AUTH = prev;
            if (prevEnforce === undefined) delete process.env.WSG_ORG_GATE_ENFORCE;
            else process.env.WSG_ORG_GATE_ENFORCE = prevEnforce;
        }
    });
});

// ---------------------------------------------------------------------------

// F23 — an org-less token was a skeleton key.
//
// The gate denied only when BOTH sides carried an org and they differed, so a
// token with no org claim reached every org's channels. That is the token you
// get whenever the issuer is not emitting the claim for somebody, which makes
// the failure mode "one misconfigured user sees everything" rather than
// "isolation is off".
//
// The two open directions are deliberately NOT symmetric:
//   org-less -> org-prefixed   : closed under real auth (this block)
//   org-carrying -> unprefixed : still open, because legacy rooms have
//                                bare-uuid ids and denying them breaks every
//                                room minted before B.2 Phase 1
describe('F23 — org-less tokens under real auth', () => {
    const prev = process.env.SKIP_AUTH;
    const prevEnforce = process.env.WSG_ORG_GATE_ENFORCE;
    beforeEach(() => {
        // These cases describe the ENFORCING rule. Shadow mode — the default —
        // has its own block below.
        process.env.WSG_ORG_GATE_ENFORCE = 'true';
    });
    afterEach(() => {
        if (prev === undefined) delete process.env.SKIP_AUTH;
        else process.env.SKIP_AUTH = prev;
        if (prevEnforce === undefined) delete process.env.WSG_ORG_GATE_ENFORCE;
        else process.env.WSG_ORG_GATE_ENFORCE = prevEnforce;
    });

    test('DENIES an org-less token on an org-prefixed channel', () => {
        delete process.env.SKIP_AUTH; // real auth: a verified issuer is guaranteed
        expect(() => checkChannelPermission(orgless, 'org:beta:team:eng')).toThrow(AuthzError);
        expect(() => checkChannelPermission(orgless, 'org:beta:team:eng'))
            .toThrow(expect.objectContaining({ code: ErrorCodes.AUTHZ_CHANNEL_DENIED }));
    });

    test('a `public:` name cannot be used to step around the org gate', () => {
        delete process.env.SKIP_AUTH;
        // public: is checked BELOW the org gate now. An org-prefixed channel
        // stays gated whatever else its name contains.
        expect(() => checkChannelPermission(orgless, 'org:beta:public:lobby')).toThrow(AuthzError);
        // A genuinely public, org-less channel is still open to everyone.
        expect(checkChannelPermission(orgless, 'public:lobby')).toBe(true);
    });

    test('STILL ALLOWS an org-carrying user on a legacy unprefixed channel', () => {
        delete process.env.SKIP_AUTH;
        // The incremental-rollout path org-channel.ts describes. Closing this
        // would break every room minted before the org prefix existed.
        expect(checkChannelPermission({ ...acme, channels: ['legacy-uuid-room'] }, 'legacy-uuid-room')).toBe(true);
    });

    test('SKIP_AUTH keeps the old permissive behaviour, so examples and dev are untouched', () => {
        process.env.SKIP_AUTH = 'true';
        expect(checkChannelPermission(orgless, 'org:beta:team:eng')).toBe(true);
    });

    test('records a distinct metric so the issuer misconfiguration is visible', () => {
        delete process.env.SKIP_AUTH;
        const metrics = { recordMetric: jest.fn() };
        expect(() => checkChannelPermission(orgless, 'org:beta:team:eng', null, metrics)).toThrow(AuthzError);
        // A non-zero rate on this one means the pool is not emitting an org
        // claim — it answers "does Cognito emit it?" from telemetry rather
        // than from a console.
        expect(metrics.recordMetric).toHaveBeenCalledWith('AuthzOrglessTokenDenied', 1);
    });
});

// F23 ships SHADOW BY DEFAULT. The rule is conditioned on whether the Cognito
// pool emits an org claim, which nobody has confirmed — enforcing and measuring
// at once would mean learning the answer from locked-out users. It counts, it
// logs, and it allows, until WSG_ORG_GATE_ENFORCE=true.
describe('F23 — shadow mode is the default', () => {
    const prev = process.env.SKIP_AUTH;
    const prevEnforce = process.env.WSG_ORG_GATE_ENFORCE;
    afterEach(() => {
        if (prev === undefined) delete process.env.SKIP_AUTH; else process.env.SKIP_AUTH = prev;
        if (prevEnforce === undefined) delete process.env.WSG_ORG_GATE_ENFORCE;
        else process.env.WSG_ORG_GATE_ENFORCE = prevEnforce;
    });

    test('ALLOWS the org-less token when the flag is unset — deploying changes nobody', () => {
        delete process.env.SKIP_AUTH;
        delete process.env.WSG_ORG_GATE_ENFORCE;
        expect(checkChannelPermission(orgless, 'org:beta:team:eng')).toBe(true);
    });

    test('still counts it, so the metric answers the question before the flag is flipped', () => {
        delete process.env.SKIP_AUTH;
        delete process.env.WSG_ORG_GATE_ENFORCE;
        const metrics = { recordMetric: jest.fn() };
        expect(checkChannelPermission(orgless, 'org:beta:team:eng', null, metrics)).toBe(true);
        expect(metrics.recordMetric).toHaveBeenCalledWith('AuthzOrglessTokenDenied', 1);
        // Not a denial yet — that number must stay honest while shadowing.
        expect(metrics.recordMetric).not.toHaveBeenCalledWith('AuthorizationDenials', 1);
    });

    test('cross-org denial is NOT shadowed — it shipped long ago and stays enforcing', () => {
        delete process.env.SKIP_AUTH;
        delete process.env.WSG_ORG_GATE_ENFORCE;
        const u = { ...acme, channels: ['org:beta:team:eng'] };
        expect(() => checkChannelPermission(u, 'org:beta:team:eng')).toThrow(AuthzError);
    });
});
