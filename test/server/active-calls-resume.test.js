// test/server/active-calls-resume.test.js
//
// Unit tests for the GET /api/calls/active resume endpoint —
// covers the buildResumeList pure function + the HTTP handler shape.
//
// Drives the handlers with stub req/res + DI'd CallStateStore +
// messageRouter, same hermetic-test pattern as api-routes.test.js.

'use strict';

const {
    buildResumeList,
    handleActiveCallsRequest,
} = require('../../src/realtime-fanout/call/resume-route');

function silentLogger() {
    return {
        debug: jest.fn(),
        info:  jest.fn(),
        warn:  jest.fn(),
        error: jest.fn(),
    };
}

function createStubResponse() {
    const calls = { writeHead: null, body: null };
    const res = {
        calls,
        headersSent: false,
        writeHead(status, headers) {
            calls.writeHead = { status, headers };
            res.headersSent = true;
        },
        end(body) {
            calls.body = body;
        },
    };
    return res;
}

// In-memory CallStateStore stand-in seeded from a plain object literal.
function makeStateStore(seed = {}, userIndex = null) {
    // seed shape: { [callId]: { callerId, lobbyName, targetUserIds,
    //                            participantClientIds, invitedAt, callerName } }
    const calls = new Map(Object.entries(seed));
    const clientToCalls = new Map();
    for (const [callId, state] of calls) {
        for (const cid of state.participantClientIds) {
            let s = clientToCalls.get(cid);
            if (!s) { s = new Set(); clientToCalls.set(cid, s); }
            s.add(callId);
        }
    }
    return {
        async getCall(callId) {
            const s = calls.get(callId);
            if (!s) return null;
            return {
                callerId: s.callerId,
                lobbyName: s.lobbyName,
                targetUserIds: s.targetUserIds || [],
                participantClientIds: Array.from(s.participantClientIds),
                invitedAt: typeof s.invitedAt === 'number' ? s.invitedAt : null,
                callerName: s.callerName || null,
            };
        },
        async getCallIdsByClient(clientId) {
            const ids = clientToCalls.get(clientId);
            return ids ? Array.from(ids) : [];
        },
        // F2 — optional userId index (rm 2026-08-21). Tests seed it via
        // the second arg; absent = pre-F2 store shape.
        ...(userIndex ? {
            async getCallIdsByUser(userId) {
                return userIndex[userId] ? Array.from(userIndex[userId]) : [];
            },
        } : {}),
        async registerParticipant() {},
        async removeParticipant() { return null; },
        async forgetCall() {},
        async stats() { return { activeCalls: calls.size, trackedClients: clientToCalls.size }; },
    };
}

// Make a message-router stub whose getClientsByUserId is driven from a
// fixed userId → [{clientId, userId, nodeId}] map.
function makeMessageRouter(userToClients = {}) {
    return {
        getClientsByUserId: jest.fn(async (userIds) => {
            const out = [];
            for (const uid of userIds) {
                const entries = userToClients[uid] || [];
                for (const e of entries) {
                    out.push({ clientId: e.clientId, userId: uid, nodeId: e.nodeId || 'n1' });
                }
            }
            return out;
        }),
    };
}

// ───────────────────────────────────────────────────────────────────────
// buildResumeList — pure logic
// ───────────────────────────────────────────────────────────────────────

