"use client";

import { createElement, useEffect, useRef, useState, type ComponentType, type CSSProperties } from "react";
import { clamp, createInk, HUES, mix, neckFor, rect, sp, spring, thread, type Hue, type Shape } from "./ink";

// A path you can peek into, in Ink. At rest it's one bar of graphite: each level is its
// icon and a sliver of its name, and only where you are is spelled out. Point at it and the
// bar parts on fine threads, the level under the cursor opening to its full name. Rest on
// one and a panel pours down out of it showing what's inside; slide along the path and the
// panel slides with you on its neck. Leave and it drains back up into its level.
// The liquid is one WebGL draw (src/lib/ink.ts); text and icons are DOM on top.

// On paper the icon hues drop about 0.1 in lightness so they hold contrast on white.
const onPaper = (c: string) => c.replace(/oklch\(([\d.]+)/, (_, l) => `oklch(${(Number(l) - 0.1).toFixed(2)}`);
// Type on the ink: the current item full strength, the others a step quieter.
const TYPE = {
  graphite: { here: "#ffffff", rest: 0.88, rows: "rgb(255 255 255 / 0.65)", first: "rgb(255 255 255 / 0.88)", meta: "rgb(255 255 255 / 0.5)", rgb: "255 255 255" },
  paper: { here: "#0b0b0d", rest: 0.72, rows: "rgb(9 9 11 / 0.6)", first: "rgb(9 9 11 / 0.72)", meta: "rgb(9 9 11 / 0.45)", rgb: "9 9 11" },
};

/** Any icon pack: every pack renders an SVG that takes width and height. */
export type IconComponent = ComponentType<{ width?: number; height?: number; className?: string; style?: CSSProperties }>;
export type PathIcons = Record<"home" | "studio" | "clients" | "site" | "issue" | "image", IconComponent>;

type Level = { name: string; icon: keyof PathIcons; hue: Hue; peek: string[] };

const PATH: Level[] = [
  { name: "Home", icon: "home", hue: "orange", peek: ["Studio", "Archive", "Settings"] },
  { name: "Studio", icon: "studio", hue: "pink", peek: ["Clients", "Templates", "Brand kit"] },
  { name: "Clients", icon: "clients", hue: "yellow", peek: ["Northwind", "Halcyon", "Juniper & Co"] },
  { name: "Northwind", icon: "site", hue: "red", peek: ["Autumn issue", "Spring catalogue", "Lookbook"] },
  { name: "Autumn issue", icon: "issue", hue: "violet", peek: ["Cover art", "Contents", "Back page"] },
  { name: "Cover art", icon: "image", hue: "blue", peek: ["PNG, 2400 × 3000", "4.2 MB", "Edited 2 hours ago"] },
];
const HERE = PATH.length - 1;

const W = 600;
const FH = 216;
const H = 36;
const R = 10;
const PAD_L = 11;
const ICON = 16;
const ICON_GAP = 7;
const PAD_R = 14;
const PEEK = 17;
const GAP_OPEN = 10;
const CY = 44;
const EDGE = 16;
const PANEL_W = 212;
const ROW = 32;
const PANEL_PAD = 6;
const PANEL_H = ROW * 3 + PANEL_PAD * 2;
const PANEL_GAP = 9;
const PANEL_R = 12;
const DWELL = 140;
const GRACE = 180;
const SHUT = PAD_L + ICON + ICON_GAP + PEEK;
// Where the path rests before the frame loop measures it (server render, no WebGL2):
// the current level's width is an estimate the springs correct on the first frame.
const HERE_EST = 106;
const REST_W = SHUT * HERE + HERE_EST;
const restX = (i: number) => Math.round((W - REST_W) / 2) + i * SHUT;

/** Whether the page is dark: a data-theme pick on <html>, else the system. */
function useDark() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const read = () => {
      const t = document.documentElement.dataset.theme;
      setDark(t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
    };
    read();
    const q = matchMedia("(prefers-color-scheme: dark)");
    q.addEventListener("change", read);
    const mo = new MutationObserver(read);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      q.removeEventListener("change", read);
      mo.disconnect();
    };
  }, []);
  return dark;
}

