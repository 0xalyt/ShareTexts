import { useCallback, useLayoutEffect, useState } from 'react';

/** Pack intrinsic-height cards into small grid tracks without moving or
 * remounting them. DOM, reading and keyboard order keep the existing arrival order. */
export function useMasonryGrid() {
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!grid) return;
    let frame = 0;
    const observed = new Set<HTMLElement>();
    const place = () => {
      frame = 0;
      const track = Number.parseFloat(getComputedStyle(grid).gridAutoRows);
      for (const item of observed) {
        const span = Number.isFinite(track) && track > 0
          ? `span ${Math.ceil((item.getBoundingClientRect().height + 16) / track)}` : '';
        if (item.style.gridRowEnd !== span) item.style.gridRowEnd = span;
      }
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(place); };
    const resize = new ResizeObserver(queue);
    resize.observe(grid);
    const watch = () => {
      const items = new Set(Array.from(grid.children).filter((node): node is HTMLElement => node instanceof HTMLElement));
      for (const item of observed) if (!items.has(item)) { resize.unobserve(item); observed.delete(item); }
      for (const item of items) if (!observed.has(item)) { observed.add(item); resize.observe(item); }
      place();
    };
    const children = new MutationObserver(watch);
    children.observe(grid, { childList: true });
    watch();
    return () => { children.disconnect(); resize.disconnect(); cancelAnimationFrame(frame); };
  }, [grid]);
  return useCallback((node: HTMLDivElement | null) => { setGrid(node); }, []);
}
