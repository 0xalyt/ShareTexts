import React, { useEffect, useState } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import {
  DEVICE_KINDS,
  clearDeviceProfileOverride,
  detectLocalDeviceProfileAsync,
  getLocalDeviceProfileSync,
  onDeviceProfileChange,
  writeDeviceProfileOverride,
  type DeviceKind,
} from '../lib/deviceProfile';
import { DevicePortrait } from './DevicePortrait';
import { BrowserBadge } from './BrowserBadge';
import { cn } from '../lib/utils';

const KIND_LABELS: Record<DeviceKind, string> = {
  phone: 'Phone',
  laptop: 'Laptop',
  desktop: 'Desktop',
  tablet: 'Tablet',
  tv: 'TV',
  projector: 'Projector',
};

const MODEL_PRESETS: Record<DeviceKind, readonly string[]> = {
  phone: ['iPhone 16 Pro', 'Galaxy S24 Ultra', 'Redmi 9 Activ', 'Pixel 9 Pro'],
  laptop: ['MacBook Pro', 'MacBook Air', 'ThinkPad X1', 'Dell XPS'],
  desktop: ['iMac', 'Mac Studio', 'Windows PC', 'Linux Workstation'],
  tablet: ['iPad Pro', 'iPad Air', 'Galaxy Tab S9'],
  tv: ['LG OLED TV', 'Samsung Smart TV', 'Sony BRAVIA'],
  projector: ['XGIMI Horizon', 'Anker Nebula', 'BenQ Projector'],
};

/**
 * Lightweight device-model selector fallback for Nearby.
 *
 * Browsers intentionally cap exact hardware model info for privacy (iOS Safari,
 * Firefox, Brave, desktops). Rather than guessing a fake chassis, this row shows
 * what this device honestly announces and lets the owner pick their exact class
 * and model in two taps.
 */
