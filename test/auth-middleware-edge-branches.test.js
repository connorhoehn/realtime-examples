// test/auth-middleware-edge-branches.test.js
//
// Pins uncovered branches in src/middleware/auth-middleware.ts:
//   141-142  — jwt.decode() throws (inner catch block)
//   171      — jwt.verify non-TokenExpiredError failure (JsonWebTokenError path)
//   175-176  — displayName uses custom:given_name / custom:family_name fallbacks
//   177      — displayName falls back to email; null when neither available
//   181      — email: verified.email || null (null branch)
//   183      — channels: verified.channels || [] (empty default)
//   184      — isAdmin: verified.isAdmin || false (false default)
//   187, 189 — logger.info + return on successful validation path
//   198, 204 — outer non-AuthError catch → unexpected error path

'use strict';

const jwt = require('jsonwebtoken');
const { generateKeyPairSync } = require('crypto');

jest.mock('jwks-rsa', () =>
  jest.fn(() => ({ getSigningKey: jest.fn() })),
);

const jwksRsa = require('jwks-rsa');

process.env.COGNITO_REGION = 'us-east-1';
process.env.COGNITO_USER_POOL_ID = 'us-east-1_TestPool';
// Package 17: verified tokens must be ID tokens for this app client.
process.env.COGNITO_CLIENT_ID = 'test-client-id';

const AuthMiddleware = require('../src/middleware/auth-middleware');

const ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool';

function makeLogger() {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
}

function makeReq({ url = 'ws://localhost/?', headers = {} } = {}) {
  return { url, headers };
}

let mockGetSigningKey;
beforeEach(() => {
  mockGetSigningKey = jest.fn();
  jwksRsa.mockReturnValue({ getSigningKey: mockGetSigningKey });
});

// Bind the signing-key mock to the instance, since source and test imports
// may resolve different nested copies of jwks-rsa. Keep real JWT verification.
function makeMiddleware(logger = makeLogger()) {
  const mw = new AuthMiddleware(logger);
  mw.jwksClient = { getSigningKey: mockGetSigningKey };
  return mw;
}

// ── jwt.decode() throws (lines 141-142) ────────────────────────────────────

describe('auth-middleware — jwt.decode throws (lines 141-142)', () => {
  test('decode error is caught and re-thrown as AUTH_FAILED', async () => {
    const stub = jest.spyOn(jwt, 'decode').mockImplementation(() => {
      throw new Error('decode exploded');
    });
    try {
      const mw = makeMiddleware();
      await expect(
        mw.validateToken(makeReq({ url: 'ws://localhost/?token=anything' })),
      ).rejects.toMatchObject({ statusCode: 401 });
    } finally {
      stub.mockRestore();
    }
  });
});

// ── jwt.verify non-TokenExpiredError failure (line 171) ────────────────────

describe('auth-middleware — jwt.verify non-expired failure (line 171)', () => {
  test('signature mismatch throws AUTH_FAILED (not AUTH_TOKEN_EXPIRED)', async () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { privateKey: wrongKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

    mockGetSigningKey.mockResolvedValue({
      getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }),
    });

    // Signed with wrong key → JsonWebTokenError (not TokenExpiredError)
    const token = jwt.sign({ sub: 'u1' }, wrongKey, {
      algorithm: 'RS256',
      header: { kid: 'key-1' },
    });

    const mw = makeMiddleware();
    await expect(
      mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` })),
    ).rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401 });
  });
});

// ── successful validation — custom: claims + displayName paths (lines 175-177) ──

describe('auth-middleware — successful validation (lines 175-177, 181, 183, 184, 187, 189)', () => {
  test('displayName uses custom:given_name and custom:family_name when standard claims absent', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mockGetSigningKey.mockResolvedValue({
      getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }),
    });

    const token = jwt.sign(
      {
        sub: 'u-custom',
        'custom:given_name': 'Carol',
        'custom:family_name': 'Smith',
        email: 'carol@test.com',
        channels: ['ch1'],
        isAdmin: true,
        iss: ISSUER,
        aud: 'test-client-id',
        token_use: 'id',
      },
      privateKey,
      { algorithm: 'RS256', header: { kid: 'key-1' } },
    );

    const logger = makeLogger();
    const mw = makeMiddleware(logger);
    const ctx = await mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` }));

    expect(ctx.userId).toBe('u-custom');
    expect(ctx.displayName).toBe('Carol Smith');
    expect(ctx.email).toBe('carol@test.com');
    expect(ctx.channels).toEqual(['ch1']);
    expect(ctx.isAdmin).toBe(true);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Token validated for user: u-custom'),
    );
  });

  test('displayName falls back to email when no name claims present (line 177)', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mockGetSigningKey.mockResolvedValue({
      getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }),
    });

    const token = jwt.sign(
      { sub: 'u-email', email: 'email-only@test.com', iss: ISSUER, aud: 'test-client-id', token_use: 'id' },
      privateKey,
      { algorithm: 'RS256', header: { kid: 'key-1' } },
    );

    const mw = makeMiddleware();
    const ctx = await mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` }));
    expect(ctx.displayName).toBe('email-only@test.com');
    expect(ctx.email).toBe('email-only@test.com');
  });

  test('missing email/channels/isAdmin defaults to null/[]/false (lines 181, 183, 184)', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mockGetSigningKey.mockResolvedValue({
      getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }),
    });

    // Minimal token: sub only, no email/channels/isAdmin/name
    const token = jwt.sign(
      { sub: 'u-bare', iss: ISSUER, aud: 'test-client-id', token_use: 'id' },
      privateKey,
      { algorithm: 'RS256', header: { kid: 'key-1' } },
    );

    const mw = makeMiddleware();
    const ctx = await mw.validateToken(makeReq({ url: `ws://localhost/?token=${token}` }));
    expect(ctx.email).toBeNull();
    expect(ctx.channels).toEqual([]);
    expect(ctx.isAdmin).toBe(false);
    expect(ctx.displayName).toBeNull();
  });
});

// ── protocol header without bearer-token-v1 (line 114 false) ─────────────────

describe('auth-middleware — protocol header missing bearer-token-v1 marker (line 114 false)', () => {
  test('header present but no bearer-token-v1 → falls to URL, no URL token → AUTH_FAILED', async () => {
    const mw = makeMiddleware();
    // Protocol header exists but doesn't contain 'bearer-token-v1' → markerIdx === -1 → false branch
    const req = makeReq({
      url: 'ws://localhost/',
      headers: { 'sec-websocket-protocol': 'some-other-protocol' },
    });
    await expect(mw.validateToken(req)).rejects.toMatchObject({ statusCode: 401 });
  });
});

// ── outer non-AuthError catch (lines 198, 204) ────────────────────────────

describe('auth-middleware — outer non-AuthError catch (lines 198, 204)', () => {
  test('unexpected TypeError from null headers is caught and thrown as AUTH_FAILED', async () => {
    const logger = makeLogger();
    const mw = makeMiddleware(logger);
    // headers: null forces req.headers['sec-websocket-protocol'] → TypeError (not AuthError)
    const req = { url: 'ws://localhost/?token=x', headers: null };
    await expect(mw.validateToken(req)).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      statusCode: 401,
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Unexpected authentication error'),
      expect.objectContaining({ error: expect.any(String) }),
    );
  });
});
