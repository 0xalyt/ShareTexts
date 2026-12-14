// Trail's ink, for any design that wants it. Hand it shapes in css px of the frame and it
// melts them into one poured graphite body on a WebGL2 canvas: rounded boxes, tapered
// threads between them, droplets. A second set of shapes, the lift, draws lighter ink
// inside the body (row highlights, selections), with its own hairline of light, so a
// highlight can stretch and melt into its neighbours the same way the ink does.
// Text and icons stay DOM on top. Trail keeps its own copy in src/designs/trail/ink.ts.

/** How softly a shape melts into everything drawn before it. Tight (≈0) keeps edges flat. */
type Common = { ink?: number; lit?: number; k?: number };
export type Box = Common & { kind: "box"; cx: number; cy: number; hw: number; hh: number; r: number };
/** A thread from a to b, `rEnd` thick where it meets things and `rMid` at its neck. */
export type Thread = Common & { kind: "thread"; ax: number; ay: number; bx: number; by: number; rEnd: number; rMid: number; seam?: number };
export type Bead = Common & { kind: "bead"; x: number; y: number; r: number };
export type Shape = Box | Thread | Bead;
export type Scene = { ink: Shape[]; lift?: Shape[] };

const MAX = 36;
const LIFT = 20;

export const box = (cx: number, cy: number, hw: number, hh: number, r: number, o: Common = {}): Box => ({ kind: "box", cx, cy, hw, hh, r, ...o });
/** A box from its top-left corner. */
export const rect = (x: number, y: number, w: number, h: number, r: number, o: Common = {}): Box => box(x + w / 2, y + h / 2, w / 2, h / 2, r, o);
export const thread = (ax: number, ay: number, bx: number, by: number, rEnd: number, rMid: number, o: Common & { seam?: number } = {}): Thread => ({ kind: "thread", ax, ay, bx, by, rEnd, rMid, ...o });
export const bead = (x: number, y: number, r: number, o: Common = {}): Bead => ({ kind: "bead", x, y, r, ...o });

/** How thick a thread is at its neck for a given stretch; the farther, the finer. */
export const neckFor = (gap: number, thick = 6) => Math.max(1.2, thick * (4 / (Math.max(0, gap) + 4)) ** 1.4);

