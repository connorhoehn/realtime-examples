/**
 * NFR §5 #20 — `maxPayload` on the gateway WS server.
 *
 * The gateway hands `ws` the largest frame any validator admits
 * (MAX_WS_FRAME_BYTES = the crdt seedDocument ceiling). A frame above it is
 * refused at the socket with close code 1009 before it is buffered or
 * parsed; a frame at the ceiling still reaches the message handler, so the
 * validator's own 64 KB / 8 MiB rules remain the deciding check for
 * everything the socket lets through.
 */
const WebSocket = require('ws');
const { MAX_WS_FRAME_BYTES, MAX_PAYLOAD_SIZE_BYTES } = require('../src/config/constants');

function listen(wss) {
    return new Promise((resolve) => wss.on('listening', () => resolve(wss.address().port)));
}

function open(port) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`, { perMessageDeflate: false });
        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
    });
}

describe('gateway ws maxPayload (NFR #20)', () => {
    let wss;
    let port;
    const received = [];

    beforeAll(async () => {
        wss = new WebSocket.Server({ port: 0, maxPayload: MAX_WS_FRAME_BYTES, perMessageDeflate: false });
        wss.on('connection', (socket) => {
            // ws emits 'error' before the 1009 close; the gateway sinks it too.
            socket.on('error', () => {});
            socket.on('message', (data) => received.push(data.length));
        });
        port = await listen(wss);
    });

    afterAll(() => new Promise((resolve) => wss.close(resolve)));

    test('a frame over the ceiling closes the socket with 1009 and is never delivered', async () => {
        const ws = await open(port);
        const closed = new Promise((resolve) => ws.once('close', (code) => resolve(code)));
        ws.send(Buffer.alloc(MAX_WS_FRAME_BYTES + 1, 0x20));
        expect(await closed).toBe(1009);
        expect(received).not.toContain(MAX_WS_FRAME_BYTES + 1);
    });

    test('a frame at the ceiling is delivered to the message handler', async () => {
        const ws = await open(port);
        ws.send(Buffer.alloc(MAX_WS_FRAME_BYTES, 0x20));
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(received).toContain(MAX_WS_FRAME_BYTES);
        expect(ws.readyState).toBe(WebSocket.OPEN);
        ws.close();
    });

    test('the ceiling is the seedDocument limit, above the ordinary 64 KB payload cap', () => {
        expect(MAX_WS_FRAME_BYTES).toBe(8 * 1024 * 1024 + 2048);
        expect(MAX_WS_FRAME_BYTES).toBeGreaterThan(MAX_PAYLOAD_SIZE_BYTES);
    });
});
