// services/call-service.js
/**
 * CallService — gateway-side routing for hangout/call invitation signaling.
 *
 * V1 model (transient, no persistence):
 *   - User A sends `{service:'call', action:'invite', data:{callId, lobbyName,
 *     callerId, callerName, callerAvatarUrl?}}` over their WebSocket.
 *   - Gateway broadcasts the invitation to every other connected client
 *     (broadcast model — addresses the "open another tab and join" UX
 *     without requiring user discovery). Sender is excluded so the
 *     initiator's own other tabs don't ring.
 *   - Receivers either Accept (FE joins the lobby via useVideoCall +
 *     findOrCreate) or Decline (sends an `action:'declined'` back to the
 *     caller so their banner stops nagging).
 *
 * V2 (not implemented here): targeted invitations to a specific userId
 * across all of that user's tabs. The pattern is the same — change
 * `broadcastToAll` → `sendToChannel('user:${invitedUserId}', ...)` once
 * the user-channel auto-subscribe is in place (server.js connection-init).
 *
 * Persistence (durable invitations, missed-call recovery) is also deferred —
 * if needed, a future CallInvitationRepository in platform-api can persist
 * records and emit `publishSignal` events the gateway already knows how to
 * fan out via Redis pub/sub.
 *
 * Identity self-filter: the FE includes its own `callerId` in the invite;
 * receivers filter `msg.callerId !== localUserId` client-side to avoid
 * ringing the initiator's own tabs (cheapest possible filter, no backend
 * userId→clientIds index required).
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
      return await this.handleBroadcast(clientId, action, data);
    } catch (error) {
      this.logger.error(`Error handling call action ${action} for client ${clientId}:`, error);
      this.sendError(clientId, 'Internal server error');
    }
  }

  /**
   * Broadcast a call event (invite, accepted, declined, cancelled, ended)
   * to every connected client except the sender. The receiving FE is
   * responsible for filtering by callerId / participation.
   */
  async handleBroadcast(clientId, action, data) {
    const payload = data || {};
    const callId = payload.callId;
    const lobbyName = payload.lobbyName;

    // Minimal validation — keep the schema loose for v1 so the FE can iterate.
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

    // Broadcast to all connected clients except the sender. excludeClientId
    // prevents the initiator's own WebSocket from receiving the invite
    // (their other tabs will still receive it and filter by callerId).
    await this.messageRouter.broadcastToAll(envelope, clientId);

    this.logger.info(`Client ${clientId} broadcast call event '${action}' (callId=${callId ?? '-'} lobby=${lobbyName ?? '-'})`);

    if (this.metricsCollector && typeof this.metricsCollector.increment === 'function') {
      try { this.metricsCollector.increment('call.broadcast', { action }); } catch (_) { /* */ }
    }
  }

  async handleDisconnect(_clientId) {
    // V1 is stateless — no per-client subscriptions to tear down.
    // V2 will unsubscribe from user:${userId} if we add auto-sub.
  }

  sendToClient(clientId, message) {
    if (this.messageRouter) {
      this.messageRouter.sendToClient(clientId, message);
    }
  }

  sendError(clientId, message) {
    this.sendToClient(clientId, {
      type: 'error',
      service: 'call',
      message,
      timestamp: new Date().toISOString(),
    });
  }

  getStats() {
    return { stateful: false };
  }
}

module.exports = CallService;
