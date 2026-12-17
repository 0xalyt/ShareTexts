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
//   the bottom resumes following, one that ended upthread does not. Settle is
//   detected by movement, never guessed by the clock: a fixed timer measures
//   mid-animation under load and misreads the delta, which is how a genuine
//   navigation could still be yanked back. The scroll is settled when its
//   position has not changed across three 100ms samples (Safari has no
//   scrollend event). A hard cap retires the watcher in pathological cases;
//   whenever it fires, the delta check below is still the honest measure,
//   because a no-op reveal never moves at all and settles in the first
//   samples, while a genuine navigation only ever reads more travelled.
// A second reveal started while the first is still travelling retires the
// first watcher: without the generation check it would clear the in-flight
// flag mid-animation and reopen exactly the yank window this file exists to
// close.
//
// The reveal also RE-TARGETS: scrollIntoView animates toward the position
// the card occupied when the animation started, and an active transfer keeps
// shifting row heights while it streams — the CI evidence was a reveal that
// ended 24px off centre because the layout churned under it. The reader
// asked for the card centred, so after each settle the centre error is
// re-measured and a residual error re-scrolls, up to four corrections. The
// moment the reader touches the scroll themselves their input retires the
// watcher (cancelRevealNavigation): the feature never fights the hand.
let revealGeneration = 0;

// The reader's own hand wins over every programmatic scroll, always. Wired
// into the same user-input handlers that disengage the automatic follow.
export function cancelRevealNavigation(refs: {
  revealInFlightRef: { current: boolean };
  missedFollowRef: { current: boolean };
}): void {
  revealGeneration += 1;
  refs.revealInFlightRef.current = false;
  refs.missedFollowRef.current = false;
}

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
      const generation = ++revealGeneration;
      const finish = () => {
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
      };
      const centreError = () => {
        const rr = card.getBoundingClientRect();
        const cc = el.getBoundingClientRect();
        return (rr.top + rr.bottom - cc.top - cc.bottom) / 2;
      };
      const watch = (correctionsLeft: number) => {
        let lastTop = el.scrollTop;
        let stableSamples = 0;
        let elapsed = 0;
        const watcher = setInterval(() => {
          elapsed += 100;
          if (!el.isConnected || generation !== revealGeneration) {
            clearInterval(watcher);
            if (generation === revealGeneration) opts.revealInFlightRef.current = false;
            return;
          }
          const now = el.scrollTop;
          if (Math.abs(now - lastTop) < 1) stableSamples += 1;
          else stableSamples = 0;
          lastTop = now;
          if (stableSamples >= 3 || elapsed >= 5000) {
            clearInterval(watcher);
            // The one-shot animation aimed at where the card WAS. Streaming
            // progress shifts the layout mid-flight, so a settle can still
            // leave the card off-centre: correct toward it again. The slack
            // sits inside the three-pixel centering contract, and the
            // iteration cap — not the slack — is what bounds the pathology.
            if (Math.abs(centreError()) > 2 && correctionsLeft > 0 && generation === revealGeneration) {
              card.scrollIntoView({ block: 'center', behavior: opts.quietMotion ? 'instant' : 'smooth' });
              watch(correctionsLeft - 1);
              return;
            }
            finish();
          }
        }, 100);
      };
      watch(4);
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
