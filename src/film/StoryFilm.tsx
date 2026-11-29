import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowUpRight, Check, ChevronLeft, Folder, Image as ImageIcon, Laptop, MoreHorizontal, Plus, Search, Share2, Wifi } from 'lucide-react';
import { Phone } from './story-kit/phone';
import { Window } from './story-kit/window';
import { LookContext } from './story-kit/looks';
import './story-kit/stage.css';
import { ShareTextsLogo } from '../components/ShareTextsLogo';
import './story-film.css';

/** Offline editorial film. Product pixels are real two-client local-Worker
 * checkpoints; the surrounding desktop is an illustrative everyday context. */
export const STORY_DURATION = 30;
export type Rect = { x: number; y: number; width: number; height: number };
export type Meta = { captureVersion: number; anchors: Record<string, Rect>; actions: { actor: string; kind: string; x: number; y: number }[] };
const limit = (n: number) => Math.max(0, Math.min(1, n));
const e = (t: number, start: number, duration: number) => { const p = limit((t - start) / duration); return p ** 3 * (p * (p * 6 - 15) + 10); };
const mix = (a: number, b: number, p: number) => a + (b - a) * p;
const on = (t: number, start: number, end: number, fade = .2) => e(t, start, fade) * (1 - e(t, end - fade, fade));
const at = (x: number, y: number, scale = 1, z = 0, ry = 0, rx = 0, rz = 0): React.CSSProperties => ({ transform: `translate3d(${x}px,${y}px,${z}px) translate(-50%,-50%) scale(${scale}) rotateY(${ry}deg) rotateX(${rx}deg) rotateZ(${rz}deg)` });
const fixtures = '/film/out/story-fixtures';
const cover = `${fixtures}/Cover%20photo.jpg`;
const lake = `${fixtures}/Lake%20photo.jpg`;
const trail = `${fixtures}/Trail%20photo.jpg`;
const pdf = `${fixtures}/weekend-cover.jpg`;