const VERT = `#version 300 es
layout(location = 0) in vec2 pos;
void main() { gl_Position = vec4(pos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uDpr;
uniform float uDark;  // 1 in dark mode: the ink lifts off a dark frame and casts no shadow
uniform float uPaper; // 1 for paper ink (light mode), 0 for graphite
uniform int uN;
uniform int uNL;
uniform vec4 uA[${MAX}];   // box: cx cy hw hh · thread: ax ay bx by · bead: x y r -
uniform vec4 uB[${MAX}];   // box: r - k - · thread: rEnd rMid k seam · bead: - - k -
uniform vec3 uC[${MAX}];   // kind, ink, lit
uniform vec4 uLA[${LIFT}];
uniform vec4 uLB[${LIFT}];
uniform vec3 uLC[${LIFT}];
uniform vec4 uBounds;
out vec4 outColor;

float sdBox(vec2 p, vec4 s, float r) {
  vec2 q = abs(p - s.xy) - s.zw + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdThread(vec2 p, vec4 l, vec2 r) {
  vec2 pa = p - l.xy;
  vec2 ba = l.zw - l.xy;
  float t = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-4), 0.0, 1.0);
  float n = 1.0 - pow(abs(2.0 * t - 1.0), 2.2);
  return length(pa - ba * t) - mix(r.x, r.y, n);
}

float sdShape(vec2 p, vec4 a, vec4 b, float kind) {
  if (kind < 0.5) return sdBox(p, a, min(b.x, min(a.z, a.w)));
  if (kind < 1.5) return sdThread(p, a, b.xy);
  return length(p - a.xy) - a.z;
}

void blend(inout float d, inout vec2 m, float d2, vec2 m2, float k) {
  k = max(k, 1e-3);
  float h = clamp(0.5 + 0.5 * (d - d2) / k, 0.0, 1.0);
  d = mix(d, d2, h) - k * h * (1.0 - h);
  m = mix(m, m2, h);
}

void field(vec2 p, out float d, out vec2 m) {
  d = 1e5;
  m = vec2(0.0);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uN) break;
    blend(d, m, sdShape(p, uA[i], uB[i], uC[i].x), uC[i].yz, uB[i].z);
  }
}

void lift(vec2 p, out float d, out float m) {
  d = 1e5;
  vec2 mm = vec2(0.0);
  for (int i = 0; i < ${LIFT}; i++) {
    if (i >= uNL) break;
    blend(d, mm, sdShape(p, uLA[i], uLB[i], uLC[i].x), uLC[i].yz, uLB[i].z);
  }
  m = mm.x;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y * uDpr - gl_FragCoord.y) / uDpr;
  if (p.x < uBounds.x || p.y < uBounds.y || p.x > uBounds.z || p.y > uBounds.w) { outColor = vec4(0.0); return; }

  float d;
  vec2 ink;
  field(p, d, ink);
  float cov = clamp(0.5 - d * uDpr, 0.0, 1.0);

  vec2 n = vec2(dFdx(d), -dFdy(d));
  n /= max(length(n), 1e-5);
  float t = max(-d, 0.0);

  // Trail's material: flat graphite, a hairline of light along the top edge, a faint
  // ring all round, soft light inside the top and shade pooled inside the bottom.
  // Graphite in dark mode; paper in light, where a black body would read as a hole. Paper
  // is drawn by its edge instead of its light: a hairline ring darker all round, faint
  // shade pooled at the bottom, and hover darkens one shade rather than lifting.
  vec3 col;
  if (uPaper > 0.5) {
    col = mix(vec3(0.992, 0.992, 0.996), vec3(0.945, 0.945, 0.953), ink.y);
    col -= 0.09 * exp(-t / 0.7);
    col -= 0.035 * exp(-t / 3.5) * smoothstep(0.0, 1.0, n.y);
  } else {
    vec3 base = mix(vec3(0.106, 0.11, 0.122), vec3(0.158, 0.163, 0.178), uDark);
    vec3 raised = mix(vec3(0.15, 0.155, 0.17), vec3(0.21, 0.216, 0.235), uDark);
    col = mix(base, raised, ink.y);
    col += 0.15 * exp(-t / 0.8) * smoothstep(0.35, 1.0, -n.y);
    col += 0.05 * exp(-t / 0.6);
    col += 0.045 * exp(-t / 4.5) * smoothstep(0.0, 1.0, -n.y);
    col -= 0.05 * exp(-t / 3.5) * smoothstep(0.0, 1.0, n.y);
  }

  // Seams where two touching parts meet: a dark line with light on its far lip.
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uN) break;
    if (uC[i].x < 0.5 || uC[i].x > 1.5 || uB[i].w < 0.01) continue;
    vec2 dir = normalize(uA[i].zw - uA[i].xy);
    vec2 rel = p - 0.5 * (uA[i].xy + uA[i].zw);
    float dx = dot(rel, dir);
    // Only across the joint itself, not along the whole line through it.
    float across = abs(dot(rel, vec2(-dir.y, dir.x)));
    float inside = smoothstep(2.0, 6.0, t) * (1.0 - smoothstep(uB[i].x - 1.0, uB[i].x + 1.0, across));
    col -= 0.06 * exp(-dx * dx / 0.3) * uB[i].w * inside;
    col += 0.035 * exp(-(dx - 1.0) * (dx - 1.0) / 0.3) * uB[i].w * inside;
  }

  // The lift: lighter ink inside the body with a hairline of its own.
  if (uNL > 0) {
    float ld;
    float lm;
    lift(p, ld, lm);
    float lc = clamp(0.5 - ld * uDpr, 0.0, 1.0) * lm;
    vec2 ln = vec2(dFdx(ld), -dFdy(ld));
    ln /= max(length(ln), 1e-5);
    float lt = max(-ld, 0.0);
    if (uPaper > 0.5) col -= lc * (0.04 + 0.03 * exp(-lt / 0.7));
    else col += lc * (0.062 + 0.05 * exp(-lt / 0.7) * smoothstep(0.3, 1.0, -ln.y) - 0.025 * exp(-lt / 2.5) * smoothstep(0.0, 1.0, ln.y));
  }
  col = max(col, 0.0);
  float a = cov * ink.x;

  float ds;
  vec2 sm;
  field(p - vec2(0.0, 6.0), ds, sm);
  float rise = (1.0 - smoothstep(-12.0, 12.0, ds + 4.0)) * 0.16;
  float contact = (1.0 - smoothstep(-1.5, 2.0, ds + 3.0)) * 0.06;
  float sa = (rise + contact) * sm.x * sm.x * (1.0 - uDark);
  vec3 shade = vec3(0.04, 0.05, 0.09);

  outColor = vec4(col * a, a) + vec4(shade * sa, sa) * (1.0 - a);
}`;

const KIND = { box: 0, thread: 1, bead: 2 } as const;

