/**
 * Browser notifications for transfer completion — the wave-58 contract:
 * the tab can sit in the background while a transfer runs (wave 57 keeps it
 * at full speed there), and when the bytes finish the user hears about it
 * wherever they are. Three rules keep this honest:
 *
 * 1. Never interrupt a user who is already watching: notifications only fire
 *    while the document is hidden. A visible tab shows the bubble completing;
 *    a second signal would be noise.
 * 2. Never nag for permission: the ask happens once, inside the user gesture
 *    of the first send or accept, and the answer (including dismissal) is
 *    remembered forever. No banners, no repeated prompts.
 * 3. One notification per room at a time: a shared tag replaces the previous
 *    one, so a burst of completions leaves exactly one current message.
 *
 * The module is lazy-only: the emission side lives in the lazy transfer wire
 * (a CustomEvent on window, payload-free beyond kind+name), and the listening
 * side is initialised from the room UI with the React-bound `t`, so the entry
 * chunk carries none of this.
 */

export type TransferNoticeKind = 'sent' | 'received' | 'failed';

interface TransferNotice {
  kind: TransferNoticeKind;
  name?: string;
  transferId?: string;
}

import type { MsgKey } from './messages/types';

type Translate = (key: MsgKey, params?: Record<string, string | number>) => string;

const TRANSFER_NOTICE_EVENT = 'sharetexts:transfer-notice';

/** Emit from the transfer wire. Kept tiny because the wire is hot. The wire
 *  never learns file names — receivers emit with a transferId and the listener
 *  resolves the name from room state; senders carry the name directly. */
export function emitTransferNotice(kind: TransferNoticeKind, name?: string, transferId?: string): void {
  try {
    window.dispatchEvent(new CustomEvent<TransferNotice>(TRANSFER_NOTICE_EVENT, { detail: { kind, name, transferId } }));
  } catch { /* a notification must never break a transfer */ }
}

const ASKED_KEY = 'sharetexts.notifyAsked';

function supported(): boolean {
  return typeof window !== 'undefined' && typeof Notification !== 'undefined';
}

/**
 * Ask for notification permission at most once, ever. Called from the first
 * send/accept gesture so the prompt appears while user activation is live and
 * its purpose is obvious — the user just started the thing it is for.
 */
export function maybeRequestNotificationPermission(): void {
  if (!supported()) return;
  if (Notification.permission !== 'default') return;
  try {
    if (localStorage.getItem(ASKED_KEY)) return;
    localStorage.setItem(ASKED_KEY, '1');
  } catch { /* private mode: still ask, storage only dedupes */ }
  try {
    void Notification.requestPermission().catch(() => undefined);
  } catch { /* older engines throw synchronously when denied by policy */ }
}

let latestT: Translate | null = null;
let latestResolveName: ((transferId: string | undefined) => string | undefined) | null = null;
let listening = false;

function notify(kind: TransferNoticeKind, name: string | undefined, t: Translate): void {
  if (!supported()) return;
  if (Notification.permission !== 'granted') return;
  if (document.visibilityState !== 'hidden') return;
  const key: MsgKey = kind === 'sent' ? 'notify.sentTitle' : kind === 'received' ? 'notify.receivedTitle' : 'notify.failedTitle';
  try {
    const n = new Notification(t(key), {
      body: name ?? '',
      tag: 'sharetexts-transfer',
    });
    n.onclick = () => {
      try { window.focus(); } catch { /* nothing else to do */ }
      n.close();
    };
  } catch { /* some engines require a service worker — then we do not notify */ }
}

/**
 * Subscribe once per app lifetime. The latest `t` wins on every call so a
 * language switch mid-session rewrites future notifications in the new locale
 * without a second listener.
 */
export function initTransferNotifications(
  t: Translate,
  resolveName?: (transferId: string | undefined) => string | undefined,
): void {
  latestT = t;
  latestResolveName = resolveName ?? null;
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener(TRANSFER_NOTICE_EVENT, (event) => {
    const detail = (event as CustomEvent<TransferNotice>).detail;
    if (!detail || !latestT) return;
    notify(detail.kind, detail.name ?? latestResolveName?.(detail.transferId), latestT);
  });
}
