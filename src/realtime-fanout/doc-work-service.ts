// src/realtime-fanout/doc-work-service.ts
//
// The Documents four-pane redesign's live channel (docs/design/documents-detail
// PLAN.md §2.1, §2.4, WS-C). platform-api publishes id-only signals after each
// work / run-draft write:
//
//     doc-work:<documentId>        doc:work_updated, doc:run_draft_updated
//     doc-work-scope:<scopeId>     doc:work_updated
//
// Clients subscribe here — `{ service: 'doc-work', action: 'subscribe',
// documentId | scopeId, documentGrant? }` — never through the generic
// `subscribe` service, which refuses these prefixes (it only checks the org).
//
// AUTHORIZATION is the document channels' rule: a subscription to
// `doc-work:<id>` is allowed only when the viewer may READ document <id>, as
// `authorizeDocumentOperation(…, 'doc:<id>', …, 'read')` decides it for the
// CRDT transport — a per-document grant (the connection's, or one the frame
// carries for this document) verified for `read`; without a grant, the
// development fixture path outside production and a refusal in production.
// A parent-document scope checks the parent the same way. A `type:<type>`
// scope has no document to check: it gets the org gate
// (`enforceChannelPermission`) because its frames carry ids and enums only;
// anything textual is re-read over REST behind the document grant.
//
// FAN-OUT across gateway replicas is the router's: `subscribeToChannel`
// registers this node for the channel, and platform-api's `publishSignal`
// targets every registered node — the same path `doc-comments:*` rides.

import { enforceChannelPermission } from './authz-interceptor';
import { authorizeDocumentOperation, authorizeDocumentTokenOperation } from './document-grant-policy';
import { ErrorCodes } from '../utils/error-codes';

export const DOC_WORK_CHANNEL_PREFIX = 'doc-work:';
export const DOC_WORK_SCOPE_CHANNEL_PREFIX = 'doc-work-scope:';

