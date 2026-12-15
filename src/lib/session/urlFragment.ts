/* The fragment-carried enrolment secret of the URL this page was opened
 * with (docs/paul-room-v2.md:41). Fragments never reach the server, which
 * is exactly why the key can travel in them. Bare fragment, no prefix.
 * Dependency-free by design: the join flow reads it synchronously, and the
 * enrolment module it conceptually belongs to is lazy-loaded. */
export function fragmentLinkSecret(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const raw = window.location.hash.replace(/^#/, '').trim();
  return raw || undefined;
}
