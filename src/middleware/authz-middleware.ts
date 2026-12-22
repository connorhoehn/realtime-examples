// middleware/authz-middleware.ts

import { ErrorCodes } from '../utils/error-codes';
import { pipelineChannelDenial } from '../pipeline-bridge/pipeline-scope';
import { scopedPipelineChannelDenial } from '../pipeline-bridge/run-access';
import { documentPresenceChannelDenial } from '../realtime-fanout/doc-presence-access';
import { workNodePresenceChannelDenial } from '../realtime-fanout/work-node-presence-access';
import { skipAuthEnabled, insecureDevMode } from './skip-auth-guard';
import { isGuestContext, GUEST_REFUSAL_MESSAGE } from './interview-guest';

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
 * Package 17 (security review 2026-11-07): the gate used to derive a tenant
 * only from `org:<orgId>:` names, so every other family fell through it.
 * A channel's owning tenant is now, in order:
 *
 *   org:<org>:...                 the org in the name
 *   <tenant>:dm|lobby|flowrun:... the tenant in the name (realtime-modules'
 *                                 tenant lobby and DM families), unless the
 *                                 first segment is one of the gateway's own
 *                                 families (chat, room, doc, ...)
 *   <tenant>:...                  the tenant in the name, for a tenant listed
 *                                 in WSG_TENANT_IDS (comma-separated)
 *   room:*, chat:dm:*, chat:dmg:* no tenant in the name: the tenant of the
 *                                 first org-carrying user this replica let in
 *                                 (see bindings below)
 *
 * Anything else is an unprefixed legacy channel and stays open at this gate
 * (normal authz still applies), as before.
 */
const GATEWAY_CHANNEL_FAMILIES = new Set([
    'org', 'chat', 'room', 'public', 'admin', 'activity', 'presence', 'doc', 'doc-comments',
    'doc-work', 'doc-work-scope', 'pipeline', 'call', 'crdt', 'cursor', 'reaction', 'social',
]);
const TENANT_CHANNEL_KINDS = new Set(['dm', 'lobby', 'flowrun']);
const BOUND_CHANNEL_PREFIXES = ['room:', 'chat:dm:', 'chat:dmg:'];

/**
 * First-use tenant of `room:*` / `chat:dm*` channels. Rooms and DMs carry no
 * tenant in their name and the rooms table has no org column, so the gateway
 * binds a channel to the tenant of the first org-carrying user it admits and
 * refuses every other tenant afterwards.
 *
 * This map is the synchronous view (bounded, oldest evicted). With Redis the
 * shared store decides and is copied in here before the check
 * (channel-tenant-store.ts), so replicas and restarts agree; without Redis the
 * map is all there is. Who owns a room nobody has used yet is still first
 * come: a tenant column on rooms (social-api) and tenant-qualified DM names
 * (realtime-modules) would settle that.
 */
const CHANNEL_TENANT_BINDINGS_MAX = 50_000;
const channelTenantBindings = new Map<string, string>();

function isBoundChannel(channelId: string): boolean {
    return BOUND_CHANNEL_PREFIXES.some((p) => channelId.startsWith(p));
}

function bindChannelTenant(channelId: string, org: string): void {
    if (channelTenantBindings.has(channelId)) return;
    channelTenantBindings.set(channelId, org);
    if (channelTenantBindings.size > CHANNEL_TENANT_BINDINGS_MAX) {
        const oldest = channelTenantBindings.keys().next().value;
        if (oldest !== undefined) channelTenantBindings.delete(oldest);
    }
}

/** Take over the tenant the shared store names; it outranks a local first use. */
function adoptChannelTenant(channelId: string, org: string): void {
    channelTenantBindings.delete(channelId);
    bindChannelTenant(channelId, org);
}

/** Whether the gate would admit this user, without binding the channel. */
function wouldAdmitToChannel(userContext: UserContext, channelId: string): boolean {
    try {
        return checkChannelPermissionUnbound(userContext, channelId, null, null);
    } catch {
        return false;
    }
}

/** Test seam: forget every first-use binding. */
function resetChannelTenantBindings(): void {
    channelTenantBindings.clear();
}

function configuredTenants(): Set<string> {
    return new Set((process.env.WSG_TENANT_IDS ?? '').split(',').map((t) => t.trim()).filter(Boolean));
}

/**
 * The owning tenant of a channel, or `null` for a legacy channel with none
 * (which then fails OPEN at the org gate, preserving pre-GAP-B.1 behavior).
 */
function deriveChannelOrg(channelId: string): string | null {
    if (channelId.startsWith('org:')) {
        const rest = channelId.slice('org:'.length);
        const sep = rest.indexOf(':');
        const org = sep === -1 ? rest : rest.slice(0, sep);
        return org.trim() !== '' ? org.trim() : null;
    }
    if (isBoundChannel(channelId)) return channelTenantBindings.get(channelId) ?? null;
    const [first, second] = channelId.split(':');
    if (!first || second === undefined || GATEWAY_CHANNEL_FAMILIES.has(first)) return null;
    if (TENANT_CHANNEL_KINDS.has(second) || configuredTenants().has(first)) return first;
    return null;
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
    const allowed = checkChannelPermissionUnbound(userContext, channelId, logger, metricsCollector);
    // Only an admitted, org-carrying user binds a room or DM to its tenant.
    const userOrg = userContext.orgId ?? null;
    if (allowed && userOrg !== null && isBoundChannel(channelId)) bindChannelTenant(channelId, userOrg);
    return allowed;
}

function checkChannelPermissionUnbound(
    userContext: UserContext,
    channelId: string,
    logger: any,
    metricsCollector: any,
): boolean {
    // An interview's guest is refused every channel, before the org gate and
    // the public:/admin: shortcuts: the portal's own gateway seats guests,
    // this one seats none (interview-guest.ts).
    if (isGuestContext(userContext)) {
        if (metricsCollector) metricsCollector.recordMetric('AuthorizationDenials', 1);
        throw new AuthzError(ErrorCodes.AUTHZ_CHANNEL_DENIED, 403, GUEST_REFUSAL_MESSAGE);
    }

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
    const realAuth = !skipAuthEnabled();

    // ENFORCING BY DEFAULT (package 17). F23 shipped this in shadow mode and
    // nothing ever set WSG_ORG_GATE_ENFORCE, so the skeleton key stayed open.
    // It counts and logs unconditionally; WSG_ORG_GATE_ENFORCE=false is the
    // explicit, temporary way back to shadow mode while an issuer that does
    // not emit the org claim is being fixed. A non-zero
    // AuthzOrglessTokenDenied rate means exactly that — fix it in Cognito,
    // because turning this rule off restores the bypass it exists to close.
    if (realAuth && channelOrg !== null && userOrg === null) {
        const enforcing = !(process.env.WSG_ORG_GATE_ENFORCE === 'false' && insecureDevMode());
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
                    : 'Org-less token on org channel (shadow mode - ALLOWED because WSG_ORG_GATE_ENFORCE=false)',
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
    deriveChannelOrg,
    isBoundChannel,
    adoptChannelTenant,
    wouldAdmitToChannel,
    resetChannelTenantBindings,
};
