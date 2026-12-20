import React from 'react';
import { ArrowUpRight, MonitorSmartphone, Plus } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { HopCache } from '../lib/hop/flag';

/** Hop is one shared mailbox, not a list of individually addressable peers.
 * Keep its audience explicit when placing it beside live Nearby recipients. */
export function LinkedDevicesPickerSection({ cache, onOpen }: { cache: HopCache | null; onOpen(): void }) {
  const { t } = useI18n();
  const linked = Boolean(cache?.devices.length);
  const deviceNames = cache?.devices.map(device => device.label?.trim()).filter(Boolean).join(' · ');
  return (
    <section className="mb-6" aria-labelledby="picker-mine-title" data-testid="picker-mine">
      <h3 id="picker-mine-title" className="mb-3 text-[15px] font-medium text-apple-ink dark:text-white">{t('hop.title')}</h3>
      <button type="button" onClick={onOpen} data-testid="picker-my-devices"
        className="group flex min-h-20 w-full items-center gap-4 rounded-[16px] bg-apple-parchment p-4 text-start text-apple-ink transition-[color,background-color,transform] hover:bg-black/[0.06] active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus dark:bg-white/[0.06] dark:text-white dark:hover:bg-white/[0.10]">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[10px] bg-white dark:bg-white/[0.08]" aria-hidden>
          {linked ? <MonitorSmartphone className="h-6 w-6" strokeWidth={1.5} /> : <Plus className="h-6 w-6" strokeWidth={1.5} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium">{t(linked ? 'picker.sendMine' : 'hop.devices.add')}</span>
          {(!linked || deviceNames) && <span className="mt-1 block break-words text-pretty text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">
            {linked ? deviceNames : t('hop.row.hint')}
          </span>}
          {linked && <span className="mt-1 block text-pretty text-[13px] leading-relaxed text-apple-ink-muted dark:text-white/65">{t('picker.allMine')}</span>}
        </span>
        {cache?.unread ? <span className="shrink-0 text-[13px] font-medium tabular-nums" data-testid="picker-unread">{t('hop.row.new', { count: cache.unread })}</span> : <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden />}
      </button>
    </section>
  );
}
