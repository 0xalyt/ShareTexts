import { useEffect, useRef, useState, type RefObject } from "react";

// The inspection layer. A scan crosses the page; as it passes each component, blue
// brackets lock onto it, and as it passes each measured part, a redline tags it with
// the size it is right now. Nothing here is scripted: every frame each ruler re-measures
// the real elements, so while the fixes run the lines stretch and shrink with the boxes
// and the numbers tick through every value in between. A tag reads red while its value
// is off and turns green the moment it matches the tasteful one. When the pass is over
// the brackets let go and the redlines retract.

// Wrap the measured area in an element with className "rdl" so these styles apply.

export type Pass = { id: number; toTaste: boolean; t0: number };

type Kind = "w" | "h" | "gapX" | "padL" | "text";
export type RulerSpec = {
  /** The component this belongs to, for its brackets. */
  cell: string;
  kind: Kind;
  /** `data-m` names of what's measured. For gapX: a's right to b's left. For padL: a is the container, b the child. */
  a: string;
  b?: string;
  /** The tasteful value, in px. */
  good?: number;
  side?: "top" | "bottom" | "left";
  /** For text tags: the slop and taste readings. */
  from?: string;
  to?: string;
};

type Line = { key: string; x1: number; y1: number; x2: number; y2: number; vertical: boolean; tx: number; ty: number; anchor: "above" | "below" | "left" | "right"; text: string; ok: boolean; at: number };
type Frame = { scan: number | null; lines: Line[]; brackets: { key: string; x: number; y: number; w: number; h: number }[] };

