// test/message-validator.test.js

const { MessageValidator, ValidationError } = require('../src/validators/message-validator');
const { ErrorCodes } = require('../src/utils/error-codes');

describe('MessageValidator', () => {
    let validator;

    beforeEach(() => {
        validator = new MessageValidator();
    });

    describe('validateStructure', () => {
        test('throws INVALID_MESSAGE_STRUCTURE when service is missing', () => {
            // Arrange
            const message = { action: 'send' };

            // Act & Assert
            expect(() => validator.validateStructure(message))
                .toThrow(ValidationError);
            expect(() => validator.validateStructure(message))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_MESSAGE_STRUCTURE }));
        });

        test('throws INVALID_MESSAGE_STRUCTURE when action is missing', () => {
            const message = { service: 'chat' };

            expect(() => validator.validateStructure(message))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_MESSAGE_STRUCTURE }));
        });

        test('throws INVALID_MESSAGE_STRUCTURE when service is not a string', () => {
            const message = { service: 42, action: 'send' };

            expect(() => validator.validateStructure(message))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_MESSAGE_STRUCTURE }));
        });

        test('throws INVALID_MESSAGE_STRUCTURE when action is not a string', () => {
            const message = { service: 'chat', action: true };

            expect(() => validator.validateStructure(message))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_MESSAGE_STRUCTURE }));
        });

        test('throws UNKNOWN_SERVICE for a service not in the contract at all', () => {
            const message = { service: 'billing', action: 'charge' };

            expect(() => validator.validateStructure(message))
                .toThrow(ValidationError);
            expect(() => validator.validateStructure(message))
                .toThrow(expect.objectContaining({
                    code: ErrorCodes.UNKNOWN_SERVICE,
                    context: expect.objectContaining({ service: 'billing', reason: 'unknown' }),
                }));
        });

        test('does not throw for valid messages across all allowed services', () => {
            const allowedServices = ['chat', 'presence', 'cursor', 'reaction'];

            allowedServices.forEach(service => {
                expect(() => validator.validateStructure({ service, action: 'test' }))
                    .not.toThrow();
            });
        });

        // hub#1491 — contract-aware rejection. These services are declared in
        // the client contract (event-catalog bundles / realtime-modules client
        // hooks) but have no server-side implementation in this gateway, so
        // they must be rejected as SERVICE_NOT_ENABLED (not UNKNOWN_SERVICE).
        describe('contract-aware rejection (hub#1491)', () => {
            test.each(['videohangout'])(
                "throws SERVICE_NOT_ENABLED for declared-but-unimplemented service '%s'",
                (service) => {
                    const message = { service, action: 'anything' };

                    expect(() => validator.validateStructure(message))
                        .toThrow(ValidationError);
                    expect(() => validator.validateStructure(message))
                        .toThrow(expect.objectContaining({
                            code: ErrorCodes.SERVICE_NOT_ENABLED,
                            context: expect.objectContaining({ service, reason: 'not_enabled' }),
                        }));
                },
            );

            test('SERVICE_NOT_ENABLED context includes the available services', () => {
                let caught;
                try {
                    validator.validateStructure({ service: 'videohangout', action: 'start' });
                } catch (err) {
                    caught = err;
                }

                expect(caught).toBeInstanceOf(ValidationError);
                expect(caught.context.availableServices).toEqual(validator.allowedServices);
            });

            // UPDATE (2026-06-12): the gateway-native file-upload service is
            // now IMPLEMENTED (src/realtime-fanout/fileupload/). useFileUpload's
            // {service:'fileupload', action:'request-upload'|'complete'|'cancel'}
            // frames must reach the dispatcher, so 'fileupload' moved to the
            // allow-list and the validator ADMITS the frame (no throw).
            test("the useFileUpload 'fileupload' frames are now admitted", () => {
                expect(validator.allowedServices).toContain('fileupload');
                expect(validator.knownUnimplementedServices).not.toContain('fileupload');
                expect(() => validator.validateStructure({ service: 'fileupload', action: 'request-upload', channel: 'room-1' }))
                    .not.toThrow();
                expect(() => validator.validateStructure({ service: 'fileupload', action: 'complete', channel: 'room-1' }))
                    .not.toThrow();
                expect(() => validator.validateStructure({ service: 'fileupload', action: 'cancel', channel: 'room-1' }))
                    .not.toThrow();
            });

            // UPDATE (2026-06-12): useWebSocket's generic
            // {service:'subscribe', action:'subscribe'|'unsubscribe', channel}
            // frames are now IMPLEMENTED by the gateway's generic channel
            // multiplexer (src/realtime-fanout/subscribe-service.ts), closing
            // the contract-ahead-of-server gap that previously rejected them as
            // SERVICE_NOT_ENABLED. 'subscribe' moved to the allow-list, so the
            // validator must ADMIT the frame (no throw at all).
            test("the useWebSocket generic 'subscribe' multiplexer frame is now admitted", () => {
                const frame = { service: 'subscribe', action: 'subscribe', channel: 'room:demo' };

                expect(validator.allowedServices).toContain('subscribe');
                expect(validator.knownUnimplementedServices).not.toContain('subscribe');
                expect(() => validator.validateStructure(frame)).not.toThrow();
                expect(() => validator.validateStructure({ service: 'subscribe', action: 'unsubscribe', channel: 'room:demo' }))
                    .not.toThrow();
            });

            // Active Now's live stream. Rejecting it as UNKNOWN_SERVICE left
            // the work-graph panel frozen on its first snapshot (NFR doc
            // docs/design/nfr/active-now-and-decks.md, gap 1).
            test("useWorkGraph's 'work-graph' subscribe/unsubscribe frames are admitted", () => {
                expect(validator.allowedServices).toContain('work-graph');
                expect(validator.knownUnimplementedServices).not.toContain('work-graph');
                expect(() => validator.validateStructure({
                    service: 'work-graph',
                    action: 'subscribe',
                    personId: 'dev-connor',
                    day: '2026-09-22',
                    timezone: 'America/New_York',
                    subscriptionGeneration: 1,
                })).not.toThrow();
                expect(() => validator.validateStructure({ service: 'work-graph', action: 'unsubscribe', subscriptionGeneration: 1 }))
                    .not.toThrow();
            });

            test('every known-unimplemented service is disjoint from the allow-list', () => {
                validator.knownUnimplementedServices.forEach(service => {
                    expect(validator.allowedServices).not.toContain(service);
                });
            });

            test('gateway no longer emits INVALID_MESSAGE_SERVICE for whitelist misses', () => {
                ['billing', 'fileupload', 'videohangout'].forEach(service => {
                    expect(() => validator.validateStructure({ service, action: 'x' }))
                        .not.toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_MESSAGE_SERVICE }));
                });
            });
        });
    });

    describe('validatePayloadSize', () => {
        test('throws PAYLOAD_TOO_LARGE when message exceeds 64KB', () => {
            // Arrange — build a message slightly over 64KB
            const bigPayload = 'x'.repeat(65537);
            const message = { service: 'chat', action: 'send', data: bigPayload };

            // Act & Assert
            expect(() => validator.validatePayloadSize(message))
                .toThrow(expect.objectContaining({ code: ErrorCodes.PAYLOAD_TOO_LARGE }));
        });

        test('does not throw for normal-sized messages', () => {
            const message = { service: 'chat', action: 'send', data: 'hello world' };

            expect(() => validator.validatePayloadSize(message)).not.toThrow();
        });
    });

    describe('validateChannelName', () => {
        test('throws INVALID_CHANNEL_NAME for null', () => {
            expect(() => validator.validateChannelName(null))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_CHANNEL_NAME }));
        });

        test('throws INVALID_CHANNEL_NAME for undefined', () => {
            expect(() => validator.validateChannelName(undefined))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_CHANNEL_NAME }));
        });

        test('throws INVALID_CHANNEL_NAME for invalid characters (spaces)', () => {
            expect(() => validator.validateChannelName('my channel'))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_CHANNEL_NAME }));
        });

        test('throws INVALID_CHANNEL_NAME for invalid characters (@ symbol)', () => {
            expect(() => validator.validateChannelName('room@123'))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_CHANNEL_NAME }));
        });

        test('throws INVALID_CHANNEL_NAME for names longer than 50 characters', () => {
            const longName = 'a'.repeat(51);
            expect(() => validator.validateChannelName(longName))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_CHANNEL_NAME }));
        });

        test('accepts valid channel names with alphanumeric chars', () => {
            expect(() => validator.validateChannelName('room1')).not.toThrow();
            expect(() => validator.validateChannelName('public:room1')).not.toThrow();
            expect(() => validator.validateChannelName('team_chat-01')).not.toThrow();
            expect(() => validator.validateChannelName('admin:ops')).not.toThrow();
        });
    });

    describe('sanitizeString', () => {
        test('trims whitespace from strings', () => {
            // Arrange
            const input = '  hello world  ';

            // Act
            const result = validator.sanitizeString(input);

            // Assert
            expect(result).toBe('hello world');
        });

        test('throws INVALID_MESSAGE when string contains null bytes', () => {
            const input = 'hello\0world';

            expect(() => validator.sanitizeString(input))
                .toThrow(expect.objectContaining({ code: ErrorCodes.INVALID_MESSAGE }));
        });

        test('passes through non-string values unchanged', () => {
            expect(validator.sanitizeString(42)).toBe(42);
            expect(validator.sanitizeString(null)).toBe(null);
            expect(validator.sanitizeString({ key: 'val' })).toEqual({ key: 'val' });
        });
    });
});
