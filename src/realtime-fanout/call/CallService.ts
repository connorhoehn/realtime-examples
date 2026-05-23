// realtime-modules/src/call/CallService.ts
//
// Lifted from gateway's src/services/call-service.ts (Wave 2 catch-up).
// SCOPE: hangout/call **invite signaling** only — the 5-event lifecycle
// (invite/accepted/declined/cancelled/ended) fanned out user-to-user
// over the existing WS connection. NO WebRTC, NO SDP, NO ICE, NO SFU
// media-plane code. The media plane lives in live-video-streaming +
// platform-api's useVideoCall path; this module is signaling only.
//
// Routing modes (both preserved byte-faithfully from the gateway original):
//
//   1. Broadcast (empty/missing targetUserIds) — fans out to every
//      connected client except the sender. Backs the original "📞 Hangout"
//      button: every other tab/session sees the banner and can opt in.
//      Sender is excluded so the initiator's own WebSocket doesn't echo;
//      OTHER tabs of the initiator still receive and filter by callerId
//      on the FE.
//
//   2. Targeted (targetUserIds populated) — delivers to every connected
//      client whose authenticated userId is in `targetUserIds`. Backs
//      both the per-row "📞" button (1-element array = 1:1 call) and the
//      multi-select group-call CTA (N-element array). Sender is still
//      excluded by passing the senderClientId through to the resolver.
//
// Legacy single-target field `targetUserId` is still accepted on the
// wire and coerced into a 1-element `targetUserIds` array — the decline
// back-route finds it more natural.
//
// Lift changes vs the gateway original:
//   - Constructor switched from positional (router, logger, metrics) to
//     a single CallServiceOptions bag.
//   - enforceChannelPermission interceptor coupling replaced with a
//     pluggable `authorize` hook (defaults to allow-all). Call routing
//     is direct user-to-user so there's no channel to gate.
//   - ErrorCodes / createErrorResponse import removed; CallErrorFrame
//     is the inlined minimal shape.
//   - The lazy-required `../observability/metrics` prom counter is gone;
//     consumers pass a `recordCallAction` callback through CallConfig.
//   - MetricsCollector positional arg dropped — wire the callback above
//     to whatever sink the consumer already has (prom/CloudWatch/…).

import {
    ALLOWED_CALL_ACTIONS,
    type ActiveCallState,
    type CallAction,
    type CallConfig,
    type CallCrossNodePubSub,
    type CallErrorFrame,
    type CallEvent,
    type CallInvite,
    type CallLogger,
    type CallMessageRouter,
    type CallServiceOptions,
} from './types';

/** Topic for cross-node disconnect notifications. Single dedicated
 *  channel keeps the topic surface minimal; the payload encodes who
 *  left and which call (when known). */
const CROSS_NODE_DEPARTED_TOPIC = 'call:client-departed';

/** P5.1 — invite dedup window. 5 seconds is long enough to catch a
 *  double-click + slow-network retry, short enough to allow a legit
 *  re-invite after a brief call-restart. */
const INVITE_DEDUP_WINDOW_MS = 5000;
const INVITE_DEDUP_MAX_ENTRIES = 10_000;

interface CrossNodeDepartedPayload {
    callId: string;
    departedClientId: string;
    callerId: string;
    lobbyName: string;
    sourceNodeId?: string;
}

export class CallService {
    private static INVITE_TTL_MS = 60_000;
    private static INVITE_SWEEP_INTERVAL_MS = 15_000;

    messageRouter: CallMessageRouter;
    logger: CallLogger;

