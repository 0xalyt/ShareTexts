import { useEffect, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { ShareTextsLogo } from '../components/ShareTextsLogo';
import { landingDuration, landingEdit, landingTransfers } from '../../film/landing-cut.mjs';
import { Phone } from './story-kit/phone';
import { LookContext } from './story-kit/looks';
import { Frame, Native, VideoCard, type Meta } from './StoryFilm';
import './landing-film.css';

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => { const p = clamp(n); return p ** 3 * (p * (p * 6 - 15) + 10); };
const ramp = (time: number, from: number, to: number) => ease((time - from) / (to - from));
const mix = (a: number, b: number, p: number) => a + (b - a) * p;
const pose = (x: number, y: number, scale = 1, ry = 0, rz = 0): CSSProperties => ({
  transform: `translate3d(${x}px,${y}px,0) translate(-50%,-50%) scale(${scale}) rotateY(${ry}deg) rotateZ(${rz}deg)`,
});
const staged = ['photo-staged', 'text-composed', 'archive-staged', 'video-staged'];
const sent = ['photo-sent', 'text-sent', 'archive-sent', 'video-sent'];
const received = ['photo-received', 'text-received', 'archive-received', 'playback-0'];
const flightHeights = [326, 173, 244, 290];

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
      if (!r.ok) throw Error('Capture the local clients before rendering');
      return r.json();
    }).then((m: Meta) => {
      if (m.captureVersion !== 4 || !m.anchors['laptop-files'] || !m.anchors['laptop-photo-image']) throw Error('Capture the current photo, PDF and ZIP checkpoints before rendering');
      if (live) setMeta(m);
    });
    return () => { live = false; };
  }, [root]);

  useEffect(() => {
    if (!meta) return;
    window.__film = async t => {
      const frameTime = t >= 0 ? t % landingDuration : (t % landingDuration + landingDuration) % landingDuration;
      flushSync(() => setTime(frameTime));
      await Promise.all([...document.images].filter(i => i.getBoundingClientRect().width).map(i => i.decode()));
      const video = document.querySelector<HTMLVideoElement>('.sh-receiver .sf-video-card video');
      if (!video) return;
      if (video.readyState < 2) await new Promise<void>((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true });
        video.addEventListener('error', () => reject(Error('Native video unavailable')), { once: true });
      });
      const target = Math.min(video.duration - .04, Math.max(0, frameTime - landingEdit.playback));
      if (Math.abs(video.currentTime - target) > .002) await new Promise<void>(resolve => {
        video.addEventListener('seeked', () => resolve(), { once: true });
        video.currentTime = target;
      });
      if (Math.abs(video.currentTime - target) > .03) throw Error('Received video could not seek: check authoring server byte ranges');
    };
    return () => { delete window.__film; };
  }, [meta]);

  if (!meta) return null;
  const phase = landingTransfers.findIndex((_, i) => i === 3 || time < landingTransfers[i + 1].send - .34);
  const { send, land } = landingTransfers[phase];
  const travel = ramp(time, send, land);
  const arc = Math.sin(Math.PI * travel);
  const inFlight = time >= send && time < land;
  const resolve = ramp(time, landingEdit.resolve, 13.36);
  const landed = time >= land;
  const display = phase - Number(!landed);
  const photo = meta.anchors['laptop-photo-image'];
  const text = meta.anchors['laptop-text'];
  const files = meta.anchors['laptop-files'];
  const movie = meta.anchors['laptop-video-card'];
  const crops = [photo, { ...text, width: text.width + 32, height: text.height + 24 }, files, movie];
  const width = compact ? 946 : 1144;
  const cell = (width - 64) / 2;
  const receiverHeight = compact ? 614 : 624;
  const shotWidth = (i: number) => Math.min(width * (i === 0 ? .79 : .91), (receiverHeight - 30) * crops[i].width / crops[i].height);
  const phoneX = W * (compact ? .18 : .22);
  const receiverX = W * (compact ? .645 : .65);
  const startX = phoneX + 86;
  const startY = phase === 0 || phase === 3 ? 658 : 704;
  const endY = 538;
  const takeoff = ramp(time, send - .16, send) * (1 - ramp(time, send, send + .18));
  const cameraToReceiver = ramp(time, send - .04, land + .40);
  const cameraOut = ramp(time, land + .75, phase === 3 ? landingEdit.resolve + .7 : landingTransfers[phase + 1].send - .34);
  const push = cameraToReceiver * (1 - cameraOut);
  const firstShot = (1 - ramp(time, .40, 1.42)) * Number(phase === 0);
  const zoom = 1 + firstShot * (compact ? .31 : .37) + push * (compact ? .19 : .29) - resolve * (compact ? .05 : .04);
  const cameraX = (W / 2 - phoneX - 226) * firstShot - push * (compact ? 111 : 206);
  const cameraY = -firstShot * 76 + push * 18 + resolve * 76;
  const landingScale = landed ? 1 + .025 * Math.sin((time - land) * 19) * Math.exp(-(time - land) * 10) : 1;
  const logo = ramp(time, 13.04, 13.66);
  const seam = 1 - ramp(time, .02, .38) + ramp(time, landingEdit.loop, 15.93);
  const message = (i: number, w: number, playing = false, copied = false) => i === 3
    ? <VideoCard root={root} card={movie} video={meta.anchors['laptop-video']} width={w} playing={playing} />
    : <Native root={root} state={copied ? 'text-copied' : received[i]} crop={crops[i]} width={w} height={w * crops[i].height / crops[i].width} />;

  return <LookContext.Provider value={{ theme: dark ? 'dark' : 'light', palette: 'accent', fidelity: 'realistic', layout: compact ? 'compact' : 'wide' }}>
    <div className={`sf-stage ss-stage sh-stage${dark ? ' sf-dark' : ''}`} style={{ width: W }} data-theme={dark ? 'dark' : 'light'} data-film-time={time}>
      <div className="sh-light" />
      <div className="sh-world" style={{ transform: `translate3d(${cameraX}px,${cameraY}px,0) scale(${zoom})` }}>
        <div className="sh-phone" style={pose(phoneX - arc * 32 - resolve * 12, 563 + arc * 29 + resolve * 26, (compact ? .79 : .88) * (1 - takeoff * .023 - resolve * .09), 17 - arc * 8, -7 + resolve * 3)}>
          <Phone width={430} frame="soft" dark={dark}><Native root={root} actor="phone" state={time < send ? staged[phase] : sent[phase]} width={393} height={757} /></Phone>
        </div>
        <div className="sh-receiver" style={pose(receiverX + arc * 22, 512 - arc * 12, landingScale, -12 + push * 11 + resolve * 4, 3 - push * 2.6)}>
          <Frame width={width}>
            <div className="sh-screen" style={{ width, height: receiverHeight }}>
              {display < 0 && <Native root={root} state="initial" width={width} height={receiverHeight} />}
              {display >= 0 && <div className="sh-receipt" style={{ opacity: 1 - resolve, transform: `scale(${1 - .10 * resolve})` }}>
                {message(display, shotWidth(display), display === 3 && time >= landingEdit.playback && resolve < 1, display === 1 && time >= landingEdit.copy)}
              </div>}
              {resolve > 0 && <div className="sh-grid" style={{ width }}>
                {[0, 1, 2, 3].map((i, row) => {
                  const p = ramp(time, landingEdit.resolve + landingEdit.receiptOffsets[row], 13.08 + landingEdit.receiptOffsets[row]);
                  return <div key={i} style={{ opacity: p, transform: `translate3d(0,${(1 - p) * 38}px,0)` }}>{message(i, cell)}</div>;
                })}
              </div>}
            </div>
          </Frame>
        </div>
        {inFlight && <div className="sh-flight" style={{
          ...pose(mix(startX, receiverX + arc * 22, travel), mix(startY, endY, travel) - arc * flightHeights[phase] * (compact ? .88 : 1), mix(phase === 0 ? .31 : .21, 1, travel), mix(18, -1, travel), -arc * (phase === 1 ? 4 : 12)),
          opacity: ramp(time, send, send + .10) * (1 - ramp(time, land - .055, land)),
        }}>{message(phase, shotWidth(phase))}</div>}
      </div>
      {logo > 0 && <div className="sh-mark" style={{ opacity: logo, transform: `translate3d(0,${(1 - logo) * 18}px,0)` }}><ShareTextsLogo size={64} />ShareTexts</div>}
      {seam > 0 && <div className="sh-seam" style={{ opacity: seam }}><img src="/film/out/story-fixtures/Cover%20photo.jpg" draggable={false} /></div>}
    </div>
  </LookContext.Provider>;
}