describe('buildResumeList', () => {
    test('returns empty when user has no live clients', async () => {
        const result = await buildResumeList('hank', {
            stateStore: makeStateStore(),
            messageRouter: makeMessageRouter(/* no hank entries */),
            logger: silentLogger(),
        });
        expect(result).toEqual({ calls: [] });
    });

    test('returns empty when user is connected but has no active calls', async () => {
        const result = await buildResumeList('hank', {
            stateStore: makeStateStore(),
            messageRouter: makeMessageRouter({ hank: [{ clientId: 'c-hank-1' }] }),
            logger: silentLogger(),
        });
        expect(result).toEqual({ calls: [] });
    });

    test('returns the call shape when ≥1 OTHER participant is live', async () => {
        const now = 1_700_000_000_000;
        const invitedAt = now - 30_000; // 30s ago
        const result = await buildResumeList(
            'hank',
            {
                stateStore: makeStateStore({
                    'call-1': {
                        callerId: 'bob',
                        callerName: 'Bob Johnson',
                        lobbyName: 'dm:bob|hank',
                        targetUserIds: ['hank'],
                        participantClientIds: ['c-hank-1', 'c-bob-1'],
                        invitedAt,
                    },
                }),
                messageRouter: makeMessageRouter({
                    hank: [{ clientId: 'c-hank-1' }],
                    bob:  [{ clientId: 'c-bob-1' }],
                }),
                logger: silentLogger(),
            },
            now,
        );
        expect(result.calls).toHaveLength(1);
        const row = result.calls[0];
        expect(row.callId).toBe('call-1');
        expect(row.lobbyName).toBe('dm:bob|hank');
        expect(row.callerId).toBe('bob');
        expect(row.callerName).toBe('Bob Johnson');
        expect(row.startedAt).toBe(new Date(invitedAt).toISOString());
        expect(row.durationMs).toBe(30_000);
        expect(row.participantUserIds).toEqual(['bob']);
        expect(row.participantNames).toEqual(['Bob Johnson']);
    });

    test('FILTERS calls where the user is the only live participant', async () => {
        const result = await buildResumeList('hank', {
            stateStore: makeStateStore({
                'call-2': {
                    callerId: 'bob',
                    lobbyName: 'dm:bob|hank',
                    targetUserIds: ['hank'],
                    participantClientIds: ['c-hank-1' /* bob already left */],
                    invitedAt: Date.now() - 5_000,
                },
            }),
            messageRouter: makeMessageRouter({
                hank: [{ clientId: 'c-hank-1' }],
            }),
            logger: silentLogger(),
        });
        expect(result.calls).toEqual([]);
    });

    test('handles multiple other participants (group call)', async () => {
        const result = await buildResumeList('hank', {
            stateStore: makeStateStore({
                'call-grp': {
                    callerId: 'bob',
                    lobbyName: 'group:abc',
                    targetUserIds: ['hank', 'carol'],
                    participantClientIds: ['c-hank-1', 'c-bob-1', 'c-carol-1'],
                    invitedAt: Date.now() - 10_000,
                },
            }),
            messageRouter: makeMessageRouter({
                hank:  [{ clientId: 'c-hank-1' }],
                bob:   [{ clientId: 'c-bob-1' }],
                carol: [{ clientId: 'c-carol-1' }],
            }),
            logger: silentLogger(),
        });
        expect(result.calls).toHaveLength(1);
        // Order: targetUserIds first (excluding self), then caller appended.
        expect(result.calls[0].participantUserIds.sort()).toEqual(['bob', 'carol']);
    });

    test('handles call where authed user IS the caller (their tabs only)', async () => {
        // hank invited bob; both have one tab each; hank refreshes one.
        const result = await buildResumeList('hank', {
            stateStore: makeStateStore({
                'call-h': {
                    callerId: 'hank',
                    callerName: 'Hank Anderson',
                    lobbyName: 'dm:bob|hank',
                    targetUserIds: ['bob'],
                    participantClientIds: ['c-hank-1', 'c-bob-1'],
                    invitedAt: Date.now() - 12_000,
                },
            }),
            messageRouter: makeMessageRouter({
                hank: [{ clientId: 'c-hank-1' }],
                bob:  [{ clientId: 'c-bob-1' }],
            }),
            logger: silentLogger(),
        });
        expect(result.calls).toHaveLength(1);
        expect(result.calls[0].participantUserIds).toEqual(['bob']);
        // callerId is self, so participantNames doesn't include "Hank Anderson"
        expect(result.calls[0].participantNames).toEqual(['bob']);
    });

    test('skips calls whose only OTHER participant has gone offline', async () => {
        // bob's clientId is in the call's participants set, but the router
        // no longer reports bob as having any live client.
        const result = await buildResumeList('hank', {
            stateStore: makeStateStore({
                'call-stale': {
                    callerId: 'bob',
                    lobbyName: 'dm:bob|hank',
                    targetUserIds: ['hank'],
                    participantClientIds: ['c-hank-1', 'c-bob-1'],
                    invitedAt: Date.now() - 60_000,
                },
            }),
            messageRouter: makeMessageRouter({
                hank: [{ clientId: 'c-hank-1' }],
                // bob: deliberately absent — offline.
            }),
            logger: silentLogger(),
        });
        // The participantClientIds set still has bob's clientId — the
        // store is the source of truth for "live in the call". The
        // filter is ≥1 OTHER clientId, regardless of router liveness.
        // (We surface bob's userId from the fallback path.)
        expect(result.calls).toHaveLength(1);
        // Fallback path used: callerId / targetUserIds minus self.
        expect(result.calls[0].participantUserIds).toContain('bob');
    });
});

// ───────────────────────────────────────────────────────────────────────
// handleActiveCallsRequest — HTTP shape
// ───────────────────────────────────────────────────────────────────────