function pack(shapes: Shape[], max: number, A: Float32Array, B: Float32Array, C: Float32Array) {
  const list = shapes.slice(0, max);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (a: number, b: number, c: number, d: number) => {
    x0 = Math.min(x0, a);
    y0 = Math.min(y0, b);
    x1 = Math.max(x1, c);
    y1 = Math.max(y1, d);
  };
  list.forEach((s, i) => {
    const k = s.k ?? 4;
    if (s.kind === "box") {
      A.set([s.cx, s.cy, Math.max(s.hw, 0.5), Math.max(s.hh, 0.5)], i * 4);
      B.set([s.r, 0, k, 0], i * 4);
      grow(s.cx - s.hw, s.cy - s.hh, s.cx + s.hw, s.cy + s.hh);
    } else if (s.kind === "thread") {
      A.set([s.ax, s.ay, s.bx, s.by], i * 4);
      B.set([s.rEnd, s.rMid, k, s.seam ?? 0], i * 4);
      grow(Math.min(s.ax, s.bx), Math.min(s.ay, s.by), Math.max(s.ax, s.bx), Math.max(s.ay, s.by));
    } else {
      A.set([s.x, s.y, s.r, 0], i * 4);
      B.set([0, 0, k, 0], i * 4);
      grow(s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r);
    }
    C.set([KIND[s.kind], s.ink ?? 1, s.lit ?? 0], i * 3);
  });
  return { n: list.length, bounds: [x0, y0, x1, y1] as const };
}

/**
 * `auto` is paper in light mode and graphite in dark: the default for chrome. `graphite`
 * stays graphite in both, for a fill that marks the one selected thing (a switch knob),
 * the way a primary button stays graphite on a light page.
 */
export type Material = "auto" | "graphite" | "paper";

export function createInk(canvas: HTMLCanvasElement, material: Material = "auto") {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false, alpha: true });
  if (!gl) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
  gl.useProgram(program);
  // Dark follows the page (its data-theme pick, else the system); a change is picked up on
  // the next mount, so callers remount on useDark().
  const pick = document.documentElement.dataset.theme;
  const dark = pick ? pick === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  gl.uniform1f(gl.getUniformLocation(program, "uDark"), dark ? 1 : 0);
  gl.uniform1f(gl.getUniformLocation(program, "uPaper"), material === "paper" || (material === "auto" && !dark) ? 1 : 0);

  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const u = (name: string) => gl.getUniformLocation(program, name);
  const U = { res: u("uRes"), dpr: u("uDpr"), n: u("uN"), nl: u("uNL"), a: u("uA"), b: u("uB"), c: u("uC"), la: u("uLA"), lb: u("uLB"), lc: u("uLC"), bounds: u("uBounds") };
  const A = new Float32Array(MAX * 4);
  const B = new Float32Array(MAX * 4);
  const C = new Float32Array(MAX * 3);
  const LA = new Float32Array(LIFT * 4);
  const LB = new Float32Array(LIFT * 4);
  const LC = new Float32Array(LIFT * 3);
  let W = 0;
  let H = 0;

  return {
    resize(w: number, h: number) {
      W = w;
      H = h;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw(scene: Scene) {
      const ink = pack(scene.ink, MAX, A, B, C);
      const lift = pack(scene.lift ?? [], LIFT, LA, LB, LC);
      const [x0, y0, x1, y1] = ink.bounds;
      gl.uniform2f(U.res, W, H);
      gl.uniform1f(U.dpr, dpr);
      gl.uniform1i(U.n, ink.n);
      gl.uniform1i(U.nl, lift.n);
      gl.uniform4fv(U.a, A);
      gl.uniform4fv(U.b, B);
      gl.uniform3fv(U.c, C);
      gl.uniform4fv(U.la, LA);
      gl.uniform4fv(U.lb, LB);
      gl.uniform3fv(U.lc, LC);
      // The shadow reaches about 30px past the body; nothing farther out needs shading.
      gl.uniform4f(U.bounds, x0 - 30, y0 - 30, x1 + 30, y1 + 40);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (ink.n) gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

export type S = { x: number; v: number };
export const sp = (x: number): S => ({ x, v: 0 });
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Steps a spring toward `to`. Returns whether it's still moving. */
export function spring(p: S, to: number, k: number, c: number, dt: number, snap = false) {
  if (snap) {
    p.x = to;
    p.v = 0;
    return false;
  }
  const steps = Math.ceil(dt / (1 / 240));
  const h = dt / steps;
  for (let n = 0; n < steps; n++) {
    p.v += (k * (to - p.x) - c * p.v) * h;
    p.x += p.v * h;
  }
  if (Math.abs(p.v) < 0.4 && Math.abs(to - p.x) < 0.02) {
    p.x = to;
    p.v = 0;
    return false;
  }
  return true;
}

// The vivid icon hues Trail uses, pushed about as far as the screen allows on graphite.
export const HUES = {
  blue: "oklch(0.7 0.19 255)",
  yellow: "oklch(0.87 0.18 92)",
  green: "oklch(0.79 0.21 148)",
  red: "oklch(0.67 0.23 27)",
  violet: "oklch(0.68 0.22 298)",
  orange: "oklch(0.76 0.19 52)",
  cyan: "oklch(0.8 0.15 212)",
  pink: "oklch(0.72 0.22 352)",
} as const;
export type Hue = keyof typeof HUES;
