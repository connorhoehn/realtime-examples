// test/integration/pipeline-ws-router.test.js
//
// Reliability-roadmap Week 3 scaffolding — pipelines had ZERO backend e2e
// AND a thin unit-test surface for the inbound `service:'pipeline'` WS
// dispatch path. The plan called this out:
//
//   > PipelineWsRouter has missing validator/auth audit.
//
// What this test covers:
//   - Inbound `service:'pipeline'` envelopes pass MessageValidator
//     (structure + service-whitelist) BEFORE reaching the dispatcher
//   - The dispatcher invokes PipelineService.handleAction with the right
//     clientId / action / data shape
//   - Auth context (resolved via messageRouter.getClientData → userId)
//     flows through to the audit log on trigger
//   - Malformed envelopes are rejected with a structured error frame
//   - Missing auth (no userContext on the client) does NOT crash the
//     dispatcher — the trigger still routes, but the audit entry shows
//     `anonymous` as the actor (the gateway's documented fallback)
//
// What this test does NOT cover (deferred to follow-ups):
//   - Service-auth header validation on HTTP-side (covered by
//     `test/server/pipeline-webhook.test.js`)
//   - The platform-api HTTP bridge itself (mocked here — see
//     `test/pipeline-bridge.test.js` for the bridge unit tests)
//   - Cross-node fan-out (single-process here; multi-node lives in
//     the e2e suite once gateway control-plane lands)
//
// Mocking strategy:
//   - `platform-api bridge` is mocked as a stub `pipelineModule` with
//     `trigger()` returning a deterministic runId. This mirrors the
//     real PlatformApiPipelineClient surface
//     (see src/pipeline-bridge/platform-api-pipeline-client.ts).
//   - `messageRouter` is a hand-rolled shim that exposes the surface
//     PipelineService + the library-side PipelineWsRouter actually
//     consume (`sendToClient`, `sendToChannel`, `subscribeToChannel`,
//     `unsubscribeFromChannel`, `getClientData`).

'use strict';

const { EventEmitter } = require('events');
const PipelineService = require('../../src/services/pipeline-service');
const { MessageValidator, ValidationError } = require('../../src/validators/message-validator');
const { AuditLog } = require('../../src/services/audit-log');

class NoopLogger {
    debug() {}
    info() {}
    warn() {}
    error() {}
}

/**
 * Build a messageRouter shim that captures sent frames + tracks
 * (clientId → userId) for getClientData(). Mirrors the surface
 * `pipeline-service-x-ws-router.test.js` uses so this test stays
 * shape-compatible with the existing composition test.
 */
function makeMessageRouter(userMap = {}) {
    const sent = [];
    return {
        sent,
        sendToClient: jest.fn((clientId, msg) => {
            sent.push({ clientId, message: msg });
        }),
        sendToChannel: jest.fn(async () => {}),
        subscribeToChannel: jest.fn(async () => {}),
        unsubscribeFromChannel: jest.fn(async () => {}),
        getClientData(clientId) {
            const userId = userMap[clientId];
            if (!userId) return null;
            return { clientId, userContext: { userId } };
        },
    };
}

/**
 * Build a stub platform-api bridge — implements the `pipelineModule`
 * interface PipelineService consumes. Returns a deterministic runId so
 * the audit log assertion can pin actor/resource without timing flake.
 */
function makePlatformApiBridge(opts = {}) {
    const runIdPrefix = opts.runIdPrefix || 'mock-pa-run';
    let n = 0;
    const calls = { trigger: [], cancelRun: [], resolveApproval: [] };
    return {
        calls,
        trigger: jest.fn(async (pipelineId, definition, triggerPayload, triggeredBy) => {
            calls.trigger.push({ pipelineId, definition, triggerPayload, triggeredBy });
            n += 1;
            return { runId: `${runIdPrefix}-${n}` };
        }),
        cancelRun: jest.fn(async (runId) => {
            calls.cancelRun.push({ runId });
        }),
        resolveApproval: jest.fn(async (runId, stepId, userId, decision, comment) => {
            calls.resolveApproval.push({ runId, stepId, userId, decision, comment });
        }),
    };
}

/**
 * Assemble a PipelineService with mocked platform-api bridge + audit log.
 * Returns everything the tests need to assert on.
 */
