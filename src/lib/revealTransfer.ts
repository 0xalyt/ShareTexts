// Reveal a transfer card in the scrollable thread. Explicit navigation wins
// over the automatic follow — immediately, not when the animated scroll
// happens to cross the bottom threshold: while the reveal animation is still
// passing through the bottom region the scroll handler honestly reads
// atBottom, and a tick-driven follow firing in that window would yank the
// scroll back down and destroy the reveal it was animating toward. The stamp
// keeps the follow suppressed for the animation's first second (the follow
// effect reads lastRevealAtRef); afterwards the settled scroll position —
// honestly measured — decides whether following resumes.
export function revealTransferCard(opts: {
  scrollEl: HTMLElement | null;
  messageId: string;
  quietMotion: boolean;
  scrollingToEndRef: { current: boolean };
  atBottomRef: { current: boolean };
  lastRevealAtRef: { current: number };
}): void {
  requestAnimationFrame(() => {
    // The newly selected thread can start its own follow while mounting.
    // Explicit navigation wins after that handoff, even if it won't move.
    opts.scrollingToEndRef.current = false;
    opts.atBottomRef.current = false;
    opts.lastRevealAtRef.current = Date.now();
    const card = Array.from<HTMLElement>(opts.scrollEl?.querySelectorAll('[data-transfer-message]') ?? [])
      .find(element => element.dataset.transferMessage === opts.messageId);
    card?.scrollIntoView({ block: 'center', behavior: opts.quietMotion ? 'instant' : 'smooth' });
  });
}
