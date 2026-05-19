// realtime-fanout/index.ts
// Single import point for all realtime-fanout domain services.
// This module boundary is the result of M3 Phase 58 — in-process split
// before the eventual out-of-process extraction (Phase 59+).
//
// Note: services use CommonJS `export =` pattern; consumers should require
// each module directly (e.g. require('./realtime-fanout/chat-service')) or
// use this barrel for documentation purposes.

// Wave 2 gateway-side swap: ChatService now consumed from realtime-modules.
// In-tree implementation deleted. Gateway provides the DdbChatStore adapter
// (src/realtime-fanout/chat/adapters/) and wires the authz hook +
// ownership-cleanup-coordinator at the server.ts initialization site.
const { ChatService } = require('@connorhoehn/realtime-modules/chat');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PresenceService = require('./presence-service');
// CRDT Cut 2: CRDTService now lives in `@connorhoehn/realtime-modules/server`.
// Re-export from there so this barrel stays usable.
const { CRDTService } = require('@connorhoehn/realtime-modules/server');
// Wave 2 gateway-side swap: CursorService lifted to realtime-modules.
const { CursorService } = require('@connorhoehn/realtime-modules/cursor');
// Wave 2 gateway-side swap: ReactionService now consumed from realtime-modules.
// In-tree implementation deleted. Re-exported here so the barrel stays usable.
const { ReactionService } = require('@connorhoehn/realtime-modules/reactions');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ActivityService = require('./activity-service');
// Wave 2 gateway-side swap: WS subscribe/unsubscribe surface now lives in
// realtime-modules. Persistence (DDB repo, wizard, validation, bulk import)
// remains gateway-side.
const { DocumentEventsService } = require('@connorhoehn/realtime-modules/typed-documents');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { enforceChannelPermission, AuthzError } = require('./authz-interceptor');

module.exports = {
    ChatService,
    PresenceService,
    CRDTService,
    CursorService,
    ReactionService,
    ActivityService,
    DocumentEventsService,
    enforceChannelPermission,
    AuthzError,
};
