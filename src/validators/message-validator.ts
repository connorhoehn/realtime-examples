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
    maxPayloadSize: number;
    channelNamePattern: RegExp;

    constructor() {
        // Service whitelist - only these services are allowed.
        // 'room' is the slug-addressed persistent-hangout-rooms service
        // (see src/realtime-fanout/room/). Without it on the allow-list,
        // even though server.ts registers it in this.services, the
        // MessageValidator rejects the frame BEFORE the dispatcher sees it
        // with "INVALID_MESSAGE_SERVICE: 'room' is not in allowed services".
        this.allowedServices = ['chat', 'presence', 'cursor', 'reaction', 'social', 'activity', 'crdt', 'document-events', 'pipeline', 'call', 'room'];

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

        // Check service whitelist
        if (!this.allowedServices.includes(message.service)) {
            throw new ValidationError(
                ErrorCodes.INVALID_MESSAGE_SERVICE,
                `Invalid service: '${message.service}' is not in allowed services [${this.allowedServices.join(', ')}]`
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
