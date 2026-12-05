/**
 * push.ts — waking a closed device.
 *
 * The mailbox holds one Web Push subscription per device and sends a small,
 * generic, encrypted ping when an item lands for a device that has no live
 * line open. Nothing about the item travels in the push: the title and body
 * stored beside the subscription are the whole message, and the service
 * worker turns them into "open the app, the truth is in the mailbox".
 *
 * The browser decides whether any of this exists. iOS only pushes for an
 * installed PWA, Firefox can be told no, some networks block the push
 * services outright — so every step here degrades to "the live line and the
 * pull loop are still there" without a word of complaint.
 */
import { b64u } from './seal';
import type { CircleClient } from './api';

export type PushSupport = 'yes' | 'no-push-api' | 'no-permission' | 'no-sw' | 'no-key' | 'no-subscribe';

/** What this browser can do, before anyone is asked anything. */
export async function pushSupport(): Promise<PushSupport> {
  if (typeof window === 'undefined') return 'no-push-api';
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'no-push-api';
  if (typeof Notification === 'undefined' || Notification.permission === 'denied') return 'no-permission';
  return 'yes';
}

function urlB64ToBytes(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Ask permission (the caller must invoke this from a user gesture), subscribe
 * with the circle's VAPID key and hand the subscription to the mailbox.
 *
 * `vapidKey` is the public key the server publishes in its capabilities; it
 * is not a secret — it is how the push service proves the pings come from us.
 *
 * The stored title/body are deliberately generic: the mailbox never learns
 * what any item contains, and neither does the push service. The item itself
 * arrives the moment the app opens and pulls.
 */
export async function enablePush(
  client: CircleClient,
  circleId: string,
  vapidKey: string,
  text: { title: string; body: string },
): Promise<PushSupport> {
  if ((await pushSupport()) !== 'yes') return pushSupport();
  const permission = await Notification.requestPermission().catch(() => 'denied');
  if (permission !== 'granted') return 'no-permission';
  // navigator.serviceWorker.ready PENDS FOREVER where no worker is active —
  // every dev session, every test browser, every failed registration. A
  // bounded race keeps the production behavior (a just-registered worker
  // still gets its subscription) without ever imprisoning the caller.
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
  ]).catch(() => null);
  if (!registration?.pushManager) return 'no-sw';
  let subscription: PushSubscription | null = null;
  try {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlB64ToBytes(vapidKey) as BufferSource,
    });
  } catch {
    return 'no-subscribe';
  }
  if (!subscription) return 'no-subscribe';
  const key = subscription.getKey('p256dh');
  const auth = subscription.getKey('auth');
  if (!key || !auth) return 'no-subscribe';
  await client.putPush(circleId, {
    endpoint: subscription.endpoint,
    p256dh: b64u(new Uint8Array(key)),
    auth: b64u(new Uint8Array(auth)),
    title: text.title.slice(0, 80),
    body: text.body.slice(0, 160),
  });
  return 'yes';
}

/** Stop the server waking this device — e.g. when leaving the circle. */
export async function disablePush(client: CircleClient, circleId: string): Promise<void> {
  await client.deletePush(circleId).catch(() => {});
  try {
    // getRegistration(), never .ready: ready pends forever where no worker
    // is active, and an unlink must not hang on a browser that has none.
    const registration = await navigator.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    await subscription?.unsubscribe().catch(() => {});
  } catch {
    // No service worker, or the browser already forgot: both are done states.
  }
}

/** True when this browser currently holds a push subscription. */
export async function pushActive(): Promise<boolean> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    return !!(await registration?.pushManager?.getSubscription());
  } catch {
    return false;
  }
}
