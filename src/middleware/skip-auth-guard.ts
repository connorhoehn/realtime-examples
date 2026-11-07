// src/middleware/skip-auth-guard.ts
//
// Security review 2026-11-07, package 17: SKIP_AUTH turns off token
// verification — `?userId=` picks the identity and every socket is an admin.
// It used to be refused only when NODE_ENV=production, which made it allowed
// wherever NODE_ENV was simply unset (the Fargate task, the EKS overlays).
//
// It is now refused unless the process is EXPLICITLY in insecure development
// mode AND listens on loopback only, whatever NODE_ENV says:
//
//   SKIP_AUTH=true                                 refused
//   + INSECURE_DEV_MODE=true                       refused (not loopback)
//   + INSECURE_DEV_MODE=true + BIND_HOST=127.0.0.1 allowed
//   + NODE_ENV=production                          always refused
//
// A container dev stack (Tilt / kind, docker compose) cannot listen on
// loopback — kubelet probes and sibling pods reach the pod IP — so it may set
// a second, equally explicit INSECURE_DEV_MODE_ALLOW_NETWORK_BIND=true. Only
// the Tilt overlay and the local compose file set it.

/**
 * The address the HTTP server listens on: BIND_HOST; undefined = every
 * interface. HOST is deliberately not read — shells and platforms set it to a
 * hostname, which is not a bind decision.
 */
export function resolveBindHost(env: Record<string, string | undefined> = process.env): string | undefined {
    const raw = (env.BIND_HOST ?? '').trim();
    return raw === '' ? undefined : raw;
}

export function isLoopbackHost(host: string | undefined | null): boolean {
    if (!host) return false;
    const h = host.trim().replace(/^\[|\]$/g, '').toLowerCase();
    if (h === 'localhost' || h === '::1') return true;
    return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** Null when the process may start; otherwise why it may not. */
export function skipAuthStartupDenial(env: Record<string, string | undefined> = process.env): string | null {
    if (env.SKIP_AUTH !== 'true') return null;
    if (env.NODE_ENV === 'production') {
        return 'SKIP_AUTH=true is not allowed in production (NODE_ENV=production)';
    }
    if (env.INSECURE_DEV_MODE !== 'true') {
        return 'SKIP_AUTH=true requires INSECURE_DEV_MODE=true (local development only)';
    }
    const host = resolveBindHost(env);
    if (!isLoopbackHost(host) && env.INSECURE_DEV_MODE_ALLOW_NETWORK_BIND !== 'true') {
        return `SKIP_AUTH=true requires a loopback bind (BIND_HOST=127.0.0.1); the server would listen on ${host ?? 'every interface'}`;
    }
    return null;
}

export function assertSkipAuthAllowed(env: Record<string, string | undefined> = process.env): void {
    const denial = skipAuthStartupDenial(env);
    if (denial) throw new Error(`Refusing to start: ${denial}`);
}