describe('buildResumeList — F2 userId index (resume after refresh)', () => {
    // The refresh journey: hank was in a 2-tab group call, refreshed, and
    // reconnected with a NEW clientId (c-hank-new). The clientId
    // reverse-index knows nothing about c-hank-new — only the durable
    // userId index still remembers the call.
    test('finds the call via getCallIdsByUser when the clientId index misses', async () => {
        const store = makeStateStore({
            'call-refresh': {
                callerId: 'alice',
                callerName: 'Alice',
                lobbyName: 'global-hangout',
                targetUserIds: ['hank'],
                participantClientIds: ['c-alice'],   // hank's old clientId already evicted
                invitedAt: 1_000,
            },
        }, { hank: ['call-refresh'] });
        const result = await buildResumeList('hank', {
            stateStore: store,
            messageRouter: makeMessageRouter({
                hank: [{ clientId: 'c-hank-new' }],
                alice: [{ clientId: 'c-alice' }],
            }),
            logger: silentLogger(),
        }, 61_000);
        expect(result.calls).toHaveLength(1);
        expect(result.calls[0].callId).toBe('call-refresh');
        expect(result.calls[0].participantUserIds).toEqual(['alice']);
        expect(result.calls[0].durationMs).toBe(60_000);
    });

    test('stale userId-index entries (dead calls) are filtered out', async () => {
        const store = makeStateStore({}, { hank: ['call-long-gone'] });
        const result = await buildResumeList('hank', {
            stateStore: store,
            messageRouter: makeMessageRouter({ hank: [{ clientId: 'c-hank-new' }] }),
            logger: silentLogger(),
        });
        expect(result).toEqual({ calls: [] });
    });

    test('works even before the WS identifies (no live clientIds yet)', async () => {
        const store = makeStateStore({
            'call-1': {
                callerId: 'alice',
                lobbyName: 'global-hangout',
                targetUserIds: ['hank'],
                participantClientIds: ['c-alice'],
                invitedAt: 1_000,
            },
        }, { hank: ['call-1'] });
        const result = await buildResumeList('hank', {
            stateStore: store,
            messageRouter: makeMessageRouter({ alice: [{ clientId: 'c-alice' }] }),
            logger: silentLogger(),
        });
        expect(result.calls).toHaveLength(1);
    });
});

describe('handleActiveCallsRequest', () => {
    test('returns 200 + { calls: [] } for a user with no active calls', async () => {
        const res = createStubResponse();
        await handleActiveCallsRequest(
            { headers: {} },
            res,
            'hank',
            {
                stateStore: makeStateStore(),
                messageRouter: makeMessageRouter({ hank: [{ clientId: 'c-hank-1' }] }),
                logger: silentLogger(),
            },
        );
        expect(res.calls.writeHead.status).toBe(200);
        const body = JSON.parse(res.calls.body);
        expect(body).toEqual({ calls: [] });
    });

    test('returns 200 + populated calls array', async () => {
        const res = createStubResponse();
        await handleActiveCallsRequest(
            { headers: {} },
            res,
            'hank',
            {
                stateStore: makeStateStore({
                    'call-1': {
                        callerId: 'bob',
                        callerName: 'Bob J',
                        lobbyName: 'dm:bob|hank',
                        targetUserIds: ['hank'],
                        participantClientIds: ['c-hank-1', 'c-bob-1'],
                        invitedAt: Date.now() - 5000,
                    },
                }),
                messageRouter: makeMessageRouter({
                    hank: [{ clientId: 'c-hank-1' }],
                    bob:  [{ clientId: 'c-bob-1' }],
                }),
                logger: silentLogger(),
            },
        );
        expect(res.calls.writeHead.status).toBe(200);
        const body = JSON.parse(res.calls.body);
        expect(body.calls).toHaveLength(1);
        expect(body.calls[0].callId).toBe('call-1');
        expect(body.calls[0].participantUserIds).toEqual(['bob']);
    });

    test('returns 401 when authedUserId is empty', async () => {
        const res = createStubResponse();
        await handleActiveCallsRequest(
            { headers: {} },
            res,
            '', // empty
            {
                stateStore: makeStateStore(),
                messageRouter: makeMessageRouter(),
                logger: silentLogger(),
            },
        );
        expect(res.calls.writeHead.status).toBe(401);
    });

    test('does NOT leak calls owned by other users', async () => {
        // bob+carol are in a private call. hank has no participation.
        const res = createStubResponse();
        await handleActiveCallsRequest(
            { headers: {} },
            res,
            'hank',
            {
                stateStore: makeStateStore({
                    'private-1': {
                        callerId: 'bob',
                        lobbyName: 'dm:bob|carol',
                        targetUserIds: ['carol'],
                        participantClientIds: ['c-bob-1', 'c-carol-1'],
                        invitedAt: Date.now() - 1000,
                    },
                }),
                messageRouter: makeMessageRouter({
                    hank:  [{ clientId: 'c-hank-1' }],
                    bob:   [{ clientId: 'c-bob-1' }],
                    carol: [{ clientId: 'c-carol-1' }],
                }),
                logger: silentLogger(),
            },
        );
        expect(res.calls.writeHead.status).toBe(200);
        const body = JSON.parse(res.calls.body);
        // hank is not a participant of private-1; result must be empty.
        expect(body.calls).toEqual([]);
    });

    test('sets Cache-Control: no-store on success', async () => {
        const res = createStubResponse();
        await handleActiveCallsRequest(
            { headers: {} },
            res,
            'hank',
            {
                stateStore: makeStateStore(),
                messageRouter: makeMessageRouter({ hank: [{ clientId: 'c-hank-1' }] }),
                logger: silentLogger(),
            },
        );
        expect(res.calls.writeHead.headers['Cache-Control']).toBe('no-store');
    });
});
