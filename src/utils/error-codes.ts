/**
 * Standardized error codes for WebSocket Gateway
 * Format: CATEGORY_DESCRIPTION
 *
 * Categories:
 * - AUTH: Authentication failures
 * - AUTHZ: Authorization failures
 * - RATE_LIMIT: Rate limiting
 * - VALIDATION: Input validation
 * - SERVICE: Service-level errors
 */
export const ErrorCodes = {
  // Authentication (401 Unauthorized)
  AUTH_TOKEN_MISSING: 'AUTH_TOKEN_MISSING',
  AUTH_TOKEN_EXPIRED: 'AUTH_TOKEN_EXPIRED',
  AUTH_TOKEN_INVALID: 'AUTH_TOKEN_INVALID',
  AUTH_FAILED: 'AUTH_FAILED',

  // Authorization (403 Forbidden)
  AUTHZ_FORBIDDEN: 'AUTHZ_FORBIDDEN',
  AUTHZ_CHANNEL_DENIED: 'AUTHZ_CHANNEL_DENIED',
  AUTHZ_ADMIN_REQUIRED: 'AUTHZ_ADMIN_REQUIRED',

  // Rate Limiting (429 Too Many Requests)
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  RATE_LIMIT_MESSAGE_QUOTA: 'RATE_LIMIT_MESSAGE_QUOTA',
  RATE_LIMIT_CURSOR_QUOTA: 'RATE_LIMIT_CURSOR_QUOTA',
  CHANNEL_LIMIT: 'CHANNEL_LIMIT',

  // Validation (400 Bad Request)
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  INVALID_MESSAGE_STRUCTURE: 'INVALID_MESSAGE_STRUCTURE',
  INVALID_MESSAGE_SERVICE: 'INVALID_MESSAGE_SERVICE',
  INVALID_CHANNEL_NAME: 'INVALID_CHANNEL_NAME',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',

  // Contract-aware service rejection (hub#1491) — replaces the single
  // INVALID_MESSAGE_SERVICE bucket for service-whitelist misses:
  //   SERVICE_NOT_ENABLED — service IS declared in the client contract
  //     (event-catalog bundles / realtime-modules client hooks) but has no
  //     server-side implementation on this gateway (e.g. fileupload,
  //     videohangout). 501-shaped: the contract exists, the capability
  //     doesn't (yet).
  //   UNKNOWN_SERVICE — service is not in the contract at all (typo,
  //     stale client, or hostile probe). 400-shaped.
  // INVALID_MESSAGE_SERVICE is retained above for any external consumer
  // still matching on it, but the gateway no longer emits it.
  SERVICE_NOT_ENABLED: 'SERVICE_NOT_ENABLED',
  UNKNOWN_SERVICE: 'UNKNOWN_SERVICE',

  // Service Errors (500 Internal Server Error)
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  SERVICE_REDIS_ERROR: 'SERVICE_REDIS_ERROR',
  SERVICE_INTERNAL_ERROR: 'SERVICE_INTERNAL_ERROR',

  // Connection Errors (503 Service Unavailable)
  CONNECTION_LIMIT_EXCEEDED: 'CONNECTION_LIMIT_EXCEEDED',
  CONNECTION_IP_LIMIT_EXCEEDED: 'CONNECTION_IP_LIMIT_EXCEEDED',

  // A backing store (DynamoDB, Redis) could not be reached for this request.
  // 503 + Retry-After: the request was fine, try again shortly. Emitted by
  // src/utils/http-dependency-failure.ts.
  DEPENDENCY_UNAVAILABLE: 'DEPENDENCY_UNAVAILABLE',
} as const;

type ErrorCode = typeof ErrorCodes[keyof typeof ErrorCodes];

/**
 * Map error codes to HTTP status codes
 */
export const ErrorCodeToStatus: Record<ErrorCode, number> = {
  // 401
  AUTH_TOKEN_MISSING: 401,
  AUTH_TOKEN_EXPIRED: 401,
  AUTH_TOKEN_INVALID: 401,
  AUTH_FAILED: 401,

  // 403
  AUTHZ_FORBIDDEN: 403,
  AUTHZ_CHANNEL_DENIED: 403,
  AUTHZ_ADMIN_REQUIRED: 403,

  // 429
  RATE_LIMIT_EXCEEDED: 429,
  RATE_LIMIT_MESSAGE_QUOTA: 429,
  RATE_LIMIT_CURSOR_QUOTA: 429,
  CHANNEL_LIMIT: 429,

  // 400
  INVALID_MESSAGE: 400,
  INVALID_MESSAGE_STRUCTURE: 400,
  INVALID_MESSAGE_SERVICE: 400,
  INVALID_CHANNEL_NAME: 400,
  PAYLOAD_TOO_LARGE: 400,
  UNKNOWN_SERVICE: 400,

  // 501 — declared in the contract, not implemented on this gateway
  SERVICE_NOT_ENABLED: 501,

  // 500
  SERVICE_UNAVAILABLE: 500,
  SERVICE_REDIS_ERROR: 500,
  SERVICE_INTERNAL_ERROR: 500,

  // 503
  CONNECTION_LIMIT_EXCEEDED: 503,
  CONNECTION_IP_LIMIT_EXCEEDED: 503,
  DEPENDENCY_UNAVAILABLE: 503,
};

/**
 * Create standardized error response
 */
export function createErrorResponse(code: string, message: string, context: Record<string, any> = {}): { error: Record<string, any> } {
  return {
    error: {
      code,
      message,
      timestamp: new Date().toISOString(),
      ...context,
    },
  };
}
