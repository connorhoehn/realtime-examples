// middleware/authz-middleware.ts

import { ErrorCodes } from '../utils/error-codes';

/**
 * Custom error class for authorization failures
 */
class AuthzError extends Error {
    code: string;
    statusCode: number;

    constructor(code: string, statusCode: number, message: string) {
        super(message);
        this.name = 'AuthzError';
        this.code = code;
        this.statusCode = statusCode;
    }
}

export interface UserContext {
    userId: string;
    channels: string[];
    isAdmin: boolean;
    [key: string]: any;
}

/**
 * Check if a user has permission to access a channel
 * @param userContext - User context from JWT (userId, email, channels, isAdmin)
 * @param channelId - Channel ID to check permission for
 * @param logger - Logger instance for audit trail (optional)
 * @param metricsCollector - MetricsCollector instance for emitting denial metrics (optional)
 * @returns True if user has permission
 * @throws {AuthzError} If user does not have permission
 */
function checkChannelPermission(
    userContext: UserContext,
    channelId: string,
    logger: any = null,
    metricsCollector: any = null,
): boolean {
    // Public channels are accessible to all authenticated users
    if (channelId.startsWith('public:')) {
        return true;
    }

    // Admin channels require isAdmin claim
    if (channelId.startsWith('admin:')) {
        if (!userContext.isAdmin) {
            // Emit authorization denial metric for CloudWatch alarm
            if (metricsCollector) {
                metricsCollector.recordMetric('AuthorizationDenials', 1);
            }

            if (logger) {
                logger.warn('Authorization denied - admin access required', {
                    userId: userContext.userId,
                    channelId,
                    reason: 'not_admin',
                });
            }
            throw new AuthzError(ErrorCodes.AUTHZ_ADMIN_REQUIRED, 403, 'Admin access required');
        }
        return true;
    }

    // Admins can access all channels
    if (userContext.isAdmin) {
        return true;
    }

    // Check if channel is in user's channels array
    if (!userContext.channels.includes(channelId)) {
        // Emit authorization denial metric for CloudWatch alarm
        if (metricsCollector) {
            metricsCollector.recordMetric('AuthorizationDenials', 1);
        }

        if (logger) {
            logger.warn('Authorization denied - channel not in permissions', {
                userId: userContext.userId,
                channelId,
                userChannels: userContext.channels,
                reason: 'channel_not_in_permissions',
            });
        }
        throw new AuthzError(ErrorCodes.AUTHZ_CHANNEL_DENIED, 403, 'No permission for channel');
    }

    return true;
}

export {
    checkChannelPermission,
    AuthzError,
};
