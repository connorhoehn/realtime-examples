// frontend/src/lib/call-sw.ts
//
// Service Worker bootstrap + Web Push subscription for call notifications.
// Activated by AppLayout on mount.
//
// Registration is idempotent — repeated calls return the same SW.
// Push subscription requires:
//   - VITE_WEB_PUSH_VAPID_PUBLIC_KEY  (env, prod-only)
//   - User Notification permission grant
//   - The user's auth token to POST the subscription to platform-api
//
// In dev / when VAPID key is missing, registers the SW for the
// tab-close keepalive only — push remains disabled.

const SW_URL = '/call-sw.js';

export interface CallSwHandle {
  /** True when SW is active. False if registration failed. */
  active: boolean;
  /** Send a tab-close end-session POST via the SW. Survives tab kill. */
  endSession: (endpoint: string, body: Record<string, unknown>) => void;
  /** Try to subscribe to Web Push. No-op if VAPID key unset or perm
   *  denied. Returns the subscription JSON on success. */
  subscribePush: (idToken: string) => Promise<PushSubscriptionJSON | null>;
}

let registration: ServiceWorkerRegistration | null = null;
let registerPromise: Promise<ServiceWorkerRegistration | null> | null = null;

async function register(): Promise<ServiceWorkerRegistration | null> {
  if (registration) return registration;
  if (registerPromise) return registerPromise;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  registerPromise = navigator.serviceWorker
    .register(SW_URL, { scope: '/' })
    .then((reg) => {
      registration = reg;
      return reg;
    })
    .catch((err) => {
      console.warn('[call-sw] register failed', err);
      return null;
    });
  return registerPromise;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function initCallSw(): Promise<CallSwHandle> {
  const reg = await register();
  return {
    active: reg !== null,
    endSession(endpoint, body) {
      if (!navigator.serviceWorker?.controller) return;
      try {
        navigator.serviceWorker.controller.postMessage({
          type: 'end-session',
          endpoint,
          body,
        });
      } catch (_) { /* */ }
    },
    async subscribePush(idToken: string) {
      if (!reg) return null;
      const vapid = (import.meta.env as Record<string, string | undefined>).VITE_WEB_PUSH_VAPID_PUBLIC_KEY;
      if (!vapid) return null;
      if (typeof Notification === 'undefined') return null;
      let perm = Notification.permission;
      if (perm === 'default') {
        try { perm = await Notification.requestPermission(); } catch (_) { /* */ }
      }
      if (perm !== 'granted') return null;
      try {
        const existing = await reg.pushManager.getSubscription();
        let sub = existing;
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(vapid) as unknown as BufferSource,
          });
        }
        const subJson = sub.toJSON();
        // Best-effort register the subscription with the gateway.
        // The endpoint persists it server-side so push-notify can
        // route incoming-call events to this user's devices.
        const apiBase = (import.meta.env as Record<string, string | undefined>).VITE_PLATFORM_API_URL ?? '/api';
        await fetch(`${apiBase}/api/push/subscriptions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ subscription: subJson, kind: 'call' }),
        }).catch(() => { /* server may not have the endpoint yet */ });
        return subJson;
      } catch (e) {
        console.warn('[call-sw] push subscribe failed', e);
        return null;
      }
    },
  };
}