    private authorize: (clientId: string, action: CallAction, data: CallInvite) => boolean;
    private canCallHook: NonNullable<CallConfig['canCall']> | null;
    private recordCallActionHook: ((action: CallAction, targetKind: 'targeted' | 'broadcast') => void) | null;
    private persistBindingHook: NonNullable<CallConfig['persistCallBinding']> | null;
    private activeCalls = new Map<string, ActiveCallState>();
    private clientToCalls = new Map<string, Set<string>>();
    private activeInvitesByUserId = new Map<string /*userId*/, Set<string /*callId*/>>();
    private acceptedCallIds = new Set<string>();
    private inviteSweepTimer: ReturnType<typeof setInterval> | null = null;
    /** P5.1 — recent-invites LRU. Suppresses duplicate invite envelopes
     *  for the same callId within INVITE_DEDUP_WINDOW_MS. Slow double-
     *  clicks + WS retries no longer re-ring receivers. Pruned in-place
     *  when checked; bounded by INVITE_DEDUP_MAX_ENTRIES. */
    private recentInvites = new Map<string, number>();
    private crossNodePubSub: CallCrossNodePubSub | null;
    private crossNodeUnsubscribe: (() => void) | null = null;
    /** W11 — durable cross-cluster store. When wired, mirrors writes
     *  to Redis so peer nodes + restarts can recover state. The local
     *  `activeCalls` Map stays as a per-node cache for fast disconnect
     *  routing — disconnect's first step is "find calls this client
     *  was in", and a local Map lookup is faster than a Redis SMEMBERS. */
    private stateStore: import('./CallStateStore').CallStateStore | null;
    /**
     * W3 — RoomService bridge. When set, `room:*` lobby participant-
     * state / user-status envelopes mirror into the room occupancy
     * tracker without requiring a separate platform-api → gateway HTTP
     * roundtrip. Optional — left null in tests + when the room service
     * isn't mounted. See server.ts wiring for the contract.
     */
    private roomBridge: {
        handleMemberJoined: (slug: string, userId: string, clientId: string, participantId: string, displayName: string) => Promise<void> | void;
        handleMemberLeft: (slug: string, userId: string, clientId: string) => Promise<void> | void;
    } | null = null;
    /**
     * W3 — dedup set of (slug|clientId) pairs already mirrored to
     * RoomService.handleMemberJoined. participant-state envelopes
     * arrive frequently (every name/screen-share change) but the
     * room-membership semantic is "joined once until disconnect/left".
     * This set ensures we call handleMemberJoined exactly once per
     * unique (slug, clientId) pair within a call lifetime.
     */
    private roomMembershipMirrored = new Set<string>();

    constructor(opts: CallServiceOptions) {
        if (!opts || !opts.messageRouter) {
            throw new Error('CallService: messageRouter is required');
        }
        if (!opts.logger) {
            throw new Error('CallService: logger is required');
        }
        this.messageRouter = opts.messageRouter;
        this.logger = opts.logger;
        this.crossNodePubSub = opts.crossNodePubSub ?? null;
        this.stateStore = opts.stateStore ?? null;

        const config: CallConfig = opts.config ?? {};
        this.authorize = config.authorize ?? (() => true);
        this.canCallHook = config.canCall ?? null;
        this.recordCallActionHook = config.recordCallAction ?? null;
        this.persistBindingHook = config.persistCallBinding ?? null;

        this.inviteSweepTimer = setInterval(() => {
            const now = Date.now();
            // Collect expired callIds first so we can fully forgetCall
            // them — Map mutation while iterating the index is OK for the
            // current key, but forgetCall ripples through activeCalls +
            // clientToCalls + acceptedCallIds + stateStore which is safer
            // to do after the scan.
            const expiredCallIds = new Set<string>();
            for (const [, callIds] of this.activeInvitesByUserId) {
                for (const callId of callIds) {
                    const state = this.activeCalls.get(callId);
                    if (!state) {
                        // Index references a call we already forgot —
                        // safe to drop the stale reference.
                        callIds.delete(callId);
                        continue;
                    }
                    if (typeof state.inviteExpiresAt === 'number' && now > state.inviteExpiresAt) {
                        expiredCallIds.add(callId);
                    }
                }
            }
            for (const callId of expiredCallIds) {
                this.forgetCall(callId);
            }
            // Second pass: prune any user-index entries that ended up
            // empty (either from the orphan-drop above, or from forgetCall
            // which calls clearInviteRegistryForCall internally).
            for (const [userId, callIds] of this.activeInvitesByUserId) {
                if (callIds.size === 0) this.activeInvitesByUserId.delete(userId);
            }
            // Sweep stale recentInvites dedup entries too — bounded, but
            // long-lived processes shouldn't carry hours-old timestamps.
            const dedupCutoff = now - INVITE_DEDUP_WINDOW_MS;
            for (const [k, ts] of this.recentInvites) {
                if (ts < dedupCutoff) this.recentInvites.delete(k);
            }
        }, CallService.INVITE_SWEEP_INTERVAL_MS);
        if (typeof (this.inviteSweepTimer as any).unref === 'function') {
            (this.inviteSweepTimer as any).unref();
        }

        // Subscribe to cross-node disconnect events. When a peer node
        // detects a client drop, it publishes departed. We check our
        // OWN activeCalls for participants of that call — if we have
        // local clients in it, fire synthetic 'ended' to them.
        if (this.crossNodePubSub) {
            this.crossNodeUnsubscribe = this.crossNodePubSub.subscribe(
                CROSS_NODE_DEPARTED_TOPIC,
                (payload: string) => {
                    try {
                        const evt = JSON.parse(payload) as CrossNodeDepartedPayload;
                        void this.handleCrossNodeDeparted(evt);
                    } catch (e: any) {
                        this.logger.warn(`[CallService] malformed cross-node departed payload: ${e?.message ?? e}`);
                    }
                },
            );
        }
    }

