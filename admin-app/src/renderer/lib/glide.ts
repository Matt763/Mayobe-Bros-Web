// The app's own eased scroll (never the browser's native smooth scrolling, which races on long pages). Used by the password
// checklist when a growing list would push the focused field or the button out of the visible area. A wheel, touch, pointer press or
// key stops it where it is. Reduced motion: one jump.

/** The nearest ancestor that scrolls vertically, or null for the page itself. */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return null;
}

let stop: (() => void) | null = null;

/** Scroll `box` (null = the page) down by `by` px with an eased glide of 260 ms. */
export function glideBy(box: HTMLElement | null, by: number, reduced: boolean): void {
  stop?.();
  const root = (document.scrollingElement ?? document.documentElement) as HTMLElement;
  const t = box ?? root;
  const from = t.scrollTop;
  const to = Math.max(0, Math.min(from + by, t.scrollHeight - t.clientHeight));
  if (Math.abs(to - from) < 1) return;
  if (reduced) {
    t.scrollTop = to;
    return;
  }
  let raf = 0;
  const t0 = performance.now();
  const end = () => {
    cancelAnimationFrame(raf);
    for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) window.removeEventListener(e, end, true);
    stop = null;
  };
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / 260);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    t.scrollTop = from + (to - from) * e;
    if (k < 1) raf = requestAnimationFrame(step);
    else end();
  };
  for (const e of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) window.addEventListener(e, end, true);
  stop = end;
  raf = requestAnimationFrame(step);
}
