// Reveal a transfer card in the scrollable thread. Explicit navigation wins
// over the automatic follow — but only while it is genuinely navigation:
//
// - A reveal whose card is already centred changes nothing, so it must not
//   disengage anything either: the reader never left the bottom, and the
//   next overflowing arrival should still follow (the "no-op Show file"
//   contract in verify-composer).
// - A real reveal animates through the bottom region for a few hundred
//   milliseconds, and the scroll handler honestly reads atBottom the whole
//   time — without suppression any progress tick in that window would fire
//   the follow and yank the scroll back down, destroying the reveal it was
//   animating toward. So the follow is disengaged immediately and
//   revealInFlight suppresses re-following until the scroll settles.
// - At settle the geometry is re-measured honestly: a reveal that ended near
//   the bottom resumes following, one that ended upthread does not. The
//   timer is the cross-browser settle signal (Safari has no scrollend);
//   900ms covers the longest smooth-scroll the browsers produce here.
export function revealTransferCard(opts: {
  scrollEl: HTMLElement | null;
  messageId: string;
  quietMotion: boolean;
  scrollingToEndRef: { current: boolean };
  atBottomRef: { current: boolean };
  revealInFlightRef: { current: boolean };
  missedFollowRef: { current: boolean };
}): void {
  requestAnimationFrame(() => {
    const el = opts.scrollEl;
    const card = Array.from<HTMLElement>(el?.querySelectorAll('[data-transfer-message]') ?? [])
      .find(element => element.dataset.transferMessage === opts.messageId);
    if (!card || !el) return;
    const r = card.getBoundingClientRect();
    const c = el.getBoundingClientRect();
    const alreadyCentred = Math.abs((r.top + r.bottom - c.top - c.bottom) / 2) < 3;
    if (!alreadyCentred) {
      // The newly selected thread can start its own follow while mounting.
      // Explicit navigation wins after that handoff, even if it won't move.
      opts.scrollingToEndRef.current = false;
      opts.revealInFlightRef.current = true;
      const startTop = el.scrollTop;
      setTimeout(() => {
        opts.revealInFlightRef.current = false;
        const missed = opts.missedFollowRef.current;
        opts.missedFollowRef.current = false;
        // The intent signal is the journey, never post-arrival geometry: did
        // the navigation actually carry the reader UP the thread? Content
        // that arrived mid-animation grows the thread under a stationary
        // reader, so distance-from-bottom reads "away" for someone who never
        // moved — and progress ticks passing through the bottom region owe
        // follows to someone who was merely travelling through it. Only the
        // scroll delta separates navigating from staying.
        if (startTop - el.scrollTop > 40) {
          opts.atBottomRef.current = false;
          return;
        }
        if (missed) {
          opts.scrollingToEndRef.current = !opts.quietMotion;
          el.scrollTo({ top: el.scrollHeight, behavior: opts.quietMotion ? 'instant' : 'smooth' });
        }
      }, 900);
    }
    card.scrollIntoView({ block: 'center', behavior: opts.quietMotion ? 'instant' : 'smooth' });
  });
}

// The other half of the contract: fire the follow only when the reader is
// really at the bottom. A follow suppressed by in-flight explicit navigation
// is owed, not forgotten — missedFollowRef marks it and the reveal's settle
// replay collects it.
export function followIfAtBottom(opts: {
  scrollEl: HTMLElement | null;
  quietMotion: boolean;
  scrollingToEndRef: { current: boolean };
  revealInFlightRef: { current: boolean };
  missedFollowRef: { current: boolean };
}): void {
  if (opts.revealInFlightRef.current) {
    opts.missedFollowRef.current = true;
    return;
  }
  opts.scrollingToEndRef.current = !opts.quietMotion;
  opts.scrollEl?.scrollTo({ top: opts.scrollEl.scrollHeight, behavior: opts.quietMotion ? 'instant' : 'smooth' });
}