export function InkPath({ icons }: { icons: PathIcons }) {
  const outer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const crumbs = useRef<(HTMLButtonElement | null)[]>([]);
  const labels = useRef<(HTMLSpanElement | null)[]>([]);
  const panelEl = useRef<HTMLDivElement>(null);
  const fallback = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [peek, setPeek] = useState(-1);
  const dark = useDark();
  const type = dark ? TYPE.graphite : TYPE.paper;

  // What the pointer and keyboard want; the frame loop reads it and the springs follow.
  const want = useRef({ over: false, hover: -1, panel: -1, kick: () => {} });
  const timers = useRef<{ dwell?: number; grace?: number }>({});

  // Scale the frame down to fit narrow stages; the ink is drawn in the frame's own px.
  useEffect(() => {
    const el = outer.current!;
    const ro = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const ink = createInk(canvas.current!);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const n = PATH.length;
    const open = PATH.map(() => SHUT);
    const measure = () => {
      labels.current.forEach((l, i) => {
        if (l) open[i] = PAD_L + ICON + ICON_GAP + l.scrollWidth + PAD_R;
      });
    };
    measure();
    const c = PATH.map((_, i) => ({ w: sp(i === HERE ? open[i] : SHUT), lit: sp(0), o: sp(i === HERE ? 1 : 0) }));
    const gap = sp(0);
    const rest = () => c.reduce((a, x) => a + x.w.x, 0);
    const centre = () => Math.round(W / 2 - rest() / 2);
    const anchor = sp(centre());
    let pinned: number | null = null;
    const pan = { w: sp(28), h: sp(0), gap: sp(0), left: sp(0), body: sp(0), host: -1 };

    let raf = 0;
    let last = 0;
    let first = true;
    const frame = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      const snap = reduce || first;
      first = false;
      const L = want.current;
      let moving = false;

      for (let i = 0; i < n; i++) {
        const shown = i === HERE || i === L.hover;
        moving = spring(c[i].w, shown ? open[i] : SHUT, 420, 34, dt, snap) || moving;
        moving = spring(c[i].o, shown ? 1 : 0, 320, 36, dt, snap) || moving;
        moving = spring(c[i].lit, L.over && (L.hover === i || L.panel === i) ? 1 : 0, 260, 32, dt, snap) || moving;
      }
      moving = spring(gap, L.over ? GAP_OPEN : 0, 300, 30, dt, snap) || moving;
      // While you're on the path its left edge holds still, so the crumb under the cursor
      // never slides away; it grows to the right. Let go and it drifts back to centre.
      if (L.over) pinned ??= anchor.x;
      else pinned = null;
      // It rests centred. Once you're on it, the pin moves left only as far as the widest
      // state (parted, the longest name open) needs to stay inside the frame.
      const widest = open.reduce((a, w, i) => a + (i === HERE ? w : SHUT), 0) + Math.max(0, ...open.map((w, i) => (i === HERE ? 0 : w - SHUT))) + GAP_OPEN * (n - 1);
      const home = Math.round(W / 2 - (rest() + gap.x * (n - 1)) / 2);
      if (pinned !== null) pinned = Math.min(pinned, W - EDGE - widest);
      moving = spring(anchor, pinned ?? home, 190, 28, dt, snap) || moving;

      const xs: number[] = [];
      let x = anchor.x;
      for (let i = 0; i < n; i++) {
        xs.push(x);
        x += c[i].w.x + gap.x;
      }

      const hh = H / 2;
      const apart = clamp(gap.x / 6, 0, 1);
      const shapes: Shape[] = [];
      for (let i = 0; i < n; i++) {
        shapes.push(rect(xs[i], CY - hh, c[i].w.x, H, R, { lit: clamp(c[i].lit.x, 0, 1), k: i === 0 ? 4 : mix(0.02, 4, apart) }));
      }
      // Touching crumbs meet at an engraved seam; parted ones hold on by a thread that
      // thins as it stretches.
      for (let i = 0; i < n - 1; i++) {
        const ax = xs[i] + c[i].w.x - 8;
        const bx = xs[i + 1] + 8;
        shapes.push(thread(ax, CY, bx, CY, mix(hh, 7, apart), mix(hh, neckFor(gap.x, 7), apart), { k: mix(0.02, 7, apart), seam: 1 - apart }));
      }

      // The peek pours down out of its crumb, pulls away on a neck, and follows the cursor
      // along the path; closing draws it back up into the crumb.
      const target = L.panel;
      const showing = target >= 0 && L.over;
      if (showing) pan.host = target;
      const host = pan.host;
      if (host >= 0) {
        const hx = xs[host] + c[host].w.x / 2;
        const left = showing ? clamp(xs[host], EDGE, W - EDGE - PANEL_W) : hx - 14;
        if (pan.h.x < 1 && showing) pan.left.x = hx - 14;
        moving = spring(pan.left, left, 300, 30, dt, snap) || moving;
        moving = spring(pan.w, showing ? PANEL_W : 28, 300, 30, dt, snap) || moving;
        moving = spring(pan.h, showing ? PANEL_H : 0, showing ? 260 : 420, showing ? 24 : 36, dt, snap) || moving;
        moving = spring(pan.gap, showing ? PANEL_GAP : 0, 200, 24, dt, snap) || moving;
        moving = spring(pan.body, showing && pan.h.x > PANEL_H * 0.55 ? 1 : 0, 260, 30, dt, snap) || moving;
        const top = CY + hh + pan.gap.x;
        const ph = Math.max(0, pan.h.x);
        if (ph > 0.5) {
          const lit = clamp(c[host].lit.x, 0, 1);
          shapes.push(rect(pan.left.x, top, pan.w.x, ph, Math.min(PANEL_R, ph / 2), { lit, k: 4 }));
          const nx = clamp(hx, pan.left.x + PANEL_R, pan.left.x + pan.w.x - PANEL_R);
          shapes.push(thread(hx, CY + hh - 6, nx, top + Math.min(6, ph / 2), 8, neckFor(pan.gap.x, 8), { k: 6, lit }));
        } else if (!showing) pan.host = -1;
        const pe = panelEl.current!;
        pe.style.transform = `translate(${pan.left.x}px, ${top}px)`;
        pe.style.width = `${PANEL_W}px`;
        pe.style.opacity = String(clamp(pan.body.x, 0, 1));
        pe.style.visibility = ph > 1 ? "visible" : "hidden";
      }

      if (ink) {
        ink.draw({ ink: shapes });
        fallback.current!.style.opacity = "0";
      }

      for (let i = 0; i < n; i++) {
        const b = crumbs.current[i];
        const l = labels.current[i];
        if (!b || !l) continue;
        b.style.transform = `translateX(${xs[i]}px)`;
        b.style.width = `${c[i].w.x}px`;
        // The peek is a sliver of the name, fading toward its end; open it reads in full.
        const o = clamp(c[i].o.x, 0, 1);
        const tone = i === HERE ? 1 : type.rest;
        l.style.opacity = String(mix(0.55, tone, o));
        l.style.maskImage = o > 0.98 ? "none" : `linear-gradient(to right, #000 ${mix(0, 70, o)}%, transparent ${mix(PEEK, 100, o)}px)`;
      }

      if (moving) raf = requestAnimationFrame(frame);
      else {
        raf = 0;
        last = 0;
      }
    };

    want.current.kick = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    ink?.resize(W, FH);
    document.fonts?.ready.then(() => {
      measure();
      first = true;
      want.current.kick();
    });
    want.current.kick();
    return () => cancelAnimationFrame(raf);
  }, [dark, type]);

  const set = (patch: Partial<typeof want.current>) => {
    Object.assign(want.current, patch);
    want.current.kick();
  };
  const enter = () => {
    clearTimeout(timers.current.grace);
    set({ over: true });
  };
  const leave = () => {
    clearTimeout(timers.current.grace);
    timers.current.grace = window.setTimeout(() => {
      clearTimeout(timers.current.dwell);
      set({ over: false, hover: -1, panel: -1 });
      setPeek(-1);
    }, GRACE);
  };
  const point = (i: number, now = false) => {
    enter();
    set({ hover: i });
    clearTimeout(timers.current.dwell);
    const pour = () => {
      set({ panel: i });
      setPeek(i);
    };
    // Once a panel is out it follows straight away; the first one waits for a short rest.
    if (now || want.current.panel >= 0) pour();
    else timers.current.dwell = window.setTimeout(pour, DWELL);
  };

  const shown = peek >= 0 ? PATH[peek] : null;

  return (
    <div ref={outer} className="flex w-full min-w-0 justify-center" style={{ height: FH * scale }}>
      <div className="relative shrink-0 origin-top" style={{ width: W, height: FH, scale }}>
        <div ref={fallback} aria-hidden className="ink-solid absolute rounded-ctl-10" style={{ left: restX(0), top: CY - H / 2, width: REST_W, height: H }} />
        <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0" style={{ width: W, height: FH }} />
        <nav aria-label="Path" className="absolute inset-x-0" style={{ top: CY - H / 2 - 10, height: H + 20 }} onPointerEnter={enter} onPointerLeave={leave}>
          <ol className="contents">
            {PATH.map((p, i) => (
              <li key={p.name} className="contents">
                <button
                  ref={(el) => {
                    crumbs.current[i] = el;
                  }}
                  type="button"
                  aria-current={i === HERE ? "location" : undefined}
                  aria-expanded={peek === i}
                  aria-label={p.name}
                  className="absolute left-0 flex items-center overflow-hidden rounded-ctl-10 text-left outline-none focus-visible:ring-2 focus-visible:ring-(--accent-ring)"
                  style={{ top: 10, height: H, paddingLeft: PAD_L, width: i === HERE ? HERE_EST : SHUT, transform: `translateX(${restX(i)}px)` }}
                  onPointerEnter={(e) => e.pointerType === "mouse" && point(i)}
                  onFocus={() => point(i, true)}
                  onBlur={leave}
                  onClick={() => point(i, true)}
                >
                  {createElement(icons[p.icon], { width: ICON, height: ICON, className: "shrink-0", style: { color: dark ? HUES[p.hue] : onPaper(HUES[p.hue]) } })}
                  <span
                    ref={(el) => {
                      labels.current[i] = el;
                    }}
                    className="ml-1.75 text-ctl font-medium tracking-ctl whitespace-nowrap"
                    style={i === HERE ? { color: type.here } : { color: type.here, opacity: 0.55, maskImage: `linear-gradient(to right, #000 0%, transparent ${PEEK}px)` }}
                  >
                    {p.name}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <div ref={panelEl} className="absolute top-0 left-0" style={{ visibility: "hidden", padding: PANEL_PAD }} aria-live="polite" onPointerEnter={enter} onPointerLeave={leave}>
          {shown?.peek.map((row, r) => (
            <div key={row} className="flex items-center px-2.5 text-ctl-sm font-medium tracking-ctl whitespace-nowrap" style={{ height: ROW, color: peek === HERE ? (r === 0 ? type.first : type.meta) : type.rows }}>
              {row}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
