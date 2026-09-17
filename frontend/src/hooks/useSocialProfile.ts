// frontend/src/hooks/useSocialProfile.ts
//
// Social profile hook — fetches and updates the authenticated user's own
// profile, and provides viewProfile() for inspecting other users.
// All requests go to VITE_PLATFORM_API_URL with Authorization: Bearer idToken.

import { useState, useEffect, useCallback } from 'react';
import type { GatewayMessage } from '../types/gateway';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProfileItem {
  userId: string;
  displayName: string;
  bio?: string;
  avatarUrl?: string;
  /** Consent to record DM calls; a DM records only when both people have it on. */
  recordCalls?: boolean;
  visibility: 'public' | 'private';
  createdAt: string;
  updatedAt: string;
}

export interface UseSocialProfileOptions {
  idToken: string | null;
}

export interface UseSocialProfileReturn {
  profile: ProfileItem | null;
  loading: boolean;
  error: string | null;
  /**
   * Set when the initial LOAD failed — distinct from `profile === null`,
   * which on its own cannot tell "you have not made one yet" (a 404) from
   * "we could not find out" (anything else).
   */
  loadError: string | null;
  /** Try the load again. */
  reload: () => void;
  /**
   * Somebody else's profile.
   *
   * Four outcomes, not one nullable one: it exists, they have never made one,
   * they have hidden it, or we could not find out. They mean different things
   * to the person reading — "hasn't set one up" is not "chose to hide from
   * you", and neither is "the server is down" — and the old `null` for all
   * three left a caller no way to say which.
   */
  viewProfile: (userId: string) => Promise<ViewProfileResult>;
  updateProfile: (updates: Partial<ProfileItem>) => Promise<void>;
}

/** See `UseSocialProfileReturn.viewProfile`. */
export type ViewProfileResult =
  | { status: 'ok'; profile: ProfileItem }
  | { status: 'none' }
  | { status: 'private' }
  | { status: 'error' };

// Satisfy the onMessage type used across social hooks (not used in this hook,
// but exported for re-use by sibling hooks).
export type OnMessageFn = (handler: (msg: GatewayMessage) => void) => () => void;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useSocialProfile({ idToken }: UseSocialProfileOptions): UseSocialProfileReturn {
  const [profile, setProfile] = useState<ProfileItem | null>(null);
  /**
   * Starts TRUE when there is a token, because then a fetch is certain: the
   * mount effect below runs unconditionally and sets it.
   *
   * Starting false meant the first committed render said "not loading, no
   * profile" — which the page reads as "this account has never made one" and
   * answers with a blank edit form. The effect then set loading and the form
   * was thrown away again a frame later. A mount and unmount nobody asked
   * for, and a one-frame flash of the wrong view on every visit.
   */
  const [loading, setLoading] = useState(Boolean(idToken));
  const [error, setError] = useState<string | null>(null);
  /**
   * A LOAD that failed, kept apart from `error`.
   *
   * `profile === null` meant two different things: "you have not made one
   * yet" (a 404, the state every account starts in) and "we could not find
   * out". The page could not tell them apart, so it did what it does for a
   * new account and opened a blank edit form — presenting a transient 500 as
   * an invitation to fill your profile in from scratch. Saving from there
   * PUTs, so a server hiccup could overwrite a real bio and avatar with
   * blanks.
   */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Bumped by `reload()`; re-runs the mount fetch. */
  const [reloadNonce, setReloadNonce] = useState(0);

  const baseUrl = (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ?? '';

  // ---- Helpers --------------------------------------------------------------

  const authHeaders = useCallback((): Record<string, string> => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  }), [idToken]);

  // ---- On mount: fetch own profile -----------------------------------------

  useEffect(() => {
    if (!idToken || !baseUrl) return;

    let sub: string;
    try {
      const payload = JSON.parse(atob(idToken.split('.')[1]));
      sub = payload.sub as string;
    } catch {
      setError('Invalid token');
      setLoadError('Your sign-in could not be read. Sign in again to see your profile.');
      return;
    }

    setLoading(true);
    setError(null);
    setLoadError(null);

    fetch(`${baseUrl}/api/profiles/${sub}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    })
      .then(async (res) => {
        // 404 is not a failure — it is "you have not made one yet", which is
        // the state every account starts in. Reporting it as an error made
        // the page show a red message instead of the form that fixes it.
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`Failed to load profile (${res.status})`);
        return res.json() as Promise<ProfileItem>;
      })
      .then((data) => {
        setProfile(data);
      })
      .catch((err: Error) => {
        setError(err.message);
        // Read by the page, which must NOT offer a blank form on this path.
        setLoadError('Your profile could not be loaded. It has not been changed.');
      })
      .finally(() => {
        setLoading(false);
      });
  }, [idToken, baseUrl, reloadNonce]);  

  // ---- updateProfile -------------------------------------------------------

  // Update, or CREATE if there is nothing to update yet.
  //
  // platform-api splits the two verbs strictly: PUT /api/profiles 404s with
  // "Profile not found. Use POST to create." and POST 409s with "Profile
  // already exists. Use PUT to update." Nobody has a profile row until
  // something writes one, and no other surface in the app writes one — so a
  // PUT-only client meant the profile page was blank for every user and the
  // only control on it (Save) failed with a 404. Falling through to POST is
  // what makes the page usable from a cold account.
  const updateProfile = useCallback(async (updates: Partial<ProfileItem>): Promise<void> => {
    // Returning quietly here reported a save that never happened: the caller
    // awaited, got a clean resolve, and closed the form over an edit that was
    // never sent anywhere.
    if (!idToken) throw new Error('You are signed out. Sign in again to save your profile.');
    setLoading(true);
    setError(null);
    try {
      let res = await fetch(`${baseUrl}/api/profiles`, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify(updates),
      });
      if (res.status === 404) {
        res = await fetch(`${baseUrl}/api/profiles`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify(updates),
        });
      }
      // This message is rendered verbatim on the profile page, so it says what
      // happened and what to do — the status code trails it for a bug report.
      if (!res.ok) {
        throw new Error(
          res.status >= 500
            ? `Your profile could not be saved — the server had a problem. Try again in a moment. (${res.status})`
            : `Your profile could not be saved. (${res.status})`,
        );
      }
      const updated = await res.json() as ProfileItem;
      setProfile(updated);
    } catch (err) {
      setError((err as Error).message);
      // RETHROW. Swallowing it here made a failed save indistinguishable from a
      // successful one to the caller: `await updateProfile(...)` resolved, the
      // form closed, the card repainted from the unchanged server profile, and
      // the edit was gone with nothing on screen to say so. The `error` state
      // was set and nobody read it.
      throw err;
    } finally {
      setLoading(false);
    }
  }, [idToken, baseUrl, authHeaders]);

  // ---- viewProfile ---------------------------------------------------------

  const viewProfile = useCallback(async (userId: string): Promise<ViewProfileResult> => {
    if (!idToken) return { status: 'error' };
    try {
      const res = await fetch(`${baseUrl}/api/profiles/${userId}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      // Three different answers that used to collapse into one `null`.
      if (res.status === 404) return { status: 'none' };
      if (res.status === 403) return { status: 'private' };
      if (!res.ok) return { status: 'error' };
      return { status: 'ok', profile: await res.json() as ProfileItem };
    } catch {
      return { status: 'error' };
    }
  }, [idToken, baseUrl]);  

  const reload = useCallback(() => setReloadNonce((n) => n + 1), []);

  return { profile, loading, error, loadError, reload, updateProfile, viewProfile };
}
