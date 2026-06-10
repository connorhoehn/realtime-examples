// test/upgrade-admission.test.js
//
// B3 (admission hardening) — tests for src/core/upgrade-admission.ts, the
// shared refusal path used by server.ts' `upgrade` handler when a capacity
// limit trips (MAX_TOTAL_CONNECTIONS / MAX_CONNECTIONS_PER_IP / the
// wave20-d2 AdmissionGate).
//
// Three layers:
//  1. Unit: rejectUpgrade writes a complete HTTP error (status + Retry-After
//     + Connection: close + JSON body), destroys the socket, and ticks
//     wsg_connection_rejections_total{reason}.
//  2. Env: resolveRejectRetryAfterSeconds parsing + fallback.
//  3. Wire-level integration: a real http.Server using the same pre-auth
//     check order as server.ts; a raw TCP client sends an Upgrade request
//     and asserts the bytes the client actually sees for both caps and the
//     gate, plus socket closure and metric increments.

const http = require('http');
const net = require('net');
const { AdmissionGate } = require('distributed-core');

// NOTE: no jest.resetModules() here — upgrade-admission and the metrics
// module must share one registry instance so counter increments are
// observable through renderPrometheusText(). Counters are cumulative
// across tests; assertions diff before/after.
const metrics = require('../src/observability/metrics');
const {
    rejectUpgrade,
    resolveRejectRetryAfterSeconds,
    DEFAULT_REJECT_RETRY_AFTER_SECONDS,
} = require('../src/core/upgrade-admission');

/** Read the current value of wsg_connection_rejections_total{reason=...}. */
function rejectionCount(reason) {
    const text = metrics.renderPrometheusText();
    const line = text
        .split('\n')
        .find((l) => l.startsWith('wsg_connection_rejections_total')
            && l.includes(`reason="${reason}"`));
    if (!line) return 0;
    // Prometheus text line: name{labels} value [timestamp] — take the value.
    const tokens = line.slice(line.indexOf('}') + 1).trim().split(/\s+/);
    const value = parseFloat(tokens[0]);
    return Number.isFinite(value) ? value : 0;
}

function makeFakeSocket() {
    return {
        written: [],
        destroyed: false,
        write(data) { this.written.push(data); },
        destroy() { this.destroyed = true; },
    };
}

// ---------------------------------------------------------------------------
// 1. rejectUpgrade — unit
// ---------------------------------------------------------------------------

describe('rejectUpgrade — unit (B3)', () => {
    test.each([
        ['total_limit', 503, 'Service Unavailable'],
        ['ip_limit', 429, 'Too Many Requests'],
        ['admission_gate', 503, 'Service Unavailable'],
    ])('%s → %s %s with Retry-After + Connection: close + JSON body', (reason, code, text) => {
        const socket = makeFakeSocket();
        rejectUpgrade(socket, reason, { retryAfterSeconds: 7 });

        expect(socket.written).toHaveLength(1);
        const response = socket.written[0];
        expect(response.startsWith(`HTTP/1.1 ${code} ${text}\r\n`)).toBe(true);
        expect(response).toContain('Retry-After: 7\r\n');
        expect(response).toContain('Connection: close');
        expect(response).toContain('Content-Type: application/json');

        const body = JSON.parse(response.split('\r\n\r\n')[1]);
        expect(body).toEqual({
            code: 'CONNECTION_REJECTED',
            reason,
            retryAfterSeconds: 7,
        });
        expect(response).toContain(`Content-Length: ${Buffer.byteLength(JSON.stringify(body))}`);

        expect(socket.destroyed).toBe(true);
    });

    test.each(['total_limit', 'ip_limit', 'admission_gate'])(
        'increments wsg_connection_rejections_total{reason="%s"}',
        (reason) => {
            const before = rejectionCount(reason);
            rejectUpgrade(makeFakeSocket(), reason, { retryAfterSeconds: 5 });
            expect(rejectionCount(reason)).toBe(before + 1);
        },
    );

    test('defaults Retry-After to 5s when no override is provided', () => {
        delete process.env.WS_REJECT_RETRY_AFTER_SECONDS;
        const socket = makeFakeSocket();
        rejectUpgrade(socket, 'total_limit');
        expect(socket.written[0]).toContain(`Retry-After: ${DEFAULT_REJECT_RETRY_AFTER_SECONDS}\r\n`);
    });

    test('ignores non-positive / non-finite retryAfterSeconds overrides', () => {
        for (const bad of [0, -3, NaN, Infinity]) {
            const socket = makeFakeSocket();
            rejectUpgrade(socket, 'ip_limit', { retryAfterSeconds: bad });
            expect(socket.written[0]).toContain(`Retry-After: ${DEFAULT_REJECT_RETRY_AFTER_SECONDS}\r\n`);
        }
    });

    test('still destroys the socket and ticks the metric when write() throws', () => {
        const before = rejectionCount('admission_gate');
        const socket = {
            destroyed: false,
            write() { throw new Error('EPIPE'); },
            destroy() { this.destroyed = true; },
        };
        expect(() => rejectUpgrade(socket, 'admission_gate', { retryAfterSeconds: 5 })).not.toThrow();
        expect(socket.destroyed).toBe(true);
        expect(rejectionCount('admission_gate')).toBe(before + 1);
    });
});

