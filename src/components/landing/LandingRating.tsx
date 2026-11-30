import { useEffect, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { signalingHttpBase, endpointSelectionSettled } from '../../lib/socket';
import { XProfileLink } from '../XProfileLink';

type Total = { average: number | null; count: number };
const KEY = 'sharetexts.public-rating.v1';
function savedVote(): { id: string; stars: number } | null {
  try {
    const vote = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return vote && typeof vote.id === 'string' && Number.isInteger(vote.stars) && vote.stars >= 1 && vote.stars <= 5 ? vote : null;
  } catch { return null; }
}
function validTotal(value: unknown): value is Total {
  if (!value || typeof value !== 'object') return false;
  const { count, average } = value as Total;
  return Number.isSafeInteger(count) && count >= 0 && (count === 0 ? average === null : typeof average === 'number' && average >= 1 && average <= 5);
}
async function requestTotal(signal: AbortSignal, vote?: { id: string; stars: number }): Promise<Total> {
  await endpointSelectionSettled();
  const base = signalingHttpBase();
  if (!base) throw new Error('unavailable');
  const response = await fetch(base + '/ratings', {
    method: vote ? 'POST' : 'GET', signal, cache: 'no-store',
    ...(vote ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(vote) } : {}),
  });
  if (!response.ok) throw new Error('unavailable');
  const total: unknown = await response.json();
  if (!validTotal(total)) throw new Error('invalid total');
  return total;
}

export function LandingRating() {
  const { t, lang } = useI18n();
  const section = useRef<HTMLElement>(null);
  const id = useRef(savedVote()?.id ?? crypto.randomUUID());
  const [mine, setMine] = useState(savedVote()?.stars ?? 0);
  const [total, setTotal] = useState<Total | null>(null);
  const [hover, setHover] = useState(0);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [visible, setVisible] = useState(false);
  const submitting = useRef(false);
  const revision = useRef(0);
  const submitController = useRef<AbortController | null>(null);
  useEffect(() => () => submitController.current?.abort(), []);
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
      if (document.hidden || inFlight || submitting.current) return;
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
    const sync = (event: StorageEvent) => { if (event.key === KEY) { setMine(savedVote()?.stars ?? 0); void refresh(); } };
    window.addEventListener('storage', sync);
    return () => { controller?.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('storage', sync); };
  }, [visible]);

  const rate = async (stars: number) => {
    if (submitting.current) return;
    submitting.current = true;
    revision.current++;
    setStatus('saving');
    const controller = new AbortController();
    submitController.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const vote = { id: id.current, stars };
      const next = await requestTotal(controller.signal, vote);
      setTotal(next); setMine(stars); setStatus('saved');
      try { localStorage.setItem(KEY, JSON.stringify(vote)); } catch { /* in-memory token remains stable this visit */ }
    } catch { if (submitController.current === controller) setStatus('error'); }
    finally { window.clearTimeout(timeout); submitting.current = false; }
  };
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  return <section ref={section} className="landing-rating" aria-labelledby="rating-title" data-testid="landing-rating">
    <div className="landing-rating-intro">
      {/* Only our maker's verified, existing X portrait. Random X users must
          not become pretend customers or endorsements. */}
      <XProfileLink size={48} testId="rating-maker" />
      <h2 id="rating-title" className="st-h2">{t('home.rating.title')}</h2>
      <p>{t('home.rating.body')}</p>
    </div>
    <div className="landing-rating-controls">
      <p className="landing-rating-score"><bdi>{total?.count ? number.format(total.average!) : number.format(3.5) + '+'}</bdi><small>/ 5</small></p>
      <p className="landing-rating-status">{total?.count ? t('home.rating.count', { count: new Intl.NumberFormat(lang).format(total.count) }) : t('home.rating.default')}</p>
      <div className="landing-stars" role="group" aria-label={t('home.rating.title')} onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map(stars => <button key={stars} type="button" aria-label={t('home.rating.star', { count: stars })} aria-pressed={mine === stars} disabled={status === 'saving'} data-filled={stars <= (hover || mine)} onMouseEnter={() => setHover(stars)} onFocus={() => setHover(stars)} onBlur={() => setHover(0)} onClick={() => void rate(stars)}><Star aria-hidden="true" /></button>)}
      </div>
      <p className="landing-rating-status" role="status">{t(status === 'saving' ? 'home.rating.saving' : status === 'saved' ? 'home.rating.saved' : status === 'error' ? 'home.rating.error' : 'home.rating.choose')}</p>
    </div>
  </section>;
}
