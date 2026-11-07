// frontend/src/hooks/useAuth.ts
//
// Cognito USER_PASSWORD_AUTH hook.
// Manages the full auth lifecycle: session restore, sign-in, sign-up, sign-out.
// Phase 13-01: adds proactive token refresh and multi-tab session sync.

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { resolveDevIdentityOverride } from '../utils/devIdentityLink';
import {
  CognitoUserPool,
  CognitoUser,
  AuthenticationDetails,
  CognitoUserAttribute,
  CognitoRefreshToken,
  type CognitoUserSession,
} from 'amazon-cognito-identity-js';

// ---------------------------------------------------------------------------
// Token storage
// ---------------------------------------------------------------------------
//
// Security review 2026-11-07, package 17: the Cognito ID token is the
// gateway's bearer. It used to sit in localStorage (readable by any script on
// the origin, kept after the tab closed) and was rebroadcast to every tab on
// each refresh. It now lives in React state, and the Cognito SDK's own copy
// goes to this tab's sessionStorage — enough to survive a reload, gone with
// the tab. A new tab signs in through the refresh token instead of being
// handed another tab's ID token.
//
// The REFRESH token stays in localStorage for now (cross-tab sign-in depends
// on it). TODO(package 17 follow-up): move it to an httpOnly cookie held by a
// BFF, as the portal does, and drop it from script-readable storage entirely.

/** Legacy key: an older build kept the ID token here. Only ever removed now. */
const STORAGE_ID_TOKEN = 'auth_id_token';
const STORAGE_REFRESH_TOKEN = 'auth_refresh_token';
const STORAGE_EMAIL = 'auth_email';

function isSessionScopedCognitoKey(key: string): boolean {
  return key.endsWith('.idToken') || key.endsWith('.accessToken');
}

/**
 * Storage handed to the Cognito SDK: ID and access tokens per tab
 * (sessionStorage), everything else (refresh token, last user, clock drift)
 * where it always was (localStorage).
 */
export const cognitoTokenStorage = {
  setItem(key: string, value: string): void {
    (isSessionScopedCognitoKey(key) ? sessionStorage : localStorage).setItem(key, value);
  },
  getItem(key: string): string | null {
    return (isSessionScopedCognitoKey(key) ? sessionStorage : localStorage).getItem(key);
  },
  removeItem(key: string): void {
    (isSessionScopedCognitoKey(key) ? sessionStorage : localStorage).removeItem(key);
  },
  clear(): void {
    for (const store of [sessionStorage, localStorage]) {
      for (let i = store.length - 1; i >= 0; i--) {
        const key = store.key(i);
        if (key && key.startsWith('CognitoIdentityServiceProvider.')) store.removeItem(key);
      }
    }
  },
};

// ---------------------------------------------------------------------------
// Exported interfaces
// ---------------------------------------------------------------------------

export interface AuthState {
  status: 'loading' | 'unauthenticated' | 'authenticated';
  idToken: string | null;   // Cognito ID token — pass this to useWebSocket as JWT
  email: string | null;
  error: string | null;
}

