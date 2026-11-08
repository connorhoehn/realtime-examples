import { generateKeyPairSync } from 'node:crypto';
import { createDocumentGrant } from '@connorhoehn/realtime-modules/server';
import { authorizeDocumentOperation, authorizeDocumentTokenOperation, filterDocumentGrantFrame, installDocumentGrantDeliveryGuard } from '../src/realtime-fanout/document-grant-policy';
const key = generateKeyPairSync('ed25519');
const documentId = '11111111-1111-4111-8111-111111111111';
const channel = `doc:${documentId}`;
const claims = { iss: 'assessment', sub: 'alice', tenantId: 'acme', documentId, operations: ['read', 'edit'] as ('read' | 'edit')[], sessionId: 'session', sessionEpoch: 1 };
let epoch: number | null = 1;
let canWrite = true;
let policyUnavailable = false;
let policyDocumentId = documentId;
const originalFetch = global.fetch;
const originalEnv = { ...process.env };
beforeAll(() => {
  Object.assign(process.env, { DOCUMENT_GRANT_ISSUER: 'assessment', DOCUMENT_GRANT_PUBLIC_KEY: key.publicKey.export({ type: 'spki', format: 'pem' }).toString(), DOCUMENT_GRANT_KEY_ID: 'one', DOCUMENT_TENANT_ID: 'acme', DOCUMENT_SESSION_EPOCH_URL: 'http://localhost/internal/session', DOCUMENT_POLICY_SECRET: 'test-secret', PLATFORM_API_URL: 'http://platform:3001' });
  global.fetch = jest.fn(async (url: URL | string) => {
    if (String(url).includes('/lifecycle/write-policy')) {
      if (policyUnavailable) throw new Error('Platform unavailable');
      return { ok: true, json: async () => ({ documentId: policyDocumentId, canWrite }) };
    }
    return { ok: true, json: async () => ({ epoch }) };
  }) as any;
});
afterAll(() => { process.env = originalEnv; global.fetch = originalFetch; });
beforeEach(() => { epoch = 1; canWrite = true; policyUnavailable = false; policyDocumentId = documentId; jest.clearAllMocks(); });
function token() { return createDocumentGrant(claims, { privateKey: key.privateKey, keyId: 'one' }); }
it('allows exact read/edit but denies restore, cross-document and revoked sessions', async () => {
  const service = { messageRouter: { getClientData: () => ({ userContext: { documentGrantToken: token() } }) } };
  expect(await authorizeDocumentOperation('client', channel, service, 'read')).toBe(true);
  expect(await authorizeDocumentOperation('client', channel, service, 'update')).toBe(true);
  expect(await authorizeDocumentOperation('client', channel, service, 'restore')).toBe(false);
  expect(await authorizeDocumentOperation('client', 'doc:22222222-2222-4222-8222-222222222222', service, 'read')).toBe(false);
  epoch = 2;
  expect(await authorizeDocumentOperation('client', channel, service, 'update')).toBe(false);
});
it('never exposes global metadata or another document in broadcasts', () => {
  const grant = { ...claims, aud: 'realtime-documents', iat: 1, exp: 2, jti: 'j' };
  expect(filterDocumentGrantFrame({ type: 'crdt', action: 'documentList', documents: [{ id: documentId }, { id: 'other' }] }, grant).documents).toEqual([{ id: documentId }]);
  expect(filterDocumentGrantFrame({ type: 'crdt:update', channel: 'doc:other', update: 'secret' }, grant)).toBeNull();
  expect(filterDocumentGrantFrame({ type: 'chat', channel, content: 'secret' }, grant)).toBeNull();
  expect(filterDocumentGrantFrame({ type: 'fileupload:complete', channel, id: 'asset' }, grant)?.id).toBe('asset');
});
it('rechecks revocation before delivery to an already connected reader', async () => {
  const ws = { readyState: 1, send: jest.fn(), close: jest.fn() };
  const delivered = ws.send;
  installDocumentGrantDeliveryGuard(ws, { documentGrantToken: token() });
  ws.send(JSON.stringify({ type: 'crdt:update', channel, update: 'one' }));
  await new Promise(resolve => setImmediate(resolve));
  expect(delivered).toHaveBeenCalledTimes(1);
  epoch = null;
  ws.send(JSON.stringify({ type: 'crdt:update', channel, update: 'two' }));
  await new Promise(resolve => setImmediate(resolve));
  expect(delivered).toHaveBeenCalledTimes(1);
  expect(ws.close).toHaveBeenCalledWith(1008, 'Document access expired or revoked');
});

it('production bearer sessions receive no global document broadcasts without a document grant', () => {
  const prior = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const ws = { send: jest.fn(), readyState: 1 };
    const delivered = ws.send;
    installDocumentGrantDeliveryGuard(ws, {});
    ws.send(JSON.stringify({ type: 'crdt', action: 'documentCreated', document: { id: documentId } }));
    ws.send(JSON.stringify({ type: 'session' }));
    expect(delivered).toHaveBeenCalledTimes(1);
  } finally { process.env.NODE_ENV = prior; }
});

