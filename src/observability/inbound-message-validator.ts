// src/observability/inbound-message-validator.ts
//
// E4 inbound WS message type validation.
//
// Validates the `service` field of inbound client WS messages against the
// event-catalog registry. Inbound client messages use { service, action }
// routing; the `service` value (e.g. "chat", "presence") maps directly to
// the declared WS frame type names in the catalog.
//
// Mode is controlled by the EVENT_CATALOG_INBOUND_VALIDATION env var:
//   warn    (default) — unknown service logs a warning, message proceeds
//   enforce           — unknown service returns false; caller rejects + sends error
//   off               — validation disabled entirely
//
// The validator is a pure function factory — no class, no state, no I/O.
// Wire it once at startup (or at attachEventCatalog time) and call the
// returned predicate per inbound message.

export type ValidationMode = 'warn' | 'enforce' | 'off';

/**
 * Resolve the inbound validation mode from the environment.
 *
 * @param env - defaults to process.env
 */
export function resolveInboundValidationMode(
    env: Record<string, string | undefined> = process.env,
): ValidationMode {
    const raw = env.EVENT_CATALOG_INBOUND_VALIDATION;
    if (!raw) return 'warn';
    const v = raw.trim().toLowerCase();
    if (v === 'off' || v === 'false' || v === '0') return 'off';
    if (v === 'enforce' || v === 'strict') return 'enforce';
    return 'warn';
}

/**
 * Build the inbound message type validator.
 *
 * @param knownTypes - Set of declared event/service names from the catalog
 *                     snapshot (null when catalog is unavailable).
 * @param mode       - 'warn' | 'enforce' | 'off'
 *
 * @returns A predicate `(messageType: string) => boolean`. Returns `true`
 *   when the message should be processed, `false` in enforce mode when the
 *   type is not registered. In warn mode always returns `true` (but logs
 *   unknown types). In off mode always returns `true`.
 */
export function createInboundMessageValidator(
    knownTypes: ReadonlySet<string> | null,
    mode: ValidationMode,
): (messageType: string) => boolean {
    // Off mode or no snapshot: no-op predicate.
    if (!knownTypes || mode === 'off') return () => true;

    return function validateInboundType(messageType: string): boolean {
        if (typeof messageType !== 'string' || messageType.length === 0) {
            // No type to check — let other validators handle it.
            return true;
        }

        if (knownTypes.has(messageType)) return true;

        // Unknown type.
        if (mode === 'enforce') {
            return false;
        }

        // warn mode — log and allow.
        // eslint-disable-next-line no-console
        console.warn(`[event-catalog] Unknown inbound WS message type: ${messageType}`);
        return true;
    };
}
