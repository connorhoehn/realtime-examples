// test/call-service-structured-logging.test.ts
//
// Asserts that the top-3 under-logged WS handler gaps closed in
// `feat(logging): structured logs + withSpan on top-3 under-logged WS handlers`
// fire the expected structured log lines, with the expected shape (clientId,
// callId, lobbyName, action). The logger is mocked; we don't care about
// transport — only that the call site passes the right context object.
//
// Covers:
//   1. CallService.handleAction — on error, logs `[CallService] handleAction failed`
//      with { clientId, action, callId, lobbyName, errorMessage }.
//   2. CallService.handleDisconnect — on cross-node publish success, logs
//      `[CallService] cross-node departure published` with { topic, callId,
//      departedClientId, callerId, lobbyName }.
//   3. CallService.handleDisconnect — on cross-node publish failure, logs
//      `[CallService] cross-node departure publish failed` with { topic,
//      callId, departedClientId, errorMessage }.

'use strict';

import { CallService } from '../src/realtime-fanout/call/CallService';
import type {
    CallCrossNodePubSub,
    CallMessageRouter,
    CallLogger,
} from '../src/realtime-fanout/call/types';

function makeLogger(): CallLogger & {
    calls: { level: string; msg: string; meta?: unknown }[];
} {
    const calls: { level: string; msg: string; meta?: unknown }[] = [];
    return {
        calls,
        debug(msg: string, meta?: unknown) { calls.push({ level: 'debug', msg, meta }); },
        info(msg: string, meta?: unknown) { calls.push({ level: 'info', msg, meta }); },
        warn(msg: string, meta?: unknown) { calls.push({ level: 'warn', msg, meta }); },
        error(msg: string, error?: unknown) { calls.push({ level: 'error', msg, meta: error }); },
    };
}

function makeRouter(): CallMessageRouter & { sent: Array<{ clientId: string; message: any }> } {
    const sent: Array<{ clientId: string; message: any }> = [];
    return {
        sent,
        sendToClient(clientId: string, message: any) { sent.push({ clientId, message }); return true; },
        broadcastToAll(_message: any, _excludeClientId: string) { return undefined; },
        getClientsByUserId(_userIds: string[], _excludeClientId: string) { return []; },
    } as any;
}

function makePubSub(behaviour: 'ok' | 'fail'): CallCrossNodePubSub & {
    published: Array<{ topic: string; payload: string }>;
} {
    const published: Array<{ topic: string; payload: string }> = [];
    return {
        published,
        publish(topic: string, payload: string) {
            published.push({ topic, payload });
            if (behaviour === 'fail') throw new Error('redis-down');
        },
        subscribe(_topic: string, _handler: (payload: string) => void) { return () => {/* noop */}; },
    } as any;
}

describe('CallService — structured logging on under-logged paths', () => {
    let services: CallService[] = [];
    afterEach(async () => {
        for (const svc of services) await svc.dispose();
        services = [];
    });
    function track(svc: CallService): CallService { services.push(svc); return svc; }

    test('handleAction error path logs [CallService] handleAction failed with structured context', async () => {
        const logger = makeLogger();
        const router = makeRouter();
        // Inject a router whose handleCallEvent dependency throws — easiest path
        // is a broadcast that explodes inside the inner handler. Use the
        // `authorize` hook returning true and an invite that fails because
        // the underlying broadcast throws.
        (router as any).broadcastToAll = () => { throw new Error('boom-internal'); };

        const svc = track(new CallService({ insecureAllowAll: true,
            messageRouter: router,
            logger,
            // Default authorize allows all; we want to reach handleCallEvent
            // and have it throw inside the invite-broadcast. realtime-modules
            // 0.146 refuses untargeted invites by default; this test is about
            // the error log, so it opts in to reach the broadcast.
            config: { allowUntargetedInvites: true },
        } as any));

        // Trigger an invite — no targetUserIds means broadcast path which throws.
        await svc.handleAction('client-hank-tab1', 'invite', {
            callId: 'call-abc',
            lobbyName: 'lobby-xyz',
            callerId: 'u-hank',
        });

        const errLog = logger.calls.find(
            (c) => c.level === 'error' && c.msg === '[CallService] handleAction failed',
        );
        expect(errLog).toBeDefined();
        expect(errLog!.meta).toMatchObject({
            clientId: 'client-hank-tab1',
            action: 'invite',
            callId: 'call-abc',
            lobbyName: 'lobby-xyz',
        });
        // errorMessage should carry the inner throw message
        expect((errLog!.meta as any).errorMessage).toMatch(/boom-internal/);
    });

    test('handleDisconnect publishes cross-node departure with structured info log', async () => {
        const logger = makeLogger();
        const router = makeRouter();
        const pubsub = makePubSub('ok');
        const svc = track(new CallService({ insecureAllowAll: true,
            messageRouter: router,
            logger,
            crossNodePubSub: pubsub,
        }));

        // 1) Seed a call: invite from hank to carol (1:1).
        await svc.handleCallEvent('client-hank-tab1', 'invite', {
            callId: 'c-disc-1',
            lobbyName: 'l-disc-1',
            callerId: 'u-hank',
            targetUserIds: ['u-carol'],
        });

        // 2) Hank's tab drops — handleDisconnect should publish cross-node
        //    departure and log it structured.
        logger.calls.length = 0;
        await svc.handleDisconnect('client-hank-tab1');

        const infoLog = logger.calls.find(
            (c) => c.level === 'info' && c.msg === '[CallService] cross-node departure published',
        );
        expect(infoLog).toBeDefined();
        expect(infoLog!.meta).toMatchObject({
            topic: 'call:client-departed',
            callId: 'c-disc-1',
            departedClientId: 'client-hank-tab1',
            callerId: 'u-hank',
            lobbyName: 'l-disc-1',
        });
        expect(pubsub.published).toHaveLength(1);
        expect(pubsub.published[0]!.topic).toBe('call:client-departed');
    });

    test('handleDisconnect publish-failure path logs structured warn with errorMessage', async () => {
        const logger = makeLogger();
        const router = makeRouter();
        const pubsub = makePubSub('fail');
        const svc = track(new CallService({ insecureAllowAll: true,
            messageRouter: router,
            logger,
            crossNodePubSub: pubsub,
        }));

        await svc.handleCallEvent('client-hank-tab1', 'invite', {
            callId: 'c-disc-2',
            lobbyName: 'l-disc-2',
            callerId: 'u-hank',
            targetUserIds: ['u-carol'],
        });

        logger.calls.length = 0;
        await svc.handleDisconnect('client-hank-tab1');

        const warnLog = logger.calls.find(
            (c) => c.level === 'warn' && c.msg === '[CallService] cross-node departure publish failed',
        );
        expect(warnLog).toBeDefined();
        expect(warnLog!.meta).toMatchObject({
            topic: 'call:client-departed',
            callId: 'c-disc-2',
            departedClientId: 'client-hank-tab1',
        });
        expect((warnLog!.meta as any).errorMessage).toMatch(/redis-down/);
    });
});
