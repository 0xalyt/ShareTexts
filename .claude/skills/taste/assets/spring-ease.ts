// A critically damped spring baked into CSS linear(): no overshoot, some weight at the start.
// w ≈ 8.5 for boxes and colour, 10 for digits and glides.
export const springEase = (w: number) => {
  const pts: string[] = [];
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    pts.push(i === 48 ? "1" : (1 - (1 + w * t) * Math.exp(-w * t)).toFixed(4));
  }
  return `linear(${pts.join(", ")})`;
};

export const SPRING = springEase(8.5);
export const SNAPPY = springEase(10);