    /**
     * Fan-out logic for a cross-node departure. Mirrors handleDisconnect
     * but ONLY notifies our local participants — the originating node
     * already cleaned its own bookkeeping. Idempotent: if we have no
     * record of this call (because the departing client was never on
     * this node), the loop is a no-op.
     */
    private async handleCrossNodeDeparted(evt: CrossNodeDepartedPayload): Promise<void> {
        const state = this.activeCalls.get(evt.callId);
        if (!state || state.participantClientIds.size === 0) return;
        const envelope: CallEvent = {
            type: 'call',
            action: 'ended',
            data: {
                callId: evt.callId,
                callerId: state.callerId || evt.callerId,
                lobbyName: state.lobbyName || evt.lobbyName,
                reason: 'peer-disconnected',
            },
            timestamp: new Date().toISOString(),
        };
        // Notify every LOCAL client in this call. The departed client
        // isn't on our node so we don't filter it out.
        for (const peerClientId of state.participantClientIds) {
            try {
                await Promise.resolve(this.messageRouter.sendToClient(peerClientId, envelope));
            } catch (e: any) {
                this.logger.warn(
                    `[CallService] cross-node notify failed for peer ${peerClientId} of call ${evt.callId}: ${e?.message ?? e}`,
                );
            }
        }
        this.logger.info(
            `[CallService] cross-node departure of ${evt.departedClientId} from call ${evt.callId} — notified ${state.participantClientIds.size} local peer(s)`,
        );
        // Forget our local state for this call — it's over.
        this.forgetCall(evt.callId);
    }

    /** Stop the cross-node subscription. Called on service shutdown. */
    async dispose(): Promise<void> {
        if (this.crossNodeUnsubscribe) {
            try { this.crossNodeUnsubscribe(); } catch { /* ignore */ }
            this.crossNodeUnsubscribe = null;
        }
        if (this.inviteSweepTimer) {
            try { clearInterval(this.inviteSweepTimer); } catch { /* ignore */ }
            this.inviteSweepTimer = null;
        }
    }

    /** Alias for {@link dispose}. The server's shutdown loop invokes
     *  `service.shutdown` on every registered service; without this
     *  alias the cross-node subscription leaked across hot reloads. */
    async shutdown(): Promise<void> {
        return this.dispose();
    }

    /**
     * W3 — wire the RoomService bridge. Called once at boot (after both
     * services are constructed). Permits invite-less registration of
     * room membership when a participant-state / user-status envelope
     * arrives for a `room:*` lobby. Without this bridge, room occupancy
     * would have to flow through platform-api → gateway HTTP, which is
     * the long-term design but adds a service hop W3 doesn't need yet.
     *
     * Idempotent: re-calling replaces the bridge (useful for hot
     * reload + test reuse).
     */
    setRoomBridge(bridge: {
        handleMemberJoined: (slug: string, userId: string, clientId: string, participantId: string, displayName: string) => Promise<void> | void;
        handleMemberLeft: (slug: string, userId: string, clientId: string) => Promise<void> | void;
    } | null): void {
        this.roomBridge = bridge;
    }

    /**
     * Track a client's participation in a call. Idempotent — repeated
     * registrations are safe. State entry is created lazily on first
     * touch (typically `invite`) so we don't allocate for envelopes that
     * never identify a callId.
     */
    private registerParticipant(callId: string, clientId: string, callerId: string, lobbyName: string, targetUserIds: string[]): void {
        let state = this.activeCalls.get(callId);
        if (!state) {
            state = { callerId, lobbyName, targetUserIds, participantClientIds: new Set() };
            this.activeCalls.set(callId, state);
        }
        state.participantClientIds.add(clientId);
        let calls = this.clientToCalls.get(clientId);
        if (!calls) {
            calls = new Set();
            this.clientToCalls.set(clientId, calls);
        }
        calls.add(callId);
        // W11 — mirror to durable store so peer nodes can read this
        // participant. Fire-and-forget: Redis hiccup shouldn't block
        // call routing. Local Map writes above are the source of truth
        // for THIS node; the store is for cross-node visibility.
        if (this.stateStore) {
            void this.stateStore.registerParticipant(callId, clientId, callerId, lobbyName, targetUserIds)
                .catch((e: any) => this.logger.warn(`[CallService] stateStore.register failed for ${callId}/${clientId}: ${e?.message ?? e}`));
        }
    }

    /** Forget a call entirely — used on terminal `ended`/`declined`. */
    private forgetCall(callId: string): void {
        const state = this.activeCalls.get(callId);
        if (!state) return;
        for (const cid of state.participantClientIds) {
            const calls = this.clientToCalls.get(cid);
            if (calls) {
                calls.delete(callId);
                if (calls.size === 0) this.clientToCalls.delete(cid);
            }
        }
        this.activeCalls.delete(callId);
        this.acceptedCallIds.delete(callId);
        this.clearInviteRegistryForCall(callId);
        // W11 — mirror to durable store.
        if (this.stateStore) {
            void this.stateStore.forgetCall(callId)
                .catch((e: any) => this.logger.warn(`[CallService] stateStore.forgetCall failed for ${callId}: ${e?.message ?? e}`));
        }
    }

