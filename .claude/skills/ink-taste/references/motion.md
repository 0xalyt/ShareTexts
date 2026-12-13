# Ink motion

## Springs

Every moving value is a spring stepped per frame, not a CSS transition, so a motion interrupted halfway carries its velocity into the next one.

```ts
type S = { x: number; v: number };
function spring(p: S, to: number, k: number, c: number, dt: number) {
  const steps = Math.ceil(dt / (1 / 240));
  const h = dt / steps;
  for (let n = 0; n < steps; n++) {
    p.v += (k * (to - p.x) - c * p.v) * h;
    p.x += p.v * h;
  }
  return Math.abs(p.v) > 0.4 || Math.abs(to - p.x) > 0.02;
}
```

| What moves | k | c |
|---|---|---|
| Crumb width, height | 420 | 32–34 |
| Gap between parts | 300 | 30 |
| Label opacity | 320 | 36 |
| Hover lift | 260 | 32 |
| Bar recentring | 190 | 28 |
| Panel width | 300 | 30 |
| Panel drop, opening | 260 | 24 |
| Panel drop, closing | 420 | 36 |
| Row highlight | 520 | 40 |

Rule of thumb: start at k 120–420 with c ≈ 2√k. If you can see an overshoot, raise c. Controls never bounce.

## Timing

| Thing | Value |
|---|---|
| Dwell before a panel pours | 140ms |
| Grace before it drains after the pointer leaves | 180ms |
| Stagger between rows settling | 80ms |
| Panel body fades in | once the panel is past 55% of its height |

## Reduced motion

Under `prefers-reduced-motion: reduce`, snap every spring to its target (`p.x = to; p.v = 0`), keep opacity fades, and skip droplets.

## Numbers

Any number that changes rolls: the old digit slides out blurring while the new one slides in, in the direction the number moved, keyed from the right so units stay units. Never a plain text swap or a count-up.