export function DeviceModelSelector() {
  const [profile, setProfile] = useState(() => getLocalDeviceProfileSync());
  const [open, setOpen] = useState(false);
  const [draftKind, setDraftKind] = useState<DeviceKind>(profile.kind);
  const [draftModel, setDraftModel] = useState(profile.model);

  useEffect(() => {
    let active = true;
    void detectLocalDeviceProfileAsync().then(p => {
      if (!active) return;
      setProfile(p);
      setDraftKind(p.kind);
      setDraftModel(p.model);
    });
    const unsub = onDeviceProfileChange(() => {
      const next = getLocalDeviceProfileSync();
      setProfile(next);
      setDraftKind(next.kind);
      setDraftModel(next.model);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    writeDeviceProfileOverride({
      kind: draftKind,
      model: draftModel.trim() || undefined,
    });
    setOpen(false);
  };

  const handleReset = () => {
    clearDeviceProfileOverride();
    setOpen(false);
  };

  return (
    <div data-testid="nearby-device-profile" className="mt-1 border-t border-black/[0.06] pt-2 dark:border-white/[0.07]">
      <button
        type="button"
        data-testid="nearby-device-profile-toggle"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl py-1.5 text-left transition-colors hover:bg-black/[0.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:hover:bg-white/[0.04] dark:focus-visible:outline-white"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#f3f4f6] p-1 dark:bg-[#2a2c30]" aria-hidden>
          <DevicePortrait kind={profile.kind} model={profile.model} className="h-full w-full" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-apple-ink dark:text-white">
            <span className="truncate">{profile.model || KIND_LABELS[profile.kind]}</span>
            {profile.browser && <BrowserBadge browser={profile.browser} size={13} />}
          </span>
          <span className="text-[12px] text-apple-ink-muted dark:text-white/60">
            {profile.hasOverride
              ? 'Custom device shown to nearby peers'
              : profile.detectedModel
                ? 'Detected automatically · Change'
                : 'Browser hides exact model · Set yours'}
          </span>
        </span>
        <ChevronDown
          className={cn(
            'h-4 w-4 shrink-0 text-apple-ink-muted transition-transform duration-150 dark:text-white/55',
            open && 'rotate-180'
          )}
          aria-hidden
        />
      </button>

      {open && (
        <form
          onSubmit={handleSave}
          data-testid="nearby-device-profile-form"
          className="mt-2 rounded-2xl border border-black/[0.07] bg-white/80 p-3 dark:border-white/[0.08] dark:bg-white/[0.03]"
        >
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Device type">
            {DEVICE_KINDS.map(kind => {
              const selected = draftKind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`device-kind-${kind}`}
                  onClick={() => setDraftKind(kind)}
                  className={cn(
                    'min-h-[34px] rounded-full px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-apple-ink dark:focus-visible:outline-white',
                    selected
                      ? 'bg-[#202123] text-white dark:bg-white dark:text-[#111]'
                      : 'bg-black/[0.045] text-apple-ink hover:bg-black/[0.08] dark:bg-white/[0.07] dark:text-white/85 dark:hover:bg-white/[0.12]'
                  )}
                >
                  {KIND_LABELS[kind]}
                </button>
              );
            })}
          </div>

          <div className="mt-2.5">
            <label htmlFor="st-device-model-input" className="sr-only">
              Device model
            </label>
            <input
              id="st-device-model-input"
              data-testid="nearby-device-model-input"
              type="text"
              maxLength={40}
              value={draftModel}
              onChange={e => setDraftModel(e.target.value)}
              placeholder={`Exact model (e.g. ${MODEL_PRESETS[draftKind][0]})`}
              className="w-full min-h-[40px] rounded-xl border border-black/[0.1] bg-white px-3 text-[13px] text-apple-ink placeholder:text-apple-ink-muted/60 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-apple-ink dark:border-white/[0.12] dark:bg-[#191a1c] dark:text-white dark:placeholder:text-white/40 dark:focus-visible:outline-white"
            />
          </div>

          {draftModel.trim() && (
            <div
              data-testid="nearby-device-model-preview"
              className="mt-2.5 flex items-center gap-3 rounded-xl bg-[#f5f6f8] p-2 dark:bg-white/[0.04]"
              aria-hidden
            >
              <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-b from-white to-[#eceef1] p-1.5 ring-1 ring-inset ring-black/[0.05] dark:from-[#2c2e33] dark:to-[#24262a] dark:ring-white/[0.07]">
                <DevicePortrait kind={draftKind} model={draftModel.trim()} className="h-full w-full" />
              </span>
              <span className="min-w-0 truncate text-[13px] font-medium text-apple-ink dark:text-white">{draftModel.trim()}</span>
            </div>
          )}

          <div className="mt-2 flex flex-wrap gap-1.5">
            {MODEL_PRESETS[draftKind].map(preset => (
              <button
                key={preset}
                type="button"
                onClick={() => setDraftModel(preset)}
                className="rounded-full border border-black/[0.07] bg-black/[0.025] px-2.5 py-1 text-[11.5px] text-apple-ink-muted transition-colors hover:bg-black/[0.06] hover:text-apple-ink dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-white/65 dark:hover:bg-white/[0.09] dark:hover:text-white"
              >
                {preset}
              </button>
            ))}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            {profile.hasOverride ? (
              <button
                type="button"
                data-testid="nearby-device-profile-reset"
                onClick={handleReset}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-full px-2.5 text-[12.5px] font-medium text-apple-ink-muted hover:bg-black/[0.05] dark:text-white/65 dark:hover:bg-white/[0.08]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                Auto
              </button>
            ) : <span />}
            <button
              type="submit"
              data-testid="nearby-device-profile-save"
              className="min-h-[36px] rounded-full bg-[#202123] px-4 text-[12.5px] font-medium text-white transition-transform duration-150 active:scale-[0.97] dark:bg-[#ededee] dark:text-[#202123]"
            >
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