    private clearInviteRegistryForCall(callId: string): void {
        for (const [userId, callIds] of this.activeInvitesByUserId) {
            if (callIds.delete(callId) && callIds.size === 0) {
                this.activeInvitesByUserId.delete(userId);
            }
        }
    }

    async replayActiveInvitesForUser(clientId: string, userId: string): Promise<void> {
        const callIds = this.activeInvitesByUserId.get(userId);
        if (!callIds || callIds.size === 0) return;
        const now = Date.now();
        let replayed = 0;
        for (const callId of Array.from(callIds)) {
            const state = this.activeCalls.get(callId);
            if (!state) {
                // Stale user-index reference; drop it.
                callIds.delete(callId);
                continue;
            }
            if (typeof state.inviteExpiresAt === 'number' && now > state.inviteExpiresAt) {
                // Fully forget — covers all participants' indexes + the
                // call entry + acceptedCallIds + stateStore mirror.
                this.forgetCall(callId);
                continue;
            }
            const data: CallInvite = {
                callId,
                callerId: state.callerId,
                lobbyName: state.originalLobbyName ?? state.lobbyName,
                targetUserIds: state.originalTargetUserIds ?? state.targetUserIds,
                replayed: true,
                originalTimestamp:
                    typeof state.invitedAt === 'number' ? new Date(state.invitedAt).toISOString() : undefined,
            };
            if (state.originalCallerName) {
                data.callerName = state.originalCallerName;
            }
            const envelope: CallEvent = {
                type: 'call',
                action: 'invite',
                data,
                timestamp: new Date().toISOString(),
            };
            try {
                await Promise.resolve(this.messageRouter.sendToClient(clientId, envelope));
                replayed += 1;
            } catch (e: any) {
                this.logger.warn(
                    `[CallService] replay invite send failed for clientId=${clientId} callId=${callId}: ${e?.message ?? e}`,
                );
            }
        }
        if (callIds.size === 0) this.activeInvitesByUserId.delete(userId);
        this.logger.info(`[CallService] replayed ${replayed} invites to clientId=${clientId} userId=${userId}`);
    }

    async handleAction(clientId: string, action: string, data: CallInvite | null | undefined): Promise<void> {
        try {
            if (!ALLOWED_CALL_ACTIONS.has(action as CallAction)) {
                this.sendError(clientId, `Unknown call action: ${action}`);
                return;
            }
            const typedAction = action as CallAction;
            if (!this.authorize(clientId, typedAction, data ?? {})) {
                this.sendError(clientId, `Not authorized for call action: ${typedAction}`);
                return;
            }
            return await this.handleCallEvent(clientId, typedAction, data);
        } catch (error: any) {
            this.logger.error(`Error handling call action ${action} for client ${clientId}:`, error);
            this.sendError(clientId, 'Internal server error');
        }
    }