// ---------------------------------------------------------------------------
// 2. resolveRejectRetryAfterSeconds — env parsing
// ---------------------------------------------------------------------------

describe('resolveRejectRetryAfterSeconds (B3)', () => {
    test('defaults to 5 when env var is unset', () => {
        expect(resolveRejectRetryAfterSeconds({})).toBe(5);
        expect(DEFAULT_REJECT_RETRY_AFTER_SECONDS).toBe(5);
    });

    test('honors a positive integer override', () => {
        expect(resolveRejectRetryAfterSeconds({ WS_REJECT_RETRY_AFTER_SECONDS: '30' })).toBe(30);
        expect(resolveRejectRetryAfterSeconds({ WS_REJECT_RETRY_AFTER_SECONDS: '1' })).toBe(1);
    });

    test.each(['', 'abc', '0', '-5', 'NaN'])(
        'falls back to 5 for invalid value %p',
        (raw) => {
            expect(resolveRejectRetryAfterSeconds({ WS_REJECT_RETRY_AFTER_SECONDS: raw })).toBe(5);
        },
    );
});

// ---------------------------------------------------------------------------
// 3. Wire-level integration — real http.Server upgrade path
// ---------------------------------------------------------------------------
// server.ts doesn't export DistributedWebSocketServer, so (matching the
// repo convention in test/server/*) we mount the same pre-auth check
// sequence on a real http.Server — but unlike the older stub tests, the
// refusal path here is the REAL rejectUpgrade the gateway now calls.

function startAdmissionServer(limits) {
    const state = {
        totalConnections: limits.totalConnections ?? 0,
        connectionsByIp: limits.connectionsByIp ?? new Map(),
        gate: limits.gate ?? new AdmissionGate({ maxConcurrent: 200 }),
    };
    const server = http.createServer((req, res) => {
        res.writeHead(404);
        res.end();
    });
    // Track raw sockets so stop() can force-close admitted upgrades —
    // server.close() alone waits forever on a held-open upgraded socket.
    const sockets = new Set();
    server.on('connection', (s) => {
        sockets.add(s);
        s.on('close', () => sockets.delete(s));
    });
    const stop = () => new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(resolve);
    });
    server.on('upgrade', (request, socket, _head) => {
        const clientIp = request.socket.remoteAddress;
        if (state.totalConnections >= limits.maxTotal) {
            rejectUpgrade(socket, 'total_limit', { retryAfterSeconds: limits.retryAfterSeconds });
            return;
        }
        const ipCount = state.connectionsByIp.get(clientIp) || 0;
        if (ipCount >= limits.maxPerIp) {
            rejectUpgrade(socket, 'ip_limit', { retryAfterSeconds: limits.retryAfterSeconds });
            return;
        }
        if (!state.gate.acquire()) {
            rejectUpgrade(socket, 'admission_gate', { retryAfterSeconds: limits.retryAfterSeconds });
            return;
        }
        // Admitted — this suite only exercises refusals, so just hold the slot.
        socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n');
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve({ server, state, stop, port: server.address().port }));
    });
}

