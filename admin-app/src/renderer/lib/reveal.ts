// Content that arrives after a wait rises in (a Svelte action): the node's direct children (or, with `pick`, the
// elements those selectors find inside it, in that order) go from opacity 0 and 10 px lower to their place, 320 ms
// each, `step` ms apart, at most `max` staggered (the rest move with the last). Web Animations with fill 'backwards':
// before its turn an element waits hidden, and after it nothing is left behind (no inline style, no half state). It
// plays once, when the node is mounted; `off` skips it for content that was on screen already (a cached list), and
// reduced motion skips it always. Transform and opacity only. Never give it an element whose own CSS transform
// matters while it plays (a drawer slid out of view): the animation would replace that transform for 320 ms.
export type RevealOptions = { step?: number; max?: number; off?: boolean; pick?: string[] };

export const REVEAL_MS = 320;

function reduced(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function targets(node: HTMLElement, pick: string[] | undefined): Element[] {
  if (!pick) return Array.from(node.children);
  const out: Element[] = [];
  for (const sel of pick) {
    const el = node.querySelector(sel);
    if (el) out.push(el);
  }
  return out;
}

/** "Rise once after a load": `arm()` when a load that showed nothing yet ends; the first content mounted within
 * `windowMs` after it may rise (`take()` is true once), and later remounts (a filter bringing a list back) do not. Plain
 * object, not state: the template reads it once per mount. */
export function riseOnce(windowMs = 1500, now: () => number = () => Date.now()): { arm(): void; take(): boolean } {
  let until = 0;
  return {
    arm() {
      until = now() + windowMs;
    },
    take() {
      const ok = now() <= until;
      until = 0;
      return ok;
    },
  };
}

export function reveal(node: HTMLElement, opts: RevealOptions = {}): { destroy(): void } {
  const step = opts.step ?? 40;
  const max = Math.max(1, opts.max ?? 8);
  const running: Animation[] = [];
  if (!opts.off && !reduced()) {
    targets(node, opts.pick).forEach((el, i) => {
      if (typeof (el as HTMLElement).animate !== 'function') return;
      running.push(
        (el as HTMLElement).animate(
          [
            { opacity: 0, transform: 'translateY(10px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
          { duration: REVEAL_MS, delay: Math.min(i, max - 1) * step, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)', fill: 'backwards' },
        ),
      );
    });
  }
  return {
    destroy() {
      for (const a of running) a.cancel();
      running.length = 0;
    },
  };
}
