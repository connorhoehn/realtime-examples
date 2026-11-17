// src/middleware/interview-guest.ts
//
// An interview's guest (a candidate with no account) is seated by the
// portal's own gateway only, after the lead admits them; that gateway also
// filters what the guest may read in the call's chat. This gateway knows
// nothing of an interview's seats or admission, so it seats no guest at all:
// the connection, every bearer-authenticated HTTP route and every channel
// rule refuse one (auth-middleware.ts, router-channel-access.ts,
// authz-middleware.ts).
//
// A guest is recognised by ANY ONE of these (default-closed):
//   - `sub` (or a user id) starting with `guest:`
//   - `role === 'interview-guest'` (or that role in a `roles` list)
//   - a `guest` claim that is an object

export const INTERVIEW_GUEST_ROLE = 'interview-guest';

/** The refusal every path gives; it names no interview, invite or person. */
export const GUEST_REFUSAL_MESSAGE = 'This gateway does not seat interview guests';

function isGuestUserId(value: unknown): boolean {
    return typeof value === 'string' && value.trim().toLowerCase().startsWith('guest:');
}

function hasGuestRole(claims: Record<string, unknown>): boolean {
    if (claims.role === INTERVIEW_GUEST_ROLE) return true;
    const roles = claims.roles;
    return Array.isArray(roles) && roles.some((r) => r === INTERVIEW_GUEST_ROLE);
}

/**
 * True when decoded token claims, or a bare user id, belong to an interview
 * guest. Pure: no I/O, no throw.
 */
export function isInterviewGuest(claimsOrUserId: unknown): boolean {
    if (typeof claimsOrUserId === 'string') return isGuestUserId(claimsOrUserId);
    if (!claimsOrUserId || typeof claimsOrUserId !== 'object') return false;
    const claims = claimsOrUserId as Record<string, unknown>;
    if (isGuestUserId(claims.sub)) return true;
    if (hasGuestRole(claims)) return true;
    const guest = claims.guest;
    return guest !== null && typeof guest === 'object';
}

/**
 * True when a gateway user context belongs to an interview guest: the
 * `guest` mark auth-middleware sets, or a guest user id or role on a context
 * built some other way.
 */
export function isGuestContext(userContext: unknown): boolean {
    if (!userContext || typeof userContext !== 'object') return false;
    const ctx = userContext as Record<string, unknown>;
    if (ctx.guest === true) return true;
    return isGuestUserId(ctx.userId) || isInterviewGuest(ctx);
}
