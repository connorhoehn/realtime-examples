'use strict';

const constants = require('../src/config/constants');

const EXPECTED_KEYS = [
    'KEEPALIVE_INTERVAL_MS', 'HEARTBEAT_INTERVAL_MS', 'HEARTBEAT_EXPIRE_SEC',
    'METRICS_FLUSH_INTERVAL_MS', 'REDIS_RETRY_DELAY_MS', 'REDIS_RECONNECT_BASE_MS',
    'REDIS_RECONNECT_MAX_MS', 'RATE_LIMITS', 'PER_USER_RATE_LIMITS', 'RATE_LIMIT_CLEANUP_INTERVAL_MS',
    'RATE_LIMIT_STALE_WINDOW_MS', 'PRESENCE_HEARTBEAT_INTERVAL_MS', 'PRESENCE_TIMEOUT_MS',
    'PRESENCE_STALE_THRESHOLD_MS', 'PRESENCE_CLEANUP_INTERVAL_MS', 'PRESENCE_DISCONNECT_DELAY_MS',
    'MAX_METADATA_KEYS', 'MAX_METADATA_SIZE', 'CHAT_MAX_MESSAGES_PER_CHANNEL',
    'CHAT_CACHE_CLEANUP_INTERVAL_MS', 'CHAT_DEFAULT_HISTORY_LIMIT', 'CHAT_JOIN_HISTORY_LIMIT',
    'CHAT_MAX_MESSAGE_LENGTH', 'CURSOR_THROTTLE_INTERVAL_MS', 'CURSOR_TTL_MS',
    'CURSOR_CLEANUP_INTERVAL_MS', 'REACTION_MAX_HISTORY', 'SESSION_TTL_SEC', 'SESSION_LRU_MAX',
    'MAX_PAYLOAD_SIZE_BYTES', 'MAX_SEED_PAYLOAD_SIZE_BYTES', 'MAX_WS_FRAME_BYTES', 'MAX_CHANNEL_NAME_LENGTH', 'BROADCAST_BATCH_SIZE',
    'CHANNEL_NODES_CACHE_TTL_MS', 'JWKS_CACHE_MAX_AGE_MS', 'JWKS_REQUESTS_PER_MINUTE',
    'IVS_SESSION_DURATION_MINUTES', 'ACTIVITY_MAX_HISTORY_ITEMS', 'ACTIVITY_HISTORY_TTL_SEC',
    'ACTIVITY_PUBLISH_MAX_ATTEMPTS', 'ACTIVITY_PUBLISH_BACKOFF_BASE_MS',
    'REDIS_KEY_PREFIXES',
    // EKS finding #12/#15/#18 overload-protection constants (egress shedding,
    // fan-out coalescing, hinted handoff, send admission) + degraded-session cap.
    'EGRESS_SHED_WATERMARK_BYTES', 'EGRESS_SHEDDABLE_FRAME_TYPES',
    'FANOUT_COALESCE_WINDOW_MS',
    'HINTED_HANDOFF_MAX_AGE_MS', 'HINTED_HANDOFF_MAX_PER_PEER', 'HINTED_HANDOFF_RETRY_INTERVAL_MS',
    'SEND_ADMISSION_BURST_FRAMES', 'SEND_ADMISSION_RATE_FRAMES_PER_SEC',
    'SESSION_DEGRADED_WRITE_QUEUE_MAX',
];

const TIMING_MS_KEYS = [
    'KEEPALIVE_INTERVAL_MS', 'HEARTBEAT_INTERVAL_MS', 'METRICS_FLUSH_INTERVAL_MS',
    'REDIS_RETRY_DELAY_MS', 'REDIS_RECONNECT_BASE_MS', 'REDIS_RECONNECT_MAX_MS',
    'RATE_LIMIT_CLEANUP_INTERVAL_MS', 'RATE_LIMIT_STALE_WINDOW_MS',
    'PRESENCE_HEARTBEAT_INTERVAL_MS', 'PRESENCE_TIMEOUT_MS', 'PRESENCE_STALE_THRESHOLD_MS',
    'PRESENCE_CLEANUP_INTERVAL_MS', 'PRESENCE_DISCONNECT_DELAY_MS',
    'CHAT_CACHE_CLEANUP_INTERVAL_MS', 'CURSOR_THROTTLE_INTERVAL_MS', 'CURSOR_TTL_MS',
    'CURSOR_CLEANUP_INTERVAL_MS', 'CHANNEL_NODES_CACHE_TTL_MS', 'JWKS_CACHE_MAX_AGE_MS',
];

