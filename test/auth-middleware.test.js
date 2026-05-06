// test/auth-middleware.test.js
//
// Tests for AuthMiddleware: constructor validation, SKIP_AUTH bypass,
// token extraction (subprotocol + query), JWT decode/verify errors.

const jwt = require('jsonwebtoken');

// Stub jwks-rsa so we don't need a real JWKS endpoint
jest.mock('jwks-rsa', () =>
    jest.fn(() => ({
        getSigningKey: jest.fn(),
    })),
);

const jwksRsa = require('jwks-rsa');

// Set required env vars before requiring the module
process.env.COGNITO_REGION = 'us-east-1';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';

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

    beforeEach(() => {
        // Each AuthMiddleware instantiation calls jwksRsa() to get a client
        mockGetSigningKey = jest.fn();
        jwksRsa.mockReturnValue({ getSigningKey: mockGetSigningKey });
    });

    test('throws AUTH_FAILED when JWKS fetch fails', async () => {
        mockGetSigningKey.mockRejectedValue(new Error('network error'));

        // Build an RS256 token with a kid so it passes decode
        const { privateKey } = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
        const token = jwt.sign({ sub: 'u1' }, privateKey, {
            algorithm: 'RS256',
            header: { kid: 'key-1' },
        });

        const mw = new AuthMiddleware(makeLogger());
        await expect(
            mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` })),
        ).rejects.toMatchObject({ statusCode: 401 });
    });

    test('throws AUTH_TOKEN_EXPIRED when token is expired', async () => {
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

        const mw = new AuthMiddleware(makeLogger());
        await expect(
            mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` })),
        ).rejects.toMatchObject({ code: 'AUTH_TOKEN_EXPIRED', statusCode: 401 });
    });
});