const GAP = 7;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const fmt = (v: number) => {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

export function Redlines({ root, pass, scanMs, width, rulers, typeOn }: { root: RefObject<HTMLDivElement | null>; pass: Pass | null; scanMs: number; width: number; rulers: RulerSpec[]; typeOn: boolean }) {
  // The pass this layer is showing, kept a moment after it ends so it can retract.
  const [shown, setShown] = useState<Pass | null>(pass);
  const [leaving, setLeaving] = useState(false);
  const [frame, setFrame] = useState<Frame>({ scan: null, lines: [], brackets: [] });
  const typeRef = useRef(typeOn);
  useEffect(() => {
    typeRef.current = typeOn;
  }, [typeOn]);

  if (pass && pass !== shown) {
    setShown(pass);
    setLeaving(false);
  }
  if (!pass && shown && !leaving) setLeaving(true);
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => {
      setShown(null);
      setLeaving(false);
    }, 700);
    return () => clearTimeout(t);
  }, [leaving]);

  useEffect(() => {
    const el = root.current;
    if (!shown || !el) return;
    const seen = new Set<string>();
    let raf = 0;

    const tick = () => {
      const box = el.getBoundingClientRect();
      // Screen px per layout px: the canvas zoom, or whatever scale the frame is shown at.
      const k = box.width / el.offsetWidth || 1;
      const rect = (name: string) => {
        const n = el.querySelector<HTMLElement>(`[data-m="${name}"]`);
        if (!n) return null;
        const r = n.getBoundingClientRect();
        return { l: (r.left - box.left) / k, t: (r.top - box.top) / k, r: (r.right - box.left) / k, b: (r.bottom - box.top) / k };
      };
      const p = ease(Math.min(1, (performance.now() - shown.t0) / scanMs));
      const scan = shown.toTaste ? p * width : (1 - p) * width;
      const passed = (x: number) => (shown.toTaste ? x <= scan : x >= scan);

      const lines: Line[] = [];
      const cells = new Map<string, number>();
      rulers.forEach((s, i) => {
        const a = rect(s.a);
        if (!a) return;
        let L: Omit<Line, "key" | "ok" | "text" | "at"> & { v?: number };
        if (s.kind === "w") {
          const y = s.side === "bottom" ? a.b + GAP : a.t - GAP;
          L = { x1: a.l, y1: y, x2: a.r, y2: y, vertical: false, tx: (a.l + a.r) / 2, ty: y, anchor: s.side === "bottom" ? "below" : "above", v: a.r - a.l };
        } else if (s.kind === "h") {
          const x = a.l - GAP;
          L = { x1: x, y1: a.t, x2: x, y2: a.b, vertical: true, tx: x, ty: (a.t + a.b) / 2, anchor: "left", v: a.b - a.t };
        } else if (s.kind === "gapX") {
          const b = rect(s.b!);
          if (!b) return;
          const y = (a.t + a.b) / 2;
          L = { x1: a.r, y1: y, x2: Math.max(a.r, b.l), y2: y, vertical: false, tx: (a.r + Math.max(a.r, b.l)) / 2, ty: y, anchor: "above", v: Math.max(0, b.l - a.r) };
        } else if (s.kind === "padL") {
          const b = rect(s.b!);
          if (!b) return;
          const y = (b.t + b.b) / 2;
          L = { x1: a.l, y1: y, x2: b.l, y2: y, vertical: false, tx: (a.l + b.l) / 2, ty: y, anchor: "below", v: b.l - a.l };
        } else {
          L = { x1: a.r + 6, y1: a.t + 8, x2: a.r + 6, y2: a.t + 8, vertical: false, tx: a.r + 6, ty: a.t + 8, anchor: "right" };
        }
        const at = (L.x1 + L.x2) / 2;
        const key = `${s.cell}:${i}`;
        if (!seen.has(key) && passed(at)) seen.add(key);
        if (!seen.has(key)) return;
        const text = s.kind === "text" ? (typeRef.current ? s.to! : s.from!) : fmt(L.v!);
        const ok = s.kind === "text" ? typeRef.current : Math.abs(L.v! - (s.good ?? 0)) < 0.35;
        lines.push({ ...L, key, text, ok, at });
        cells.set(s.cell, 1);
      });

      const brackets: Frame["brackets"] = [];
      for (const cell of new Set(rulers.map((r) => r.cell))) {
        const c = rect(`cell-${cell}`);
        if (!c) continue;
        const key = `cell:${cell}`;
        if (!seen.has(key) && passed(shown.toTaste ? c.l : c.r)) seen.add(key);
        if (seen.has(key)) brackets.push({ key, x: c.l, y: c.t, w: c.r - c.l, h: c.b - c.t });
      }

      setFrame({ scan: p < 1 ? scan : null, lines, brackets });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [shown, root, rulers, scanMs, width]);

  if (!shown) return null;
  return (
    <div className="rd pointer-events-none absolute inset-0 z-40" data-leaving={leaving}>
      {frame.scan !== null && <div className="rd-scan" style={{ left: frame.scan }} />}
      {frame.brackets.map((b) => (
        <div key={`${shown.id}${b.key}`} className="absolute" style={{ left: b.x - 6, top: b.y - 6, width: b.w + 12, height: b.h + 12 }}>
          <div className="rd-bk">
            <i data-c="tl" />
            <i data-c="tr" />
            <i data-c="bl" />
            <i data-c="br" />
          </div>
        </div>
      ))}
      {frame.lines.map((l) => (
        <div key={`${shown.id}${l.key}`} className="rd-line" data-ok={l.ok}>
          {l.x1 !== l.x2 || l.y1 !== l.y2 ? (
            <div
              className="rd-rule"
              data-v={l.vertical}
              style={l.vertical ? { left: l.x1 - 3, top: l.y1, width: 7, height: l.y2 - l.y1 } : { left: l.x1, top: l.y1 - 3, width: l.x2 - l.x1, height: 7 }}
            />
          ) : null}
          <span className={`rd-tag rd-${l.anchor}`} style={{ left: l.tx, top: l.ty }}>
            {l.text}
          </span>
        </div>
      ))}
    </div>
  );
}

export const REDLINE_CSS = `
.rdl .rd { --rd-blue: oklch(0.62 0.19 255); --rd-red: oklch(0.6 0.22 25); --rd-green: oklch(0.56 0.15 152); }
.rdl .rd-scan { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--rd-blue); opacity: 0.7; }
.rdl .rd-scan::after { content: ""; position: absolute; top: 0; bottom: 0; left: -1px; width: 3px; background: var(--rd-blue); opacity: 0.18; filter: blur(2px); }
.rdl .rd-bk { position: absolute; inset: 0; animation: rd-lock 420ms cubic-bezier(0.2, 0.9, 0.25, 1) both; transition: inset 380ms ease, opacity 300ms ease; }
@keyframes rd-lock { from { inset: -12px; opacity: 0; } }
.rdl .rd[data-leaving="true"] .rd-bk { inset: -10px; opacity: 0; }
.rdl .rd-bk i { position: absolute; width: 10px; height: 10px; border: 0 solid var(--rd-blue); }
.rdl .rd-bk i[data-c="tl"] { left: 0; top: 0; border-left-width: 1.5px; border-top-width: 1.5px; }
.rdl .rd-bk i[data-c="tr"] { right: 0; top: 0; border-right-width: 1.5px; border-top-width: 1.5px; }
.rdl .rd-bk i[data-c="bl"] { left: 0; bottom: 0; border-left-width: 1.5px; border-bottom-width: 1.5px; }
.rdl .rd-bk i[data-c="br"] { right: 0; bottom: 0; border-right-width: 1.5px; border-bottom-width: 1.5px; }
.rdl .rd-line { --c: var(--rd-red); color: var(--c); transition: opacity 300ms ease; }
.rdl .rd-line[data-ok="true"] { --c: var(--rd-green); }
.rdl .rd[data-leaving="true"] .rd-line { opacity: 0; }
.rdl .rd-rule { position: absolute; animation: rd-draw 360ms cubic-bezier(0.2, 0.9, 0.25, 1) both; }
.rdl .rd-rule[data-v="false"] { background: linear-gradient(currentColor, currentColor) center / 100% 1px no-repeat; border-inline: 1px solid currentColor; }
.rdl .rd-rule[data-v="true"] { background: linear-gradient(currentColor, currentColor) center / 1px 100% no-repeat; border-block: 1px solid currentColor; }
.rdl .rd-rule[data-v="false"] { animation-name: rd-draw-x; }
.rdl .rd-rule[data-v="true"] { animation-name: rd-draw-y; }
@keyframes rd-draw-x { from { scale: 0 1; } }
@keyframes rd-draw-y { from { scale: 1 0; } }
.rdl .rd-tag { position: absolute; white-space: nowrap; background: var(--c); color: #fff; font: 600 10px/1 var(--font-mono); font-variant-numeric: tabular-nums; letter-spacing: -0.01em; padding: 3px 4px; border-radius: 3.5px; box-shadow: 0 1px 2px rgb(0 0 0 / 0.15); transition: background-color 220ms ease; animation: rd-pop 300ms cubic-bezier(0.2, 0.9, 0.25, 1) 140ms both; }
.rdl .rd-above { translate: -50% calc(-100% - 5px); }
.rdl .rd-below { translate: -50% 5px; }
.rdl .rd-left { translate: calc(-100% - 5px) -50%; }
.rdl .rd-right { translate: 0 0; }
@keyframes rd-pop { from { opacity: 0; scale: 0.7; } }
@media (prefers-reduced-motion: reduce) {
  .rdl .rd-bk, .rdl .rd-rule, .rdl .rd-tag { animation: none; }
  .rdl .rd-scan { display: none; }
}
`;