function makeService(opts = {}) {
    const messageRouter = makeMessageRouter(opts.userMap || {});
    const eventSource = new EventEmitter();
    const platformApi = makePlatformApiBridge();
    const auditLog = opts.skipAudit
        ? null
        : new AuditLog(null, 'pipeline-audit');

    const svc = new PipelineService(messageRouter, new NoopLogger(), null, {
        eventSource,
        pipelineModule: platformApi,
        cancelHandler: platformApi.cancelRun,
        resolveApprovalHandler: platformApi.resolveApproval,
        auditLog,
    });

    return { svc, messageRouter, eventSource, platformApi, auditLog };
}

/**
 * Dispatch shim — emulates the server.ts dispatch loop:
 *   1. MessageValidator.validateStructure (service + action shape)
 *   2. MessageValidator.validatePayloadSize
 *   3. serviceInstance.handleAction(clientId, action, data)
 *
 * Returns either:
 *   { dispatched: true, action, data } if validation passed + handler ran
 *   { dispatched: false, validationError } if validation rejected
 *
 * This mirrors the server.ts dispatch path at src/server.ts:1784-1807.
 */
async function dispatchToPipeline(svc, validator, clientId, envelope) {
    try {
        validator.validateStructure(envelope);
        validator.validatePayloadSize(envelope);
    } catch (err) {
        if (err instanceof ValidationError) {
            return { dispatched: false, validationError: err };
        }
        throw err;
    }
    const { service, action, ...data } = envelope;
    if (service !== 'pipeline') {
        // Sanity — validator only whitelists known services, so the
        // dispatcher never sees a foreign service here. Defensive check
        // so a refactor that broadens the whitelist doesn't silently
        // route to the wrong handler.
        return { dispatched: false, reason: 'WRONG_SERVICE' };
    }
    await svc.handleAction(clientId, action, data);
    return { dispatched: true, action, data };
}

function framesTo(messageRouter, clientId, predicate = () => true) {
    return messageRouter.sent
        .filter((s) => s.clientId === clientId)
        .map((s) => s.message)
        .filter(predicate);
}

// ─── 1. happy path — validated + auth-checked + dispatched ─────────────────────

describe('PipelineWsRouter integration — happy path', () => {
    test('valid trigger envelope is validated, authed via getClientData, dispatched to platform-api bridge, audited', async () => {
        const { svc, messageRouter, platformApi, auditLog } = makeService({
            userMap: { 'c-alice': 'alice' },
        });
        const validator = new MessageValidator();

        const envelope = {
            service: 'pipeline',
            action: 'trigger',
            pipelineId: 'pipe-happy',
            triggerPayload: { source: 'integration' },
            correlationId: 'cor-happy',
        };

        const result = await dispatchToPipeline(svc, validator, 'c-alice', envelope);

        // Validation passed → handler ran.
        expect(result.dispatched).toBe(true);
        expect(result.action).toBe('trigger');

        // Platform-api bridge called with the right pipelineId.
        expect(platformApi.trigger).toHaveBeenCalledTimes(1);
        expect(platformApi.calls.trigger[0].pipelineId).toBe('pipe-happy');

        // ACK frame back to the client.
        const acks = framesTo(messageRouter, 'c-alice',
            (m) => m.type === 'pipeline:ack' && m.action === 'trigger');
        expect(acks).toHaveLength(1);
        expect(acks[0].runId).toBe('mock-pa-run-1');
        expect(acks[0].correlationId).toBe('cor-happy');

        // Audit log captured the actor.
        await new Promise((r) => setImmediate(r));
        const entries = await auditLog.list({ resourceId: 'pipe-happy' });
        expect(entries.length).toBe(1);
        expect(entries[0].action).toBe('pipeline.trigger');
        expect(entries[0].actorUserId).toBe('alice');
        expect(entries[0].runId).toBe('mock-pa-run-1');
    });
});

// ─── 2. missing auth — no userContext on the client ────────────────────────────

