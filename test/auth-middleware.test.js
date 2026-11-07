// test/auth-middleware.test.js
//
// Tests for AuthMiddleware: constructor validation, SKIP_AUTH bypass,
// token extraction (subprotocol + query), JWT decode/verify errors.

const jwt = require('jsonwebtoken');

// Stub jwks-rsa so we don't need a real JWKS endpoint. Tests that need a
// signing key override `mw.jwksClient` per-instance (see JWKS errors block).
jest.mock('jwks-rsa', () =>
    jest.fn(() => ({
        getSigningKey: jest.fn(),
    })),
);

// Set required env vars before requiring the module
process.env.COGNITO_REGION = 'us-east-1';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
// Package 17: the SKIP_AUTH cases below are local-dev cases, which now need
// the explicit dev flag and a loopback bind (test/skip-auth-startup-guard.test.ts).
process.env.INSECURE_DEV_MODE = 'true';
process.env.COGNITO_CLIENT_ID = 'test-client-id';
process.env.BIND_HOST = '127.0.0.1';

const AuthMiddleware = require('../src/middleware/auth-middleware');
const { AuthError } = AuthMiddleware;

function makeLogger() {
    return {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    };
}

function makeReq({ url = 'ws://localhost/?', headers = {} } = {}) {
    return { url, headers };
}

// ─── AuthError ─────────────────────────────────────────────────────────────

describe('AuthError', () => {
    test('has code, statusCode, and message', () => {
        const err = new AuthError('AUTH_FAILED', 401, 'bad token');
        expect(err.code).toBe('AUTH_FAILED');
        expect(err.statusCode).toBe(401);
        expect(err.message).toBe('bad token');
        expect(err.name).toBe('AuthError');
        expect(err instanceof Error).toBe(true);
    });
});

// ─── constructor ───────────────────────────────────────────────────────────

describe('AuthMiddleware constructor', () => {
    test('constructs successfully with env vars set', () => {
        expect(() => new AuthMiddleware(makeLogger())).not.toThrow();
    });

    test('throws when COGNITO_REGION is missing', () => {
        const saved = process.env.COGNITO_REGION;
        delete process.env.COGNITO_REGION;
        expect(() => new AuthMiddleware(makeLogger())).toThrow('COGNITO_REGION');
        process.env.COGNITO_REGION = saved;
    });

    test('throws when COGNITO_USER_POOL_ID is missing', () => {
        const saved = process.env.COGNITO_USER_POOL_ID;
        delete process.env.COGNITO_USER_POOL_ID;
        expect(() => new AuthMiddleware(makeLogger())).toThrow('COGNITO_USER_POOL_ID');
        process.env.COGNITO_USER_POOL_ID = saved;
    });
});

// ─── SKIP_AUTH bypass ──────────────────────────────────────────────────────

describe('AuthMiddleware — SKIP_AUTH=true', () => {
    beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
    afterEach(() => { delete process.env.SKIP_AUTH; });

    test('returns a user context without verifying JWT', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const ctx = await mw.validateToken(makeReq({ url: 'ws://localhost/?userId=dev-alice' }));
        expect(ctx.userId).toBe('dev-alice');
        expect(ctx.isAdmin).toBe(true);
    });

    test('generates a random userId when none in query', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const ctx = await mw.validateToken(makeReq());
        expect(typeof ctx.userId).toBe('string');
        expect(ctx.userId.startsWith('dev-user-')).toBe(true);
    });
});

// ─── SKIP_AUTH ?roles= parsing (M3 gap #11) ────────────────────────────────

