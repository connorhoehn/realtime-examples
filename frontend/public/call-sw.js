// call-sw.js — Service Worker for incoming-call notifications + tab-close
// cleanup keepalive. Replaces sendBeacon (flaky on iOS).
//
// Two responsibilities:
//   1. Receive PushEvents (from the gateway's push-notify path), show
//      a notification with click-to-join, route activation back to the
//      app via clients.openWindow.
//   2. Receive `MessageEvent` from the page on tab-close (via
//      navigator.serviceWorker.controller.postMessage) and POST a
//      best-effort /sessions/:id/end. Survives the page being killed.

self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// W14 — handle push notifications. Payload shape (JSON):
//   { title, body, callId, lobbyName, callerName, openUrl }
self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (_) {}
  const title = payload.title || 'Incoming call';
  const body = payload.body || `${payload.callerName || 'Someone'} is calling`;
  const callId = payload.callId || '';
  const openUrl = payload.openUrl || `/?join=${encodeURIComponent(callId)}`;
  const opts = {
    body,
    icon: '/icon-192.png',
    badge: '/badge-72.png',
    tag: `call:${callId}`,
    requireInteraction: true,
    actions: [
      { action: 'join', title: 'Join' },
      { action: 'decline', title: 'Decline' },
    ],
    data: { openUrl, callId },
  };
  event.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  if (event.action === 'decline') {
    // Caller-side decline; the page will pick up the call.declined
    // event via the normal WS path once the user opens it. SW could
    // POST directly to the gateway here but that requires the user's
    // auth token; defer for now.
    return;
  }
  const targetUrl = data.openUrl || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((wins) => {
      for (const w of wins) {
        if (w.url.includes(self.location.origin) && 'focus' in w) {
          w.focus();
          w.postMessage({ type: 'call-join', callId: data.callId });
          return;
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});

// Tab-close keepalive — page posts { type:'end-session', sessionId,
// endpoint, body } and SW fires the POST. Works after the page is
// killed because the SW lifecycle is independent.
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type !== 'end-session') return;
  const { endpoint, body } = data;
  if (!endpoint) return;
  event.waitUntil(
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      keepalive: true,
    }).catch(() => { /* tab is gone; best effort */ }),
  );
});
