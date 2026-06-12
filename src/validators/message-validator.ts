// validators/message-validator.ts

import { ErrorCodes } from '../utils/error-codes';
import { MAX_PAYLOAD_SIZE_BYTES } from '../config/constants';

/**
 * Custom validation error with code and message
 */
export class ValidationError extends Error {
    code: string;
    context: any;

    constructor(code: string, message: string, context: any = null) {
        super(message);
        this.name = 'ValidationError';
        this.code = code;
        this.context = context;
    }
}

/**
 * Message validation for schema, size limits, and input sanitization
 */
export class MessageValidator {
    allowedServices: string[];
    knownUnimplementedServices: string[];
    maxPayloadSize: number;
    channelNamePattern: RegExp;

    constructor() {
        // Service whitelist - only these services are allowed.
        // 'room' is the slug-addressed persistent-hangout-rooms service
        // (see src/realtime-fanout/room/). Without it on the allow-list,
        // even though server.ts registers it in this.services, the
        // MessageValidator rejects the frame BEFORE the dispatcher sees it
        // with "INVALID_MESSAGE_SERVICE: 'room' is not in allowed services".
        // 'subscribe' is the generic channel multiplexer — see
        // src/realtime-fanout/subscribe-service.ts. It used to live on
        // knownUnimplementedServices (SERVICE_NOT_ENABLED); the gateway now
        // implements it, so it moved here. Frames are
        // {service:'subscribe', action:'subscribe'|'unsubscribe', channel}
        // emitted by realtime-modules useWebSocket (subscribe()/unsubscribe()
        // helpers + autoResubscribe-on-reconnect loop).
        this.allowedServices = ['chat', 'presence', 'cursor', 'reaction', 'social', 'activity', 'crdt', 'document-events', 'pipeline', 'call', 'room', 'subscribe'];

        // hub#1491 — contract-aware rejection. Services that ARE declared in
        // the client contract (event-catalog bundles + realtime-modules
        // client hooks) but have NO server-side implementation in this
        // gateway. Frames for these get SERVICE_NOT_ENABLED (501-shaped)
        // instead of UNKNOWN_SERVICE (400-shaped) so clients/dashboards can
        // tell "beta hook against a gateway without the feature" apart from
        // "typo / stale client / hostile probe".
        //
        //   'fileupload'   — EC file-upload bundle (ws.upload.* push frames);
        //                    useFileUpload sends {service:'fileupload',
        //                    action:'request-upload'|'complete'|'cancel'}.
        //                    Upload service deferred — do not build here.
        //   'videohangout' — EC video-hangout bundle (push frames declared as
        //                    ws.call.*); useVideoHangout sends
        //                    {service:'videohangout'}. LVS signaling deferred.
        //                    NOTE: the implemented 'call' service is a
        //                    separate invite/session surface, NOT a handler
        //                    for these frames.
        //
        // ('subscribe' WAS here but is now IMPLEMENTED — the generic channel
        //  multiplexer ({service:'subscribe', action:'subscribe'|'unsubscribe',
        //  channel}) sent by useWebSocket's subscribe()/unsubscribe() helpers +
        //  the autoResubscribe-on-reconnect loop. It moved to allowedServices
        //  above; handler lives in src/realtime-fanout/subscribe-service.ts.
        //  Closes the contract-ahead-of-server gap that previously rejected
        //  these frames as SERVICE_NOT_ENABLED.)
        //
        // ('notification' is intentionally absent: useNotifications only
        // RECEIVES push frames — the {service:'notification'} shapes in its
        // source are comments, never sent — and EC declares no notification
        // client frames.)
        this.knownUnimplementedServices = ['fileupload', 'videohangout'];

        // Payload size limit
        this.maxPayloadSize = MAX_PAYLOAD_SIZE_BYTES;

        // Channel name validation pattern
        this.channelNamePattern = /^[a-zA-Z0-9_:-]{1,50}$/;
    }

    /**
     * Validate message structure (required fields and service whitelist)
     * @param {object} message - Message object to validate
     * @throws {ValidationError} if validation fails
     */
    validateStructure(message: any): void {
        // Check for required fields
        if (!message.service || !message.action) {
            throw new ValidationError(
                ErrorCodes.INVALID_MESSAGE_STRUCTURE,
                'Missing required fields: service and action are required',
                { receivedService: typeof message.service, receivedAction: typeof message.action }
            );
        }

        // Validate field types
        if (typeof message.service !== 'string' || typeof message.action !== 'string') {
            throw new ValidationError(
                ErrorCodes.INVALID_MESSAGE_STRUCTURE,
                'Invalid field types: service and action must be strings',
                { receivedService: typeof message.service, receivedAction: typeof message.action }
            );
        }

        // Check service whitelist — contract-aware (hub#1491).
        if (!this.allowedServices.includes(message.service)) {
            if (this.knownUnimplementedServices.includes(message.service)) {
                throw new ValidationError(
                    ErrorCodes.SERVICE_NOT_ENABLED,
                    `Service '${message.service}' is declared in the event-catalog contract but is not enabled on this gateway`,
                    { service: message.service, reason: 'not_enabled', availableServices: this.allowedServices }
                );
            }
            throw new ValidationError(
                ErrorCodes.UNKNOWN_SERVICE,
                `Unknown service: '${message.service}' is not in the contract or allowed services [${this.allowedServices.join(', ')}]`,
                { service: message.service, reason: 'unknown', availableServices: this.allowedServices }
            );
        }
    }

    /**
     * Validate payload size (must not exceed 64KB)
     * @param {object} message - Message object to validate
     * @throws {ValidationError} if payload exceeds size limit
     */
    validatePayloadSize(message: any): void {
        const payloadSize = Buffer.byteLength(JSON.stringify(message), 'utf8');

        if (payloadSize > this.maxPayloadSize) {
            throw new ValidationError(
                ErrorCodes.PAYLOAD_TOO_LARGE,
                `Message exceeds 64KB limit: ${payloadSize} bytes > ${this.maxPayloadSize} bytes`,
                { payloadSize, limit: this.maxPayloadSize }
            );
        }
    }

    /**
     * Validate channel name format
     * @param {string} channelId - Channel identifier to validate
     * @throws {ValidationError} if channel name is invalid
     */
    validateChannelName(channelId: any): void {
        if (!channelId || typeof channelId !== 'string') {
            throw new ValidationError(
                ErrorCodes.INVALID_CHANNEL_NAME,
                'Channel name is required and must be a string'
            );
        }

        if (!this.channelNamePattern.test(channelId)) {
            throw new ValidationError(
                ErrorCodes.INVALID_CHANNEL_NAME,
                'Invalid channel name format: must be 1-50 characters, alphanumeric with hyphens/underscores/colons only'
            );
        }
    }

    /**
     * Sanitize string fields (trim whitespace, reject null bytes)
     * @param {string} str - String to sanitize
     * @returns {string} - Sanitized string
     * @throws {ValidationError} if string contains null bytes
     */
    sanitizeString(str: any): any {
        if (typeof str !== 'string') {
            return str;
        }

        // Trim whitespace
        const trimmed = str.trim();

        // Reject null bytes (security issue)
        if (trimmed.includes('\0')) {
            throw new ValidationError(
                ErrorCodes.INVALID_MESSAGE,
                'String contains null bytes which are not allowed'
            );
        }

        return trimmed;
    }
}
