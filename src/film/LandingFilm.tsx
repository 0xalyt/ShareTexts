import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { landingDuration, landingEdit } from '../../film/landing-cut.mjs';
import endMark from '../../film/sharetexts-end-mark.png';
import { LookContext } from './story-kit/looks';
import { Frame, Native, Pixels, VideoCard, type Meta, type Rect } from './StoryFilm';
import './landing-film.css';

type FilmMeta = Meta & { motion: Record<string, { file: string; time: number }[]> };
const cover = '/film/out/story-fixtures/Cover%20photo.jpg';
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ramp = (t: number, a: number, b: number) => {
  const p = clamp((t - a) / (b - a));
  return p ** 3 * (p * (p * 6 - 15) + 10);
};
const mix = (a: number, b: number, p: number) => a + (b - a) * p;
const pose = (x: number, y: number, s = 1, yaw = 0, pitch = 0, roll = 0) =>
  `translate3d(${x}px,${y}px,0) translate(-50%,-50%) rotateX(${pitch}deg) rotateY(${yaw}deg) rotateZ(${roll}deg) scale(${s})`;
const expand = (rect: Rect, x: number, y: number) => ({ ...rect, width: rect.width + x, height: rect.height + y });

export function LandingFilm() {
  const params = new URLSearchParams(location.search);
  const dark = params.get('theme') === 'dark';
  const mobile = params.get('framing') === 'phone';
  const W = mobile ? 1440 : 1920;
  const H = 1080;
  const mid = W / 2;
  const root = `/film/out/story-v8-native-${dark ? 'dark' : 'light'}`;
  const [meta, setMeta] = useState<FilmMeta | null>(null);
  const [t, setTime] = useState(0);
  const { pick, pair, send, accept, receipt, open, montage, landings, brand, loop } = landingEdit;

  useEffect(() => {
    let live = true;
    void fetch(`${root}/native-ui.json`).then(r => {
      if (!r.ok) throw Error('Capture the local clients before rendering');
      return r.json();
    }).then((m: FilmMeta) => {
      if (!m.motion?.['open-photo']?.length || !m.anchors['laptop-photo-offer']) throw Error('Capture the V13 live actions before rendering');
      if (live) setMeta(m);
    });
    return () => { live = false; };
  }, [root]);

  useEffect(() => {
    if (!meta) return;
    window.__film = async time => {
      flushSync(() => setTime(time < 0 ? -1 : time % landingDuration));
      await Promise.all([...document.images].filter(i => i.getBoundingClientRect().width).map(i => i.decode()));
      const video = document.querySelector<HTMLVideoElement>('.sh-rapid video');
      if (!video) return;
      if (video.readyState < 2) await new Promise<void>((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true });
        video.addEventListener('error', () => reject(Error('Received video unavailable')), { once: true });
      });
      const target = Math.min(video.duration - .04, Math.max(0, time - landings[2] + .45));
      if (Math.abs(video.currentTime - target) > .002) await new Promise<void>(resolve => {
        video.addEventListener('seeked', () => resolve(), { once: true });
        video.currentTime = target;
      });
      if (Math.abs(video.currentTime - target) > .03) throw Error('Received video could not seek');
    };
    return () => { delete window.__film; };
  }, [meta, landings]);

  if (!meta) return null;
  const a = meta.anchors;
  const poster = t < 0;
  const photoRect = expand(a['laptop-photo-image'], 14, 14);
  const offerRect = { x: 504, y: a['laptop-photo-offer'].y - 163, width: 544, height: 465 };
  const motion = (name: string, time: number) => {
    const frames = meta.motion[name];
    let index = frames.length - 1;
    while (index > 0 && frames[index].time > time) index--;
    return `${root}/${frames[index].file}`;
  };
  const phone = (state: string, x: number, y: number, s: number, yaw: number, pitch: number, roll: number, clip?: string) =>
    <div className="sh-phone" style={{ transform: pose(x, y, s, yaw, pitch, roll) }}>
      <div className="sh-handset">
        {clip ? <Pixels src={clip} sourceWidth={402} sourceHeight={774} width={402} height={774} />
          : <Native root={root} actor="phone" state={state} width={402} height={774} />}
        <div className="sh-glass" />
      </div>
    </div>;
  const receiver = (state: string, x: number, y: number, width: number, height: number, yaw = 0, pitch = 0, crop?: Rect, clip?: string) =>
    <div className="sh-receiver" style={{ transform: pose(x, y, 1, yaw, pitch) }}>
      <Frame width={width}>
        {clip ? <Pixels src={clip} sourceWidth={1008} sourceHeight={655} width={width} height={height} crop={crop} />
          : <Native root={root} state={state} width={width} height={height} crop={crop} />}
      </Frame>
    </div>;
  const headline = (copy: string, x: number, y: number, p: number, overPhoto = false) =>
    <div className={`sh-title${overPhoto ? ' sh-over-photo' : ''}`} style={{ opacity: p, transform: pose(x, y + 24 * (1 - p)) }}>{copy}</div>;
  const openingPhoto = (time: number, opacity = 1) =>
    <div className="sh-opening" style={{ opacity }}>
      <img src={cover} alt="" style={{ transform: `scale(${mix(1.065, 1, ramp(time, 0, 2.36))})` }} />
    </div>;

  const intro = ramp(t, 2.08, 2.85);
  const toPair = ramp(t, pair - .64, pair + .20);
  const toSend = ramp(t, 6.54, 7.88);
  const press = ramp(t, send - .06, send + .07) * (1 - ramp(t, send + .07, send + .26));
  const travel = ramp(t, send + .13, 9.23);
  const seeOffer = ramp(t, 8.68, 9.37);
  const seeReceipt = ramp(t, 11.03, 11.65);
  const intoPhoto = ramp(t, open, open + 1.08);
  const intoMontage = ramp(t, montage - .24, montage + .16);
  const ontoBrand = ramp(t, brand - .25, brand + .33);
  const intoLoop = ramp(t, loop, landingDuration - .03);
  const slide = ramp(t, landings[1] - .30, landings[1] + .14) + ramp(t, landings[2] - .30, landings[2] + .14);
  const slideSpeed = Math.abs(slide - (ramp(t - .017, landings[1] - .30, landings[1] + .14) + ramp(t - .017, landings[2] - .30, landings[2] + .14)));
  const step = W * .93;
  const video = a['laptop-video-card'];
  const close = mix(mobile ? 3.25 : 3.7, mobile ? 2.72 : 2.95, ramp(t, pick, pick + 1.05));
  const pairX = W * (mobile ? .32 : .26);
  const closeY = H / 2 - (a['phone-photo-send'].y - 435) * close;
  const phoneX = mix(mix(mid - W * .045, pairX, toPair), mid - (mobile ? 350 : 440), toSend);
  const phoneY = mix(mix(closeY, mobile ? 685 : 620, toPair), -405, toSend);
  const phoneScale = mix(mix(close, mobile ? 1.02 : 1.12, toPair), mobile ? 3.15 : 3.85, toSend) * (1 - .013 * press);
  const receiveWidth = W * (mobile ? .85 : .75);
  const openWidth = mix(receiveWidth, W * (mobile ? 1.1 : 1.04), intoPhoto);

  return <LookContext.Provider value={{ theme: dark ? 'dark' : 'light', palette: 'accent', fidelity: 'realistic', layout: mobile ? 'compact' : 'wide' }}>
    <div className={`sf-stage ss-stage sh-stage${dark ? ' sf-dark' : ''}${mobile ? ' sh-mobile' : ''}${poster ? ' sh-poster' : ''}`} style={{ width: W }} data-film-time={t}>
      <div className="sh-light" style={{ transform: `scale(1.14) translateX(${mix(-25, 55, toPair) * (dark ? 1 : .55)}px)` }} />
      {poster ? <div className="sh-world">
        {receiver('photo-received', W * (mobile ? .55 : .65), H * (mobile ? .41 : .51), W * (mobile ? .82 : .65), mobile ? 679 : 655, dark ? -9 : -5, 0, photoRect)}
        {phone('photo-staged', W * (mobile ? .23 : .207), H * (mobile ? .62 : .54), mobile ? 1.25 : 1.27, dark ? 16 : 11, -4, -7)}
      </div> : <>
        {t < 2.85 && openingPhoto(t, 1 - intro)}
        {t < 2.62 && headline('On your phone.', mid, 245, ramp(t, .12, .56) * (1 - ramp(t, 1.93, 2.56)), true)}
        {t >= 2.06 && t < 8.83 && <div className="sh-world" style={{ opacity: intro * (1 - ramp(t, send + .10, 8.83)) }}>
          {toPair > 0 && t < 8.38 && <div className="sh-depth" style={{ opacity: toPair * (1 - toSend), filter: `blur(${1.3 + 3.2 * toSend}px)` }}>
            {receiver('initial', W * (mobile ? .69 : .67) + 80 * (1 - toPair), mobile ? 390 : 590, W * (mobile ? .66 : .62), mobile ? 535 : 660, dark ? -19 : -12, dark ? 12 : 8)}
          </div>}
          {phone('photo-staged', phoneX, phoneY, phoneScale, mix(dark ? 15 : 9, 0, Math.max(toPair, toSend)), mix(-4, 2, toPair), mix(-6, -1, toSend), t < pick + .62 ? motion('pick-photo', t - pick) : t > send - .18 ? motion('send-photo', t - send) : undefined)}
        </div>}
        {t >= 5.12 && t < 7.63 && headline('On your laptop.', mid, mobile ? 124 : 172, ramp(t, 5.12, 5.64) * (1 - ramp(t, 7.13, 7.63)))}
        {t >= send + .08 && t < 9.33 && <div className="sh-flight" style={{
          width: mix(264, W * .81, travel), aspectRatio: '1.48', opacity: ramp(t, send + .08, send + .27) * (1 - ramp(t, 8.87, 9.33)),
          transform: pose(mix(mid - W * .20, mid, travel), mix(635, 515, travel) - 40 * Math.sin(Math.PI * travel), 1, -9 * (1 - travel), 0, -6 * (1 - travel)),
          filter: `blur(${4 * Math.sin(Math.PI * travel)}px)`,
        }}><img src={cover} alt="" /></div>}
        {t >= 8.68 && t < 11.65 && <div className="sh-world" style={{ opacity: seeOffer * (1 - seeReceipt) }}>
          {receiver('photo-offer', mid + 155 * (1 - seeOffer), 557 + 66 * (1 - seeOffer), W * (mobile ? .77 : .59), 852, (dark ? -16 : -10) * (1 - seeOffer), 3 * (1 - seeOffer), offerRect, t > accept - .15 ? motion('accept-photo', t - accept) : undefined)}
        </div>}
        {t >= 11.03 && t < montage + .16 && <div className="sh-world" style={{ opacity: seeReceipt * (1 - intoMontage) }}>
          <div className="sh-proof" style={{ opacity: 1 - ramp(t, 13.55, 14.14) }}>
            {receiver('photo-received', mid, 554 - 20 * intoPhoto, openWidth, mix(mobile ? 696 : 738, 1070, intoPhoto), 0, 0,
              { x: mix(photoRect.x, 504, intoPhoto), y: mix(photoRect.y, 327, intoPhoto), width: mix(photoRect.width, 1008, intoPhoto), height: mix(photoRect.height, 655, intoPhoto) },
              t >= open - .12 ? motion('open-photo', t - open) : undefined)}
          </div>
          {t >= 13.53 && <div className="sh-opening sh-payoff" style={{ opacity: ramp(t, 13.53, 14.14) }}><img src={cover} alt="" /></div>}
          {headline('There it is.', mid, 830, ramp(t, receipt + 2.32, 14.45) * (1 - ramp(t, 15.15, montage + .10)), true)}
        </div>}
        {t >= montage - .24 && t <= brand + .33 && <div className="sh-rapid" style={{ opacity: intoMontage * (1 - ontoBrand) }}>
          {headline('And anything else.', mid, 152, ramp(t, montage - .03, montage + .36))}
          {[expand(a['laptop-text'], 28, 24), a['laptop-file'], video].map((crop, i) => {
            const d = i - slide;
            if (Math.abs(d) > 1.25) return null;
            const width = Math.min(W * .82, (i === 0 ? 380 : 662) * crop.width / crop.height);
            const settle = 1 - .045 * (1 - ramp(t, landings[i], landings[i] + .25));
            return <div className={i === 1 ? 'sh-file-pair' : 'sh-plaque'} key={i} style={{ transform: pose(mid + d * step, 604 + 42 * Math.abs(d), settle, -19 * d, 0, 4 * d), filter: `blur(${Math.min(5, 30 * slideSpeed * Math.abs(d))}px)` }}>
              {i === 2 ? <VideoCard root={root} card={crop} video={a['laptop-video']} width={width} playing />
                : i === 0 ? <Native root={root} state="text-received" crop={crop} width={width} height={width * crop.height / crop.width} />
                : [crop, a['laptop-archive']].map((file, index) => {
                  const fileWidth = W * (mobile ? .68 : .44);
                  return <div key={index}><Native root={root} state={index === 0 ? 'file-received' : 'archive-received'} crop={file} width={fileWidth} height={fileWidth * file.height / file.width} /></div>;
                })}
            </div>;
          })}
        </div>}
        {t >= brand - .25 && <div className="sh-mark" style={{ opacity: ontoBrand * (1 - intoLoop), transform: `scale(${.935 + .065 * ontoBrand})` }}>
          <img src={endMark} alt="" /><span>ShareTexts</span>
        </div>}
        {t >= loop && openingPhoto(0, intoLoop)}
      </>}
    </div>
  </LookContext.Provider>;
}
