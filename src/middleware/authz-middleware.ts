// middleware/authz-middleware.ts

import { ErrorCodes } from '../utils/error-codes';
import { pipelineChannelDenial } from '../pipeline-bridge/pipeline-scope';
import { scopedPipelineChannelDenial } from '../pipeline-bridge/run-access';
import { documentPresenceChannelDenial } from '../realtime-fanout/doc-presence-access';
import { photoChannelDecision } from '../realtime-fanout/photo-channel-access';
import { workNodePresenceChannelDenial } from '../realtime-fanout/work-node-presence-access';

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
    // Org-boundary gate (GAP B.1 + F23), BEFORE the public:/admin: shortcuts
    // so neither can be used to step around an org boundary.
    //
    // The original rule denied only when BOTH sides carried an org and they
    // differed. That left an **org-less token able to reach any org's
    // channel** — not merely "isolation is inert", but a skeleton key, and
    // exactly the token you get if the issuer is not emitting the claim for
    // somebody.
    //
    // The two open cases are NOT symmetric and are treated differently:
    //
    //   org-less user -> org-prefixed channel
    //     An org-prefixed channel belongs to an org and a token carrying no
    //     org has no business in it. DENIED once real auth is in force.
    //
    //   org-carrying user -> unprefixed (legacy) channel
    //     Still ALLOWED. Rooms minted before B.2 Phase 1 have bare-uuid ids,
    //     and denying these would break every existing room. This is the
    //     incremental rollout `platform-api/src/lib/org-channel.ts` describes,
    //     and it stays open deliberately.
    //
    // "Once real auth is in force" is `SKIP_AUTH !== 'true'`: with SKIP_AUTH
    // off, auth-middleware REQUIRES COGNITO_REGION + COGNITO_USER_POOL_ID and
    // throws without them, so a verified issuer is guaranteed. Under SKIP_AUTH
    // — local dev, and the frontend examples, which deliberately do not force
    // Cognito — everything stays exactly as permissive as it was.
    const channelOrg = deriveChannelOrg(channelId);
    const userOrg = userContext.orgId ?? null;
    const realAuth = process.env.SKIP_AUTH !== 'true';

    // SHADOW BY DEFAULT. This rule is conditioned on something nobody has
    // confirmed yet — whether the Cognito pool actually emits an org claim.
    // Enforcing and measuring at the same time would mean learning the answer
    // from locked-out users: if the claim is absent, every real user is
    // refused every org-prefixed channel at once.
    //
    // So it counts and logs unconditionally, and refuses only once
    // WSG_ORG_GATE_ENFORCE=true. Deploy, watch AuthzOrglessTokenDenied for a
    // day, and flip it when the rate is zero. A non-zero rate means the pool
    // is not emitting the claim — fix that in Cognito, because turning this
    // rule off instead restores the bypass it exists to close.
    if (realAuth && channelOrg !== null && userOrg === null) {
        const enforcing = process.env.WSG_ORG_GATE_ENFORCE === 'true';
        if (metricsCollector) {
            // The measurement, recorded either way — this is the number that
            // answers "does the issuer emit an org claim?".
            metricsCollector.recordMetric('AuthzOrglessTokenDenied', 1);
            if (enforcing) metricsCollector.recordMetric('AuthorizationDenials', 1);
        }
        if (logger) {
            logger.warn(
                enforcing
                    ? 'Authorization denied - org-less token on org channel'
                    : 'Org-less token on org channel (shadow mode - ALLOWED, would deny if WSG_ORG_GATE_ENFORCE=true)',
                {
                    userId: userContext.userId,
                    channelId,
                    channelOrg,
                    reason: 'orgless_token',
                    enforcing,
                },
            );
        }
        if (enforcing) {
            throw new AuthzError(ErrorCodes.AUTHZ_CHANNEL_DENIED, 403, 'No permission for channel');
        }
        // Shadow: fall through and let the pre-F23 rules decide, exactly as before.
    }

    // NFR #138: the pipeline firehose and viewer channels, above the admin
    // shortcut (under SKIP_AUTH every socket is an admin). Reached by a raw
    // `subscribe` or a session restore; the pipeline service scopes its own.
    // NFR #140/#142: approval channels and run channels likewise.
    const pipelineDenial = pipelineChannelDenial(userContext, channelId) ?? scopedPipelineChannelDenial(userContext, channelId);
    if (pipelineDenial) {
        if (metricsCollector) metricsCollector.recordMetric('AuthorizationDenials', 1);
        if (logger) logger.warn('Authorization denied - pipeline channel', { userId: userContext.userId, channelId, reason: 'pipeline_scope' });
        throw new AuthzError(ErrorCodes.AUTHZ_CHANNEL_DENIED, 403, pipelineDenial);
    }

    // NFR #7: a document's presence roster (`presence:doc:<id>`) is for readers
    // of the document; a raw subscribe or restore needs this replica's decision.
    // NFR #153: a work-graph node's roster likewise (`presence:wgnode:…`, `presence:loop:…`).
    const presenceDenial = documentPresenceChannelDenial(userContext, channelId) ?? workNodePresenceChannelDenial(userContext, channelId);
    if (presenceDenial) {
        if (metricsCollector) metricsCollector.recordMetric('AuthorizationDenials', 1);
        if (logger) logger.warn('Authorization denied - document presence channel', { userId: userContext.userId, channelId, reason: 'document_read' });
        throw new AuthzError(ErrorCodes.AUTHZ_CHANNEL_DENIED, 403, presenceDenial);
    }

    // Media photo editor: `photo:<id>` carries a photo's kept edits; readers of
    // the photo only (platform-api's rule, decided asynchronously first by the
    // raw-subscribe gate or the session restore). The read check IS the policy,
    // so an allowed photo channel needs no JWT channels claim.
    const photoDecision = photoChannelDecision(userContext, channelId);
    if (photoDecision === 'allow') return true;
    if (photoDecision) {
        if (metricsCollector) metricsCollector.recordMetric('AuthorizationDenials', 1);
        if (logger) logger.warn('Authorization denied - photo channel', { userId: userContext.userId, channelId, reason: 'photo_read' });
        throw new AuthzError(ErrorCodes.AUTHZ_CHANNEL_DENIED, 403, photoDecision);
    }

    // Public channels are accessible to all authenticated users. Below the org
    // gate on purpose: a `public:` name must not be a way around it.
    if (channelId.startsWith('public:')) {
        return true;
    }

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