    async handleCallEvent(
        clientId: string,
        action: CallAction,
        data: CallInvite | null | undefined,
    ): Promise<void> {
        const payload: CallInvite = data ?? {};
        const callId = payload.callId;
        const lobbyName = payload.lobbyName;

        // Normalize routing targets — accept either `targetUserIds: string[]`
        // (preferred) or legacy `targetUserId: string`. Empty/missing = broadcast.
        const targetUserIds = this.normalizeTargetUserIds(payload);

        if (action === 'invite' && (!callId || !lobbyName)) {
            this.sendError(clientId, 'callId and lobbyName are required on invite');
            return;
        }

        // W3 — RoomService bridge. participant-state + user-status are
        // the only call verbs that fire inside a live session (invite/
        // accepted/declined/cancelled/ended are signaling-edge events).
        // For lobbies whose name starts with `room:`, treat the first
        // such envelope per (slug, clientId) as a "member joined room"
        // and a user-status: 'left' envelope as "member left room". This
        // is the W3 substitute for a HMAC-signed platform-api → gateway
        // HTTP endpoint; it works without any cross-service plumbing
        // because the FE is already sending these envelopes for the
        // grid-tile + presence sidebar features.
        if (
            this.roomBridge
            && typeof lobbyName === 'string'
            && lobbyName.startsWith('room:')
            && (action === 'participant-state' || action === 'user-status')
        ) {
            const slug = lobbyName.slice('room:'.length);
            if (slug) {
                const userId = typeof payload.callerId === 'string' ? payload.callerId : '';
                const participantId = typeof (payload as any).participantId === 'string'
                    ? (payload as any).participantId
                    : '';
                const displayName = typeof (payload as any).displayName === 'string'
                    ? (payload as any).displayName
                    : (typeof payload.callerName === 'string' ? payload.callerName : '');
                const dedupKey = `${slug}|${clientId}`;
                const userStatus = typeof (payload as any).status === 'string'
                    ? (payload as any).status
                    : null;
                if (action === 'user-status' && userStatus === 'left') {
                    if (this.roomMembershipMirrored.delete(dedupKey)) {
                        try {
                            await Promise.resolve(this.roomBridge.handleMemberLeft(slug, userId, clientId));
                        } catch (e: any) {
                            this.logger.warn(`[CallService→Room] handleMemberLeft failed for ${slug}/${clientId}: ${e?.message ?? e}`);
                        }
                    }
                } else if (!this.roomMembershipMirrored.has(dedupKey)) {
                    this.roomMembershipMirrored.add(dedupKey);
                    try {
                        await Promise.resolve(this.roomBridge.handleMemberJoined(slug, userId, clientId, participantId, displayName));
                    } catch (e: any) {
                        this.logger.warn(`[CallService→Room] handleMemberJoined failed for ${slug}/${clientId}: ${e?.message ?? e}`);
                    }
                }
            }
        }

        // P5.1 — dedup duplicate invites within a 5s window. Same callId
        // arriving twice = slow double-click or WS retry; suppress so
        // receivers don't re-ring. Prune in-place opportunistically.
        if (action === 'invite' && callId) {
            const now = Date.now();
            const lastSeen = this.recentInvites.get(callId);
            if (lastSeen && (now - lastSeen) < INVITE_DEDUP_WINDOW_MS) {
                let wouldHaveBeenRecipients = 0;
                if (targetUserIds.length > 0) {
                    try {
                        const recipients = await this.findClientsForUsers(targetUserIds, clientId);
                        wouldHaveBeenRecipients = recipients.length;
                    } catch {
                        /* ignore lookup failure — diagnostic only */
                    }
                }
                this.logger.info(
                    `[CallService] suppressing duplicate invite for callId=${callId} (${now - lastSeen}ms since last, wouldHaveBeenRecipients=${wouldHaveBeenRecipients})`,
                );
                return;
            }
            this.recentInvites.set(callId, now);
            // Cheap pruning: when over the bound, drop the oldest 10%.
            if (this.recentInvites.size > INVITE_DEDUP_MAX_ENTRIES) {
                const cutoff = now - INVITE_DEDUP_WINDOW_MS;
                for (const [k, ts] of this.recentInvites) {
                    if (ts < cutoff) this.recentInvites.delete(k);
                }
            }
        }

        // P0 — cross-user policy gate. invite ONLY (decline/ended don't
        // need this; the original invite's policy applies). authorize
        // above already confirmed callerId matches the authed userId,
        // so we can trust callerId for the policy lookup.
        if (action === 'invite' && this.canCallHook) {
            const callerForPolicy = typeof payload.callerId === 'string' ? payload.callerId : '';
            try {
                const allowed = await Promise.resolve(this.canCallHook(callerForPolicy, targetUserIds));
                this.logger.debug(
                    `[CallService.canCall] check { caller: ${callerForPolicy}, targets: [${targetUserIds.join(', ')}], result: ${allowed} }`,
                );
                if (!allowed) {
                    this.logger.warn(
                        `[CallService.canCall] DENIED invite from ${callerForPolicy} to [${targetUserIds.join(', ') || 'broadcast'}]`,
                    );
                    this.sendError(clientId, 'Not authorized to call those users');
                    return;
                }
            } catch (e: any) {
                this.logger.error(
                    `[CallService.canCall] policy check threw — denying invite as fail-closed: ${e?.message ?? e}`,
                );
                this.sendError(clientId, 'Authorization check failed');
                return;
            }
        }

        // Track participation so handleDisconnect can fire synthetic
        // `ended` to peers if this client drops uncleanly.
        const callerId = typeof payload.callerId === 'string' ? payload.callerId : '';
        const wasFirstAccepted = action === 'accepted' && !!callId && !this.acceptedCallIds.has(callId);
        if (callId && lobbyName && (action === 'invite' || action === 'accepted')) {
            this.registerParticipant(callId, clientId, callerId, lobbyName, targetUserIds);
            if (action === 'invite') {
                const state = this.activeCalls.get(callId);
                if (state) {
                    const now = Date.now();
                    state.invitedAt = now;
                    state.inviteExpiresAt = now + CallService.INVITE_TTL_MS;
                    state.originalTargetUserIds = targetUserIds.slice();
                    if (typeof payload.callerName === 'string') {
                        state.originalCallerName = payload.callerName as string;
                    }
                    state.originalLobbyName = lobbyName;
                }
                // W12 — mirror invitedAt + callerName to the durable store
                // so the GET /api/calls/active resume endpoint has a
                // wall-clock startedAt for the dialog's live timer and a
                // friendly caller label for the prompt body. Fire-and-forget
                // (Redis hiccup shouldn't block invite routing).
                if (this.stateStore && typeof this.stateStore.setInviteMetadata === 'function') {
                    const callerNameRaw = typeof payload.callerName === 'string' ? payload.callerName : '';
                    const meta: { invitedAt: number; callerName?: string } = {
                        invitedAt: state?.invitedAt ?? Date.now(),
                    };
                    if (callerNameRaw.length) meta.callerName = callerNameRaw;
                    void this.stateStore.setInviteMetadata(callId, meta)
                        .catch((e: any) => this.logger.warn(`[CallService] stateStore.setInviteMetadata failed for ${callId}: ${e?.message ?? e}`));
                }
                for (const targetUserId of targetUserIds) {
                    let set = this.activeInvitesByUserId.get(targetUserId);
                    if (!set) {
                        set = new Set();
                        this.activeInvitesByUserId.set(targetUserId, set);
                    }
                    set.add(callId);
                }
            }
            // Persist call→session binding so the recording.completed
            // webhook (downstream) can resolve channelArn → callId.
            // Fire-and-forget — DDB write failure shouldn't block routing.
            if (this.persistBindingHook) {
                void Promise.resolve(this.persistBindingHook({
                    callId, callerId, lobbyName, clientId, action,
                })).catch((e: any) => {
                    this.logger.warn(
                        `[CallService] persistCallBinding failed for ${action} callId=${callId}: ${e?.message ?? e}`,
                    );
                });
            }
        }
        // Bug fix: `accepted` bookkeeping must NOT be gated on lobbyName.
        // FE accepted payloads commonly carry only { callId, callerId } —
        // gating clearInviteRegistryForCall on lobbyName left receivers'
        // ringers + replay registry stuck after a successful accept.
        if (action === 'accepted' && callId && wasFirstAccepted) {
            this.acceptedCallIds.add(callId);
            this.clearInviteRegistryForCall(callId);
        }
        if (callId && (action === 'ended' || action === 'declined' || action === 'cancelled')) {
            this.clearInviteRegistryForCall(callId);
            // Drop this client from the call; if it was the last
            // participant, forget the call entirely.
            const state = this.activeCalls.get(callId);
            if (state) {
                state.participantClientIds.delete(clientId);
                const cs = this.clientToCalls.get(clientId);
                if (cs) {
                    cs.delete(callId);
                    if (cs.size === 0) this.clientToCalls.delete(clientId);
                }
                if (state.participantClientIds.size === 0) this.activeCalls.delete(callId);
            }
            // W11 — mirror to durable store. Fire-and-forget.
            if (this.stateStore) {
                void this.stateStore.removeParticipant(callId, clientId)
                    .catch((e: any) => this.logger.warn(`[CallService] stateStore.removeParticipant failed for ${callId}/${clientId}: ${e?.message ?? e}`));
            }
        }

        const envelope: CallEvent = {
            type: 'call',
            action,
            data: payload,
            timestamp: new Date().toISOString(),
        };

        if (targetUserIds.length > 0) {
            const recipients = await this.findClientsForUsers(targetUserIds, /* excludeClientId */ clientId);
            const planned = recipients.length;

            // Promise.allSettled — never short-circuit on a single send failure.
            // sendToClient itself returns false on a closed socket and may throw
            // (sync OR async) when the publish path errors; either way we count
            // this as a delivery failure and keep going. The wrapper converts a
            // synchronous throw into a rejected promise so allSettled can
            // observe it without aborting the whole map.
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
                const targetClientId = recipients[idx]!;
                if (result.status === 'fulfilled' && result.value !== false) {
                    delivered += 1;
                } else {
                    const reason =
                        result.status === 'rejected'
                            ? (result.reason && result.reason.message) || String(result.reason)
                            : 'sendToClient returned false';
                    failures.push({ targetClientId, reason });
                }
            });