describe('constants exports', () => {
    test('all expected top-level keys are present and non-null', () => {
        for (const key of EXPECTED_KEYS) {
            expect(constants[key]).toBeDefined();
            expect(constants[key]).not.toBeNull();
        }
    });

    test('no unexpected top-level keys are exported', () => {
        const exported = Object.keys(constants);
        for (const key of exported) {
            expect(EXPECTED_KEYS).toContain(key);
        }
    });
});

describe('timing constants (ms)', () => {
    test.each(TIMING_MS_KEYS)('%s is a positive number', (key) => {
        expect(typeof constants[key]).toBe('number');
        expect(constants[key]).toBeGreaterThan(0);
    });
});

describe('RATE_LIMITS', () => {
    const { RATE_LIMITS } = constants;

    test('has cursor, crdt, awareness, general keys', () => {
        expect(RATE_LIMITS).toHaveProperty('cursor');
        expect(RATE_LIMITS).toHaveProperty('crdt');
        expect(RATE_LIMITS).toHaveProperty('awareness');
        expect(RATE_LIMITS).toHaveProperty('general');
    });

    test.each(['cursor', 'crdt', 'awareness', 'general'])(
        'RATE_LIMITS.%s is a positive number',
        (key) => {
            expect(typeof RATE_LIMITS[key]).toBe('number');
            expect(RATE_LIMITS[key]).toBeGreaterThan(0);
        }
    );
});

describe('REDIS_KEY_PREFIXES', () => {
    const { REDIS_KEY_PREFIXES } = constants;
    const expectedKeys = [
        'session', 'presence', 'cursor', 'crdtSnapshot', 'docMeta', 'docList',
        'activityHistory', 'websocketNodes', 'websocketNode', 'websocketClient',
        'websocketChannel', 'websocketRoute', 'websocketDirect', 'websocketBroadcast',
    ];

    test('has all expected keys', () => {
        for (const key of expectedKeys) {
            expect(REDIS_KEY_PREFIXES).toHaveProperty(key);
        }
    });

    test('all values are non-empty strings', () => {
        for (const key of expectedKeys) {
            expect(typeof REDIS_KEY_PREFIXES[key]).toBe('string');
            expect(REDIS_KEY_PREFIXES[key].length).toBeGreaterThan(0);
        }
    });
});

describe('key sanity checks', () => {
    test('KEEPALIVE_INTERVAL_MS >= 1000', () => {
        expect(constants.KEEPALIVE_INTERVAL_MS).toBeGreaterThanOrEqual(1000);
    });

    test('SESSION_TTL_SEC >= 3600', () => {
        expect(constants.SESSION_TTL_SEC).toBeGreaterThanOrEqual(3600);
    });

    test('MAX_PAYLOAD_SIZE_BYTES > 0', () => {
        expect(constants.MAX_PAYLOAD_SIZE_BYTES).toBeGreaterThan(0);
    });

    test('MAX_WS_FRAME_BYTES admits the largest validator-accepted frame and nothing smaller', () => {
        expect(constants.MAX_SEED_PAYLOAD_SIZE_BYTES).toBe(8 * 1024 * 1024 + 2048);
        expect(constants.MAX_WS_FRAME_BYTES).toBe(constants.MAX_SEED_PAYLOAD_SIZE_BYTES);
        expect(constants.MAX_WS_FRAME_BYTES).toBeGreaterThanOrEqual(constants.MAX_PAYLOAD_SIZE_BYTES);
    });
});
