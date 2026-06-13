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
    /**
     * Tenant/org id (GAP B.1). `null` = org-less token. NEVER substitute the
     * router's `default-org` placement fallback here — a null user-org fails
     * OPEN (legacy behavior), it does not match the `default-org` tenant.
     */
    orgId?: string | null;
    [key: string]: any;
}

/**
 * Derive the owning org of a channel from an `org:<orgId>:...` prefix.
 * Returns `null` for unprefixed/legacy channels (which then fail OPEN at the
 * org gate, preserving pre-GAP-B.1 behavior).
 */
function deriveChannelOrg(channelId: string): string | null {
    if (!channelId.startsWith('org:')) return null;
    const rest = channelId.slice('org:'.length);
    const sep = rest.indexOf(':');
    const org = sep === -1 ? rest : rest.slice(0, sep);
    return org.trim() !== '' ? org.trim() : null;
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

    // Org-boundary gate (GAP B.1): a user may only touch channels owned by
    // their OWN org. Placed BEFORE the admin:/isAdmin shortcuts so a global
    // `isAdmin` claim can NEVER reach another org's channels (the breach this
    // closes). FAIL-OPEN when the channel has no resolvable org (unprefixed/
    // legacy channel) OR the user has no org (org-less token) — byte-identical
    // to pre-GAP-B.1 behavior until both sides carry org.
    const channelOrg = deriveChannelOrg(channelId);
    const userOrg = userContext.orgId ?? null;
    if (channelOrg !== null && userOrg !== null && channelOrg !== userOrg) {
        if (metricsCollector) {
            metricsCollector.recordMetric('AuthorizationDenials', 1);
        }
        if (logger) {
            logger.warn('Authorization denied - cross-org channel', {
                userId: userContext.userId,
                channelId,
                userOrg,
                channelOrg,
                reason: 'cross_org',
            });
        }
        throw new AuthzError(ErrorCodes.AUTHZ_CHANNEL_DENIED, 403, 'No permission for channel');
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
