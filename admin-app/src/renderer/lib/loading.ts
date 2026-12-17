// When a waiting area shows its loader (ui/Loader.svelte): not for a wait shorter than SHOW_AFTER_MS (a fast load
// shows no loader at all), and once shown for at least MIN_SHOWN_MS (a load that ends just after the loader appeared
// does not make it flicker). A new wait during that minimum keeps the same loader.
import { readable, writable, type Readable } from 'svelte/store';

export const SHOW_AFTER_MS = 180;
export const MIN_SHOWN_MS = 450;

export function delayedFlag(
  source: Readable<boolean>,
  opts: { showAfter?: number; minShown?: number; now?: () => number } = {},
): Readable<boolean> {
  const showAfter = opts.showAfter ?? SHOW_AFTER_MS;
  const minShown = opts.minShown ?? MIN_SHOWN_MS;
  const now = opts.now ?? (() => Date.now());
  return readable(false, (set) => {
    let shown = false;
    let shownAt = 0;
    let showTimer: ReturnType<typeof setTimeout> | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (showTimer) clearTimeout(showTimer);
      if (hideTimer) clearTimeout(hideTimer);
      showTimer = hideTimer = null;
    };
    const hide = () => {
      clear();
      shown = false;
      set(false);
    };
    const stop = source.subscribe((on) => {
      if (on) {
        if (hideTimer) {
          // a new wait while the loader is still kept: the same loader stays
          clearTimeout(hideTimer);
          hideTimer = null;
        }
        if (shown || showTimer) return;
        showTimer = setTimeout(() => {
          showTimer = null;
          shown = true;
          shownAt = now();
          set(true);
        }, showAfter);
        return;
      }
      if (showTimer) {
        clearTimeout(showTimer);
        showTimer = null;
      }
      if (!shown || hideTimer) return;
      const left = shownAt + minShown - now();
      if (left <= 0) hide();
      else hideTimer = setTimeout(hide, left);
    });
    return () => {
      stop();
      clear();
    };
  });
}

/** A waiting area's flag for a component: `set(loading)` from an effect, `shown` for the template. While `shown` is
 * true the area keeps its loader in place of its content ({#if loading || $shown}), so the loader stays its minimum
 * time even after the load ended. */
export function waitFlag(opts?: { showAfter?: number; minShown?: number }): { set(loading: boolean): void; shown: Readable<boolean> } {
  const source = writable(false);
  return { set: (v) => source.set(v), shown: delayedFlag(source, opts) };
}