describe('AuthMiddleware — SKIP_AUTH ?roles= parsing', () => {
    beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
    afterEach(() => { delete process.env.SKIP_AUTH; });

    test('parses valid comma-separated roles into userContext.roles', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const ctx = await mw.validateToken(
            makeReq({ url: 'ws://localhost/?userId=dev-alice&roles=admin,editor,room_owner-1' }),
        );
        expect(ctx.roles).toEqual(['admin', 'editor', 'room_owner-1']);
    });

    test('trims whitespace around roles and drops empty segments', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const ctx = await mw.validateToken(
            makeReq({ url: 'ws://localhost/?roles=admin,%20editor,' }),
        );
        expect(ctx.roles).toEqual(['admin', 'editor']);
    });

    test('omits roles entirely when no ?roles= param present', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const ctx = await mw.validateToken(makeReq({ url: 'ws://localhost/?userId=dev-alice' }));
        expect(ctx.roles).toBeUndefined();
    });

    test('ignores the whole param when any role has invalid characters (debug log)', async () => {
        const logger = makeLogger();
        const mw = new AuthMiddleware(logger);
        const ctx = await mw.validateToken(
            makeReq({ url: 'ws://localhost/?roles=admin,bad%21role' }),
        );
        expect(ctx.roles).toBeUndefined();
        expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('Ignoring invalid ?roles='));
    });

    test('ignores the whole param when a role exceeds 32 chars', async () => {
        const logger = makeLogger();
        const mw = new AuthMiddleware(logger);
        const longRole = 'a'.repeat(33);
        const ctx = await mw.validateToken(
            makeReq({ url: `ws://localhost/?roles=admin,${longRole}` }),
        );
        expect(ctx.roles).toBeUndefined();
        expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('Ignoring invalid ?roles='));
    });

    test('ignores the whole param when more than 10 roles supplied', async () => {
        const logger = makeLogger();
        const mw = new AuthMiddleware(logger);
        const eleven = Array.from({ length: 11 }, (_, i) => `role${i}`).join(',');
        const ctx = await mw.validateToken(makeReq({ url: `ws://localhost/?roles=${eleven}` }));
        expect(ctx.roles).toBeUndefined();
        expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('Ignoring invalid ?roles='));
    });

    test('accepts exactly 10 roles (boundary)', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const ten = Array.from({ length: 10 }, (_, i) => `role${i}`).join(',');
        const ctx = await mw.validateToken(makeReq({ url: `ws://localhost/?roles=${ten}` }));
        expect(ctx.roles).toHaveLength(10);
    });

    test('ignores an empty ?roles= param', async () => {
        const logger = makeLogger();
        const mw = new AuthMiddleware(logger);
        const ctx = await mw.validateToken(makeReq({ url: 'ws://localhost/?roles=' }));
        expect(ctx.roles).toBeUndefined();
        expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('Ignoring invalid ?roles='));
    });

    test('role pattern is case-insensitive', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const ctx = await mw.validateToken(makeReq({ url: 'ws://localhost/?roles=Admin,EDITOR' }));
        expect(ctx.roles).toEqual(['Admin', 'EDITOR']);
    });
});

describe('AuthMiddleware — ?roles= is ignored outside SKIP_AUTH (production path)', () => {
    beforeEach(() => { delete process.env.SKIP_AUTH; });

    test('verified-JWT path never sets roles from the query param', async () => {
        const { privateKey, publicKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });

        const token = jwt.sign({ sub: 'u1', email: 'u@test.com', aud: 'test-client-id', token_use: 'id' }, privateKey, {
            algorithm: 'RS256',
            issuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool',
            header: { kid: 'key-1' },
        });

        const mw = new AuthMiddleware(makeLogger());
        // Override the instance's JWKS client directly — the module-level
        // jest.mock('jwks-rsa') does NOT intercept the middleware's import
        // while a stray src/node_modules/ shadows the root install.
        mw.jwksClient = {
            getSigningKey: jest.fn().mockResolvedValue({
                getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }),
            }),
        };

        const ctx = await mw.validateToken(
            makeReq({ url: `ws://localhost/?token=${token}&roles=admin,editor` }),
        );
        expect(ctx.userId).toBe('u1');
        expect(ctx.roles).toBeUndefined();
    });
});

// ─── validateToken — token extraction ─────────────────────────────────────

describe('AuthMiddleware — token extraction', () => {
    test('throws AUTH_TOKEN_MISSING when no token present', async () => {
        const mw = new AuthMiddleware(makeLogger());
        await expect(mw.validateToken(makeReq())).rejects.toMatchObject({
            code: 'AUTH_TOKEN_MISSING',
            statusCode: 401,
        });
    });

    test('throws AUTH_FAILED when token cannot be decoded', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const req = makeReq({ url: 'ws://localhost/?token=not-a-jwt' });
        await expect(mw.validateToken(req)).rejects.toMatchObject({
            statusCode: 401,
        });
    });

    test('throws AUTH_FAILED when decoded token is missing kid', async () => {
        const mw = new AuthMiddleware(makeLogger());
        // Build a token without kid in header — sign with HS256 so it decodes
        const token = jwt.sign({ sub: 'u1' }, 'secret');
        const req = makeReq({ url: `ws://localhost/?token=${token}` });
        await expect(mw.validateToken(req)).rejects.toMatchObject({ statusCode: 401 });
    });

    test('reads token from Sec-WebSocket-Protocol subprotocol header', async () => {
        const mw = new AuthMiddleware(makeLogger());
        const token = jwt.sign({ sub: 'u1' }, 'secret');
        const req = makeReq({
            headers: { 'sec-websocket-protocol': `bearer-token-v1, ${token}` },
        });
        // Token will fail JWKS verification — that's fine, we just check it's extracted
        await expect(mw.validateToken(req)).rejects.toMatchObject({ statusCode: 401 });
    });
});

