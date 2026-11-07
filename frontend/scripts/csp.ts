// Content-Security-Policy for the production build (fix package 20).
//
// Injected into index.html at BUILD time only: the dev server needs inline
// scripts for HMR, so the dev page carries no policy. connect-src is derived
// from the same VITE_ variables the code reads, so the policy and the app
// cannot drift apart. See frontend/README.md "Content Security Policy".

const URL_VARS = [
  'VITE_WS_URL',
  'VITE_PLATFORM_API_URL',
  'VITE_SOCIAL_API_URL',
  'VITE_VIDEO_ENDPOINT',
  'VITE_CELL_RESOLVER_URL',
];

function originOf(raw: string): string | null {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null; // empty or relative: covered by 'self'
  }
}

export function connectSources(env: Record<string, string>): string[] {
  const out = new Set<string>(["'self'"]);
  for (const name of URL_VARS) {
    const origin = originOf(env[name] ?? '');
    if (!origin) continue;
    out.add(origin);
    // The same host usually serves the socket twin of an http endpoint.
    if (origin.startsWith('http://')) out.add(origin.replace('http://', 'ws://'));
    if (origin.startsWith('https://')) out.add(origin.replace('https://', 'wss://'));
  }
  // Cognito sign-in (amazon-cognito-identity-js) talks to the regional IdP.
  const region = (env.VITE_COGNITO_USER_POOL_ID ?? '').split('_')[0];
  if (region) out.add(`https://cognito-idp.${region}.amazonaws.com`);
  // Origins only known at runtime (the realtime-token response's LVS/IVS
  // hosts): list them space- or comma-separated.
  for (const extra of (env.VITE_CSP_EXTRA_CONNECT ?? '').split(/[\s,]+/).filter(Boolean)) {
    out.add(extra);
  }
  return [...out];
}

export function buildCsp(env: Record<string, string>): string {
  return [
    "default-src 'self'",
    // 'wasm-unsafe-eval': the bundled MediaPipe effects (public/media-effects).
    "script-src 'self' 'wasm-unsafe-eval'",
    // Inline style props remain across the app and the component library.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    `connect-src ${connectSources(env).join(' ')}`,
  ].join('; ');
}
