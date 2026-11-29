import { useEffect, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { Phone } from './story-kit/phone';
import { LookContext } from './story-kit/looks';
import { Frame, Native, VideoCard, type Meta, type Rect } from './StoryFilm';
import './landing-film.css';

/** Offline, deterministic 14-second edit. No captions or simulated product UI.
 * All message cards come from two actual local-Worker clients. */
export const LANDING_DURATION = 14;
export const LANDING_POSTER_TIME = 13;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => { const p = clamp(n); return p ** 3 * (p * (p * 6 - 15) + 10); };
const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
const pose = (x: number, y: number, scale = 1, ry = 0, rz = 0): CSSProperties => ({
  transform: `translate3d(${x}px,${y}px,0) translate(-50%,-50%) scale(${scale}) rotateY(${ry}deg) rotateZ(${rz}deg)`,
});

export function LandingFilm() {
  const params = new URLSearchParams(location.search);
  const dark = params.get('theme') === 'dark';
  const compact = params.get('framing') === 'phone';
  const W = compact ? 1440 : 1920;
  const root = `/film/out/story-v8-native-${dark ? 'dark' : 'light'}`;
  const [meta, setMeta] = useState<Meta | null>(null);
  const [time, setTime] = useState(0);

  useEffect(() => {
    let live = true;
    void fetch(`${root}/native-ui.json`).then(r => {
      if (!r.ok) throw Error('Capture the v8 local clients before rendering');
      return r.json();
    }).then((m: Meta) => {
      if (m.captureVersion !== 4 || !m.anchors['laptop-files']) throw Error('Landing film requires v4 captures including PDF and ZIP');
      if (live) setMeta(m);
    });
    return () => { live = false; };
  }, [root]);

  useEffect(() => {
    if (!meta) return;
    window.__film = async t => {
      flushSync(() => setTime(((t % LANDING_DURATION) + LANDING_DURATION) % LANDING_DURATION));
      await Promise.all([...document.images].filter(i => i.getBoundingClientRect().width).map(i => i.decode()));
      const video = document.querySelector<HTMLVideoElement>('.sf-video-card video');
      if (video) {
        if (video.readyState < 2) await new Promise<void>((resolve, reject) => {
          video.addEventListener('loadeddata', () => resolve(), { once: true });
          video.addEventListener('error', () => reject(Error('Native video unavailable')), { once: true });
        });
        const target = Math.min(video.duration - .04, Math.max(0, t - 8.9));
        if (Math.abs(video.currentTime - target) > .002) await new Promise<void>(resolve => {
          video.addEventListener('seeked', () => resolve(), { once: true });
          video.currentTime = target;
        });
        if (Math.abs(video.currentTime - target) > .03) throw Error('Received video could not seek: check authoring server byte ranges');
      }
    };
    return () => { delete window.__film; };
  }, [meta]);

  if (!meta) return null;
  const photo = meta.anchors['laptop-photo'];
  const text = meta.anchors['laptop-text'];
  const words = { ...text, width: text.width + 40, height: text.height + 30 };
  const files = meta.anchors['laptop-files'];
  const movie = meta.anchors['laptop-video-card'];
  const video = meta.anchors['laptop-video'];
  const starts = [.25, 3.1, 5.5, 8, 11.4];
  const phase = time < starts[1] ? 0 : time < starts[2] ? 1 : time < starts[3] ? 2 : time < starts[4] ? 3 : 4;
  const local = time - starts[phase];
  const flight = ease((local - .15) / .85);
  const landed = local >= 1;
  const summary = time < .25 || phase === 4 && landed;
  const display = summary ? 4 : landed ? phase : phase === 0 ? 4 : phase - 1;
  const crops = [photo, words, files, movie];
  const states = ['photo-received', 'text-received', 'archive-received', 'playback-0'];
  const phoneStates = ['photo-sent', 'text-sent', 'archive-sent', 'video-sent', 'final'];
  const width = compact ? 850 : 1050;
  const cell = (width - 72) / 2;
  const phoneX = W * (compact ? .19 : .21);
  const targetX = W * (compact ? .67 : .66);
  const arc = Math.sin(flight * Math.PI);
  const message = (i: number, w: number, crop: Rect = crops[i]) => i === 3
    ? <VideoCard root={root} card={movie} video={video} width={w} playing={phase === 3 && landed || phase === 4 && !landed} />
    : <Native root={root} state={i === 1 && time >= 4.65 && phase === 1 ? 'text-copied' : states[i]} crop={crop} width={w} height={w * crop.height / crop.width} />;

  return <LookContext.Provider value={{ theme: dark ? 'dark' : 'light', palette: 'accent', fidelity: 'realistic', layout: compact ? 'compact' : 'wide' }}>
    <div className={`sf-stage ss-stage sh-stage${dark ? ' sf-dark' : ''}`} style={{ width: W }} data-theme={dark ? 'dark' : 'light'} data-film-time={time}>
      <div className="sf-ground"><div className="sf-color sf-blue" /><div className="sf-color sf-coral" /><div className="sf-color sf-gold" /><div className="sf-ground-glass" /></div>
      <div className="sh-world">
        <div className="sh-phone" style={pose(phoneX - arc * 12, 557 + arc * 18, compact ? .79 : .90, 8 - arc * 3, -3)}>
          <Phone width={430} frame="silver" dark={dark}><Native root={root} actor="phone" state={summary ? 'final' : phoneStates[phase]} width={402} height={774} /></Phone>
        </div>
        <div className="sh-receiver" style={pose(targetX + arc * 16, 548 - arc * 12, 1, -7 + arc * 4, 1 - arc)}>
          <Frame width={width}>
            {display === 4 ? <div className="sh-grid" style={{ width }}>
              {[0, 2, 1, 3].map(i => <div key={i}>{message(i, cell)}</div>)}
            </div> : message(display, width)}
          </Frame>
        </div>
        {phase < 4 && local >= .15 && local < 1 && <div className="sh-flight" style={{
          ...pose(lerp(phoneX, targetX, flight), 548 - arc * (compact ? 185 : 230), lerp(.25, 1, flight), lerp(12, -7, flight), -arc * 7),
          width, opacity: local < .28 ? ease((local - .15) / .13) : 1,
        }}>{message(phase, width)}</div>}
      </div>
    </div>
  </LookContext.Provider>;
}
