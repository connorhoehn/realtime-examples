// test/notify-route.test.js
//
// Tests POST /api/notify body validation + the action/payload bounding that
// closes the phishing/abuse vector (src/realtime-fanout/notification/
// notify-route.ts). A notification carries a client-side action (rendered as a
// link/button) + an arbitrary payload; the route must sanitize href schemes,
// bound string lengths, and cap payload size/depth before dispatch.

'use strict';

const { Readable } = require('stream');
const { handleNotifyRoute, isNotifyRoute } = require('../src/realtime-fanout/notification/notify-route');

function silentLogger() {
    return { warn: jest.fn(), error: jest.fn() };
}

// Stub req carrying a JSON body.
function makeReq(bodyObj, method = 'POST') {
    const raw = bodyObj == null ? '' : JSON.stringify(bodyObj);
    const r = Readable.from(raw ? [Buffer.from(raw)] : []);
    r.method = method;
    r.headers = { 'content-type': 'application/json' };
    return r;
}

function makeRes() {
    const res = {
        statusCode: null, headers: null, bodyStr: '',
        writeHead(s, h) { res.statusCode = s; res.headers = h || {}; return res; },
        end(b) { if (b != null) res.bodyStr += String(b); },
        json() { try { return JSON.parse(res.bodyStr); } catch { return null; } },
    };
    return res;
}

// A notification service that records exactly what input it received.
function makeService() {
    const calls = [];
    return {
        calls,
        async notifyUser(userId, input) {
            calls.push({ userId, input });
            return { record: { id: `rec-${calls.length}` }, delivered: 1 };
        },
    };
}

function deps(service) {
    return { service, logger: silentLogger() };
}

describe('isNotifyRoute', () => {
    test('matches POST/OPTIONS /api/notify only', () => {
        expect(isNotifyRoute('POST', '/api/notify')).toBe(true);
        expect(isNotifyRoute('OPTIONS', '/api/notify')).toBe(true);
        expect(isNotifyRoute('GET', '/api/notify')).toBe(false);
        expect(isNotifyRoute('POST', '/api/other')).toBe(false);
    });
});

describe('notify-route validation', () => {
    test('missing user → 400', async () => {
        const svc = makeService();
        const res = makeRes();
        await handleNotifyRoute(makeReq({ notification: { title: 'x' } }), res, deps(svc));
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('MISSING_USER');
    });

    test('missing title → 400', async () => {
        const svc = makeService();
        const res = makeRes();
        await handleNotifyRoute(makeReq({ userId: 'u1', notification: {} }), res, deps(svc));
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('INVALID_NOTIFICATION');
    });

    test('valid single-user notify dispatches + 202', async () => {
        const svc = makeService();
        const res = makeRes();
        await handleNotifyRoute(makeReq({ userId: 'u1', notification: { title: 'Hi' } }), res, deps(svc));
        expect(res.statusCode).toBe(202);
        expect(svc.calls).toHaveLength(1);
        expect(svc.calls[0]).toMatchObject({ userId: 'u1', input: { title: 'Hi' } });
    });

    test('only the explicitly-listed userIds are notified (no broadcast)', async () => {
        const svc = makeService();
        const res = makeRes();
        await handleNotifyRoute(
            makeReq({ userIds: ['a', 'b'], notification: { title: 'Hi' } }),
            res, deps(svc),
        );
        expect(res.statusCode).toBe(202);
        expect(svc.calls.map((c) => c.userId).sort()).toEqual(['a', 'b']);
    });
});

describe('notify-route action sanitization (phishing vector)', () => {
    async function dispatchAction(action) {
        const svc = makeService();
        const res = makeRes();
        await handleNotifyRoute(
            makeReq({ userId: 'u1', notification: { title: 'T', action } }),
            res, deps(svc),
        );
        return { res, input: svc.calls[0] && svc.calls[0].input };
    }

    test('javascript: href is DROPPED, label/event preserved', async () => {
        const { input } = await dispatchAction({ label: 'Click', href: 'javascript:alert(document.cookie)', onClickEvent: 'open' });
        expect(input.action.label).toBe('Click');
        expect(input.action.href).toBeUndefined();
        expect(input.action.onClickEvent).toBe('open');
    });

    test('data: and vbscript: hrefs are DROPPED', async () => {
        const d = await dispatchAction({ label: 'X', href: 'data:text/html,<script>evil</script>' });
        expect(d.input.action.href).toBeUndefined();
        const v = await dispatchAction({ label: 'X', href: 'VBScript:msgbox(1)' });
        expect(v.input.action.href).toBeUndefined();
    });

    test('protocol-relative //evil.example is DROPPED', async () => {
        const { input } = await dispatchAction({ label: 'X', href: '//evil.example/phish' });
        expect(input.action.href).toBeUndefined();
    });

    test('https + app-relative hrefs are KEPT', async () => {
        const https = await dispatchAction({ label: 'Open', href: 'https://app.example/inbox' });
        expect(https.input.action.href).toBe('https://app.example/inbox');
        const rel = await dispatchAction({ label: 'Open', href: '/inbox/42' });
        expect(rel.input.action.href).toBe('/inbox/42');
    });

    test('an action with no label is dropped entirely (not renderable)', async () => {
        const { input } = await dispatchAction({ href: 'https://ok.example' });
        expect(input.action).toBeUndefined();
    });

    test('over-long label + event are truncated', async () => {
        const { input } = await dispatchAction({
            label: 'L'.repeat(500),
            onClickEvent: 'E'.repeat(500),
        });
        expect(input.action.label.length).toBe(80);
        expect(input.action.onClickEvent.length).toBe(128);
    });
});

describe('notify-route payload bounding', () => {
    async function dispatchPayload(payload) {
        const svc = makeService();
        const res = makeRes();
        await handleNotifyRoute(
            makeReq({ userId: 'u1', notification: { title: 'T', payload } }),
            res, deps(svc),
        );
        return svc.calls[0] && svc.calls[0].input;
    }

    test('a small payload is preserved', async () => {
        const input = await dispatchPayload({ orderId: 'o-1', amount: 10 });
        expect(input.payload).toEqual({ orderId: 'o-1', amount: 10 });
    });

    test('an oversized payload is DROPPED (notification still delivered)', async () => {
        const big = { blob: 'x'.repeat(20 * 1024) }; // > 8KB cap
        const input = await dispatchPayload(big);
        expect(input.payload).toBeUndefined();
        expect(input.title).toBe('T');
    });

    test('a too-deeply-nested payload is DROPPED', async () => {
        // depth 7 > MAX_PAYLOAD_DEPTH (5)
        let nested = { v: 1 };
        for (let i = 0; i < 7; i++) nested = { child: nested };
        const input = await dispatchPayload(nested);
        expect(input.payload).toBeUndefined();
    });

    test('title + body are length-bounded', async () => {
        const svc = makeService();
        const res = makeRes();
        await handleNotifyRoute(
            makeReq({ userId: 'u1', notification: { title: 'T'.repeat(500), body: 'B'.repeat(5000) } }),
            res, deps(svc),
        );
        expect(svc.calls[0].input.title.length).toBe(200);
        expect(svc.calls[0].input.body.length).toBe(2000);
    });
});
