// services/call-service.ts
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
 * Recipient resolution goes through `messageRouter.getClientsByUserId`
 * (the M3 seam). CallService no longer touches `localClients` directly —
 * the future cross-replica resolver (Redis `wsg:user:${userId}:nodes`
 * index) can drop in without touching this file.
 *
 * Identity self-filter: receivers filter `msg.callerId !== localUserId`
 * client-side to avoid ringing the initiator's own tabs.
 */

const ALLOWED_ACTIONS = new Set(['invite', 'accepted', 'declined', 'cancelled', 'ended']);

// Lazy-required so this module remains importable in unit-test contexts
// that never wire the prom registry. The require itself is cheap and the
// module is a singleton.
let _metricsModule: any;
function getMetricsModule(): any {
  if (_metricsModule !== undefined) return _metricsModule;
  try {
    // eslint-disable-next-line global-require
    _metricsModule = require('../observability/metrics');
  } catch (_e) {
    _metricsModule = null;
  }
  return _metricsModule;
}

class CallService {
  messageRouter: any;
  logger: any;
  metricsCollector: any;

  constructor(messageRouter: any, logger: any, metricsCollector: any = null) {
    this.messageRouter = messageRouter;
    this.logger = logger;
    this.metricsCollector = metricsCollector;
  }

  async handleAction(clientId: string, action: string, data: any): Promise<void> {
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

  async handleCallEvent(clientId: string, action: string, data: any): Promise<void> {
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
      const planned = recipients.length;

      // Promise.allSettled — never short-circuit on a single send failure.
      // sendToClient itself returns false on a closed socket and may throw
      // (sync OR async) when the Redis publish path errors; either way we
      // count this as a delivery failure and keep going. The wrapper
      // converts a synchronous throw into a rejected promise so allSettled
      // can observe it without aborting the whole map.
      const results = await Promise.allSettled(
        recipients.map((targetClientId: string) => {
          try {
            return Promise.resolve(this.messageRouter.sendToClient(targetClientId, envelope));
          } catch (err) {
            return Promise.reject(err);
          }
        }),
      );

      let delivered = 0;
      const failures: Array<{ targetClientId: string; reason: string }> = [];
      results.forEach((result, idx) => {
        const targetClientId = recipients[idx];
        if (result.status === 'fulfilled' && result.value !== false) {
          delivered += 1;
        } else {
          const reason = result.status === 'rejected'
            ? (result.reason && result.reason.message) || String(result.reason)
            : 'sendToClient returned false';
          failures.push({ targetClientId, reason });
        }
      });

      if (failures.length > 0) {
        this.logger.warn(
          `Client ${clientId} call event '${action}': ${delivered}/${planned} delivered ` +
          `(callId=${callId ?? '-'} lobby=${lobbyName ?? '-'})`,
          { failures },
        );
      } else {
        this.logger.info(
          `Client ${clientId} sent call event '${action}' to users [${targetUserIds.join(', ')}] ` +
          `(callId=${callId ?? '-'} lobby=${lobbyName ?? '-'} delivered=${delivered}/${planned})`,
        );
      }

      this.recordCallActionMetric(action, 'targeted');
      return;
    }

    // Broadcast path — everyone except the sender.
    await this.messageRouter.broadcastToAll(envelope, clientId);
    this.logger.info(
      `Client ${clientId} broadcast call event '${action}' (callId=${callId ?? '-'} lobby=${lobbyName ?? '-'})`
    );
    this.recordCallActionMetric(action, 'broadcast');
  }

  /**
   * Pull the target user-id list out of a call payload, accepting either
   * the array form (`targetUserIds: string[]`) or the legacy single-target
   * shape (`targetUserId: string`). Returns a deduped array — empty means
   * the call should be broadcast.
   */
  normalizeTargetUserIds(payload: any): string[] {
    const out = new Set<string>();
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
   * the provided userIds, excluding the sender. Delegates to MessageRouter's
   * `getClientsByUserId` seam — that method is the single chokepoint that
   * the M3 split will swap for a Redis-backed cross-replica resolver.
   */
  findClientsForUsers(userIds: string[], excludeClientId: string): string[] {
    if (!this.messageRouter || typeof this.messageRouter.getClientsByUserId !== 'function') {
      return [];
    }
    const matches = this.messageRouter.getClientsByUserId(userIds, excludeClientId);
    // Return the legacy `string[]` shape (clientIds only) — this is the
    // contract every existing call site expects.
    return matches.map((m: any) => m.clientId);
  }

  /**
   * Emit BOTH the legacy CloudWatch counter (via MetricsCollector) AND
   * the prom shadow counter so dashboards see call activity for the first
   * time. Previously this called `metricsCollector.increment(...)` — a
   * method that doesn't exist — so every call was a silent no-op swallowed
   * by try/catch. Use the real `recordMetric(name, value)` API now.
   */
  recordCallActionMetric(action: string, targetKind: string): void {
    // Prom shadow counter (always; bounded label cardinality enforced at
    // registration time in src/observability/metrics.js).
    try {
      const m = getMetricsModule();
      if (m && typeof m.recordCallAction === 'function') {
        m.recordCallAction(action, targetKind);
      }
    } catch (_e) { /* metrics are optional */ }

    // Legacy CloudWatch path — remains best-effort. recordMetric exists
    // (unlike the old `increment`) so this actually emits now.
    if (this.metricsCollector && typeof this.metricsCollector.recordMetric === 'function') {
      try {
        this.metricsCollector.recordMetric(`Call.${targetKind}.${action}`, 1);
      } catch (_e) { /* fail open */ }
    }
  }

  async handleDisconnect(_clientId: string): Promise<void> {
    // Stateless — no per-client subscriptions to tear down.
  }

  sendError(clientId: string, message: string): void {
    if (this.messageRouter) {
      this.messageRouter.sendToClient(clientId, {
        type: 'error',
        service: 'call',
        message,
        timestamp: new Date().toISOString(),
      });
    }
  }

  getStats(): object {
    return { stateful: false };
  }
}

export = CallService;
