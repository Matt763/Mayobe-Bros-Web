// Ends the splash at launch (index.html, brand/splash.css). It leaves once the first screen is ready (sign-in, setup,
// a page, or the lock) but not before the two halves have locked together (MIN_INTRO_MS of their own animation time),
// at once under reduced motion, and whatever happens after WATCHDOG_MS, so it can never stay over the app or an error.
// `?splash=off` (main sets it when MB_SPLASH=off, for the e2e tests) removes it at once with no exit.

/** The splash ends by this time after launch, ready or not. */
export const WATCHDOG_MS = 8000;
/** The intro's lock beat (brand/splash.css: the halves settle, the ring and the pulse at 760 ms). */
export const MIN_INTRO_MS = 1100;
/** The longest the exit may take before the splash is removed anyway. */
const EXIT_BACKSTOP_MS = 900;
/** #app's rise (brand/splash.css, mbs-reveal: 90 ms + 380 ms), with room. */
const REVEAL_BACKSTOP_MS = 700;
/** The longest the intro waits for the window to be reported on screen. */
const PLAY_BACKSTOP_MS = 1500;

export type SplashStep = 'wait' | 'leave' | 'remove-now';

/** What the splash does now. Pure. */
export function splashPlan(o: { reduced: boolean; off: boolean; introElapsedMs: number; ready: boolean; elapsedMs: number }): SplashStep {
  if (o.off) return 'remove-now';
  if (o.elapsedMs >= WATCHDOG_MS) return 'leave';
  if (!o.ready) return 'wait';
  if (!o.reduced && o.introElapsedMs < MIN_INTRO_MS) return 'wait';
  return 'leave';
}

const ending = new WeakMap<object, Promise<void>>();

/** Performance marks (mbs-ready, mbs-leave, mbs-done): the start-up timeline in DevTools, and what e2e/splash.spec.ts
 * measures. */
function mark(name: 'mbs-ready' | 'mbs-leave' | 'mbs-done'): void {
  try {
    globalThis.performance?.mark?.(name);
  } catch {
    /* no Performance API: nothing to mark */
  }
}

const isExit = (a: Animation) => String((a as Animation & { animationName?: string }).animationName ?? '').startsWith('mbs-out');
const finite = (a: Animation) => {
  try {
    return Number.isFinite(Number(a.effect?.getComputedTiming().endTime ?? 0));
  } catch {
    return true;
  }
};

function waitFor(anims: Animation[], ms: number): Promise<void> {
  const done = Promise.all(anims.map((a) => a.finished.catch(() => undefined))).then(() => undefined);
  const backstop = new Promise<void>((resolve) => setTimeout(resolve, ms));
  return Promise.race([done, backstop]);
}

/** One animated exit (brand/splash.css .is-leaving), then the splash is removed and <html data-splash="done"> set.
 * Resolves when that is done. Safe to call more than once. */
export function endSplash(root: Document = document): Promise<void> {
  const html = root.documentElement;
  const el = root.getElementById('splash');
  if (!el) {
    html.dataset.splash = 'done';
    return Promise.resolve();
  }
  const pending = ending.get(el);
  if (pending) return pending;
  const app = root.getElementById('app');
  mark('mbs-leave');
  // #app rises from 12 px lower, which would push a screen that fits the window past its bottom edge and bring the
  // page scrollbar in for the length of the rise (the page would hop sideways twice). Measured now, while the splash
  // still holds the scrollbar back: a screen that fits keeps it away (mbs-fit) until the rise is over; a screen that
  // really scrolls keeps its scrollbar.
  const fits = fitsWindow(html);
  if (fits) html.classList.add('mbs-fit');
  el.classList.add('is-leaving');
  app?.classList.add('mbs-reveal');
  // the exit animations exist as soon as the class is in (getAnimations brings the styles up to date)
  const exits = el.getAnimations({ subtree: true }).filter((a) => isExit(a) && finite(a));
  const revealed = app ? waitFor(app.getAnimations().filter((a) => String((a as Animation & { animationName?: string }).animationName) === 'mbs-reveal'), REVEAL_BACKSTOP_MS) : Promise.resolve();
  const p = waitFor(exits, EXIT_BACKSTOP_MS).then(() => {
    el.remove();
    html.dataset.splash = 'done';
    mark('mbs-done');
    void revealed.then(() => {
      app?.classList.remove('mbs-reveal');
      if (fits) html.classList.remove('mbs-fit');
    });
  });
  ending.set(el, p);
  return p;
}

