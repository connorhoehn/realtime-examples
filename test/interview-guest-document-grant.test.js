// test/interview-guest-document-grant.test.js
//
// A document grant is a second way in: an Ed25519 token the portal mints for
// one document. A grant that names an interview guest (a `guest:` subject,
// the interview-guest role, or a guest claim object) is refused like any
// other guest credential (src/middleware/interview-guest.ts):
//   - at the upgrade, whether it rides `document-grant-v1` or, as an EdDSA
//     token, `bearer-token-v1`;
//   - when a seated socket presents it in a frame (doc-work's
//     `documentGrant`), through authorizeDocumentTokenOperation.
// A staff grant is unchanged.

const { generateKeyPairSync } = require('node:crypto');

jest.mock('jwks-rsa', () => jest.fn(() => ({ getSigningKey: jest.fn() })));

const key = generateKeyPairSync('ed25519');
const originalEnv = { ...process.env };
const originalFetch = global.fetch;
Object.assign(process.env, {
    COGNITO_REGION: 'us-east-1',
    COGNITO_USER_POOL_ID: 'us-east-1_TestPool',
    COGNITO_CLIENT_ID: 'test-client-id',
    BIND_HOST: '127.0.0.1',
    DOCUMENT_GRANT_ISSUER: 'assessment',
    DOCUMENT_GRANT_PUBLIC_KEY: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    DOCUMENT_GRANT_KEY_ID: 'one',
    DOCUMENT_TENANT_ID: 'acme',
    DOCUMENT_SESSION_EPOCH_URL: 'http://localhost/internal/session',
    DOCUMENT_POLICY_SECRET: 'test-secret',
    PLATFORM_API_URL: 'http://platform:3001',
});
delete process.env.SKIP_AUTH;

const { createDocumentGrant } = require('@connorhoehn/realtime-modules/server');
const AuthMiddleware = require('../src/middleware/auth-middleware');
const { GUEST_REFUSAL_MESSAGE } = require('../src/middleware/interview-guest');
const { authorizeDocumentTokenOperation } = require('../src/realtime-fanout/document-grant-policy');
const { authorizeDocWorkRead } = require('../src/realtime-fanout/doc-work-service');

const documentId = '11111111-1111-4111-8111-111111111111';
const channel = `doc:${documentId}`;
const STAFF = { iss: 'assessment', sub: 'alice', tenantId: 'acme', documentId, operations: ['read', 'edit'], sessionId: 'session', sessionEpoch: 1 };
const grant = (claims) => createDocumentGrant({ ...STAFF, ...claims }, { privateKey: key.privateKey, keyId: 'one' });
const logger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });
const grantReq = (token) => ({ url: '/', headers: { 'sec-websocket-protocol': `document-grant-v1, ${token}` } });
const bearerReq = (token) => ({ url: '/', headers: { 'sec-websocket-protocol': `bearer-token-v1, ${token}` } });

const GUEST_GRANTS = {
    'a guest: subject': { sub: 'guest:inv-1' },
    'a staff-looking subject with the interview-guest role': { sub: 'alice', role: 'interview-guest' },
    'a staff-looking subject with the role in a roles list': { sub: 'alice', roles: ['interview-guest'] },
    'a staff-looking subject with a guest claim object': { sub: 'alice', guest: { interviewId: 'iv-1', inviteId: 'inv-1' } },
};

beforeAll(() => {
    global.fetch = jest.fn(async (url) => {
        if (String(url).includes('/lifecycle/write-policy')) return { ok: true, json: async () => ({ documentId, canWrite: true }) };
        return { ok: true, json: async () => ({ epoch: 1 }) };
    });
});
afterAll(() => { process.env = originalEnv; global.fetch = originalFetch; });

describe('at the upgrade: a guest document grant is refused', () => {
    test.each(Object.entries(GUEST_GRANTS))('%s, on document-grant-v1', async (_name, claims) => {
        const token = grant(claims);
        const ctx = await new AuthMiddleware(logger()).resolveUserContext(grantReq(token));
        expect(ctx).toMatchObject({ guest: true, channels: [], isAdmin: false });
        expect(ctx.documentGrantToken).toBeUndefined();
        await expect(new AuthMiddleware(logger()).validateToken(grantReq(token)))
            .rejects.toMatchObject({ code: 'AUTH_FAILED', statusCode: 401, message: GUEST_REFUSAL_MESSAGE });
    });

    test('an EdDSA guest grant sent as a bearer is refused too', async () => {
        await expect(new AuthMiddleware(logger()).validateToken(bearerReq(grant({ sub: 'guest:inv-1' }))))
            .rejects.toMatchObject({ statusCode: 401, message: GUEST_REFUSAL_MESSAGE });
    });

    test('a staff grant is unchanged: its document channel and its token', async () => {
        const token = grant({});
        const ctx = await new AuthMiddleware(logger()).validateToken(grantReq(token));
        expect(ctx).toMatchObject({ userId: 'alice', channels: [channel], isAdmin: false, documentGrantToken: token });
        expect(ctx.guest).toBeUndefined();
    });
});

describe('in a frame: a seated socket cannot use a guest grant', () => {
    test.each(Object.entries(GUEST_GRANTS))('%s is refused read and edit', async (_name, claims) => {
        const token = grant(claims);
        expect(await authorizeDocumentTokenOperation(token, channel, 'read')).toBe(false);
        expect(await authorizeDocumentTokenOperation(token, channel, 'edit')).toBe(false);
        expect(await authorizeDocWorkRead('client', documentId, {}, token)).toBe(false);
    });

    test('a staff grant still reads and edits', async () => {
        const token = grant({});
        expect(await authorizeDocumentTokenOperation(token, channel, 'read')).toBe(true);
        expect(await authorizeDocumentTokenOperation(token, channel, 'edit')).toBe(true);
        expect(await authorizeDocWorkRead('client', documentId, {}, token)).toBe(true);
    });
});
