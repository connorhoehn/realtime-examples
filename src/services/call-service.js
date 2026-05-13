// services/call-service.js
/**
 * CallService — gateway-side routing for hangout/call invitation signaling.
 *
 * Two routing modes:
 *
 *   1. Broadcast (empty/missing targetUserIds) — fans out to every
 *      connected client except the sender. The original "📞 Hangout"
 *      button still uses this: every other tab/session sees the banner
 *      and can opt in. Sender is excluded so the initiator's own
 *      WebSocket doesn't echo; OTHER tabs of the initiator still
 *      receive and filter by callerId on the FE.
 *
 *   2. Targeted (targetUserIds populated) — delivers to every connected
 *      client whose authenticated userId is in `targetUserIds`. Backs
 *      both the per-row "📞" button (1-element array = 1:1 call) and
 *      the multi-select group-call CTA (N-element array). Sender is
 *      still excluded.
 *
 * Legacy single-target field `targetUserId` is still accepted on the
 * wire and coerced into a 1-element `targetUserIds` array — there are
 * call sites (the decline back-route) that find it more natural.
 *
 * The deliberate decision NOT to introduce a user:${userId} channel
 * auto-subscribe for v1: scanning the localClients map is O(N) which is
 * fine at gateway-single-node scale (≤a few hundred connections), keeps
 * the connection lifecycle untouched, and lets us add proper indexing
 * later when it becomes a hot path. See CONSTITUTION.md re: single-node
 * posture today.
 *
 * Identity self-filter: receivers filter `msg.callerId !== localUserId`
 * client-side to avoid ringing the initiator's own tabs.
 */

const ALLOWED_ACTIONS = new Set(['invite', 'accepted', 'declined', 'cancelled', 'ended']);

class CallService {
  constructor(messageRouter, logger, metricsCollector = null) {
    this.messageRouter = messageRouter;
    this.logger = logger;
    this.metricsCollector = metricsCollector;
  }

  async handleAction(clientId, action, data) {
    try {
      if (!ALLOWED_ACTIONS.has(action)) {
        this.sendError(clientId, `Unknown call action: ${action}`);
        return;
      }
      return await this.handleCallEvent(clientId, action, data);
    } catch (error) {
      this.logger.error(`Error handling call action ${action} for client ${clientId}:`, error);
      this.sendError(clientId, 'Internal server error');
    }
  }

  async handleCallEvent(clientId, action, data) {
    const payload = data || {};
    const callId = payload.callId;
    const lobbyName = payload.lobbyName;

    // Normalize routing targets — accept either `targetUserIds: string[]`
    // (preferred) or legacy `targetUserId: string`. Empty/missing = broadcast.
    const targetUserIds = this.normalizeTargetUserIds(payload);

    if (action === 'invite' && (!callId || !lobbyName)) {
      this.sendError(clientId, 'callId and lobbyName are required on invite');
      return;
    }

    const envelope = {
      type: 'call',
      action,
      data: payload,
      timestamp: new Date().toISOString(),
    };

    if (targetUserIds.length > 0) {
      const recipients = this.findClientsForUsers(targetUserIds, /* excludeClientId */ clientId);
      for (const targetClientId of recipients) {
        this.messageRouter.sendToClient(targetClientId, envelope);
      }
      this.logger.info(
        `Client ${clientId} sent call event '${action}' to users [${targetUserIds.join(', ')}] ` +
        `(callId=${callId ?? '-'} lobby=${lobbyName ?? '-'} recipients=${recipients.length})`
      );
      if (this.metricsCollector && typeof this.metricsCollector.increment === 'function') {
        try { this.metricsCollector.increment('call.targeted', { action }); } catch (_) { /* */ }
      }
      return;
    }

    // Broadcast path — everyone except the sender.
    await this.messageRouter.broadcastToAll(envelope, clientId);
    this.logger.info(
      `Client ${clientId} broadcast call event '${action}' (callId=${callId ?? '-'} lobby=${lobbyName ?? '-'})`
    );
    if (this.metricsCollector && typeof this.metricsCollector.increment === 'function') {
      try { this.metricsCollector.increment('call.broadcast', { action }); } catch (_) { /* */ }
    }
  }

  /**
   * Pull the target user-id list out of a call payload, accepting either
   * the array form (`targetUserIds: string[]`) or the legacy single-target
   * shape (`targetUserId: string`). Returns a deduped array — empty means
   * the call should be broadcast.
   */
  normalizeTargetUserIds(payload) {
    const out = new Set();
    if (Array.isArray(payload.targetUserIds)) {
      for (const id of payload.targetUserIds) {
        if (typeof id === 'string' && id.length) out.add(id);
      }
    }
    if (typeof payload.targetUserId === 'string' && payload.targetUserId.length) {
      out.add(payload.targetUserId);
    }
    return Array.from(out);
  }

  /**
   * Return the clientIds of every connected client authenticated as any of
   * the provided userIds, excluding the sender. O(N) scan over localClients
   * — fine at single-node scale; index when this becomes hot.
   */
  findClientsForUsers(userIds, excludeClientId) {
    const out = [];
    const clients = this.messageRouter?.localClients;
    if (!clients || typeof clients.forEach !== 'function') return out;
    const wanted = new Set(userIds);
    clients.forEach((client, clientId) => {
      if (clientId === excludeClientId) return;
      const ctx = client && client.metadata && client.metadata.userContext;
      if (ctx && wanted.has(ctx.userId)) out.push(clientId);
    });
    return out;
  }

  async handleDisconnect(_clientId) {
    // Stateless — no per-client subscriptions to tear down.
  }

  sendError(clientId, message) {
    if (this.messageRouter) {
      this.messageRouter.sendToClient(clientId, {
        type: 'error',
        service: 'call',
        message,
        timestamp: new Date().toISOString(),
      });
    }
  }

  getStats() {
    return { stateful: false };
  }
}

module.exports = CallService;