/** Document ids and parent scopes: the id alphabet the explorer uses. */
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** `type:<type>` scopes (the explorer's type folders). */
const TYPE_SCOPE = /^type:[A-Za-z0-9_-]{1,64}$/;

export interface DocWorkMessageRouter {
    subscribeToChannel(clientId: string, channel: string): Promise<boolean> | boolean;
    unsubscribeFromChannel(clientId: string, channel: string): Promise<void> | void;
    sendToClient(clientId: string, message: any): any;
    getClientData?(clientId: string): any;
}

export interface DocWorkLogger {
    debug(...args: any[]): void;
    info(...args: any[]): void;
    warn(...args: any[]): void;
    error(...args: any[]): void;
}

/** May this client read document `documentId`? `service` is what the document policy reads the router + error sink from. */
export type DocWorkReadAuthorizer = (
    clientId: string,
    documentId: string,
    service: any,
    documentGrant?: string,
) => Promise<boolean>;

/** The document channels' read rule (see header). */
export const authorizeDocWorkRead: DocWorkReadAuthorizer = async (clientId, documentId, service, documentGrant) => {
    const channel = `doc:${documentId}`;
    if (documentGrant) return authorizeDocumentTokenOperation(documentGrant, channel, 'read');
    return authorizeDocumentOperation(clientId, channel, service, 'read');
};

export interface DocWorkServiceOptions {
    messageRouter: DocWorkMessageRouter;
    logger: DocWorkLogger;
    metricsCollector?: any;
    /** Injected for tests; defaults to `authorizeDocWorkRead`. */
    authorizeRead?: DocWorkReadAuthorizer;
}

type Target = { channel: string; documentId?: string; scopeId?: string; checkDocument?: string };

export class DocWorkService {
    messageRouter: DocWorkMessageRouter;
    logger: DocWorkLogger;
    metricsCollector: any;
    private authorizeRead: DocWorkReadAuthorizer;
    private clientToChannels = new Map<string, Set<string>>();

    constructor(opts: DocWorkServiceOptions) {
        if (!opts?.messageRouter) throw new Error('DocWorkService: messageRouter is required');
        if (!opts.logger) throw new Error('DocWorkService: logger is required');
        this.messageRouter = opts.messageRouter;
        this.logger = opts.logger;
        this.metricsCollector = opts.metricsCollector ?? null;
        this.authorizeRead = opts.authorizeRead ?? authorizeDocWorkRead;
    }

    async handleAction(clientId: string, action: string, data: any): Promise<void> {
        try {
            if (action !== 'subscribe' && action !== 'unsubscribe') {
                this.sendError(clientId, `Unknown doc-work action: ${action}`);
                return;
            }
            const target = this.targetOf(data);
            if (!target) {
                this.sendError(clientId, 'documentId (a document id) or scopeId (a document id or type:<type>) is required', ErrorCodes.INVALID_CHANNEL_NAME);
                return;
            }
            if (action === 'subscribe') await this.handleSubscribe(clientId, target, data);
            else await this.handleUnsubscribe(clientId, target);
        } catch (error: any) {
            this.logger.error(`Error handling doc-work action ${action} for client ${clientId}:`, { error: error?.message });
            this.sendError(clientId, 'Internal server error');
        }
    }

    private targetOf(data: any): Target | null {
        const documentId = typeof data?.documentId === 'string' ? data.documentId : undefined;
        const scopeId = typeof data?.scopeId === 'string' ? data.scopeId : undefined;
        if (documentId !== undefined && scopeId !== undefined) return null;
        if (documentId !== undefined) {
            return DOCUMENT_ID.test(documentId)
                ? { channel: `${DOC_WORK_CHANNEL_PREFIX}${documentId}`, documentId, checkDocument: documentId }
                : null;
        }
        if (scopeId !== undefined) {
            if (TYPE_SCOPE.test(scopeId)) return { channel: `${DOC_WORK_SCOPE_CHANNEL_PREFIX}${scopeId}`, scopeId };
            if (DOCUMENT_ID.test(scopeId)) return { channel: `${DOC_WORK_SCOPE_CHANNEL_PREFIX}${scopeId}`, scopeId, checkDocument: scopeId };
        }
        return null;
    }

    private async handleSubscribe(clientId: string, target: Target, data: any): Promise<void> {
        // The document policy reports its own denials through `sendError`; a
        // probe records that so the client gets one error, not two.
        let reported = false;
        const probe = {
            messageRouter: this.messageRouter,
            logger: this.logger,
            metricsCollector: this.metricsCollector,
            sendError: (id: string, message: string, code?: string) => { reported = true; this.sendError(id, message, code); },
        };
        const grant = typeof data?.documentGrant === 'string' && data.documentGrant.length > 0 ? data.documentGrant : undefined;
        const allowed = target.checkDocument
            ? await this.authorizeRead(clientId, target.checkDocument, probe, grant)
            : enforceChannelPermission(probe, clientId, target.channel);
        if (!allowed) {
            if (!reported) {
                this.sendError(clientId, 'You do not have read access to this document', ErrorCodes.AUTHZ_CHANNEL_DENIED, target);
            }
            this.logger.debug('[doc-work] subscription refused', { clientId, channel: target.channel });
            return;
        }

        // A `false` here is the router's own denial (operator channel config,
        // unknown client) — it has already told the client. No ack.
        const ok = await Promise.resolve(this.messageRouter.subscribeToChannel(clientId, target.channel));
        if (!ok) return;

        let mine = this.clientToChannels.get(clientId);
        if (!mine) { mine = new Set(); this.clientToChannels.set(clientId, mine); }
        mine.add(target.channel);
        this.send(clientId, {
            type: 'doc-work',
            action: 'subscribed',
            channel: target.channel,
            ...(target.documentId ? { documentId: target.documentId } : {}),
            ...(target.scopeId ? { scopeId: target.scopeId } : {}),
            timestamp: new Date().toISOString(),
        });
    }

    private async handleUnsubscribe(clientId: string, target: Target): Promise<void> {
        // Leaving is always allowed and idempotent.
        await Promise.resolve(this.messageRouter.unsubscribeFromChannel(clientId, target.channel));
        const mine = this.clientToChannels.get(clientId);
        if (mine) {
            mine.delete(target.channel);
            if (mine.size === 0) this.clientToChannels.delete(clientId);
        }
        this.send(clientId, {
            type: 'doc-work',
            action: 'unsubscribed',
            channel: target.channel,
            ...(target.documentId ? { documentId: target.documentId } : {}),
            ...(target.scopeId ? { scopeId: target.scopeId } : {}),
            timestamp: new Date().toISOString(),
        });
    }

    /** Picked up by the server's disconnect loop (`handleDisconnect || onClientDisconnect`). */
    async onClientDisconnect(clientId: string): Promise<void> {
        const channels = this.clientToChannels.get(clientId);
        if (!channels) return;
        for (const channel of Array.from(channels)) {
            try {
                await Promise.resolve(this.messageRouter.unsubscribeFromChannel(clientId, channel));
            } catch (e: any) {
                this.logger.warn(`[doc-work] disconnect cleanup failed for ${clientId}/${channel}: ${e?.message ?? e}`);
            }
        }
        this.clientToChannels.delete(clientId);
    }

    async shutdown(): Promise<void> {
        this.clientToChannels.clear();
    }

    getStats(): { trackedClients: number; trackedSubscriptions: number } {
        let subs = 0;
        for (const set of this.clientToChannels.values()) subs += set.size;
        return { trackedClients: this.clientToChannels.size, trackedSubscriptions: subs };
    }

    sendError(clientId: string, message: string, code: string = ErrorCodes.INVALID_MESSAGE, target?: Target): void {
        this.send(clientId, {
            type: 'error',
            service: 'doc-work',
            code,
            message,
            ...(target ? { channel: target.channel } : {}),
            timestamp: new Date().toISOString(),
        });
    }

    private send(clientId: string, message: any): void {
        try { this.messageRouter.sendToClient(clientId, message); } catch { /* never break the action path */ }
    }
}

/** True for a channel only the doc-work service may subscribe. */
export function isDocWorkChannel(channel: string): boolean {
    return channel.startsWith(DOC_WORK_CHANNEL_PREFIX) || channel.startsWith(DOC_WORK_SCOPE_CHANNEL_PREFIX);
}

export default DocWorkService;
