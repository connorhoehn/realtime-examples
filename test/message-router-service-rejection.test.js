// test/message-router-service-rejection.test.js
//
// hub#1491 — contract-aware rejection of declared-but-unimplemented services.
//
// event-catalog declares client frames for 'fileupload' and 'videohangout'
// (and realtime-modules' useWebSocket sends a generic 'subscribe'
// multiplexer frame), but this gateway implements none of them. The
// validator now splits whitelist misses into:
//   SERVICE_NOT_ENABLED — declared in the contract, not available here
//   UNKNOWN_SERVICE     — not in the contract at all
// and the router ticks wsg_service_rejections_total{reason} accordingly.
//
// SUBSCRIBE FINDING (2026-06-10): {service:'subscribe'} frames are NOT
// handled pre-validator anywhere — server.handleMessage only fast-paths
// {type:'ping'}, and validateAndRateLimit's earlier checks (channel_message
// envelope schema, E4 catalog type validation in warn mode) pass them
// through. They previously died as INVALID_MESSAGE_SERVICE. The tests below
// pin the new behavior: rejected as SERVICE_NOT_ENABLED.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// NOTE: no jest.resetModules() — the router's lazy require() of
// ../observability/metrics must resolve to the same registry instance this
// test reads through renderPrometheusText(). Counters are cumulative across
// tests; assertions diff before/after (same pattern as upgrade-admission).
const metrics = require('../src/observability/metrics');

function makeNodeManager() {
    return {
        nodeId: 'node-svc-rej-1',
        channelToClients: new Map(),
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
        unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
        getClientsForChannel: jest.fn().mockReturnValue(new Set()),
    };
}

function makeRedis() {
    const ee = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(0);
    return ee;
}

function makeRouter() {
    const logger = {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
    };
    const router = new MessageRouter(makeNodeManager(), makeRedis(), makeRedis(), logger);
    // Capture error frames instead of wiring a fake socket.
    const sentErrors = [];
    jest.spyOn(router, 'sendError').mockImplementation((clientId, code, message, details) => {
        sentErrors.push({ clientId, code, message, details });
    });
    return { router, logger, sentErrors };
}

/** Read wsg_service_rejections_total{reason=...} from the Prometheus text. */
function rejectionCount(reason) {
    const text = metrics.renderPrometheusText();
    const line = text
        .split('\n')
        .find((l) => l.startsWith('wsg_service_rejections_total')
            && l.includes(`reason="${reason}"`));
    if (!line) return 0;
    const tokens = line.slice(line.indexOf('}') + 1).trim().split(/\s+/);
    const value = parseFloat(tokens[0]);
    return Number.isFinite(value) ? value : 0;
}

afterEach(() => {
    jest.restoreAllMocks();
});

describe('validateAndRateLimit — contract-aware service rejection (hub#1491)', () => {
    test('both rejection-class time-series are pre-registered in the scrape', () => {
        const text = metrics.renderPrometheusText();
        expect(text).toContain('wsg_service_rejections_total');
        expect(text).toMatch(/wsg_service_rejections_total\{[^}]*reason="not_enabled"/);
        expect(text).toMatch(/wsg_service_rejections_total\{[^}]*reason="unknown"/);
    });

    // NOTE (2026-06-12): 'fileupload' dropped from this list — the
    // gateway-native file-upload service is now IMPLEMENTED
    // (src/realtime-fanout/fileupload/), so its frames are admitted, not
    // rejected as SERVICE_NOT_ENABLED. 'videohangout' remains unimplemented.
    test.each(['videohangout'])(
        "declared-but-unimplemented '%s' → SERVICE_NOT_ENABLED frame + not_enabled metric",
        async (service) => {
            const { router, sentErrors } = makeRouter();
            const before = rejectionCount('not_enabled');

            const result = await router.validateAndRateLimit(
                'client-1',
                JSON.stringify({ service, action: 'anything', channelId: 'room-1' }),
            );

            expect(result).toBeNull();
            expect(sentErrors).toHaveLength(1);
            expect(sentErrors[0].code).toBe('SERVICE_NOT_ENABLED');
            expect(sentErrors[0].details).toEqual(expect.objectContaining({
                service,
                reason: 'not_enabled',
                availableServices: expect.arrayContaining(['chat', 'presence']),
            }));
            expect(rejectionCount('not_enabled')).toBe(before + 1);
        },
    );

    test('not-in-contract service → UNKNOWN_SERVICE frame + unknown metric', async () => {
        const { router, sentErrors } = makeRouter();
        const before = rejectionCount('unknown');

        const result = await router.validateAndRateLimit(
            'client-2',
            JSON.stringify({ service: 'billing', action: 'charge' }),
        );

        expect(result).toBeNull();
        expect(sentErrors).toHaveLength(1);
        expect(sentErrors[0].code).toBe('UNKNOWN_SERVICE');
        expect(sentErrors[0].details).toEqual(expect.objectContaining({
            service: 'billing',
            reason: 'unknown',
        }));
        expect(rejectionCount('unknown')).toBe(before + 1);
    });

    test("useWebSocket's generic subscribe frame reaches the validator (no pre-validator handling) and is rejected as SERVICE_NOT_ENABLED", async () => {
        const { router, logger, sentErrors } = makeRouter();
        const before = rejectionCount('not_enabled');

        // Exact frame shape sent by realtime-modules useWebSocket.subscribe().
        const result = await router.validateAndRateLimit(
            'client-3',
            JSON.stringify({ service: 'subscribe', action: 'subscribe', channel: 'room:demo' }),
        );

        expect(result).toBeNull();
        expect(sentErrors).toHaveLength(1);
        expect(sentErrors[0].code).toBe('SERVICE_NOT_ENABLED');
        expect(sentErrors[0].code).not.toBe('UNKNOWN_SERVICE');
        expect(sentErrors[0].code).not.toBe('INVALID_MESSAGE_SERVICE');
        expect(rejectionCount('not_enabled')).toBe(before + 1);

        // The rejection is logged as a validation failure (warn), proving it
        // travelled the validator path, not some earlier subscribe handler.
        expect(logger.warn).toHaveBeenCalledWith(
            'Message validation failed',
            expect.objectContaining({ code: 'SERVICE_NOT_ENABLED' }),
        );
    });

    test('implemented services do not tick the rejection counters', async () => {
        const { router, sentErrors } = makeRouter();
        const beforeNotEnabled = rejectionCount('not_enabled');
        const beforeUnknown = rejectionCount('unknown');

        const result = await router.validateAndRateLimit(
            'client-4',
            JSON.stringify({ service: 'chat', action: 'send', channelId: 'room-1', text: 'hi' }),
        );

        expect(result).not.toBeNull();
        expect(sentErrors).toHaveLength(0);
        expect(rejectionCount('not_enabled')).toBe(beforeNotEnabled);
        expect(rejectionCount('unknown')).toBe(beforeUnknown);
    });
});