describe('PipelineWsRouter integration — missing auth', () => {
    test('trigger from an unauthed client still routes, audit actor falls back to "anonymous"', async () => {
        // No entry in userMap for 'c-ghost' → getClientData returns null →
        // _resolveUserId returns null → AuditLog records actor as 'anonymous'.
        const { svc, messageRouter, platformApi, auditLog } = makeService({
            userMap: {}, // empty — no client → user mapping
        });
        const validator = new MessageValidator();

        const envelope = {
            service: 'pipeline',
            action: 'trigger',
            pipelineId: 'pipe-noauth',
            triggerPayload: {},
            correlationId: 'cor-noauth',
        };

        const result = await dispatchToPipeline(svc, validator, 'c-ghost', envelope);
        expect(result.dispatched).toBe(true);

        // Trigger still flowed through — the gateway does not block
        // unauthed clients at this layer (auth is enforced earlier at
        // the WS handshake by auth-middleware). This test pins the
        // CURRENT contract — if a future change introduces a "deny if
        // no userId" branch in handleTrigger, this test must be
        // updated and the change documented.
        expect(platformApi.trigger).toHaveBeenCalledTimes(1);

        // Ack still delivered.
        const acks = framesTo(messageRouter, 'c-ghost',
            (m) => m.type === 'pipeline:ack' && m.action === 'trigger');
        expect(acks).toHaveLength(1);

        // Audit actor is the documented 'anonymous' fallback (see
        // pipeline-service.ts _audit — uses actorUserId || 'anonymous').
        await new Promise((r) => setImmediate(r));
        const entries = await auditLog.list({ resourceId: 'pipe-noauth' });
        expect(entries.length).toBe(1);
        expect(entries[0].actorUserId).toBe('anonymous');
    });
});

// ─── 3. malformed payload — validator rejects before dispatch ──────────────────

describe('PipelineWsRouter integration — malformed payload', () => {
    test('envelope missing the "action" field is rejected by MessageValidator and never reaches PipelineService', async () => {
        const { svc, platformApi } = makeService({ userMap: { 'c-alice': 'alice' } });
        const validator = new MessageValidator();

        // Spy on handleAction to prove it was never called.
        const handleActionSpy = jest.spyOn(svc, 'handleAction');

        const envelope = {
            service: 'pipeline',
            // action: missing
            pipelineId: 'pipe-malformed',
        };

        const result = await dispatchToPipeline(svc, validator, 'c-alice', envelope);
        expect(result.dispatched).toBe(false);
        expect(result.validationError).toBeInstanceOf(ValidationError);
        expect(result.validationError.code).toBe('INVALID_MESSAGE_STRUCTURE');

        // Neither the dispatcher nor the platform-api bridge saw the frame.
        expect(handleActionSpy).not.toHaveBeenCalled();
        expect(platformApi.trigger).not.toHaveBeenCalled();
    });

    test('envelope with non-string action is rejected (type-shape guard)', async () => {
        const { svc, platformApi } = makeService({ userMap: { 'c-alice': 'alice' } });
        const validator = new MessageValidator();
        const handleActionSpy = jest.spyOn(svc, 'handleAction');

        const envelope = {
            service: 'pipeline',
            action: { not: 'a string' },
            pipelineId: 'pipe-bad-action',
        };

        const result = await dispatchToPipeline(svc, validator, 'c-alice', envelope);
        expect(result.dispatched).toBe(false);
        expect(result.validationError).toBeInstanceOf(ValidationError);
        expect(handleActionSpy).not.toHaveBeenCalled();
        expect(platformApi.trigger).not.toHaveBeenCalled();
    });

    test('valid envelope shape but unknown action surfaces a structured error frame from PipelineService', async () => {
        // Validator passes (service + action are both well-formed strings)
        // but PipelineService.handleAction's default branch emits an error
        // frame for unknown actions. This pins the second layer of defense
        // for the dispatch path — validator + handler each guard a different
        // class of bad input.
        const { svc, messageRouter, platformApi } = makeService({
            userMap: { 'c-alice': 'alice' },
        });
        const validator = new MessageValidator();

        const envelope = {
            service: 'pipeline',
            action: 'definitely-not-a-real-action',
        };

        const result = await dispatchToPipeline(svc, validator, 'c-alice', envelope);
        expect(result.dispatched).toBe(true); // validator OK

        const errs = framesTo(messageRouter, 'c-alice',
            (m) => m.type === 'error' || (typeof m.error === 'string'));
        expect(errs.length).toBeGreaterThanOrEqual(1);
        expect(platformApi.trigger).not.toHaveBeenCalled();
    });
});
