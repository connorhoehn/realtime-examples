// frontend/src/hooks/useCallForwarding.ts
//
// Where a person's calls go: ring them, decline at once (do not disturb), or
// decline and point the caller at somebody else. Stored on the profile
// (`callForwarding`) so the contacts list can show it; APPLIED by the person's
// own client, which is the only party that knows it is busy — the gateway
// relays invites verbatim and has no opinion.

import { useCallback, useEffect, useState } from 'react';
import { PLATFORM_API_URL } from '../utils/platformApi';

export type ForwardingMode = 'off' | 'dnd' | 'forward';
export interface CallForwarding { mode: ForwardingMode; toUserId?: string }

const OFF: CallForwarding = { mode: 'off' };
const headers = (t: string) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${t}` });

/** Human label for a status chip. */
export function forwardingLabel(f: CallForwarding | undefined, nameOf: (id: string) => string): string | null {
  if (!f || f.mode === 'off') return null;
  if (f.mode === 'dnd') return 'Do not disturb';
  return f.toUserId ? `Forwarding to ${nameOf(f.toUserId)}` : 'Forwarding';
}

export function useCallForwarding(idToken: string | null, userId: string | null, displayName?: string | null): { forwarding: CallForwarding; loading: boolean; setForwarding: (next: CallForwarding) => Promise<void>; error: string | null } {
  const [forwarding, setState] = useState<CallForwarding>(OFF);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!idToken || !userId) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch(`${PLATFORM_API_URL}/api/profiles/${encodeURIComponent(userId)}`, { headers: headers(idToken) });
        if (!res.ok) return;
        const body = (await res.json()) as { callForwarding?: CallForwarding; profile?: { callForwarding?: CallForwarding } };
        const f = body.callForwarding ?? body.profile?.callForwarding;
        if (!cancelled && f && (f.mode === 'off' || f.mode === 'dnd' || f.mode === 'forward')) setState(f);
      } catch { /* status is best-effort on read */ } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [idToken, userId]);

  const setForwarding = useCallback(async (next: CallForwarding) => {
    if (!idToken) throw new Error('Not signed in.');
    setError(null);
    const put = () => fetch(`${PLATFORM_API_URL}/api/profiles`, { method: 'PUT', headers: headers(idToken), body: JSON.stringify({ callForwarding: next }) });
    let res = await put();
    if (res.status === 404) {
      // A rule needs a profile row to live on, and a person who never opened
      // their profile has none. Make the row, then save the rule.
      await fetch(`${PLATFORM_API_URL}/api/profiles`, { method: 'POST', headers: headers(idToken), body: JSON.stringify({ displayName: (displayName || userId || 'Someone').slice(0, 50), visibility: 'public' }) });
      res = await put();
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      const msg = body.error || body.message || `Could not update forwarding (${res.status})`;
      setError(msg);
      throw new Error(msg);
    }
    setState(next);
  }, [idToken, userId, displayName]);

  return { forwarding, loading, setForwarding, error };
}

export default useCallForwarding;
