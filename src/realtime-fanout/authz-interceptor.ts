// services/authz-interceptor.ts
/**
 * Authorization Interceptor
 *
 * Single audit point for channel authorization checks across all gateway services.
 * Wraps the boilerplate that previously lived inline in chat/crdt/presence/cursor/
 * reaction services:
 *   1. Resolve clientData from the message router
 *   2. Verify userContext is present
 *   3. Invoke checkChannelPermission (which throws AuthzError on denial)
 *   4. Translate failures into service.sendError(...) + early return
 *
 * Adding a new permission model or rotating ACLs now touches this file plus
 * authz-middleware.js, not the five service implementations.
 *
 * COVERAGE INVARIANT (GAP B.1 — within-cell tenant isolation): EVERY
 * channel-bearing data-plane service MUST route channel access through this
 * interceptor so the org-boundary gate in checkChannelPermission applies. Audited
 * 2026-06-13 — covered: chat, cursor, reaction, crdt/documents, presence,
 * fileupload, and the generic `subscribe` service (server.ts + each service's
 * authz hook). The ONE exception is `call`, which delegates authorization to
 * platform-api's CALL_POLICY_URL hook by design (not this gate). When you add a
 * new channel service, wire enforceChannelPermission (or an org-aware equivalent)
 * — a service that skips it is a cross-tenant isolation hole.
 */
import { checkChannelPermission, AuthzError } from '../middleware/authz-middleware';

/**
 * Enforce channel permission for a service method invocation.
 *
 * Resolves the client's user context via the service's messageRouter, runs the
 * authorization check, and — on any failure path — calls service.sendError
 * with the appropriate code/message. Returns a boolean so the caller can
 * early-return without re-implementing the branch shape.
 *
 * @param service - Service instance; must expose messageRouter, logger,
 *                  metricsCollector, and sendError(clientId, msg, code).
 * @param clientId - Client whose user context is being checked.
 * @param channel - Channel id to authorize against.
 * @returns true if permitted (caller may proceed); false if denied
 *          (caller must return — error has already been sent).
 */
function enforceChannelPermission(service: any, clientId: string, channel: string): boolean {
    const clientData = service.messageRouter
        ? service.messageRouter.getClientData(clientId)
        : null;

    if (!clientData || !clientData.userContext) {
        service.sendError(clientId, 'User context not found');
        return false;
    }

    try {
        checkChannelPermission(
            clientData.userContext,
            channel,
            service.logger,
            service.metricsCollector
        );
        return true;
    } catch (error: any) {
        if (error instanceof AuthzError) {
            service.sendError(clientId, error.message, error.code);
            return false;
        }
        throw error;
    }
}

export {
    enforceChannelPermission,
    // Re-export so services can import the error type from the interceptor
    // if they need to reason about authz failures downstream.
    AuthzError,
};
