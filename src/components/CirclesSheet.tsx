import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Link2, Plus, ShieldCheck, Trash2, Users } from 'lucide-react';
import { Sheet } from './ui/Sheet';
import { TactileButton } from './TactileButton';
import { ConfirmSheet } from './ConfirmSheet';
import { StandardSwitch } from './StandardSwitch';
import { QrArt } from './qr/QrArt';
import { Emoji } from './Emoji';
import { useI18n } from '../lib/i18n';
import { hapticSuccess, hapticTap } from '../lib/haptics';
import { copyText } from '../lib/clipboard';
import { parseHopLink, readHopCache, type HopDevice } from '../lib/hop/flag';
import {
  approve, autoCopy, beginInvite, clearStoredInvite, findJoiner, joinLink,
  liveStoredInvite, refreshDevices, removeLinkedDevice, setAutoCopy,
  startHop, subscribe, unlink, type HopInvite, type HopJoin, type HopJoiner,
} from '../lib/hop/hop';

type Mode = 'overview' | 'invite' | 'join';

export function CirclesSheet({
  open,
  onClose,
  onOpenMailbox,
}: {
  open: boolean;
  onClose: () => void;
  onOpenMailbox?: () => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<Mode>('overview');
  const [devices, setDevices] = useState<HopDevice[]>(() => readHopCache()?.devices ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState<HopInvite | null>(null);
  const [joiner, setJoiner] = useState<HopJoiner | null>(null);
  const [copied, setCopied] = useState(false);
  const [linkInput, setLinkInput] = useState('');
  const [joining, setJoining] = useState<HopJoin | null>(null);
  const [autoCopyOn, setAutoCopyOn] = useState(() => autoCopy() === 'on');
  const [revokeTarget, setRevokeTarget] = useState<HopDevice | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const pollRef = useRef<number>(0);

  const syncState = useCallback(() => {
    setDevices(readHopCache()?.devices ?? []);
    setAutoCopyOn(autoCopy() === 'on');
  }, []);

  useEffect(() => {
    if (!open) {
      setMode('overview');
      setError(null);
      setJoiner(null);
      setJoining(null);
      setLinkInput('');
      return;
    }
    startHop();
    syncState();
    void refreshDevices().then(setDevices).catch(() => {});
    const unsub = subscribe(syncState);
    return unsub;
  }, [open, syncState]);

  useEffect(() => {
    if (!open || mode !== 'invite' || !invite) return;
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      try {
        const found = await findJoiner(invite);
        if (!cancelled) setJoiner(found);
      } catch { /* keep polling until expiry or cancel */ }
      if (!cancelled) pollRef.current = window.setTimeout(poll, 2000);
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(pollRef.current);
    };
  }, [open, mode, invite]);

  const handleStartInvite = async () => {
    setBusy(true);
    setError(null);
    setJoiner(null);
    try {
      const existing = await liveStoredInvite().catch(() => null);
      const next = existing ?? await beginInvite();
      setInvite(next);
      setMode('invite');
      hapticTap();
    } catch {
      setError(t('circles.error.start'));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelInvite = () => {
    clearStoredInvite();
    setInvite(null);
    setJoiner(null);
    setMode('overview');
  };

  const handleApprove = async () => {
    if (!invite || !joiner) return;
    setBusy(true);
    setError(null);
    try {
      const next = await approve(invite, joiner);
      setDevices(next);
      clearStoredInvite();
      setInvite(null);
      setJoiner(null);
      setMode('overview');
      hapticSuccess();
    } catch {
      setError(t('circles.error.approve'));
    } finally {
      setBusy(false);
    }
  };

  const handleJoinSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseHopLink(linkInput.trim());
    if (!parsed) {
      setError(t('circles.error.badLink'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const pending = await joinLink(parsed);
      setJoining(pending);
      hapticTap();
      const settled = await pending.done;
      setDevices(settled);
      setJoining(null);
      setLinkInput('');
      setMode('overview');
      hapticSuccess();
    } catch {
      setJoining(null);
      setError(t('circles.error.join'));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!invite) return;
    await copyText(invite.url);
    setCopied(true);
    hapticSuccess();
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setRevokeTarget(null);
    setBusy(true);
    setError(null);
    try {
      await removeLinkedDevice(target.id);
      syncState();
      hapticTap();
    } catch {
      setError(t('circles.error.revoke'));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmLeave = async () => {
    setConfirmLeave(false);
    setBusy(true);
    setError(null);
    try {
      await unlink();
      setDevices([]);
      hapticTap();
    } catch {
      setError(t('circles.error.leave'));
    } finally {
      setBusy(false);
    }
  };

  const hasCircle = devices.length > 0;

  return (
    <>
      <Sheet open={open} onClose={onClose} labelledBy="circles-title" maxWidth={480} testId="circle-sheet">
        <div className="flex flex-col gap-4" data-testid="circles-panel">
          <div className="pr-9">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-apple-ink-muted dark:text-white/65" strokeWidth={1.6} aria-hidden />
              <h2 id="circles-title" className="text-[20px] font-medium tracking-[-0.01em] text-balance text-apple-ink dark:text-white">
                {t('circles.title')}
              </h2>
            </div>
            <p className="mt-1.5 text-[14px] leading-relaxed text-pretty text-apple-ink-muted dark:text-white/65">
              {t('circles.subtitle')}
            </p>
          </div>

          {error && (
            <div role="alert" className="rounded-[12px] bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {mode === 'overview' && (
            <>
              {hasCircle ? (
                <section className="overflow-hidden rounded-[16px] border border-black/[0.06] bg-white/80 dark:border-white/10 dark:bg-white/[0.05]">
                  <div className="flex items-center justify-between px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08]">
                    <span className="text-[13px] font-medium text-apple-ink-muted dark:text-white/65">
                      {t('circles.devicesHeading', { count: devices.length })}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[12px] text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
                      {t('circles.zeroTapBadge')}
                    </span>
                  </div>
                  <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                    {devices.map((device) => (
                      <li key={device.id} className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[15px] font-medium text-apple-ink dark:text-white">
                            {device.label || t('hop.devices.unnamed')}
                          </p>
                          <p className="text-[12px] text-apple-ink-muted dark:text-white/60">
                            {t('circles.trustedStatus')}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setRevokeTarget(device)}
                          disabled={busy}
                          aria-label={t('circles.revokeDeviceAria', { name: device.label || t('hop.devices.unnamed') })}
                          data-testid={`circle-revoke-${device.id}`}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] px-3 text-[13px] font-medium text-red-600 transition-colors hover:bg-red-500/10 active:scale-[0.96] dark:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                          {t('circles.revoke')}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                <div className="rounded-[16px] border border-black/[0.06] bg-black/[0.025] p-4 dark:border-white/10 dark:bg-white/[0.04]">
                  <p className="text-[14px] leading-relaxed text-pretty text-apple-ink dark:text-white/85">
                    {t('circles.emptyBody')}
                  </p>
                </div>
              )}

              {hasCircle && (
                <div className="flex min-h-[52px] items-center justify-between gap-3 rounded-[16px] border border-black/[0.06] bg-white/80 px-4 py-2 dark:border-white/10 dark:bg-white/[0.05]">
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-medium text-apple-ink dark:text-white">{t('circles.autoCopyLabel')}</p>
                    <p className="text-[12px] text-apple-ink-muted dark:text-white/60">{t('circles.autoCopyHint')}</p>
                  </div>
                  <StandardSwitch
                    checked={autoCopyOn}
                    ariaLabel={t('circles.autoCopyLabel')}
                    onChange={(next) => {
                      setAutoCopy(next);
                      setAutoCopyOn(next);
                      hapticTap();
                    }}
                  />
                </div>
              )}

              <div className="flex flex-col gap-2">
                <TactileButton
                  onClick={() => void handleStartInvite()}
                  disabled={busy}
                  data-testid="circle-add-device"
                  className="w-full justify-center bg-apple-ink text-white hover:bg-apple-ink/90 dark:bg-white dark:text-apple-ink dark:hover:bg-white/90"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  {t('circles.addDevice')}
                </TactileButton>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => { setError(null); setMode('join'); }}
                    data-testid="circle-join-btn"
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] bg-black/[0.05] px-3 text-[14px] font-medium text-apple-ink transition-colors hover:bg-black/[0.08] active:scale-[0.96] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.12]"
                  >
                    <Link2 className="h-4 w-4" aria-hidden />
                    {t('circles.joinExisting')}
                  </button>
                  {onOpenMailbox && (
                    <button
                      type="button"
                      onClick={() => { onClose(); onOpenMailbox(); }}
                      data-testid="circle-open-mailbox"
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] bg-black/[0.05] px-3 text-[14px] font-medium text-apple-ink transition-colors hover:bg-black/[0.08] active:scale-[0.96] dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.12]"
                    >
                      {t('circles.openMailbox')}
                    </button>
                  )}
                </div>
                {hasCircle && (
                  <button
                    type="button"
                    onClick={() => setConfirmLeave(true)}
                    disabled={busy}
                    data-testid="circle-leave-btn"
                    className="mt-1 inline-flex min-h-[44px] items-center justify-center rounded-[12px] px-3 text-[13px] font-medium text-red-600 transition-colors hover:bg-red-500/10 active:scale-[0.96] dark:text-red-400"
                  >
                    {t('circles.leaveCircle')}
                  </button>
                )}
              </div>
            </>
          )}

          {mode === 'invite' && invite && (
            <div className="flex flex-col gap-3 rounded-[16px] border border-black/[0.06] bg-white/80 p-4 dark:border-white/10 dark:bg-white/[0.05]">
              {joiner ? (
                <>
                  <p className="text-[14px] font-medium text-apple-ink dark:text-white">
                    {t('circles.consentHeading')}
                  </p>
                  <p className="text-[13px] text-pretty text-apple-ink-muted dark:text-white/65">
                    {t('circles.consentBody')}
                  </p>
                  <div className="flex items-center justify-center gap-3 rounded-[12px] bg-black/[0.035] py-3 dark:bg-white/[0.06]" data-testid="circle-consent-emoji">
                    {joiner.emoji.map((em, idx) => (
                      <Emoji key={idx} char={em} size={28} />
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleCancelInvite}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-[12px] bg-black/[0.05] px-3 text-[14px] font-medium text-apple-ink dark:bg-white/[0.08] dark:text-white"
                    >
                      {t('action.cancel')}
                    </button>
                    <TactileButton
                      onClick={() => void handleApprove()}
                      disabled={busy}
                      data-testid="circle-approve-btn"
                      className="justify-center bg-apple-ink text-white dark:bg-white dark:text-apple-ink"
                    >
                      {t('circles.approveDevice')}
                    </TactileButton>
                  </div>
                </>
              ) : (
                <>
                  <div className="mx-auto rounded-[12px] bg-white p-2.5 shadow-sm">
                    <QrArt value={invite.url} size={172} />
                  </div>
                  <p className="text-center text-[13px] text-pretty text-apple-ink-muted dark:text-white/65">
                    {t('circles.inviteHint')}
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyInvite()}
                      data-testid="circle-copy-invite"
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[12px] bg-black/[0.05] px-3 text-[14px] font-medium text-apple-ink transition-colors hover:bg-black/[0.08] active:scale-[0.96] dark:bg-white/[0.08] dark:text-white"
                    >
                      {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
                      {copied ? t('action.copied') : t('circles.copyInvite')}
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelInvite}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-[12px] px-3 text-[14px] font-medium text-apple-ink-muted hover:text-apple-ink dark:text-white/65 dark:hover:text-white"
                    >
                      {t('action.cancel')}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {mode === 'join' && (
            <form onSubmit={(e) => void handleJoinSubmit(e)} className="flex flex-col gap-3 rounded-[16px] border border-black/[0.06] bg-white/80 p-4 dark:border-white/10 dark:bg-white/[0.05]">
              {joining ? (
                <>
                  <p className="text-[14px] font-medium text-apple-ink dark:text-white">
                    {t('circles.waitingApproval')}
                  </p>
                  <div className="flex items-center justify-center gap-3 rounded-[12px] bg-black/[0.035] py-3 dark:bg-white/[0.06]">
                    {joining.emoji.map((em, idx) => (
                      <Emoji key={idx} char={em} size={28} />
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <label htmlFor="circle-link-input" className="text-[13px] font-medium text-apple-ink dark:text-white">
                    {t('circles.pasteLinkLabel')}
                  </label>
                  <input
                    id="circle-link-input"
                    type="text"
                    value={linkInput}
                    onChange={(e) => setLinkInput(e.target.value)}
                    placeholder={t('circles.pasteLinkPlaceholder')}
                    className="min-h-[44px] w-full rounded-[12px] border border-black/[0.1] bg-white px-3 text-[14px] text-apple-ink focus:outline-none focus:ring-2 focus:ring-apple-ink/20 dark:border-white/15 dark:bg-black/25 dark:text-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => { setError(null); setMode('overview'); }}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-[12px] bg-black/[0.05] px-3 text-[14px] font-medium text-apple-ink dark:bg-white/[0.08] dark:text-white"
                    >
                      {t('action.cancel')}
                    </button>
                    <TactileButton
                      type="submit"
                      disabled={busy || !linkInput.trim()}
                      className="justify-center bg-apple-ink text-white dark:bg-white dark:text-apple-ink"
                    >
                      {t('circles.joinSubmit')}
                    </TactileButton>
                  </div>
                </>
              )}
            </form>
          )}
        </div>
      </Sheet>

      <ConfirmSheet
        open={Boolean(revokeTarget)}
        title={t('circles.revokeConfirmTitle')}
        body={t('circles.revokeConfirmBody', { name: revokeTarget?.label || t('hop.devices.unnamed') })}
        confirmLabel={t('circles.revoke')}
        cancelLabel={t('action.cancel')}
        destructive
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => void handleConfirmRevoke()}
      />

      <ConfirmSheet
        open={confirmLeave}
        title={t('circles.leaveConfirmTitle')}
        body={t('circles.leaveConfirmBody')}
        confirmLabel={t('circles.leaveCircle')}
        cancelLabel={t('action.cancel')}
        destructive
        onCancel={() => setConfirmLeave(false)}
        onConfirm={() => void handleConfirmLeave()}
      />
    </>
  );
}
