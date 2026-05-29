// test/services/presence-authoritative-default.test.js
//
// PR-W2.3 (2026-05-28, audit #9 sev-4):
// Locks in the default-flip for `WSG_PRESENCE_REGISTRY_AUTHORITATIVE`.
// Under the multi-node opt-in (see `.agent/MULTI-NODE-DESIGN.md`) the
// previous default of `false` left every read served from the local
// per-node Map, which produces split-brain rosters once N>1 — a peer
// registered only on Node B is invisible to a reader on Node A even
// though the shadow-write put it into the cross-node EntityRegistry.
//
// The fix is to flip the default ON.  At N=1 this is observable-
// equivalent to the prior default (the registry IS the local node's
// authoritative store, see parity test in presence-authoritative-read).
//
// Kill-switch: setting the env var explicitly to "false" rolls back.
// The fourth test pins that contract so an operator-side rollback
// always works without code changes.

'use strict';

jest.mock('../../src/observability/metrics', () => ({
    recordPresenceShadow: jest.fn(),
    recordPresenceAction: jest.fn(),
}));
jest.mock('../../src/realtime-fanout/authz-interceptor', () => ({
    enforceChannelPermission: jest.fn().mockReturnValue(true),
    AuthzError: class AuthzError extends Error {},
}));

const PresenceService = require('../../src/realtime-fanout/presence-service');

class NoopRouter {
    sendToClient() {}
    async sendToChannel() {}
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
}
class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}
class NodeManager {
    get nodeId() { return 'node-1'; }
}

describe('PresenceService — authoritative-reads default (PR-W2.3)', () => {
    const ORIGINAL = process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;

    afterEach(() => {
        if (ORIGINAL === undefined) {
            delete process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;
        } else {
            process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = ORIGINAL;
        }
    });

    test('default ON — env unset → authoritativeReads === true', async () => {
        delete process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;
        const svc = new PresenceService(new NoopRouter(), new NodeManager(), new NoopLogger());
        try {
            expect(svc.authoritativeReads).toBe(true);
        } finally {
            await svc.shutdown();
        }
    });

    test('default ON — env "true" → authoritativeReads === true (explicit opt-in)', async () => {
        process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = 'true';
        const svc = new PresenceService(new NoopRouter(), new NodeManager(), new NoopLogger());
        try {
            expect(svc.authoritativeReads).toBe(true);
        } finally {
            await svc.shutdown();
        }
    });

    test('default ON — env "false" → authoritativeReads === false (kill-switch)', async () => {
        process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = 'false';
        const svc = new PresenceService(new NoopRouter(), new NodeManager(), new NoopLogger());
        try {
            expect(svc.authoritativeReads).toBe(false);
        } finally {
            await svc.shutdown();
        }
    });

    test('ctor opt overrides env (explicit false wins over default ON)', async () => {
        delete process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE;
        const svc = new PresenceService(
            new NoopRouter(),
            new NodeManager(),
            new NoopLogger(),
            null,
            { authoritativeReads: false },
        );
        try {
            expect(svc.authoritativeReads).toBe(false);
        } finally {
            await svc.shutdown();
        }
    });

    test('ctor opt overrides env (explicit true wins over kill-switch)', async () => {
        process.env.WSG_PRESENCE_REGISTRY_AUTHORITATIVE = 'false';
        const svc = new PresenceService(
            new NoopRouter(),
            new NodeManager(),
            new NoopLogger(),
            null,
            { authoritativeReads: true },
        );
        try {
            expect(svc.authoritativeReads).toBe(true);
        } finally {
            await svc.shutdown();
        }
    });
});
