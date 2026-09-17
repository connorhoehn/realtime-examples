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
  updateProfile: (updates: Partial<ProfileItem>) => Promise<void>;
  viewProfile: (userId: string) => Promise<ProfileItem | null>;
}

// Satisfy the onMessage type used across social hooks (not used in this hook,
// but exported for re-use by sibling hooks).
export type OnMessageFn = (handler: (msg: GatewayMessage) => void) => () => void;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useSocialProfile({ idToken }: UseSocialProfileOptions): UseSocialProfileReturn {
  const [profile, setProfile] = useState<ProfileItem | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      return;
    }

    setLoading(true);
    setError(null);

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
      })
      .finally(() => {
        setLoading(false);
      });
  }, [idToken, baseUrl]);  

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

  const viewProfile = useCallback(async (userId: string): Promise<ProfileItem | null> => {
    if (!idToken) return null;
    try {
      const res = await fetch(`${baseUrl}/api/profiles/${userId}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new Error(`Failed to view profile (${res.status})`);
      return await res.json() as ProfileItem;
    } catch {
      return null;
    }
  }, [idToken, baseUrl]);  

  return { profile, loading, error, updateProfile, viewProfile };
}