function fitsWindow(html: HTMLElement): boolean {
  try {
    return html.scrollHeight <= html.clientHeight && html.scrollWidth <= html.clientWidth;
  } catch {
    return false; // cannot tell: leave the scrollbar to the page
  }
}

/** Starts the intro once the window is on screen (brand/splash.css holds it paused until is-playing): running in the
 * hidden window it delayed the first paint by about a second. A window that never reports itself shown still plays
 * after PLAY_BACKSTOP_MS. */
function playWhenShown(el: HTMLElement, doc: Document, later: (cb: () => void, ms: number) => unknown): void {
  if (doc.visibilityState !== 'hidden') {
    el.classList.add('is-playing');
    return;
  }
  // whichever comes first plays it and takes the listener away (the backstop once left it registered)
  const play = () => {
    doc.removeEventListener('visibilitychange', shown);
    el.classList.add('is-playing');
  };
  const shown = () => {
    if (doc.visibilityState !== 'hidden') play();
  };
  doc.addEventListener('visibilitychange', shown);
  later(play, PLAY_BACKSTOP_MS);
}

function removeNow(root: Document): void {
  root.getElementById('splash')?.remove();
  root.documentElement.dataset.splash = 'done';
  mark('mbs-done');
}

/** How far the halves' intro has run, by their own animations (so a window that was hidden, or a busy start, does not
 * cut the lock beat short). No animations (the stylesheet missing): the time since launch. */
function introElapsed(el: HTMLElement, fallback: number): number {
  let found = false;
  let t = 0;
  for (const half of Array.from(el.querySelectorAll('.mbl-half'))) {
    for (const a of half.getAnimations()) {
      found = true;
      t = Math.max(t, sinceStart(a));
    }
  }
  return found ? t : fallback;
}

/** Time since an animation started. A finished animation's currentTime stops at its end (the halves' 300 ms fade-in
 * finishes long before the 1100 ms beat, and once counted it as the whole intro being over), so the clock of its
 * timeline is used; only when that cannot be read does a finished animation count as the intro being over. */
function sinceStart(a: Animation): number {
  const timeline = Number(a.timeline?.currentTime ?? NaN);
  const start = a.startTime === null || a.startTime === undefined ? NaN : Number(a.startTime);
  if (Number.isFinite(timeline) && Number.isFinite(start)) return (timeline - start) * (a.playbackRate || 1);
  return a.playState === 'finished' ? Infinity : Number(a.currentTime ?? 0);
}

export interface SplashEnv {
  doc: Document;
  /** location.search */
  search: string;
  reduced: () => boolean;
  /** Milliseconds since launch (performance.now()). */
  now: () => number;
  frame: (cb: () => void) => unknown;
  later: (cb: () => void, ms: number) => unknown;
}

function browserEnv(): SplashEnv {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  return {
    doc: document,
    search: location.search,
    reduced: () => reduced.matches,
    now: () => performance.now(),
    frame: (cb) => requestAnimationFrame(() => cb()),
    later: (cb, ms) => setTimeout(cb, ms),
  };
}

const watched = new WeakSet<object>();

/** Watches for the first screen and ends the splash (called once, by App.svelte). `env` is for the tests. */
export function watchSplash(isReady: () => boolean, env: Partial<SplashEnv> = {}): void {
  const e: SplashEnv = env.doc ? (env as SplashEnv) : { ...browserEnv(), ...env };
  const doc = e.doc;
  if (watched.has(doc)) return;
  watched.add(doc);
  const el = doc.getElementById('splash');
  if (!el) {
    doc.documentElement.dataset.splash = 'done';
    return;
  }
  const off = new URLSearchParams(e.search).get('splash') === 'off';
  if (!off) playWhenShown(el, doc, e.later);
  let decided = false;
  let seenReady = false;
  const ready = () => {
    let r = false;
    try {
      r = !!isReady();
    } catch {
      /* counts as not ready: the watchdog still ends the splash */
    }
    if (r && !seenReady) {
      seenReady = true;
      mark('mbs-ready');
    }
    return r;
  };
  const tick = () => {
    if (decided) return;
    const now = e.now();
    const step = splashPlan({ reduced: e.reduced(), off, introElapsedMs: introElapsed(el, now), ready: ready(), elapsedMs: now });
    if (step === 'wait') {
      e.frame(tick);
      return;
    }
    decided = true;
    if (step === 'remove-now') removeNow(doc);
    else void endSplash(doc);
  };
  tick();
  // frames stop in a hidden or minimised window: a timer still keeps the watchdog's promise
  if (!decided) e.later(() => {
    if (decided) return;
    decided = true;
    void endSplash(doc);
  }, Math.max(0, WATCHDOG_MS - e.now()) + 50);
}
