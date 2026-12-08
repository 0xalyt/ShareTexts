/**
 * HopRoomOffer — optional lasting links, offered in connection details.
 *
 * Setup never covers the sharing board. After one item has arrived, a pair
 * can link from its details sheet without scanning anything. A real incoming
 * invitation still reaches the room even while those details are closed.
 *
 * It is a single quiet line with two answers, shown once. "Not now" keeps it
 * away for a month.
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../lib/i18n';
import { TactileButton } from '../TactileButton';
import {
  HOP_EVENT, HOP_OFFER_EVENT, hopOfferSnoozed, openHopFromRoom, parseHopLink, readHopCache, snoozeHopOffer,
} from '../../lib/hop/flag';

export function HopRoomOffer({
  ready,
  partnerName,
  offerContainer,
}: {
  /** The link is healthy and at least one item has crossed it. */
  ready: boolean;
  partnerName: string | null;
  /** Unsolicited setup stays inside connection details. The component itself
   * stays mounted to receive a real invitation while that sheet is closed. */
  offerContainer: HTMLElement | null;
}) {
  const { t } = useI18n();
  const [incoming, setIncoming] = useState<string | null>(null);
  const [linked, setLinked] = useState(() => Boolean(readHopCache()?.devices.length));
  const [dismissed, setDismissed] = useState(hopOfferSnoozed);

  useEffect(() => {
    const onOffer = (e: Event) => {
      const link = (e as CustomEvent<string>).detail;
      if (typeof link === 'string' && parseHopLink(link)) setIncoming(link);
    };
    const onHop = () => setLinked(Boolean(readHopCache()?.devices.length));
    window.addEventListener(HOP_OFFER_EVENT, onOffer);
    window.addEventListener(HOP_EVENT, onHop);
    return () => {
      window.removeEventListener(HOP_OFFER_EVENT, onOffer);
      window.removeEventListener(HOP_EVENT, onHop);
    };
  }, []);

  const offering = !incoming && ready && !linked && !dismissed && !!offerContainer;
  if (!incoming && !offering) return null;

  const prompt = (
    <div
      className="mx-3 mt-2 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[16px] bg-apple-parchment px-3.5 py-2.5 dark:bg-white/[0.06]"
      role="status"
      data-testid={incoming ? 'hop-room-incoming' : 'hop-room-offer'}
    >
      <div className="min-w-[12rem] flex-1">
        <p className="text-[14px] font-semibold leading-snug text-apple-ink dark:text-white">
          {incoming ? t('hop.room.incoming', { device: partnerName || t('hop.devices.unnamed') }) : t('hop.room.offer')}
        </p>
        <p className="mt-0.5 text-[13px] leading-snug text-apple-ink-muted dark:text-white/55">{t('hop.room.hint')}</p>
      </div>
      <div className="flex items-center gap-2">
        <TactileButton
          variant="primary"
          size="sm"
          data-testid={incoming ? 'hop-room-accept' : 'hop-room-keep'}
          onClick={() => {
            if (incoming) { openHopFromRoom({ link: incoming }); setIncoming(null); }
            else { openHopFromRoom({ overRoom: true }); setDismissed(true); }
          }}
        >
          {incoming ? t('hop.room.accept') : t('hop.room.keep')}
        </TactileButton>
        <TactileButton
          variant="ghost"
          size="sm"
          data-testid="hop-room-later"
          onClick={() => {
            if (incoming) setIncoming(null);
            else { snoozeHopOffer(); setDismissed(true); }
          }}
        >
          {t('hop.room.notNow')}
        </TactileButton>
      </div>
    </div>
  );
  return !incoming && offerContainer ? createPortal(prompt, offerContainer) : prompt;
}
