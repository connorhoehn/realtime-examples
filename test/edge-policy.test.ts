// Security review 2026-11-07, package 17: ALLOWED_ORIGINS defaulted to `*` and
// was never checked on the websocket upgrade (cross-site websocket hijacking
// needs only a page the victim opens); every /api/* response echoed any Origin
// with Allow-Credentials; and the per-IP connection cap read the socket's
// remote address, which behind a load balancer is the balancer's.

import * as http from 'http';
import WebSocket from 'ws';
import {
    resolveOriginPolicy,
    isOriginAllowed,
    corsHeadersFor,
    rejectDisallowedOriginUpgrade,
    clientIpOf,
} from '../src/middleware/edge-policy';

describe('origin allowlist', () => {
    it('ALLOWED_ORIGINS lists the browser origins; a request without Origin (not a browser) passes', () => {
        const policy = resolveOriginPolicy({ ALLOWED_ORIGINS: 'https://app.example.com, https://admin.example.com' });
        expect(isOriginAllowed('https://app.example.com', policy)).toBe(true);
        expect(isOriginAllowed('https://evil.example.net', policy)).toBe(false);
        expect(isOriginAllowed(undefined, policy)).toBe(true);
    });

    it('unset means no browser origin, except localhost in insecure dev mode', () => {
        expect(isOriginAllowed('https://app.example.com', resolveOriginPolicy({}))).toBe(false);
        expect(isOriginAllowed('http://localhost:15174', resolveOriginPolicy({}))).toBe(false);
        const dev = resolveOriginPolicy({ INSECURE_DEV_MODE: 'true' });
        expect(isOriginAllowed('http://localhost:15174', dev)).toBe(true);
        expect(isOriginAllowed('http://127.0.0.1:5173', dev)).toBe(true);
        expect(isOriginAllowed('https://evil.example.net', dev)).toBe(false);
    });

    it('/api/* CORS: an allowlisted origin is echoed with credentials; any other gets no CORS grant at all', () => {
        const policy = resolveOriginPolicy({ ALLOWED_ORIGINS: 'https://app.example.com' });
        const ok = corsHeadersFor('https://app.example.com', policy, 'GET, OPTIONS', 'Authorization');
        expect(ok['Access-Control-Allow-Origin']).toBe('https://app.example.com');
        expect(ok['Access-Control-Allow-Credentials']).toBe('true');
        const bad = corsHeadersFor('https://evil.example.net', policy, 'GET, OPTIONS', 'Authorization');
        expect(bad['Access-Control-Allow-Origin']).toBeUndefined();
        expect(bad['Access-Control-Allow-Credentials']).toBeUndefined();
    });

    it('an explicit `*` allows any origin but never with credentials', () => {
        const star = resolveOriginPolicy({ ALLOWED_ORIGINS: '*', INSECURE_DEV_MODE: 'true' });
        const h = corsHeadersFor('https://anything.example', star, 'GET', 'Authorization');
        expect(h['Access-Control-Allow-Origin']).toBe('*');
        expect(h['Access-Control-Allow-Credentials']).toBeUndefined();
    });
});

describe('websocket upgrade', () => {
    let server: http.Server;
    let port: number;
    let upgraded = 0;

    beforeAll(async () => {
        const policy = resolveOriginPolicy({ ALLOWED_ORIGINS: 'https://app.example.com' });
        const wss = new WebSocket.Server({ noServer: true });
        server = http.createServer();
        server.on('upgrade', (req, socket, head) => {
            if (rejectDisallowedOriginUpgrade(req, socket, policy)) return;
            wss.handleUpgrade(req, socket, head, (ws) => { upgraded++; ws.close(); });
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        port = (server.address() as any).port;
    });
    afterAll(async () => { await new Promise((r) => server.close(r)); });

    const connect = (origin?: string) => new Promise<{ status: number | null; opened: boolean }>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/`, origin ? { origin } : {});
        ws.on('open', () => { ws.close(); resolve({ status: 101, opened: true }); });
        ws.on('unexpected-response', (_req, res) => { resolve({ status: res.statusCode ?? null, opened: false }); });
        ws.on('error', () => resolve({ status: null, opened: false }));
    });

    it('an upgrade from a non-allowlisted Origin is rejected', async () => {
        const res = await connect('https://evil.example.net');
        expect(res).toEqual({ status: 403, opened: false });
        expect(upgraded).toBe(0);
    });

    it('an allowlisted Origin, and a client sending none, are let through', async () => {
        expect((await connect('https://app.example.com')).opened).toBe(true);
        expect((await connect()).opened).toBe(true);
        expect(upgraded).toBe(2);
    });
});

describe('client IP behind a proxy', () => {
    const req = (remoteAddress: string, xff?: string) => ({ socket: { remoteAddress }, headers: xff ? { 'x-forwarded-for': xff } : {} }) as any;

    it('without TRUSTED_PROXY_HOPS the socket address is used and X-Forwarded-For is ignored', () => {
        expect(clientIpOf(req('10.0.0.5', '203.0.113.9'), {})).toBe('10.0.0.5');
    });

    it('with one trusted hop (the load balancer) the address it appended is the client', () => {
        // a client can prepend anything; only the entry the balancer appended counts
        expect(clientIpOf(req('10.0.0.5', '198.51.100.1, 203.0.113.9'), { TRUSTED_PROXY_HOPS: '1' })).toBe('203.0.113.9');
        expect(clientIpOf(req('10.0.0.5', '203.0.113.9'), { TRUSTED_PROXY_HOPS: '1' })).toBe('203.0.113.9');
    });

    it('two hops (CDN in front of the balancer) and short headers', () => {
        expect(clientIpOf(req('10.0.0.5', '1.1.1.1, 203.0.113.9, 192.0.2.7'), { TRUSTED_PROXY_HOPS: '2' })).toBe('203.0.113.9');
        // fewer entries than hops: the header is not trustworthy, fall back to the socket
        expect(clientIpOf(req('10.0.0.5', '203.0.113.9'), { TRUSTED_PROXY_HOPS: '2' })).toBe('10.0.0.5');
        expect(clientIpOf(req('10.0.0.5'), { TRUSTED_PROXY_HOPS: '1' })).toBe('10.0.0.5');
    });
});
