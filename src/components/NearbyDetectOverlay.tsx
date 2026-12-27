import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { X, Infinity as InfinityIcon, ArrowUpRight } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { useFocusTrap } from '../lib/useFocusTrap';
import type { DeviceKind } from '../lib/deviceProfile';
import { DUR, SPRING } from '../lib/motion/tokens';
import { MotionSurface } from './ui/MotionSurface';
import { DevicePortrait } from './DevicePortrait';
import { BrowserBadge } from './BrowserBadge';
import { LogoTraceLoader } from './LogoTraceLoader';

export interface DetectOverlayDevice {
  name: string;
  kind: DeviceKind;
  browser: string;
  model?: string;
  gpu?: string;
}

/** The discovery card becomes a request. One container enters; the image,
 * name and actions stay together, with no radar, stagger or looping artwork.
 * Device selection is intent; the receiver's acceptance is the confirmation. */
export function NearbyDetectOverlay({ mode, device, expiresAt, busy = false, stayBadge = false,
  onConnect, onCancel, onDecline, onFindMore,
}: {
  mode: 'detected' | 'incoming';
  device: DetectOverlayDevice | null;
  others?: DetectOverlayDevice[];
  expiresAt?: number;
  busy?: boolean;
  stayBadge?: boolean;
  onConnect: () => void;
  onCancel: () => void;
  onDecline?: () => void;
  onFindMore?: () => void;
}) {
  const { t } = useI18n();
  const open = !!device;
  const lastDevice = useRef(device);
  if (device) lastDevice.current = device;
  const shown = device ?? lastDevice.current;
  const dismiss = () => {
    if (busy && mode === 'incoming') return;
    if (mode === 'incoming' && onDecline) onDecline();
    else onCancel();
  };
  const trapRef = useFocusTrap(open, dismiss);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const bodyId = useId();
  const expiryId = useId();
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!open || mode !== 'incoming' || !expiresAt) return;
    const tick = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(tick);
  }, [open, mode, expiresAt]);
  const secondsLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : 0;
  const expiryTime = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => primaryRef.current?.focus({ preventScroll: true }), 80);
    return () => clearTimeout(timer);
  }, [open]);

  // Same naming rule as the approved Nearby device cards: the exact model
  // leads whenever the announced name is only a generic platform label
  // ("Android Phone", "Linux PC", "MacBook"). A name the owner chose stays
  // the title, with the model underneath.
  const model = shown?.model?.trim() ?? '';
  const announced = shown?.name.trim() ?? '';
  const genericName = /^(linux|windows|mac|android|chrome ?os|iphone|ipad)?\s*(pc|phone|tablet|desktop|laptop|device)?$/i.test(announced)
    || /^macbook$/i.test(announced)
    || /^(android|iphone|ipad|mac|windows|linux|desktop|laptop|phone|tablet)\b/i.test(announced) && announced.split(/\s+/).length <= 2;
  const modelLeads = Boolean(model) && model.toLowerCase() !== announced.toLowerCase() && genericName;
  const title = modelLeads ? model : announced;
  const modelDistinct = model && model.toLowerCase() !== title.toLowerCase() ? model : '';

  return createPortal(
    <AnimatePresence>
      {open && shown && (
        <MotionSurface key="nearby-request" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: DUR.short / 1000 }}
          className="fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-black/35 p-4 dark:bg-black/60"
          onPointerDown={(e) => { if (e.button === 0 && e.target === e.currentTarget) dismiss(); }}
        >
          <MotionSurface ref={trapRef} role="dialog" aria-modal="true" aria-label={mode === 'incoming' ? t('nearby.inviteTitle', { name: title }) : t('nearby.connectAria', { name: title })}
            aria-describedby={[bodyId, mode === 'incoming' && expiresAt ? expiryId : null].filter(Boolean).join(' ')}
            data-testid="nearby-detect-overlay"
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}
            transition={{ type: 'spring', ...SPRING.snap, opacity: { duration: DUR.short / 1000 } }}
            className="relative my-auto w-full max-w-[360px] rounded-[28px] border border-black/[0.08] bg-white p-3 shadow-[0_24px_80px_rgba(0,0,0,0.2)] dark:border-white/10 dark:bg-[#202123]"
          >
            <div className="relative flex h-[196px] items-center justify-center rounded-[20px] bg-gradient-to-b from-[#f7f7f8] to-[#eceef1] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)] ring-1 ring-inset ring-black/[0.05] dark:from-[#2c2e33] dark:to-[#24262a] dark:shadow-none dark:ring-white/[0.07]">
              <span className="relative flex h-full w-full max-w-[240px] items-center justify-center">
                <DevicePortrait kind={shown.kind} model={shown.model} name={shown.name} className="h-full w-full" />
                {shown.browser && (
                  <span className="absolute -bottom-0.5 end-2 grid h-[30px] w-[30px] place-items-center rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.06] dark:bg-[#2f3136] dark:ring-white/[0.10]">
                    <BrowserBadge browser={shown.browser} size={18} />
                  </span>
                )}
              </span>
              <button type="button" disabled={busy && mode === 'incoming'} onClick={dismiss} aria-label={t('common.close')}
                className="absolute right-1.5 top-1.5 grid h-11 w-11 place-items-center rounded-full text-apple-ink-muted hover:bg-black/[0.06] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40 dark:text-white/65 dark:hover:bg-white/10">
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <div className="px-3 pb-3 pt-5">
              <p className="break-words text-[20px] font-medium leading-tight tracking-[-0.02em] text-apple-ink dark:text-white">
                {mode === 'incoming' ? t('nearby.inviteTitle', { name: title }) : title}
              </p>
              {modelDistinct && (
                <p className="mt-1.5 break-words text-[13px] text-apple-ink-muted dark:text-white/65">{modelDistinct}</p>
              )}
              <p id={bodyId} className="mt-3 text-[14px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('nearby.inviteBody')}</p>
              {mode === 'incoming' && expiresAt && <p id={expiryId} data-testid="nearby-invite-expiry" className="mt-2 text-[13px] font-medium text-apple-ink-muted dark:text-white/65"><span className="tnum">{t('nearby.inviteExpires', { time: expiryTime })}</span></p>}
              {stayBadge && <p role="status" className="mt-3 flex items-center gap-1.5 text-[13px] text-apple-ink-muted dark:text-white/65"><InfinityIcon className="h-4 w-4" aria-hidden />{t('stay.badge')}</p>}
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <button type="button" data-testid="nearby-detect-decline" disabled={busy && mode === 'incoming'} onClick={dismiss}
                  className="min-h-12 flex-1 rounded-full bg-black/[0.05] px-4 text-[14px] font-medium text-apple-ink hover:bg-black/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40 dark:bg-white/[0.08] dark:text-white dark:hover:bg-white/[0.12]">
                  {mode === 'incoming' ? t('nearby.decline') : t('nearby.overlay.cancel')}
                </button>
                <button ref={primaryRef} type="button" data-testid="nearby-detect-primary" disabled={busy} aria-busy={busy} onClick={() => { if (!busy) onConnect(); }}
                  className="flex min-h-12 flex-[1.4] items-center justify-center gap-2 rounded-full bg-[#202123] px-4 text-[14px] font-medium text-white transition-transform duration-150 active:scale-[0.96] motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:bg-[#ededee] dark:text-[#202123] dark:focus-visible:outline-white">
                  {busy ? <><LogoTraceLoader size={18} aria-hidden /><span role="status">{t('nearby.overlay.connecting')}</span></> : <>{t('nearby.connect')}<ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden /></>}
                </button>
              </div>
              {mode === 'detected' && onFindMore && <button type="button" data-testid="nearby-detect-more" disabled={busy} onClick={onFindMore} className="mt-2 min-h-11 w-full rounded-full px-3 text-[13px] text-apple-ink-muted focus-visible:outline-2 dark:text-white/65">{t('nearby.overlay.more')}</button>}
            </div>
          </MotionSurface>
        </MotionSurface>
      )}
    </AnimatePresence>, document.body
  );
}