            const deliveryLogMsg = `[CallService] delivery { action: ${action}, callId: ${callId ?? '-'}, delivered: ${delivered}, planned: ${planned}, failures: ${failures.length} }`;
            const deliveryLogMeta = {
                action,
                callId: callId ?? null,
                delivered,
                planned,
                failures: failures.length,
                failureDetail: failures,
                failedClientIds: failures.map((f) => f.targetClientId),
            };
            if (planned > delivered) {
                // Stale entries in the userId→clientIds index, peer-node
                // ghosts, or sockets that closed between the liveness probe
                // and the send. Promote to WARN with the failed clientIds
                // so operators can correlate to which user-mapping leaked
                // (per-incident debugging without grepping `failureDetail`).
                this.logger.warn(deliveryLogMsg, deliveryLogMeta);
            } else {
                this.logger.info(deliveryLogMsg, deliveryLogMeta);
            }

            this.recordCallActionMetric(action, 'targeted');

            // P5.2 — when a callee accepts on tab 1, the original
            // routing above delivered `accepted` to the caller's tabs.
            // Sibling tabs of the ACCEPTER (tabs 2, 3 of the callee)
            // also need to know so they can dismiss their incoming-
            // call banner. Look up the accepter's authed userId from
            // the sending clientId and fan to their other clients.
            if (action === 'accepted' && typeof this.messageRouter.getUserIdForClient === 'function') {
                const accepterUserId = this.messageRouter.getUserIdForClient(clientId);
                if (accepterUserId && typeof this.messageRouter.getClientsByUserId === 'function') {
                    try {
                        const siblingMatches = await Promise.resolve(
                            this.messageRouter.getClientsByUserId([accepterUserId], clientId),
                        );
                        const siblingIds = Array.isArray(siblingMatches)
                            ? siblingMatches.map((m: { clientId: string }) => m.clientId)
                            : [];
                        for (const sibId of siblingIds) {
                            try {
                                await Promise.resolve(this.messageRouter.sendToClient(sibId, envelope));
                            } catch (e: any) {
                                this.logger.warn(`[CallService] sibling accepted fan-out failed for ${sibId}: ${e?.message ?? e}`);
                            }
                        }
                        if (siblingIds.length > 0) {
                            this.logger.info(`[CallService] fanned accepted to ${siblingIds.length} sibling tab(s) of ${accepterUserId}`);
                        }
                    } catch (e: any) {
                        this.logger.warn(`[CallService] sibling lookup failed: ${e?.message ?? e}`);
                    }
                }
            }
            return;
        }

        // Broadcast path — everyone except the sender.
        await this.messageRouter.broadcastToAll(envelope, clientId);
        this.logger.info(
            `Client ${clientId} broadcast call event '${action}' (callId=${callId ?? '-'} lobby=${lobbyName ?? '-'})`,
        );
        this.recordCallActionMetric(action, 'broadcast');
    }

    /**
     * Pull the target user-id list out of a call payload, accepting either
     * the array form (`targetUserIds: string[]`) or the legacy single-target
     * shape (`targetUserId: string`). Returns a deduped array — empty means
     * the call should be broadcast.
     */
    normalizeTargetUserIds(payload: CallInvite): string[] {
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
     * `getClientsByUserId` seam — that method is now Redis-backed and async,
     * so this helper is async too. Cross-node routing happens transparently
     * inside `messageRouter.sendToClient(clientId, ...)`.
     */
    async findClientsForUsers(userIds: string[], excludeClientId: string): Promise<string[]> {
        if (!this.messageRouter || typeof this.messageRouter.getClientsByUserId !== 'function') {
            return [];
        }
        const matches = await Promise.resolve(
            this.messageRouter.getClientsByUserId(userIds, excludeClientId),
        );
        if (!Array.isArray(matches)) return [];
        // Liveness pre-filter — when the router exposes isClientLive,
        // drop any clientId whose local socket is NOT in OPEN readyState
        // BEFORE we try to deliver. Skipping these avoids inflating the
        // failure counter on sockets we already know are dead and stops
        // ringing tabs that crashed without their close handler firing.
        // Three-state contract: true=live, false=dead-local, null=not-
        // local (peer node or stale Redis index entry — we cannot tell
        // sync, so trust it and let sendToClient route cross-node).
        const isLive = typeof this.messageRouter.isClientLive === 'function'
            ? this.messageRouter.isClientLive.bind(this.messageRouter)
            : null;
        const filtered: string[] = [];
        const dropped: string[] = [];
        for (const m of matches as Array<{ clientId: string }>) {
            if (isLive) {
                const live = isLive(m.clientId);
                if (live === false) {
                    dropped.push(m.clientId);
                    continue;
                }
            }
            filtered.push(m.clientId);
        }
        if (dropped.length > 0) {
            this.logger.warn(
                `[CallService] findClientsForUsers dropped ${dropped.length} non-OPEN local client(s): [${dropped.join(', ')}]`,
            );
        }
        // Return the legacy `string[]` shape (clientIds only) — this is the
        // contract every existing call site expects.
        return filtered;
    }

    /**
     * Fire the optional recordCallAction hook. Wrapped in try/catch so a
     * misbehaving consumer sink can never break call routing.
     */
    recordCallActionMetric(action: CallAction, targetKind: 'targeted' | 'broadcast'): void {
        if (!this.recordCallActionHook) return;
        try {
            this.recordCallActionHook(action, targetKind);
        } catch (_e) {
            /* metrics are optional — fail open */
        }
    }

    /**
     * On WS disconnect, fire synthetic `ended` envelopes to every other
     * participant of any call this client was in. Without this, peers'
     * overlays would freeze on the last frame until they hang up
     * manually. Best-effort: failures to deliver are logged, not retried.
     */
    async handleDisconnect(clientId: string): Promise<void> {
        // W3 — drop any room-membership dedup entries for this client.
        // RoomService has its own `handleDisconnect` (wired via the
        // services map) that handles the actual member-left fan-out;
        // here we only need to clean our local mirroring bookkeeping
        // so reconnects don't get treated as already-joined.
        if (this.roomMembershipMirrored.size > 0) {
            const suffix = `|${clientId}`;
            for (const key of this.roomMembershipMirrored) {
                if (key.endsWith(suffix)) this.roomMembershipMirrored.delete(key);
            }
        }
        const callIds = this.clientToCalls.get(clientId);
        if (!callIds || callIds.size === 0) return;
        for (const callId of callIds) {
            const state = this.activeCalls.get(callId);
            if (!state) continue;
            const envelope: CallEvent = {
                type: 'call',
                action: 'ended',
                data: {
                    callId,
                    callerId: state.callerId,
                    lobbyName: state.lobbyName,
                    reason: 'peer-disconnected',
                },
                timestamp: new Date().toISOString(),
            };
            for (const peerClientId of state.participantClientIds) {
                if (peerClientId === clientId) continue;
                try {
                    await Promise.resolve(this.messageRouter.sendToClient(peerClientId, envelope));
                } catch (e: any) {
                    this.logger.warn(
                        `CallService.handleDisconnect: failed to notify peer ${peerClientId} of ${clientId}'s exit from ${callId}: ${e?.message ?? e}`,
                    );
                }
            }
            this.logger.info(
                `CallService: client ${clientId} dropped; sent synthetic 'ended' to ${state.participantClientIds.size - 1} local peer(s) of call ${callId}`,
            );
            // P1 — publish a cross-node departure so peer nodes that
            // hold OTHER participants of this call (multi-replica
            // deployments) can fire their own local synthetic ended.
            // Without this, peers on different nodes never get notified.
            if (this.crossNodePubSub) {
                try {
                    const payload: CrossNodeDepartedPayload = {
                        callId,
                        departedClientId: clientId,
                        callerId: state.callerId,
                        lobbyName: state.lobbyName,
                    };
                    await Promise.resolve(
                        this.crossNodePubSub.publish(CROSS_NODE_DEPARTED_TOPIC, JSON.stringify(payload)),
                    );
                } catch (e: any) {
                    this.logger.warn(`CallService: cross-node departure publish failed: ${e?.message ?? e}`);
                }
            }
            this.forgetCall(callId);
        }
        this.clientToCalls.delete(clientId);
    }

    sendError(clientId: string, message: string): void {
        if (!this.messageRouter) return;
        const frame: CallErrorFrame = {
            type: 'error',
            service: 'call',
            message,
            timestamp: new Date().toISOString(),
        };
        this.messageRouter.sendToClient(clientId, frame);
    }

    getStats(): { stateful: true; activeCalls: number; trackedClients: number } {
        return {
            stateful: true,
            activeCalls: this.activeCalls.size,
            trackedClients: this.clientToCalls.size,
        };
    }

    /**
     * Read-only accessor exposing a CallStateStore-shaped view of this
     * service's state for the GET /api/calls/active resume endpoint.
     * Prefers the durable Redis stateStore when wired (multi-pod
     * visibility), and falls back to a per-process in-memory adapter
     * over `activeCalls`/`clientToCalls` so single-node deployments
     * still get a working resume dialog. Surface area is intentionally
     * narrow (the three readers the resume route actually uses).
     */
    getResumableStateStore(): import('./CallStateStore').CallStateStore {
        if (this.stateStore) return this.stateStore;
        const self = this;
        return {
            async registerParticipant() { /* read-only adapter */ },
            async removeParticipant() { return null; },
            async forgetCall() { /* read-only adapter */ },
            async getCall(callId: string) {
                const state = self.activeCalls.get(callId);
                if (!state) return null;
                return {
                    callerId: state.callerId,
                    lobbyName: state.lobbyName,
                    targetUserIds: state.targetUserIds,
                    participantClientIds: Array.from(state.participantClientIds),
                    invitedAt: typeof state.invitedAt === 'number' ? state.invitedAt : null,
                    callerName: state.originalCallerName ?? null,
                };
            },
            async getCallIdsByClient(clientId: string) {
                const ids = self.clientToCalls.get(clientId);
                return ids ? Array.from(ids) : [];
            },
            async stats() {
                return {
                    activeCalls: self.activeCalls.size,
                    trackedClients: self.clientToCalls.size,
                };
            },
        };
    }
}

export default CallService;