export interface UseAuthReturn extends AuthState {
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => void;
  /**
   * Force a token refresh now (vs waiting for the scheduled 2-min-before-
   * expiry timer). Returns the fresh ID token, or null if refresh failed
   * (which also triggers signOut). Callable by the WS layer when it sees
   * an `AUTH_TOKEN_EXPIRED` error frame from the gateway, by the page
   * visibilitychange handler when the tab returns from being backgrounded
   * across an expiry boundary (OS suspends setTimeout), and by the
   * `online` handler when the network returns after an outage.
   */
  refreshSession: () => Promise<string | null>;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

// Only sign-out crosses tabs. Tokens never do (package 17).
type AuthBroadcastEvent = { type: 'SIGNED_OUT' };

// ---------------------------------------------------------------------------
// Helper: schedule a silent token refresh 2 minutes before expiry
// ---------------------------------------------------------------------------

function scheduleTokenRefresh(
  idToken: string,
  onRefresh: () => void
): ReturnType<typeof setTimeout> | null {
  try {
    const payload = JSON.parse(
      atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
    );
    const expiresInMs = payload.exp * 1000 - Date.now();
    const refreshInMs = expiresInMs - 2 * 60 * 1000; // 2 min early
    if (refreshInMs <= 0) {
      onRefresh();
      return null;
    }
    return setTimeout(onRefresh, refreshInMs);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

// Development builds only: Vite replaces import.meta.env.DEV with false in a
// production bundle, so a production build never mints dev tokens even when
// VITE_DEV_BYPASS_AUTH is set (security review follow-up).
const DEV_BYPASS = import.meta.env.DEV === true && import.meta.env.VITE_DEV_BYPASS_AUTH === 'true';

// Each browser tab gets a unique dev identity (persisted in sessionStorage).
const DEV_NAMES = [
  { first: 'Alice', last: 'Chen' },
  { first: 'Bob', last: 'Martinez' },
  { first: 'Carol', last: 'Johnson' },
  // `dev-connor` is the owner the Active Now scenario seeds work for; without
  // an entry here `?as=connor` fell back to a random identity and the grant
  // pointed at nobody the app could sign in as.
  { first: 'Connor', last: 'Hoehn' },
  { first: 'Dave', last: 'Williams' },
  { first: 'Eve', last: 'Thompson' },
  { first: 'Frank', last: 'Davis' },
  { first: 'Grace', last: 'Wilson' },
  { first: 'Hank', last: 'Anderson' },
];
// Deterministic dev identity, PER TAB. Stored in sessionStorage so each
// browser tab keeps its own identity across reloads but doesn't leak
// across tabs (localStorage would share identity between every tab in a
// browser profile, defeating multi-user dev testing).
//
// Selection order:
//   1. `?as=<first>` URL param (e.g. ?as=hank) — wins, persists to this
//      tab's sessionStorage so subsequent reloads stay on the same user.
//      The URL itself can be cleaned up by router redirects — fine,
//      sessionStorage holds the identity.
//   2. sessionStorage `dev_identity` — previously-chosen identity for
//      this specific tab.
//   3. Random pick from DEV_NAMES — only on a fresh tab with no prior
//      selection and no ?as= override.
//
// Suffix is dropped entirely — `userId = 'dev-' + first.toLowerCase()`.
// No randomness in the sub so the gateway-side userContext.userId is
// stable across reconnects and matches what presence broadcasts.
function getDevIdentity(): { token: string; email: string } {
  const KEY = 'dev_identity';

  // One-time migration: an earlier version wrote dev_identity to
  // localStorage, which leaked the same identity across every tab in a
  // browser profile. Purge any stale entry so the new sessionStorage
  // path takes effect on first reload.
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }

  // 1) URL ?as= override (use `/?as=hank`, `/?as=alice`, etc. when you
  //    want to spawn a new tab as a specific user — handy for opening
  //    two browser tabs as two different users in dev).
  //    `?as=frank` and `?as=dev-frank` (the id the app shows) are the same
  //    person (`resolveDevIdentityOverride`). A value that names nobody is
  //    NOT silently someone else: the tab keeps its identity and the app
  //    shows a notice naming the value and who the tab is
  //    (`getDevIdentityOverrideIssue`, rendered by AppLayout).
  const params = new URLSearchParams(window.location.search);
  const override = resolveDevIdentityOverride(params.get('as'), DEV_NAMES.map((n) => n.first));
  if (override?.kind === 'named') {
    const match = DEV_NAMES.find((n) => n.first === override.first)!;
    const id = mintDevIdentity(match.first, match.last);
    sessionStorage.setItem(KEY, JSON.stringify(id));
    return id;
  }
  if (override?.kind === 'e2e') {
    // e2e ISOLATED identities: `?as=e2e-<base>-<nonce>` mints a synthetic
    // per-run subject (`dev-e2e-<base>-<nonce>`) while keeping the BASE
    // persona's friendly display name — so multi-user specs still render
    // "Hank Anderson" on tiles, but their recordings / presence rows /
    // rate-limit buckets never collide with the eight shared dev
    // identities a human uses in this browser. Test artifacts (e.g. call
    // recordings, which are participant-gated) therefore stay invisible
    // to real dev users. Dev-bypass-only code path, like everything here.
    const base = DEV_NAMES.find((n) => n.first === override.base);
    const id = mintDevIdentitySub(override.sub, base?.first ?? 'E2E', base?.last ?? 'Tester');
    sessionStorage.setItem(KEY, JSON.stringify(id));
    return id;
  }
  if (override?.kind === 'unknown') unknownDevOverride = override.requested;

  // 2) Previously-stored identity for THIS tab (sessionStorage).
  const stored = sessionStorage.getItem(KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as { token: string; email: string };
      if (parsed.token && parsed.email) return parsed;
    } catch { /* fall through */ }
  }

  // 3) First-time random pick. Persist in sessionStorage so reloads
  //    keep the same identity for THIS tab.
  const idx = Math.floor(Math.random() * DEV_NAMES.length);
  const { first, last } = DEV_NAMES[idx];
  const id = mintDevIdentity(first, last);
  sessionStorage.setItem(KEY, JSON.stringify(id));
  return id;
}

// The `?as=` value this tab was opened with that named nobody, if any.
let unknownDevOverride: string | null = null;

export interface DevIdentityOverrideIssue {
  /** The `?as=` value as it was in the URL. */
  requested: string;
  /** Who the tab is instead. */
  resolvedEmail: string;
  /** The spellings that would have worked. */
  knownNames: string[];
}

/**
 * Non-null when the URL's `?as=` named nobody and the tab kept (or picked)
 * another identity. Dev bypass only; null in every other mode.
 */
export function getDevIdentityOverrideIssue(): DevIdentityOverrideIssue | null {
  if (!DEV_BYPASS || !DEV_IDENTITY || unknownDevOverride === null) return null;
  return { requested: unknownDevOverride, resolvedEmail: DEV_IDENTITY.email, knownNames: DEV_NAMES.map((n) => n.first.toLowerCase()) };
}

function mintDevIdentity(first: string, last: string): { token: string; email: string } {
  return mintDevIdentitySub(`dev-${first.toLowerCase()}`, first, last);
}

function mintDevIdentitySub(
  sub: string,
  first: string,
  last: string,
): { token: string; email: string } {
  const email = `${first.toLowerCase()}.${last.toLowerCase()}@local.dev`;
  // Tenant-aware local APIs require the same organization claim as production
  // JWTs. Isolated browser runs can choose a namespace without changing the
  // stable per-person development subject.
  const organizationId = import.meta.env.VITE_DEV_ORGANIZATION_ID || 'dev-org';
  const payload = btoa(JSON.stringify({
    sub,
    email,
    given_name: first,
    family_name: last,
    org_id: organizationId,
    exp: 9999999999,
  })).replace(/=/g, '');
  const token = `eyJhbGciOiJub25lIn0.${payload}.dev`;
  return { token, email };
}

const DEV_IDENTITY = DEV_BYPASS ? getDevIdentity() : null;

export function useAuth(): UseAuthReturn {
  const [state, setState] = useState<AuthState>({
    status: DEV_BYPASS ? 'authenticated' : 'loading',
    idToken: DEV_BYPASS ? DEV_IDENTITY!.token : null,
    email: DEV_BYPASS ? DEV_IDENTITY!.email : null,
    error: null,
  });

  // Create a stable userPool instance for the lifetime of this hook instance
  const userPool = useMemo(
    () => {
      if (DEV_BYPASS) return null as unknown as InstanceType<typeof CognitoUserPool>;
      return new CognitoUserPool({
        UserPoolId: (import.meta.env as Record<string, string>).VITE_COGNITO_USER_POOL_ID ?? '',
        ClientId: (import.meta.env as Record<string, string>).VITE_COGNITO_CLIENT_ID ?? '',
        Storage: cognitoTokenStorage,
      });
    },
    []
  );

  // Refs for timer and BroadcastChannel
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const broadcastChannel = useRef<BroadcastChannel | null>(null);
  // The live ID token for the visibility/online expiry check (it used to be
  // read back from localStorage).
  const idTokenRef = useRef<string | null>(state.idToken);
  useEffect(() => { idTokenRef.current = state.idToken; }, [state.idToken]);

  // ── SIGN OUT ───────────────────────────────────────────────────────────
  // Defined early so it can be referenced by doRefresh

  const signOut = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    userPool?.getCurrentUser()?.signOut();
    localStorage.removeItem(STORAGE_ID_TOKEN);
    localStorage.removeItem(STORAGE_REFRESH_TOKEN);
    localStorage.removeItem(STORAGE_EMAIL);
    broadcastChannel.current?.postMessage({ type: 'SIGNED_OUT' });
    setState({
      status: 'unauthenticated',
      idToken: null,
      email: null,
      error: null,
    });
  }, [userPool]);

  // ── TOKEN REFRESH ──────────────────────────────────────────────────────
  // Use a ref so the callback can reference itself (scheduleTokenRefresh
  // passes doRefresh as a callback) without violating the "accessed before
  // declaration" rule.
  const doRefreshRef = useRef<() => Promise<string | null>>(async () => null);

  // De-dup concurrent refresh calls — multiple triggers (scheduled timer +
  // visibilitychange + WS auth-error + online event) can all race for a
  // refresh at the same moment after a backgrounded tab returns. Without
  // this they'd all hit Cognito in parallel and the broadcast channel
  // would emit 3-4 TOKEN_REFRESHED messages back-to-back.
  const inFlightRefresh = useRef<Promise<string | null> | null>(null);

  const doRefresh = useCallback((): Promise<string | null> => {
    if (inFlightRefresh.current) return inFlightRefresh.current;

    const promise = new Promise<string | null>((resolve) => {
      const storedToken = localStorage.getItem(STORAGE_REFRESH_TOKEN);
      if (!storedToken) {
        signOut();
        setState((prev) => ({
          ...prev,
          status: 'unauthenticated',
          error: 'Your session has expired. Please sign in again.',
        }));
        resolve(null);
        return;
      }

      const cognitoUser = userPool.getCurrentUser();
      if (!cognitoUser) {
        signOut();
        setState((prev) => ({
          ...prev,
          status: 'unauthenticated',
          error: 'Your session has expired. Please sign in again.',
        }));
        resolve(null);
        return;
      }

      const refreshToken = new CognitoRefreshToken({ RefreshToken: storedToken });
      cognitoUser.refreshSession(refreshToken, (err: Error | null, session: CognitoUserSession | null) => {
        if (err || !session) {
          signOut();
          setState((prev) => ({
            ...prev,
            status: 'unauthenticated',
            error: 'Your session has expired. Please sign in again.',
          }));
          resolve(null);
          return;
        }
        const newIdToken = session.getIdToken().getJwtToken();
        const newRefreshToken = session.getRefreshToken().getToken();
        // Package 17: the ID token stays in memory and is not sent to other
        // tabs; each tab refreshes for itself. Refresh token: see the top.
        localStorage.setItem(STORAGE_REFRESH_TOKEN, newRefreshToken);
        setState((prev) => ({
          ...prev,
          status: 'authenticated',
          idToken: newIdToken,
          email: prev.email ?? cognitoUser.getUsername(),
          error: null,
        }));
        // Re-schedule next refresh
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = scheduleTokenRefresh(newIdToken, () => { void doRefreshRef.current(); });
        resolve(newIdToken);
      });
    }).finally(() => {
      inFlightRefresh.current = null;
    });

    inFlightRefresh.current = promise;
    return promise;
  }, [userPool, signOut]);

  // Keep doRefreshRef in sync so scheduled callbacks call the latest version.
  useEffect(() => { doRefreshRef.current = doRefresh; }, [doRefresh]);

  // Public-facing wrapper. Skips work in dev-bypass mode (no Cognito).
  const refreshSession = useCallback(async (): Promise<string | null> => {
    if (DEV_BYPASS) return DEV_IDENTITY?.token ?? null;
    return doRefresh();
  }, [doRefresh]);

  // Recover from suspended timers: when the tab returns from being
  // backgrounded for longer than the refresh window, the scheduled
  // setTimeout may not have fired (browsers/OS throttle inactive tabs).
  // If the cached token is past—or near—its expiry by the time we get
  // focus back, force a refresh so the next WS reconnect uses a live JWT
  // (otherwise the WS retries 5× with a dead token and surfaces
  // RECONNECT_EXHAUSTED, which is invisible to the user mid-call).
  useEffect(() => {
    if (DEV_BYPASS) return;
    const checkAndRefresh = () => {
      const tok = idTokenRef.current;
      if (!tok) return;
      try {
        const payload = JSON.parse(
          atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
        ) as { exp?: number };
        if (typeof payload.exp !== 'number') return;
        const msRemaining = payload.exp * 1000 - Date.now();
        // If we're within the 2-min refresh window (or already past expiry),
        // refresh now. inFlightRefresh de-dups against a concurrent timer
        // refresh that may have just fired.
        if (msRemaining <= 2 * 60 * 1000) {
          void doRefreshRef.current();
        }
      } catch {
        /* malformed token — let the next WS error path handle it */
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkAndRefresh();
    };
    const onOnline = () => checkAndRefresh();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // Listen for the WS layer's auth-expired event (dispatched by useWebSocket
  // when the gateway sends an AUTH_TOKEN_EXPIRED / AUTH_FAILED error frame).
  // Without this, a token that expires mid-call leaves the FE retrying 5×
  // with the dead JWT and silently giving up — the user sees "Disconnected"
  // with no explanation and no auto-recovery.
  useEffect(() => {
    if (DEV_BYPASS) return;
    const onAuthExpired = () => { void doRefreshRef.current(); };
    window.addEventListener('websocket:auth-expired', onAuthExpired);
    return () => window.removeEventListener('websocket:auth-expired', onAuthExpired);
  }, []);

  // ── BROADCAST CHANNEL ─────────────────────────────────────────────────

  useEffect(() => {
    const channel = new BroadcastChannel('auth');
    broadcastChannel.current = channel;

    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data as AuthBroadcastEvent;
      // A token arriving over the channel is ignored (package 17).
      if (msg?.type === 'SIGNED_OUT') {
        localStorage.removeItem(STORAGE_ID_TOKEN);
        localStorage.removeItem(STORAGE_REFRESH_TOKEN);
        localStorage.removeItem(STORAGE_EMAIL);
        setState({ status: 'unauthenticated', idToken: null, email: null, error: null });
      }
    };

    return () => {
      channel.close();
      broadcastChannel.current = null;
    };
  }, []);

  // ── SESSION RESTORE (on mount) ──────────────────────────────────────────

  useEffect(() => {
    if (DEV_BYPASS) return; // Skip session restore in dev bypass mode

    // An older build kept the ID token in localStorage; never leave it there.
    localStorage.removeItem(STORAGE_ID_TOKEN);

    const storedUser = userPool.getCurrentUser();

    if (!storedUser) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- session restore must set initial auth state synchronously
      setState({
        status: 'unauthenticated',
        idToken: null,
        email: null,
        error: null,
      });
      return;
    }

    storedUser.getSession((err: Error | null, session: CognitoUserSession | null) => {
      if (err && localStorage.getItem(STORAGE_REFRESH_TOKEN)) {
        // A new tab: the ID token lives in each tab's sessionStorage, so
        // there is none here yet. Sign in through the refresh token.
        void doRefresh();
        return;
      }
      if (err || !session || !session.isValid()) {
        setState({
          status: 'unauthenticated',
          idToken: null,
          email: null,
          error: null,
        });
      } else {
        const idToken = session.getIdToken().getJwtToken();
        const email = storedUser.getUsername();
        setState({
          status: 'authenticated',
          idToken,
          email,
          error: null,
        });
        // Schedule proactive refresh
        timerRef.current = scheduleTokenRefresh(idToken, () => { void doRefresh(); });
      }
    });

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── SIGN IN ────────────────────────────────────────────────────────────

  const signIn = useCallback(
    (email: string, password: string): Promise<void> => {
      return new Promise((resolve) => {
        const cognitoUser = new CognitoUser({ Username: email, Pool: userPool });
        const authDetails = new AuthenticationDetails({ Username: email, Password: password });

        cognitoUser.authenticateUser(authDetails, {
          onSuccess: (session: CognitoUserSession) => {
            const idToken = session.getIdToken().getJwtToken();
            const refreshToken = session.getRefreshToken().getToken();
            // Package 17: ID token in memory only; refresh token and email
            // stay in localStorage until the BFF-cookie follow-up.
            localStorage.removeItem(STORAGE_ID_TOKEN);
            localStorage.setItem(STORAGE_REFRESH_TOKEN, refreshToken);
            localStorage.setItem(STORAGE_EMAIL, email);
            setState({
              status: 'authenticated',
              idToken,
              email,
              error: null,
            });
            // Schedule proactive refresh
            timerRef.current = scheduleTokenRefresh(idToken, doRefresh);
            resolve();
          },
          onFailure: (err: Error) => {
            setState((prev) => ({
              ...prev,
              status: 'unauthenticated',
              idToken: null,
              error: err.message,
            }));
            resolve();
          },
          newPasswordRequired: () => {
            setState((prev) => ({
              ...prev,
              status: 'unauthenticated',
              idToken: null,
              error: 'Password change required — contact admin',
            }));
            resolve();
          },
        });
      });
    },
    [userPool, doRefresh]
  );

  // ── SIGN UP ────────────────────────────────────────────────────────────

  const signUp = useCallback(
    (email: string, password: string): Promise<void> => {
      return new Promise((resolve) => {
        const attributes = [new CognitoUserAttribute({ Name: 'email', Value: email })];

        userPool.signUp(email, password, attributes, [], (err) => {
          if (err) {
            setState((prev) => ({
              ...prev,
              status: 'unauthenticated',
              error: err.message,
            }));
            resolve();
            return;
          }
          // Auto-sign-in after successful signup
          signIn(email, password).then(resolve);
        });
      });
    },
    [userPool, signIn]
  );

  // ── RETURN ─────────────────────────────────────────────────────────────

  return {
    ...state,
    signIn,
    signUp,
    signOut,
    refreshSession,
  };
}
