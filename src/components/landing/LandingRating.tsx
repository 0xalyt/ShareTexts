import React, { useEffect, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { signalingHttpBase, endpointSelectionSettled } from '../../lib/socket';
import { XProfileLink } from '../XProfileLink';

type Vote = { id: string; stars: number; handle?: string };
type Total = { average: number | null; count: number; raters?: string[] };
const HANDLE = /^[a-z0-9_]{1,15}$/i;
const KEY = 'sharetexts.public-rating.v1';
const ID_KEY = KEY + '.identity';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function savedVote(): Vote | null {
  try {
    const vote = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return vote && typeof vote.id === 'string' && UUID.test(vote.id) && Number.isInteger(vote.stars) && vote.stars >= 1 && vote.stars <= 5 ? { id: vote.id, stars: vote.stars, handle: typeof vote.handle === 'string' && HANDLE.test(vote.handle) ? vote.handle : '' } : null;
  } catch { return null; }
}
// Persist identity separately from acknowledgement: a response lost after the
// server commits must not lose the token needed to update/remove that vote.
function browserIdentity(fallback: string): string {
  try {
    const identity = savedVote()?.id ?? localStorage.getItem(ID_KEY);
    if (identity && UUID.test(identity)) return identity;
    localStorage.setItem(ID_KEY, fallback);
  } catch { /* Storage-disabled browsers keep a stable token for this visit. */ }
  return fallback;
}
function validTotal(value: unknown): value is Total {
  if (!value || typeof value !== 'object') return false;
  const { count, average, raters } = value as Total;
  return Number.isSafeInteger(count) && count >= 0 && (count === 0 ? average === null : typeof average === 'number' && average >= 1 && average <= 5) && (raters === undefined || (Array.isArray(raters) && raters.length <= 12 && raters.every(handle => typeof handle === 'string' && HANDLE.test(handle))));
}
async function requestTotal(signal: AbortSignal, vote?: Vote): Promise<Total> {
  await endpointSelectionSettled();
  const base = signalingHttpBase();
  if (!base) throw new Error('unavailable');
  const response = await fetch(base + '/ratings', {
    method: vote ? 'POST' : 'GET', signal, cache: 'no-store',
    ...(vote ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(vote) } : {}),
  });
  if (!response.ok) throw response;
  const total: unknown = await response.json();
  if (!validTotal(total)) throw new Error('invalid total');
  return total;
}

function RaterAvatar({ handle }: { handle: string; key?: React.Key }) {
  const [source, setSource] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = '';
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    void (async () => {
      try {
        const response = await fetch(signalingHttpBase() + '/ratings/avatar/' + handle, { signal: controller.signal, referrerPolicy: 'no-referrer' });
        if (!response.ok) return;
        const photo = await response.blob();
        if (controller.signal.aborted || !['image/jpeg', 'image/png', 'image/webp'].includes(photo.type) || photo.size > 65536) return;
        objectUrl = URL.createObjectURL(photo);
        setSource(objectUrl);
      } catch { /* Unavailable photos become initials, never fake people. */ }
      finally { window.clearTimeout(timeout); }
    })();
    return () => { controller.abort(); window.clearTimeout(timeout); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [handle]);
  return <a className="landing-rater" href={'https://x.com/' + handle} target="_blank" rel="noopener noreferrer" aria-label={'@' + handle + ' — X'} title={'@' + handle}>
    {source ? <img src={source} width="44" height="44" alt="" onError={() => setSource('')} /> : <span aria-hidden="true">{handle.slice(0, 2).toUpperCase()}</span>}
  </a>;
}