// ─── validateToken — JWKS / verify errors ──────────────────────────────────

describe('AuthMiddleware — JWKS errors', () => {
    let mockGetSigningKey;

    // NOTE: the module-level jest.mock('jwks-rsa') stopped intercepting the
    // middleware's import once a stray src/node_modules/ appeared (the
    // middleware resolves src/node_modules/jwks-rsa; the test mocks the root
    // copy). Override the instance's jwksClient directly instead — that is
    // resolution-proof and still exercises getSigningKey()'s wrapping logic.
    function makeMw(logger = makeLogger()) {
        const mw = new AuthMiddleware(logger);
        mockGetSigningKey = jest.fn();
        mw.jwksClient = { getSigningKey: mockGetSigningKey };
        return mw;
    }

    test('throws AUTH_FAILED when JWKS fetch fails', async () => {
        const mw = makeMw();
        mockGetSigningKey.mockRejectedValue(new Error('network error'));

        // Build an RS256 token with a kid so it passes decode
        const { privateKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
        const token = jwt.sign({ sub: 'u1' }, privateKey, {
            algorithm: 'RS256',
            header: { kid: 'key-1' },
        });

        await expect(
            mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` })),
        ).rejects.toMatchObject({ statusCode: 401 });
    });

    test('throws AUTH_TOKEN_EXPIRED when token is expired', async () => {
        const mw = makeMw();
        const { privateKey, publicKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
        // Mock JWKS to return the public key
        mockGetSigningKey.mockResolvedValue({
            getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }),
        });

        const token = jwt.sign({ sub: 'u1', email: 'u@test.com' }, privateKey, {
            algorithm: 'RS256',
            expiresIn: '-1s', // already expired
            header: { kid: 'key-1' },
        });

        await expect(
            mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` })),
        ).rejects.toMatchObject({ code: 'AUTH_TOKEN_EXPIRED', statusCode: 401 });
    });
});

// ─── Package 17: audience and token_use are pinned ─────────────────────────

describe('AuthMiddleware — JWT audience and token_use (security review 2026-11-07)', () => {
    const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool';
    const { privateKey, publicKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
    beforeEach(() => { delete process.env.SKIP_AUTH; });

    function makeMw() {
        const mw = new AuthMiddleware(makeLogger());
        mw.jwksClient = {
            getSigningKey: jest.fn().mockResolvedValue({
                getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }),
            }),
        };
        return mw;
    }
    const sign = (claims) => jwt.sign(claims, privateKey, { algorithm: 'RS256', issuer: ISSUER, header: { kid: 'key-1' } });
    const req = (token) => makeReq({ headers: { 'sec-websocket-protocol': `bearer-token-v1, ${token}` } });

    test('an ID token for this app client is accepted', async () => {
        const ctx = await makeMw().validateToken(req(sign({ sub: 'u1', aud: 'test-client-id', token_use: 'id' })));
        expect(ctx.userId).toBe('u1');
    });

    test('an ID token minted for another app client of the same pool is refused', async () => {
        await expect(makeMw().validateToken(req(sign({ sub: 'u1', aud: 'other-client', token_use: 'id' }))))
            .rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401 });
    });

    test('an access token is refused', async () => {
        await expect(makeMw().validateToken(req(sign({ sub: 'u1', aud: 'test-client-id', token_use: 'access' }))))
            .rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401 });
        await expect(makeMw().validateToken(req(sign({ sub: 'u1', client_id: 'test-client-id', token_use: 'access' }))))
            .rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401 });
    });

    test('a token with no token_use is refused', async () => {
        await expect(makeMw().validateToken(req(sign({ sub: 'u1', aud: 'test-client-id' }))))
            .rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401 });
    });

    test('verified mode without COGNITO_CLIENT_ID refuses to start', () => {
        const saved = process.env.COGNITO_CLIENT_ID;
        delete process.env.COGNITO_CLIENT_ID;
        try {
            expect(() => new AuthMiddleware(makeLogger())).toThrow('COGNITO_CLIENT_ID');
        } finally {
            process.env.COGNITO_CLIENT_ID = saved;
        }
    });
});
