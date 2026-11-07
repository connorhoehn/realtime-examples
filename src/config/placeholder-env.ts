// src/config/placeholder-env.ts
//
// The production Helm overlays (k8s/helm/realtime-examples/values-eks-*,
// values-cell-*, values-multinode, values-production) ship the settings a
// real deploy must supply as `REPLACE_ME` placeholders (COGNITO_CLIENT_ID,
// ALLOWED_ORIGINS, ...). A placeholder that reaches a running gateway would
// fail quietly later (every token refused for the wrong audience, every
// browser origin refused), so the gateway refuses to start while any
// environment value still contains one, and says which variable.
// (aws-agentcore next-steps section 9, decision 10.)

export const ENV_PLACEHOLDER = 'REPLACE_ME';

/** The names of variables whose value contains the placeholder, sorted. */
export function placeholderEnvVars(env: Record<string, string | undefined> = process.env): string[] {
    return Object.keys(env)
        .filter((name) => typeof env[name] === 'string' && (env[name] as string).includes(ENV_PLACEHOLDER))
        .sort();
}

/** Null when no value holds the placeholder; otherwise the refusal message. */
export function placeholderEnvDenial(env: Record<string, string | undefined> = process.env): string | null {
    const names = placeholderEnvVars(env);
    if (names.length === 0) return null;
    const list = names.join(', ');
    return `Refusing to start: ${list} ${names.length === 1 ? 'still holds' : 'still hold'} the placeholder "${ENV_PLACEHOLDER}". `
        + 'Set the real value in your Helm values overlay (k8s/helm/realtime-examples/values-*.yaml) or with --set gateway.env.<NAME>=...';
}

export function assertNoPlaceholderEnv(env: Record<string, string | undefined> = process.env): void {
    const denial = placeholderEnvDenial(env);
    if (denial) throw new Error(denial);
}
