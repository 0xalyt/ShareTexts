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

/** The share URL every surface must agree on: `/s/<short>#<ticket>` with
 *  the enrolment secret in the fragment. Centralised because v2 made the
 *  fragment load-bearing — two independent constructions already produced
 *  the swallowed-`?c=` enrolment break once. The QR payload adds its method
 *  hint as a QUERY param, and queries always precede the fragment. */
export function shareLinkUrl(origin: string, roomId: string, linkSecret?: string, code?: string): string {
  return `${origin}/s/${roomId.replace(/-/g, '').slice(0, 8)}${code ? `?c=${code}` : ''}${linkSecret ? `#${linkSecret}` : ''}`;
}

export function qrLinkUrl(origin: string, roomId: string, code: string, linkSecret?: string): string {
  return shareLinkUrl(origin, roomId, linkSecret, code);
}
