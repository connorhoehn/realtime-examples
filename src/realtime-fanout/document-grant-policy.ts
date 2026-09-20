import { createDocumentGrantVerifierFromEnv, documentGrantAllows, type CRDTDocumentAction, type DocumentGrantClaims, type DocumentGrantOperation } from '@connorhoehn/realtime-modules/server';
import { enforceChannelPermission } from './authz-interceptor';

let verifier: ReturnType<typeof createDocumentGrantVerifierFromEnv> | undefined;
export function documentGrantVerifier() {
  if (verifier === undefined) verifier = createDocumentGrantVerifierFromEnv(process.env);
  return verifier;
}
const actions: Record<CRDTDocumentAction, DocumentGrantOperation> = {
  read: 'read', awareness: 'read', update: 'edit', save: 'edit', restore: 'manage', metadata: 'manage', create: 'manage', delete: 'manage', seed: 'seed',
};
export async function authorizeDocumentOperation(clientId: string, channel: string, service: any, action: CRDTDocumentAction): Promise<boolean> {
  const context = service.messageRouter.getClientData(clientId)?.userContext;
  if (!context?.documentGrantToken) {
    // Existing example identities remain a development fixture only on document paths.
    if (process.env.NODE_ENV === 'production') return false;
    return enforceChannelPermission(service, clientId, channel);
  }
  try {
    const verify = documentGrantVerifier();
    if (!verify || !process.env.DOCUMENT_TENANT_ID || !channel.startsWith('doc:')) return false;
    const claims = await verify(context.documentGrantToken);
    return documentGrantAllows(claims, { tenantId: process.env.DOCUMENT_TENANT_ID, documentId: channel.slice(4), operation: actions[action] });
  } catch { return false; }
}

/** Filter every socket delivery, including global and peer fanout, before a scoped grant sees it. */
export function installDocumentGrantDeliveryGuard(ws: any, context: { documentGrantToken?: string }): void {
  if (!context.documentGrantToken) {
    if (process.env.NODE_ENV === 'production') {
      const send = ws.send.bind(ws);
      ws.send = (data: any, ...args: any[]) => {
        let message: any;
        try { message = JSON.parse(typeof data === 'string' ? data : data.toString()); } catch { return send(data, ...args); }
        // Production document data requires a document grant even for global broadcasts to Cognito sessions.
        if (message.type === 'crdt' || message.type?.startsWith('crdt:') || message.type === 'documents:presence' || (message.type?.startsWith('fileupload:') && message.channel?.startsWith('doc:'))) {
          const callback = args[args.length - 1]; if (typeof callback === 'function') callback(); return;
        }
        return send(data, ...args);
      };
    }
    return;
  }
  const token = context.documentGrantToken;
  const original = ws.send.bind(ws);
  let queue = Promise.resolve();
  let pending = 0;
  ws.send = (data: any, ...args: any[]) => {
    const callback = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : undefined;
    if (++pending > 256) { pending--; ws.close(1013, 'Document policy delivery queue exceeded'); callback?.(new Error('Delivery queue exceeded')); return; }
    queue = queue.then(async () => {
      const verify = documentGrantVerifier();
      if (!verify) throw new Error('Document grants unavailable');
      const claims = await verify(token);
      if (claims.tenantId !== process.env.DOCUMENT_TENANT_ID) throw new Error('Document tenant denied');
      const parsed = JSON.parse(typeof data === 'string' ? data : data.toString());
      const filtered = filterDocumentGrantFrame(parsed, claims);
      if (filtered !== null && ws.readyState === 1) original(JSON.stringify(filtered), ...args);
      else callback?.();
    }).catch(() => { ws.close(1008, 'Document access expired or revoked'); callback?.(new Error('Document access denied')); }).finally(() => { pending--; });
  };
}
export function filterDocumentGrantFrame(message: any, claims: DocumentGrantClaims): any | null {
  if (['session', 'pong', 'error'].includes(message.type) || (message.type === 'crdt' && message.action === 'error')) return message;
  // Seed-only grants may receive the operation's receipt but never document content.
  if (message.type === 'crdt:seeded' && claims.operations.includes('seed') && message.channel === `doc:${claims.documentId}`) return message;
  if (!claims.operations.includes('read')) return null;
  if (message.type === 'crdt' && message.action === 'documentList') return { ...message, documents: (message.documents ?? []).filter((doc: any) => doc.id === claims.documentId) };
  if ((message.type === 'crdt' && message.action === 'documentPresence') || message.type === 'documents:presence') { const channel = `doc:${claims.documentId}`; return { ...message, presence: message.presence?.[channel] ? { [channel]: message.presence[channel] } : {} }; }
  const documentId = message.documentId ?? message.document?.id;
  const matches = message.channel === `doc:${claims.documentId}` || documentId === claims.documentId;
  return matches && (message.type === 'crdt' || message.type?.startsWith('crdt:') || message.type?.startsWith('documentPresence') || message.type?.startsWith('fileupload:')) ? message : null;
}
