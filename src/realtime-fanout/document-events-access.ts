// document-events-access.ts — who may join a document's event channels (NFR #149).
//
// `{service:'document-events', action:'subscribe', documentId}` joins
// `doc-comments:<id>` (every comment body platform-api publishes) and
// `doc:<id>`. The library service (realtime-modules `DocumentEventsService`)
// has no authorization hook, so the gateway decides first with #7's
// `DocumentPresenceAccess` — platform-api's `document:read`, cached 60 s per
// (user, document) here and in the cache Redis — and refuses anyone else with
// the gateway's authz frame (`AUTHZ_CHANNEL_DENIED`, naming the channel).
// The service has no get / snapshot action; `unsubscribe` needs no check.

import { ErrorCodes, createErrorResponse } from '../utils/error-codes';
import { DOC_COMMENTS_PREFIX, DOC_PRESENCE_PREFIX, documentOfPresenceChannel, getDocumentPresenceAccess } from './doc-presence-access';

type Service = {
    messageRouter?: any;
    handleAction(clientId: string, action: string, data: any): Promise<void>;
};

/** Wrap the library service's dispatch so `subscribe` is decided before it runs. */
export function guardDocumentEvents<T extends Service>(service: T, logger: any, metricsCollector?: any): T {
    const dispatch = service.handleAction.bind(service);
    service.handleAction = async (clientId: string, action: string, data: any) => {
        if (action === 'subscribe' && typeof data?.documentId === 'string' && data.documentId) {
            if (await refuseUnreadable(service, clientId, data.documentId, logger, metricsCollector)) return;
        }
        return dispatch(clientId, action, data);
    };
    return service;
}

async function refuseUnreadable(service: Service, clientId: string, requested: string, logger: any, metricsCollector?: any): Promise<boolean> {
    const access = getDocumentPresenceAccess();
    if (!access) return false; // platform-api not wired (as #7's presence check)
    const documentId = documentOfPresenceChannel(`${DOC_PRESENCE_PREFIX}${requested}`);
    let ctx: any = null;
    try { ctx = service.messageRouter?.getClientData?.(clientId)?.userContext ?? null; } catch { ctx = null; }
    if (documentId && await access.authorize(ctx, documentId)) return false;
    const channel = `${DOC_COMMENTS_PREFIX}${requested}`;
    metricsCollector?.recordMetric?.('AuthorizationDenials', 1);
    logger?.warn?.('Authorization denied - document events', { userId: ctx?.userId, channel, reason: 'document_read' });
    const errorResponse = createErrorResponse(ErrorCodes.AUTHZ_CHANNEL_DENIED, 'No permission for this document', { service: 'document-events', clientId });
    service.messageRouter?.sendToClient?.(clientId, {
        type: 'error', service: 'document-events', code: ErrorCodes.AUTHZ_CHANNEL_DENIED, ...errorResponse, channel, documentId: requested,
    });
    return true;
}