it('verifies document handshakes before dev bypass and rejects forged signatures', async () => {
  const AuthMiddleware = require('../src/middleware/auth-middleware');
  const auth = new AuthMiddleware({ info: jest.fn(), error: jest.fn() });
  const prior = process.env.SKIP_AUTH;
  process.env.SKIP_AUTH = 'true';
  try {
    const signed = token();
    const request = (value: string) => ({ headers: { 'sec-websocket-protocol': `document-grant-v1, ${value}` } });
    await expect(auth.validateToken(request(signed))).resolves.toMatchObject({ userId: 'alice', orgId: 'acme', isAdmin: false, channels: [channel] });
    const parts = signed.split('.');
    const signature = Buffer.from(parts[2]!, 'base64url'); signature[0] ^= 1;
    parts[2] = signature.toString('base64url');
    await expect(auth.validateToken(request(parts.join('.')))).rejects.toThrow('Document authentication failed');
    epoch = null;
    await expect(auth.validateToken(request(signed))).rejects.toThrow('Document authentication failed');
  } finally { if (prior === undefined) delete process.env.SKIP_AUTH; else process.env.SKIP_AUTH = prior; }
});


it('denies an already connected editor after the authority locks content', async () => {
  const signed = token();
  const service = { messageRouter: { getClientData: () => ({ userContext: { documentGrantToken: signed } }) } };
  expect(await authorizeDocumentOperation('client', channel, service, 'update')).toBe(true);
  canWrite = false;
  expect(await authorizeDocumentOperation('client', channel, service, 'update')).toBe(false);
  expect(await authorizeDocumentOperation('client', channel, service, 'save')).toBe(false);
  expect(await authorizeDocumentOperation('client', channel, service, 'read')).toBe(true);
});
it('applies the same live decision to restore, metadata and uploaded assets', async () => {
  const signed = createDocumentGrant({ ...claims, operations: ['read', 'edit', 'manage'] }, { privateKey: key.privateKey, keyId: 'one' });
  const service = { messageRouter: { getClientData: () => ({ userContext: { documentGrantToken: signed } }) } };
  expect(await authorizeDocumentOperation('client', channel, service, 'restore')).toBe(true);
  canWrite = false;
  expect(await authorizeDocumentOperation('client', channel, service, 'restore')).toBe(false);
  expect(await authorizeDocumentOperation('client', channel, service, 'metadata')).toBe(false);
  expect(await authorizeDocumentTokenOperation(signed, channel, 'edit')).toBe(false);
  expect(await authorizeDocumentTokenOperation(signed, channel, 'read')).toBe(true);
});
it('fails closed on an unavailable or cross-document write decision', async () => {
  policyUnavailable = true;
  expect(await authorizeDocumentTokenOperation(token(), channel, 'edit')).toBe(false);
  expect(await authorizeDocumentTokenOperation(token(), channel, 'read')).toBe(true);
  policyUnavailable = false; policyDocumentId = 'other';
  expect(await authorizeDocumentTokenOperation(token(), channel, 'edit')).toBe(false);
});
it('does not treat an old allow decision as valid after session revocation', async () => {
  const signed = token();
  expect(await authorizeDocumentTokenOperation(signed, channel, 'edit')).toBe(true);
  epoch = null;
  expect(await authorizeDocumentTokenOperation(signed, channel, 'edit')).toBe(false);
});
it('uses a bounded private authenticated request without redirecting or caching', async () => {
  const signed = token();
  expect(await authorizeDocumentTokenOperation(signed, channel, 'edit')).toBe(true);
  expect(fetch).toHaveBeenCalledWith(new URL(`http://platform:3001/api/documents/${documentId}/lifecycle/write-policy`), expect.objectContaining({ redirect: 'error', headers: { Authorization: `Bearer ${signed}`, 'Cache-Control': 'no-store' }, signal: expect.any(AbortSignal) }));
});

it('without INSECURE_DEV_MODE the delivery guard filters document broadcasts, and the flag lifts it', () => {
  const prior = process.env.INSECURE_DEV_MODE;
  try {
    for (const [flag, expected] of [[undefined, 1], ['true', 2]] as const) {
      if (flag === undefined) delete process.env.INSECURE_DEV_MODE; else process.env.INSECURE_DEV_MODE = flag;
      const ws = { send: jest.fn(), readyState: 1 };
      const delivered = ws.send;
      installDocumentGrantDeliveryGuard(ws, {});
      ws.send(JSON.stringify({ type: 'crdt', action: 'documentCreated', document: { id: documentId } }));
      ws.send(JSON.stringify({ type: 'session' }));
      expect(delivered).toHaveBeenCalledTimes(expected);
    }
  } finally { if (prior === undefined) delete process.env.INSECURE_DEV_MODE; else process.env.INSECURE_DEV_MODE = prior; }
});