export function LandingRating() {
  const { t, lang } = useI18n();
  const section = useRef<HTMLElement>(null);
  const [initial] = useState(() => savedVote());
  const [token] = useState(() => browserIdentity(initial?.id ?? crypto.randomUUID()));
  const id = useRef(token);
  const [mine, setMine] = useState(initial?.stars ?? 0);
  const [handle, setHandle] = useState(initial?.handle ?? '');
  const [invalidHandle, setInvalidHandle] = useState(false);
  const handleInput = useRef<HTMLInputElement>(null);
  const [total, setTotal] = useState<Total | null>(null);
  const [hover, setHover] = useState(0);
  const [pending, setPending] = useState(0);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error' | 'limited'>('idle');
  const [visible, setVisible] = useState(false);
  const submitting = useRef(false);
  const revision = useRef(0);
  const lastRead = useRef(0);
  const submitController = useRef<AbortController | null>(null);
  useEffect(() => () => submitController.current?.abort(), []);
  useEffect(() => {
    // A storage event matters even while this section is offscreen. Network
    // visibility and browser identity are deliberately separate lifecycles.
    const sync = (event: StorageEvent) => {
      if (event.key !== null && event.key !== KEY && event.key !== ID_KEY) return;
      id.current = browserIdentity(id.current);
      const vote = savedVote();
      setMine(vote?.stars ?? 0);
      if (!submitting.current) setHandle(vote?.handle ?? '');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    const target = section.current;
    if (!target) return;
    if (!('IntersectionObserver' in window)) { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let controller: AbortController | null = null;
    let inFlight = false;
    const refresh = async () => {
      if (document.hidden || inFlight || submitting.current || Date.now() - lastRead.current < 60_000) return;
      lastRead.current = Date.now();
      inFlight = true;
      const request = new AbortController();
      controller = request;
      const version = revision.current;
      const timeout = window.setTimeout(() => request.abort(), 8000);
      try { const next = await requestTotal(request.signal); if (!request.signal.aborted && revision.current === version) setTotal(next); }
      catch { /* Old Worker/offline: the labelled starting display stays. */ }
      finally { window.clearTimeout(timeout); inFlight = false; }
    };
    void refresh();
    // Only a visible section reads, at most once a minute. The Worker shares
    // that read across visitors; there is no per-frame or background traffic.
    const timer = window.setInterval(() => void refresh(), 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { controller?.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [visible]);

  const rate = async (stars: number) => {
    if (submitting.current) return;
    const publicHandle = handle.trim().replace(/^@/, '').toLowerCase();
    if (publicHandle && !HANDLE.test(publicHandle)) { setInvalidHandle(true); handleInput.current?.focus(); return; }
    setInvalidHandle(false);
    submitting.current = true;
    revision.current++;
    setPending(stars);
    setStatus('saving');
    const controller = new AbortController();
    submitController.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      id.current = browserIdentity(id.current);
      const vote = { id: id.current, stars, handle: publicHandle };
      const next = await requestTotal(controller.signal, vote);
      setTotal(next); setMine(stars); setStatus('saved');
      try { localStorage.setItem(KEY, JSON.stringify(vote)); } catch { /* in-memory token remains stable this visit */ }
    } catch (error) { if (submitController.current === controller) setStatus(error instanceof Response && error.status === 429 ? 'limited' : 'error'); }
    finally { window.clearTimeout(timeout); submitting.current = false; setPending(0); }
  };
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  return <section ref={section} className="landing-rating" aria-labelledby="rating-title" data-testid="landing-rating">
    <div className="landing-rating-intro">
      <div className="landing-raters">
        <XProfileLink size={44} testId="rating-maker" />
        {[...new Set<string>(total?.raters ?? [])].filter(rater => rater !== '0xalyt').map(rater => <RaterAvatar key={rater} handle={rater} />)}
      </div>
      <h2 id="rating-title" className="st-h2">{t('home.rating.title')}</h2>
      <p>{t('home.rating.body')}</p>
    </div>
    <div className="landing-rating-controls">
      <p className="landing-rating-score"><bdi>{total?.count ? number.format(total.average!) : number.format(3.5) + '+'}</bdi><small>/ 5</small></p>
      <p className="landing-rating-status">{total?.count ? t('home.rating.count', { count: new Intl.NumberFormat(lang).format(total.count) }) : t('home.rating.default')}</p>
      <label className="landing-rating-label" htmlFor="rating-handle">{t('home.rating.handle')}</label>
      <input ref={handleInput} id="rating-handle" className="landing-rating-input" value={handle} onChange={event => { setHandle(event.target.value); setInvalidHandle(false); }} autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={16} placeholder="@" aria-invalid={invalidHandle} aria-describedby="rating-handle-help" disabled={status === 'saving'} />
      <p id="rating-handle-help" className="landing-rating-help">{t(invalidHandle ? 'home.rating.invalidHandle' : 'home.rating.public')}</p>
      <div className="landing-stars" role="group" aria-label={t('home.rating.title')} onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map(stars => <button key={stars} type="button" aria-label={t('home.rating.star', { count: stars })} aria-pressed={(pending || mine) === stars} disabled={status === 'saving'} data-filled={stars <= (pending || hover || mine)} onMouseEnter={() => setHover(stars)} onFocus={() => setHover(stars)} onBlur={() => setHover(0)} onClick={() => void rate(stars)}><Star aria-hidden="true" /></button>)}
      </div>
      {mine > 0 && <button className="landing-rating-update" type="button" onClick={() => void rate(mine)} disabled={status === 'saving'}>{t('home.rating.update')}</button>}
      <p className="landing-rating-status" role="status">{t(status === 'saving' ? 'home.rating.saving' : status === 'saved' ? 'home.rating.saved' : status === 'limited' ? 'home.rating.limited' : status === 'error' ? 'home.rating.error' : 'home.rating.choose')}</p>
    </div>
  </section>;
}