/** Send a raw Upgrade request; resolve with everything the server wrote + close flag. */
function rawUpgradeRequest(port) {
    return new Promise((resolve, reject) => {
        const client = net.connect(port, '127.0.0.1', () => {
            client.write([
                'GET / HTTP/1.1',
                `Host: 127.0.0.1:${port}`,
                'Upgrade: websocket',
                'Connection: Upgrade',
                'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
                'Sec-WebSocket-Version: 13',
                '',
                '',
            ].join('\r\n'));
        });
        let data = '';
        client.on('data', (chunk) => { data += chunk.toString(); });
        client.on('close', () => resolve({ response: data, closed: true }));
        client.on('error', reject);
        client.setTimeout(5000, () => {
            client.destroy();
            reject(new Error('raw upgrade request timed out'));
        });
    });
}

describe('upgrade admission — wire-level integration (B3)', () => {
    test('global cap: client sees 503 + Retry-After, socket closed, metric ticks', async () => {
        const { server, stop } = await startAdmissionServer({
            maxTotal: 10,
            totalConnections: 10, // already at cap
            maxPerIp: 100,
            retryAfterSeconds: 9,
        });
        try {
            const before = rejectionCount('total_limit');
            const { response, closed } = await rawUpgradeRequest(server.address().port);

            expect(response.startsWith('HTTP/1.1 503 Service Unavailable\r\n')).toBe(true);
            expect(response).toContain('Retry-After: 9\r\n');
            expect(response).toContain('Connection: close');
            expect(response).toContain('"reason":"total_limit"');
            expect(closed).toBe(true);
            expect(rejectionCount('total_limit')).toBe(before + 1);
        } finally {
            await stop();
        }
    });

    test('per-IP cap: client sees 429 + Retry-After, socket closed, metric ticks', async () => {
        const connectionsByIp = new Map([['127.0.0.1', 3]]);
        const { server, stop } = await startAdmissionServer({
            maxTotal: 100,
            maxPerIp: 3, // 127.0.0.1 already at cap
            connectionsByIp,
            retryAfterSeconds: 9,
        });
        try {
            const before = rejectionCount('ip_limit');
            const { response, closed } = await rawUpgradeRequest(server.address().port);

            expect(response.startsWith('HTTP/1.1 429 Too Many Requests\r\n')).toBe(true);
            expect(response).toContain('Retry-After: 9\r\n');
            expect(response).toContain('Connection: close');
            expect(response).toContain('"reason":"ip_limit"');
            expect(closed).toBe(true);
            expect(rejectionCount('ip_limit')).toBe(before + 1);
        } finally {
            await stop();
        }
    });

    test('admission-gate saturation: client sees 503 + Retry-After, socket closed, metric ticks', async () => {
        const gate = new AdmissionGate({ maxConcurrent: 1 });
        gate.acquire(); // saturate
        const { server, stop } = await startAdmissionServer({
            maxTotal: 100,
            maxPerIp: 100,
            gate,
            retryAfterSeconds: 9,
        });
        try {
            const before = rejectionCount('admission_gate');
            const { response, closed } = await rawUpgradeRequest(server.address().port);

            expect(response.startsWith('HTTP/1.1 503 Service Unavailable\r\n')).toBe(true);
            expect(response).toContain('Retry-After: 9\r\n');
            expect(response).toContain('Connection: close');
            expect(response).toContain('"reason":"admission_gate"');
            expect(closed).toBe(true);
            expect(rejectionCount('admission_gate')).toBe(before + 1);
        } finally {
            await stop();
        }
    });

    test('under all limits: upgrade is admitted (no refusal)', async () => {
        const { server, stop } = await startAdmissionServer({
            maxTotal: 100,
            maxPerIp: 100,
            retryAfterSeconds: 9,
        });
        try {
            const result = await new Promise((resolve, reject) => {
                const client = net.connect(server.address().port, '127.0.0.1', () => {
                    client.write([
                        'GET / HTTP/1.1',
                        'Host: 127.0.0.1',
                        'Upgrade: websocket',
                        'Connection: Upgrade',
                        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
                        'Sec-WebSocket-Version: 13',
                        '',
                        '',
                    ].join('\r\n'));
                });
                client.on('data', (chunk) => {
                    const response = chunk.toString();
                    client.destroy();
                    resolve(response);
                });
                client.on('error', reject);
                client.setTimeout(5000, () => {
                    client.destroy();
                    reject(new Error('timed out waiting for 101'));
                });
            });
            expect(result.startsWith('HTTP/1.1 101 Switching Protocols')).toBe(true);
        } finally {
            await stop();
        }
    });
});