export function Pixels({ src, crop, sourceWidth, sourceHeight, width, height }: { src: string; crop?: Rect; sourceWidth: number; sourceHeight: number; width: number; height: number }) {
  const area = crop || { x: sourceWidth / 2, y: sourceHeight / 2, width: sourceWidth, height: sourceHeight };
  const scale = Math.max(width / area.width, height / area.height);
  return <div className="sf-pixels" style={{ width, height }}><img src={src} draggable={false} style={{ width: sourceWidth * scale, height: sourceHeight * scale, left: width / 2 - area.x * scale, top: height / 2 - area.y * scale }} /></div>;
}
export function Native({ root, state, actor = 'laptop', crop, width, height }: { root: string; state: string; actor?: 'phone' | 'laptop'; crop?: Rect; width: number; height: number }) {
  return <Pixels src={`${root}/native-${actor}/state-${state}.jpg`} crop={crop} sourceWidth={actor === 'phone' ? 402 : 1008} sourceHeight={actor === 'phone' ? 774 : 655} width={width} height={height} />;
}
export function Frame({ width, children, title, className = '' }: { width: number; children: React.ReactNode; title?: string; className?: string }) {
  return <Window className={`sf-frame ${className}`} style={{ width }} chrome="glass" lights="white" url={title || <><ShareTextsLogo size={24} /> sharetexts.online</>}>{children}</Window>;
}
export function Gallery({ width }: { width: number }) {
  return <Phone width={width} frame="silver" time="9:41"><div className="sf-gallery"><div className="sf-gallery-nav"><ChevronLeft size={24} /><span>Albums</span><MoreHorizontal size={26} /></div><div className="sf-gallery-title">Weekend</div><div className="sf-gallery-count">The photos for the deck.</div><img className="sf-gallery-hero" src={cover} /><div className="sf-gallery-grid">{[lake, trail, cover, trail, cover, lake].map((src, i) => <img key={i} src={src} />)}</div><div className="sf-gallery-bottom"><span>Library</span><span>Albums</span><Search size={23} /></div></div></Phone>;
}
function Desktop({ W, compact, complete, root, picture, vertical = false }: { W: number; compact: boolean; complete: boolean; root: string; picture: Rect; vertical?: boolean }) {
  const width = vertical ? 940 : compact ? 1200 : 1470;
  return <>
    <div className="sf-menu"><span>Finder</span><span>File</span><span>Edit</span><span>View</span><span className="sf-menu-right"><Wifi size={24} /> Fri 9:41</span></div>
    <div className="sf-desktop-paper" style={{ ...at(W * .86, 800, 1, -100, -12, 4, 9), width: 380 }}><img src={pdf} /></div>
    <div className="sf-desktop-folder" style={{ ...at(W * .88, 225, 1, -150, -9), opacity: complete ? .35 : .8 }}><Folder size={100} fill="#72bfff" stroke="#a8daff" /><span>For Friday</span></div>
    <div className="sf-desktop-window" style={{ ...at(W * .47, 630, 1, 0, complete ? 1 : -5, 5, -2), width }}>
      <Window title={complete ? 'ShareTexts' : 'Weekend deck'} lightsSize="large" className="sf-work-window" style={{ width }}>
        {complete ? <Native root={root} state="photo-received" crop={{ ...picture, width: picture.width + 12, height: picture.height + 12 }} width={width} height={compact ? 980 : 870} /> : <div className="sf-deck"><div className="sf-deck-toolbar"><span><ImageIcon size={27} /> Cover</span><span><Share2 size={26} /><MoreHorizontal size={28} /></span></div><div className="sf-deck-cover"><div className="sf-deck-word">THE<br />WEEKEND<br /><i>PLAN.</i></div><div className="sf-drop"><ImageIcon size={70} /><span>Cover photo</span><small>Still on my phone.</small><div><Plus size={24} /> Add image</div></div></div><div className="sf-deck-pages">1 / 8 <span>Friday can't come soon enough.</span></div></div>}
      </Window>
    </div>
  </>;
}
function Cursor({ x, y, pressed = false, opacity = 1 }: { x: number; y: number; pressed?: boolean; opacity?: number }) {
  return <div className="sf-cursor" style={{ left: x, top: y, opacity, transform: `scale(${pressed ? .88 : 1})` }}><svg viewBox="0 0 24 30" width="38" height="48"><path d="M3 2v23l6-7 4 10 4-2-4-9h9Z" fill="#18191b" stroke="white" strokeWidth="1.8" strokeLinejoin="round" /></svg>{pressed && <span />}</div>;
}
export function VideoCard({ root, card, video, width, playing }: { root: string; card: Rect; video: Rect; width: number; playing: boolean }) {
  const s = width / card.width;
  return <div className="sf-video-card" style={{ width, height: card.height * s }}><Native root={root} state="playback-0" crop={card} width={width} height={card.height * s} />{playing && <video muted playsInline preload="auto" src={`${fixtures}/Launch%20%E2%80%94%20NASA.mp4`} style={{ position: 'absolute', left: (video.x - video.width / 2 - card.x + card.width / 2) * s, top: (video.y - video.height / 2 - card.y + card.height / 2) * s, width: video.width * s, height: video.height * s }} />}</div>;
}

export function StoryFilm() {
  const params = new URLSearchParams(location.search);
  const dark = params.get('theme') === 'dark';
  const vertical = params.get('framing') === 'vertical';
  const compact = vertical || params.get('framing') === 'phone';
  const W = vertical ? 1080 : compact ? 1440 : 1920;
  const root = `/film/out/story-v8-native-${dark ? 'dark' : 'light'}`;
  const pair = `/film/out/reference-pairing-${dark ? 'dark' : 'light'}`;
  const [time, setTime] = useState(0);
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => {
    let live = true;
    void fetch(`${root}/native-ui.json`).then(r => { if (!r.ok) throw Error('Capture story native clients first'); return r.json(); }).then((value: Meta) => {
      if (!live) return;
      if (value.captureVersion !== 4) throw Error('Story film requires captureVersion4');
      setMeta(value);
      window.__film = async t => {
        flushSync(() => setTime(t >= STORY_DURATION ? 0 : Math.max(0, t)));
        await Promise.all([...document.images].filter(i => i.getBoundingClientRect().width).map(i => i.decode()));
        const video = document.querySelector<HTMLVideoElement>('.sf-video-card video');
        if (video) {
          if (video.readyState < 2) await new Promise<void>((resolve, reject) => { video.addEventListener('loadeddata', () => resolve(), { once: true }); video.addEventListener('error', () => reject(Error('Story video unavailable')), { once: true }); });
          const target = Math.min(video.duration - .04, Math.max(0, t - 19.1));
          if (Math.abs(video.currentTime - target) > .002) await new Promise<void>(resolve => { video.addEventListener('seeked', () => resolve(), { once: true }); video.currentTime = target; });
          if (Math.abs(video.currentTime - target) > .03) throw Error('Received video could not seek: check authoring server byte ranges');
        }
      };
    }).catch(error => setTimeout(() => { throw error; }));
    return () => { live = false; delete window.__film; };
  }, [root]);
  if (!meta) return null;
  const t = !vertical && time >= 29.65 ? 0 : time;
  const picture = meta.anchors['laptop-photo'];
  const text = meta.anchors['laptop-text'];
  const file = meta.anchors['laptop-files'];
  const movie = meta.anchors['laptop-video-card'];
  const video = meta.anchors['laptop-video'];
  const fileCrop = file;
  const fileW = vertical ? 900 : compact ? 1050 : 1250;
  const fileH = fileW * fileCrop.height / fileCrop.width;
  const copy = meta.actions.find(a => a.actor === 'laptop' && a.kind === 'copy')!;
  const fileX = W * .52;
  const fileY = vertical ? 1100 : 565;
  const copyW = vertical ? 960 : compact ? 1270 : 1550;
  const copyCrop = { ...text, width: text.width + 42, height: text.height + 30 };
  const copyS = copyW / copyCrop.width;
  const copyH = copyCrop.height * copyS;
  const textX = W / 2;
  const codeFly = e(t, 7.65, .8);
  const panelW = vertical ? 620 : compact ? 625 : 805;
  const photoW = vertical ? 900 : compact ? 1130 : 1210;
  const photoFlight = e(t, 10.05, .85);
  const photoPush = e(t, 11.65, 1.25);
  const phoneTrack = e(t, 2.05, .95);

  return <LookContext.Provider value={{ theme: dark ? 'dark' : 'light', palette: 'accent', fidelity: 'realistic', layout: compact ? 'compact' : 'wide' }}><div className={`sf-stage ss-stage${dark ? ' sf-dark' : ''}${compact ? ' sf-compact' : ''}${vertical ? ' sf-vertical' : ''}`} style={{ width: W }} data-theme={dark ? 'dark' : 'light'} data-film-time={time}>
    <div className="sf-ground"><div className="sf-color sf-blue" style={{ transform: `translate(${Math.sin(t * .18) * 240}px,${Math.cos(t * .16) * 80}px) rotate(${t * 2}deg)` }} /><div className="sf-color sf-coral" style={{ transform: `translate(${-t * 13}px,${Math.sin(t * .3) * 160}px) rotate(${-t * 2}deg)` }} /><div className="sf-color sf-gold" style={{ transform: `translate(${Math.cos(t * .2) * 170}px,${Math.sin(t * .2) * 100}px)` }} /><div className="sf-ground-glass" /></div>

    {(t < 3.05 || t >= 23.65) && t < 27 && <div className="sf-scene sf-desktop" style={{ opacity: t < 3.05 ? 1 - e(t, 2.45, .2) : on(t, 23.65, 27, .35), transform: `perspective(2600px) translateX(${t < 3.05 ? -W * e(t, 2, .65) : 0}px) scale(${t < 3.05 ? mix(1, 1.12, e(t, 0, 3)) : mix(1.08, 1, e(t, 23.65, .9))})` }}>
      <Desktop W={W} compact={compact} vertical={vertical} complete={t >= 23.65} root={root} picture={picture} />
      <div className="sf-thought" style={{ ...at(W * .59, t < 3.05 ? 266 : 208, mix(.96, 1, e(t < 3.05 ? t : t - 23.65, 0, .7)), 260, -3, 0, 2), opacity: t < 3.05 ? 1 : e(t, 23.8, .25) }}><span className="sf-thought-dot">{t < 3.05 ? <ImageIcon size={34} /> : <Check size={34} />}</span><span>{t < 3.05 ? <>Need these on<br /><b>my laptop.</b></> : <>Same photo.<br /><b>Right screen.</b></>}</span></div>
    </div>}

    {t >= 2.65 && t < 5.65 && <div className="sf-scene sf-wrong" style={{ opacity: on(t, 2.65, 5.65, .1) }}>
      <div className="sf-big-type" style={{ ...at(W * .35, 470, 1, -180, 3, 0, -4), opacity: e(t, 2.7, .22) * (1 - e(t, 4.55, .4)), transform: `translate(${mix(-80, 90, e(t, 2.65, 2.2))}px,${mix(70, -20, e(t, 2.65, .8))}px)` }}>Great<br />photo.<br /><span>Wrong<br />screen.</span></div>
      <div className="sf-carried-photo" style={{ ...at(mix(W * .74, W / 2, e(t, 4.1, 1.1)), mix(610, 540, e(t, 4.1, .9)), mix(.32, 1.15, e(t, 4.1, 1.2)), 500, mix(-12, 0, e(t, 4.1, 1.2)), 0, mix(9, -3, e(t, 4.1, 1.2))), width: W * .94, opacity: on(t, 4.1, 5.65, .2) }}><img src={cover} /></div>
    </div>}

    {t < 5.25 && <div className="sf-gallery-device" style={{ ...at(mix(W * .12, W * .74, phoneTrack), mix(vertical ? 1400 : 870, vertical ? 1150 : 770, phoneTrack), mix((compact ? 400 : 430) / (compact ? 565 : 610), 1, phoneTrack), 160, mix(16, -9, phoneTrack), mix(4, 7, phoneTrack), mix(-12, 7, phoneTrack)), opacity: 1 - e(t, 4.8, .45) }}><Gallery width={compact ? 565 : 610} /></div>}

    {t >= 5.05 && t < 6.9 && <div className="sf-scene sf-intro" style={{ opacity: on(t, 5.05, 6.9, .3) }}><div className="sf-intro-ring" style={{ transform: `translate(-50%,-50%) scale(${mix(.25, 2.3, e(t, 5.05, 1.6))})` }} /><div className="sf-intro-mark" style={{ transform: `translate(-50%,-50%) scale(${mix(.84, 1.06, e(t, 5.1, 1.1))}) rotateX(${mix(15, 0, e(t, 5.1, 1))}deg)` }}><ShareTextsLogo size={compact ? 145 : 180} /><span>ShareTexts</span><div>sharetexts.online <ArrowUpRight size={32} /></div></div></div>}

    {t >= 6.3 && t < 10.55 && <div className="sf-scene sf-pairing" style={{ opacity: on(t, 6.3, 10.55, .3), transform: `perspective(2300px) rotateX(${mix(10, -2, e(t, 6.4, 1.1))}deg) scale(${mix(.88, 1.04, e(t, 6.3, 3.5))})` }}>
      {[0, 1].map(i => <div className="sf-pair-panel" key={i} style={{ ...at(vertical ? W / 2 : W * (i ? .75 : .25), mix(vertical ? 580 + i * 850 : 760, vertical ? 490 + i * 850 : 545, e(t, 6.3 + i * .06, .8)), 1, i ? 20 : -40, mix(i ? -16 : 16, 0, e(t, 6.4, 1.2)), 0, vertical ? 0 : i ? 2 : -2), width: panelW }}><Pixels src={`${pair}/${i ? t < 8.4 ? 'receive' : t < 9.05 ? 'filled' : 'connected-receive' : t < 9.05 ? 'send' : 'connected-send'}.jpg`} sourceWidth={510} sourceHeight={630} width={panelW} height={panelW * 630 / 510} /></div>)}
      {t >= 7.1 && t < 9.1 && <div className="sf-code-carrier" style={{ ...at(vertical ? W / 2 + Math.sin(codeFly * Math.PI) * 100 : mix(mix(W * .25, W * .31, e(t, 7.1, .45)), W * .75, codeFly), (vertical ? mix(670, 1330, codeFly) : mix(mix(781, 725, e(t, 7.1, .45)), 565, codeFly)) - Math.sin(codeFly * Math.PI) * 90, mix(mix(.58, 1, e(t, 7.1, .45)), .78, codeFly), mix(0, 280, e(t, 7.1, .45)), mix(4, -4, codeFly), 0, Math.sin(codeFly * Math.PI) * -5), width: compact ? 550 : 650, opacity: on(t, 7.1, 9.1, .2) }}><Pixels src={`${pair}/send.jpg`} crop={{ x: 255, y: 465, width: 240, height: 70 }} sourceWidth={510} sourceHeight={630} width={compact ? 550 : 650} height={(compact ? 550 : 650) * 70 / 240} /></div>}
    </div>}

    {t >= 10.05 && t < 14.25 && <div className="sf-scene sf-photo-scene" style={{ opacity: on(t, 10.05, 14.25, .25) }}>
      <div className="sf-photo-source" style={{ ...at(mix(W * .18, -W * .3, photoPush), 740, .8, -150, -19, 3, -8), opacity: 1 - photoPush }}><Gallery width={430} /></div>
      <div className="sf-photo-received" style={{ ...at(mix(W * .67, W / 2, photoPush), vertical ? 1060 : 552, mix(.92, 1.12, e(t, 10.05, 2.6)) + photoPush * .7, mix(-180, 300, photoPush), mix(-14, 0, photoPush), mix(5, 0, photoPush)), width: photoW, opacity: 1 - e(t, 12.55, .35) }}><Native root={root} state="photo-received" crop={{ ...picture, width: picture.width + 8, height: picture.height + 8 }} width={photoW} height={photoW * picture.height / picture.width} /></div>
      <div className="sf-carried-photo" style={{ ...at(mix(W * .18, W * .67, photoFlight), 560 - Math.sin(photoFlight * Math.PI) * 100, mix(.33, .64, photoFlight), 420, mix(-17, 0, photoFlight), 0, mix(-8, 0, photoFlight)), width: photoW, opacity: on(t, 10.08, 11.15, .15) }}><img src={cover} /></div>
      <div className="sf-photo-full" style={{ transform: `scale(${mix(1.2, 1, e(t, 12.35, .8))}) rotateZ(${mix(-3, 0, e(t, 12.35, .8))}deg)`, opacity: e(t, 12.35, .5) }}><img src={cover} /><div><Laptop size={54} /><span>On your laptop.</span><Check size={42} /></div></div>
    </div>}

    {t >= 13.8 && t < 16.7 && <div className="sf-scene sf-link-scene" style={{ opacity: on(t, 13.8, 16.7, .25), transform: `perspective(2200px) translateX(${-e(t, 16.2, .5) * W * 1.3}px)` }}>
      <div className="sf-link-frame" style={{ ...at(textX, vertical ? 960 : 570, mix(.88, 1, e(t, 13.8, .65)), 150, mix(13, -3, e(t, 13.8, 1.2)), 4, -3), width: copyW }}><Frame width={copyW}><Native root={root} state={t < 15.35 ? 'text-received' : 'text-copied'} crop={copyCrop} width={copyW} height={copyH} /><Cursor x={copyW / 2 + (copy.x - copyCrop.x) * copyS} y={copyH / 2 + (copy.y - copyCrop.y) * copyS} pressed={t >= 15.3 && t < 15.48} opacity={on(t, 14.8, 15.7, .16)} /></Frame></div>
    </div>}

    {t >= 16.25 && t < 19.1 && <div className="sf-scene sf-file-scene" style={{ opacity: on(t, 16.25, 19.1, .25) }}>
      <div className="sf-paper-fly" style={{ ...at(mix(W * 1.15, W * .25, e(t, 16.25, .8)), 540, mix(.8, 1, e(t, 16.25, .8)), -80, mix(-25, -12, e(t, 16.25, .8)), 4, mix(11, -8, e(t, 16.25, .8))), width: compact ? 650 : 760 }}><img src={pdf} /></div>
      <div className="sf-file-frame" style={{ ...at(fileX, fileY, mix(.82, 1, e(t, 16.5, .7)), 230, mix(-16, 0, e(t, 16.5, 1.1)), 3, mix(5, 0, e(t, 16.5, 1.1))), width: fileW }}><Frame width={fileW}><Native root={root} state="archive-received" crop={fileCrop} width={fileW} height={fileH} /></Frame></div>
    </div>}

    {t >= 18.7 && t < 21.8 && <div className="sf-scene sf-video-scene" style={{ opacity: on(t, 18.7, 21.8, .25) }}><div className="sf-video-plane" style={{ ...at(W / 2, vertical ? 1000 : 550, mix(1.12, 1, e(t, 18.7, .75)), 130, mix(13, -3, e(t, 18.7, 1.5)), 3, 2), width: vertical ? 900 : compact ? 1210 : 1360 }}><VideoCard root={root} card={movie} video={video} width={vertical ? 900 : compact ? 1210 : 1360} playing={t >= 19.1} /></div></div>}

    {t >= 21.4 && t < 24.2 && <div className="sf-scene sf-mixed" style={{ opacity: on(t, 21.4, 24.2, .3), transform: `perspective(2200px) rotateY(${mix(14, -8, e(t, 21.4, 2.6))}deg) scale(${mix(.76, 1.12, e(t, 21.4, 2.6))})` }}>
      <div className="sf-mix-photo" style={{ ...at(W * .18, 620, 1, -160, 24, 0, -12), width: 580 }}><img src={lake} /></div>
      <div className="sf-mix-pdf" style={{ ...at(W * .86, 570, 1, -220, -20, 0, 11), width: 440 }}><img src={pdf} /></div>
      <div className="sf-mix-link" style={{ ...at(W * .14, 250, 1, -320, 21, 0, -7), width: 680 }}><Native root={root} state="text-copied" crop={copyCrop} width={680} height={copyCrop.height * 680 / copyCrop.width} /></div>
      <div className="sf-mix-video" style={{ ...at(W * .89, 920, 1, -300, -22, 0, 10), width: 600 }}><img src={`${root}/native-laptop/state-video-playing.jpg`} /></div>
      <div className="sf-mixed-phone" style={{ ...at(W * .53, vertical ? 1050 : 610, 1, 240, -8, 2, 1) }}><Phone width={compact ? 490 : 520} frame="silver"><Native root={root} actor="phone" state="final" width={402} height={774} /></Phone></div>
    </div>}

    {t >= 26.6 && <div className="sf-scene sf-ending" style={{ opacity: on(t, 26.6, vertical ? 31 : 29.65, .3) }}><div className="sf-ending-lockup" style={{ transform: `translate(-50%,-50%) scale(${mix(.94, 1, e(t, 26.6, 1))})` }}><div><ShareTextsLogo size={compact ? 150 : 180} /><span>ShareTexts</span></div><p>Your browser. Both screens.</p><small>No account. No app to install.</small><b>sharetexts.online <ArrowUpRight size={32} /></b></div></div>}
  </div></LookContext.Provider>;
}
