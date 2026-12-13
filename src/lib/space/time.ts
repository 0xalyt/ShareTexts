/** Countdown + closing-time formatting (§7): remaining time first, local
 *  closing time where useful, emphasis that grows as the deadline nears —
 *  no fake urgency. All clock times go through format.ts with the APP's
 *  active language (B16) — never the machine locale. */

import { fmtDateTime, fmtShortDateTime, fmtTime, fmtUnitNarrow } from '../format';
import type { Lang } from '../i18n';

/** "5h 42m", "2d 3h", "45s" — in the app's active language and digits. */
export function remainingShort(msLeft: number, lang: Lang): string {
  const unit = (unitName: 'day' | 'hour' | 'minute' | 'second', value: number) => fmtUnitNarrow(lang, unitName, value);
  if (msLeft <= 0) return unit('minute', 0);
  const s = Math.floor(msLeft / 1000);
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (d > 0) return h > 0 ? `${unit('day', d)} ${unit('hour', h)}` : unit('day', d);
  if (h > 0) return m > 0 ? `${unit('hour', h)} ${unit('minute', m)}` : unit('hour', h);
  if (m > 0) return unit('minute', m);
  return unit('second', s);
}

/** Deadline label for a space: clock time is enough inside a day; once the
 *  lifetime reaches days, the calendar date is part of the answer. A year
 *  boundary keeps the year rather than becoming ambiguous. */
export function closingWhen(lang: Lang, expiresAt: number, now = Date.now()): string {
  if (expiresAt - now < 24 * 3_600_000) return fmtTime(lang, expiresAt);
  return new Date(expiresAt).getFullYear() === new Date(now).getFullYear()
    ? fmtShortDateTime(lang, expiresAt)
    : fmtDateTime(lang, expiresAt);
}

/** Visual emphasis tier: calm → soon → imminent. Pure UI semantics. */
export function urgencyTier(msLeft: number): 'calm' | 'soon' | 'imminent' {
  if (msLeft <= 30 * 60_000) return 'imminent';
  if (msLeft <= 6 * 3_600_000) return 'soon';
  return 'calm';
}
