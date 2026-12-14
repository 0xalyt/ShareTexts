import React from 'react';
import { useI18n } from '../lib/i18n';

/**
 * TransportStrip — the protocol stack as a wordmark row, not a paragraph.
 *
 * Every mark here is a real, verifiable part of the transfer path as
 * documented in PROTOCOL.md / docs/research/networking-models.md — nothing
 * decorative, nothing aspirational:
 *
 *   WebRTC DataChannel — the direct device-to-device lane
 *   SCTP · DTLS · UDP  — what that lane is literally made of (RFC 8831)
 *   TLS · TCP          — the relay/signaling lane's transport (WSS/HTTPS)
 *   AES-256-GCM        — the chunk encryption every byte travels inside
 *   ML-KEM-768         — Circle's hybrid post-quantum key establishment
 *
 * The row is one quiet link to the docs, where each claim is spelled out
 * with its RFC. It renders no logos because these protocols have none —
 * pretending otherwise would be exactly the kind of fake the strip exists
 * to contradict.
 */
const MARKS: string[] = ['WebRTC', 'SCTP', 'DTLS', 'TLS 1.3', 'AES-256-GCM', 'ML-KEM-768'];

export const TransportStrip: React.FC<{ className?: string }> = ({ className }) => {
  const { t } = useI18n();
  return (
    <a
      href="/docs"
      data-testid="transport-strip"
      aria-label={t('nav.docs')}
      className={`group flex min-h-[44px] select-none flex-wrap items-center justify-center gap-x-1 gap-y-1 px-3 no-underline ${className ?? ''}`}
    >
      {MARKS.map((mark, i) => (
        <React.Fragment key={mark}>
          {i > 0 && <span aria-hidden className="mx-1 text-[10px] text-apple-ink-muted/40 dark:text-white/25">·</span>}
          <span className="text-[10.5px] font-medium uppercase tracking-[0.14em] text-apple-ink-muted/70 transition-colors group-hover:text-apple-ink dark:text-white/40 dark:group-hover:text-white/80">
            {mark}
          </span>
        </React.Fragment>
      ))}
    </a>
  );
};
