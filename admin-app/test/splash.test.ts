// The splash at launch (index.html + brand/splash.css, ended by lib/splash.ts): when it leaves, and that it can never
// stay over the app (the 8 s watchdog), never animates under reduced motion, and leaves the page's policy alone.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { splashPlan, endSplash, watchSplash, WATCHDOG_MS, MIN_INTRO_MS, type SplashEnv } from '../src/renderer/lib/splash';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

describe('splashPlan', () => {
  const base = { reduced: false, off: false, introElapsedMs: 0, ready: false, elapsedMs: 0 };
  it.each([
    ['off: removed at once', { off: true }, 'remove-now'],
    ['off wins even when ready', { off: true, ready: true, introElapsedMs: 5000, elapsedMs: 5000 }, 'remove-now'],
    ['not ready at 2 s', { introElapsedMs: 2000, elapsedMs: 2000 }, 'wait'],
    ['ready at 300 ms of the intro', { ready: true, introElapsedMs: 300, elapsedMs: 300 }, 'wait'],
    ['ready at 1200 ms', { ready: true, introElapsedMs: 1200, elapsedMs: 1200 }, 'leave'],
    ['ready at 300 ms with reduced motion', { ready: true, reduced: true, introElapsedMs: 300, elapsedMs: 300 }, 'leave'],
    ['never ready at 8.1 s', { introElapsedMs: 8100, elapsedMs: 8100 }, 'leave'],
    ['the watchdog also covers an intro that never moved (a hidden window)', { ready: true, introElapsedMs: 0, elapsedMs: 8100 }, 'leave'],
  ] as const)('%s', (_name, o, want) => {
    expect(splashPlan({ ...base, ...o })).toBe(want);
  });

  it('keeps the agreed constants', () => {
    expect(WATCHDOG_MS).toBe(8000);
    expect(MIN_INTRO_MS).toBe(1100);
  });
});

describe('index.html', () => {
  const html = read('../src/renderer/index.html');
  it('starts the body with the splash, hidden from screen readers, before #app', () => {
    expect(html).toMatch(/<div id="splash" aria-hidden="true">/);
    expect(html.indexOf('id="splash"')).toBeLessThan(html.indexOf('id="app"'));
    expect(html).toContain('<p class="mbs-word">Mayobe Bros</p>');
    expect(html).toContain('<p class="mbs-sub">Admin</p>');
    expect(html).toContain('<i class="mbl-half mbl-blue"></i><i class="mbl-half mbl-green"></i>');
  });
  it('links the two brand stylesheets and has no inline script', () => {
    expect(html).toMatch(/<link rel="stylesheet" href="\.\/brand\/logo\.css" \/>/);
    expect(html).toMatch(/<link rel="stylesheet" href="\.\/brand\/splash\.css" \/>/);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      expect(m[1]).toMatch(/\bsrc=/);
      expect(m[2].trim()).toBe('');
    }
  });
  it('keeps the Content-Security-Policy exactly as it was', () => {
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: https://mayobebros.com https://www.wildlifeuniverse.org https://upload.wikimedia.org https://live.staticflickr.com https://inaturalist-open-data.s3.amazonaws.com; media-src https://mayobebros.com; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; manifest-src 'none'" />`,
    );
  });
});

describe('brand/splash.css', () => {
  const css = read('../src/renderer/brand/splash.css');
  const keyframes = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\}\s*\}/g)];
  it('names every keyframe mbs-* and animates only transform and opacity', () => {
    expect(keyframes.length).toBeGreaterThan(4);
    for (const [, name, body] of keyframes) {
      expect(name).toMatch(/^mbs-/);
      for (const [, prop] of body.matchAll(/([a-z-]+)\s*:/g)) expect(['transform', 'opacity']).toContain(prop);
    }
  });
  it('gives every keyframe a unique name across the app stylesheets', () => {
    const names = keyframes.map((k) => k[1]);
    expect(new Set(names).size).toBe(names.length);
    const others = ['../src/renderer/theme.css', '../src/renderer/forms.css', '../src/renderer/brand/logo.css'].map(read).join('\n');
    for (const n of names) expect(others).not.toMatch(new RegExp(`@keyframes\\s+${n}\\b`));
  });
  it('turns every animation off under reduced motion (only the 150 ms exit fade stays)', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toMatch(/animation:\s*none/);
    expect(reduced).toMatch(/150ms/);
  });
  it('holds every animation until lib/splash.ts says the window is on screen (is-playing), but never the exit', () => {
    expect(css).toMatch(/#splash:not\(\.is-playing\):not\(\.is-leaving\)[^{]*\{[^}]*animation-play-state:\s*paused/);
  });
  it('never animates filter, uses no backdrop-filter, and follows forced colours', () => {
    expect(css).not.toMatch(/backdrop-filter|filter\s*:/);
    expect(css).toMatch(/@media \(forced-colors: active\)[\s\S]*Canvas[\s\S]*CanvasText/);
    expect(css).toMatch(/pointer-events:\s*none/);
  });
  it('gives no element two transform animations at once (the breathing logo stays on the compositor)', () => {
    const transformAnims = new Set(keyframes.filter((k) => /transform/.test(k[2])).map((k) => k[1]));
    // every plain rule's animation list (the leaving rules replace the list, so they are checked on their own)
    for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*animation:[^{}]*)\}/g)) {
      const list = /animation:\s*([^;]+);/.exec(body)?.[1] ?? '';
      const names = [...list.matchAll(/\b(mbs-[\w-]+)/g)].map((m) => m[1]).filter((n) => transformAnims.has(n));
      expect(names.length, sel.trim()).toBeLessThanOrEqual(1);
    }
    expect(css).toMatch(/\.mbs-logo \{\s*width: 100%;\s*animation: mbs-breathe /);
  });
  it('the ring fades out before it reaches the words under the logo', () => {
    const ring = keyframes.find((k) => k[1] === 'mbs-ring')![2];
    const end = Number(/to \{[^}]*scale\(([\d.]+)\)/.exec(ring)?.[1]);
    // its edge (0.48 of the logo box at scale 1) stays above "Mayobe Bros" (0.65 of the box below the middle)
    expect(end * 0.48).toBeLessThanOrEqual(0.65);
  });
  it('the first screen rises by transform alone (an opacity on #app would cut the sign-in glass off from the page behind it, and it would snap back at the end)', () => {
    const reveal = keyframes.find((k) => k[1] === 'mbs-reveal');
    expect(reveal).toBeTruthy();
    expect(reveal![2]).toMatch(/transform/);
    expect(reveal![2]).not.toMatch(/opacity/);
  });
});

// A stand-in for the page: the splash element, its two halves' intro animations, #app and <html>.
type FakeAnim = { currentTime: () => number; playState?: string | (() => string); startTime?: number; timelineTime?: () => number };
function fakePage({ intro = [] as FakeAnim[], exit = [] as { finished: Promise<unknown> }[], scrolls = false } = {}) {
  const classes = new Set<string>();
  const appClasses = new Set<string>();
  const htmlClasses = new Set<string>();
  const dataset: Record<string, string> = {};
  let removed = 0;
  const halfAnims = intro.map((a) => ({
    get currentTime() { return a.currentTime(); },
    get playState() { return typeof a.playState === 'function' ? a.playState() : a.playState ?? 'running'; },
    startTime: a.startTime ?? null,
    timeline: a.timelineTime ? { get currentTime() { return a.timelineTime!(); } } : null,
    playbackRate: 1,
    animationName: 'mbs-in-blue',
  }));
  const splash = {
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), contains: (c: string) => classes.has(c) },
    remove: () => void removed++,
    getAnimations: () => (classes.has('is-leaving') ? exit.map((e) => ({ ...e, animationName: 'mbs-out-panel', playState: 'running' })) : []),
    querySelectorAll: (sel: string) => (sel.includes('mbl-half') ? [{ getAnimations: () => halfAnims }, { getAnimations: () => halfAnims }] : []),
  };
  // #app's rise (mbs-reveal): 90 ms + 380 ms
  const app = {
    classList: { add: (c: string) => appClasses.add(c), remove: (c: string) => appClasses.delete(c), contains: (c: string) => appClasses.has(c) },
    getAnimations: () => (appClasses.has('mbs-reveal') ? [{ animationName: 'mbs-reveal', finished: new Promise((r) => setTimeout(r, 470)) }] : []),
  };
  const doc = {
    getElementById: (id: string) => (id === 'splash' ? (removed ? null : splash) : id === 'app' ? app : null),
    documentElement: {
      dataset,
      classList: { add: (c: string) => htmlClasses.add(c), remove: (c: string) => htmlClasses.delete(c), contains: (c: string) => htmlClasses.has(c) },
      clientHeight: 800, clientWidth: 1280, scrollHeight: scrolls ? 1400 : 800, scrollWidth: 1280,
    },
  } as unknown as Document;
  return { doc, classes, appClasses, htmlClasses, dataset, removed: () => removed };
}

describe('watchSplash and endSplash', () => {
  afterEach(() => vi.useRealTimers());

  function env(doc: Document, over: Partial<SplashEnv> = {}): Partial<SplashEnv> {
    const t0 = Date.now();
    return {
      doc,
      search: '',
      reduced: () => false,
      now: () => Date.now() - t0,
      frame: (cb) => setTimeout(cb, 16),
      later: (cb, ms) => setTimeout(cb, ms),
      ...over,
    };
  }

  it('plays only once the window is on screen (running while hidden held the first paint back by a second)', async () => {
    vi.useFakeTimers();
    const p = fakePage();
    let state = 'hidden';
    const listeners: (() => void)[] = [];
    Object.defineProperty(p.doc, 'visibilityState', { get: () => state });
    Object.assign(p.doc, { addEventListener: (_: string, f: () => void) => listeners.push(f), removeEventListener: () => {} });
    watchSplash(() => false, env(p.doc));
    expect(p.classes.has('is-playing')).toBe(false);
    state = 'visible';
    listeners.forEach((f) => f());
    expect(p.classes.has('is-playing')).toBe(true);

    const q = fakePage(); // a window that never says it is shown still plays after a short wait
    Object.assign(q.doc, { visibilityState: 'hidden', addEventListener: () => {}, removeEventListener: () => {} });
    watchSplash(() => false, env(q.doc));
    await vi.advanceTimersByTimeAsync(1600);
    expect(q.classes.has('is-playing')).toBe(true);
  });

  it('takes its visibilitychange listener away whichever starts the intro (the shown event or the backstop)', async () => {
    vi.useFakeTimers();
    for (const via of ['event', 'backstop'] as const) {
      const p = fakePage();
      let state = 'hidden';
      const live = new Set<() => void>();
      Object.defineProperty(p.doc, 'visibilityState', { get: () => state });
      Object.assign(p.doc, { addEventListener: (_: string, f: () => void) => live.add(f), removeEventListener: (_: string, f: () => void) => live.delete(f) });
      watchSplash(() => false, env(p.doc));
      expect(live.size).toBe(1);
      if (via === 'event') {
        state = 'visible';
        [...live].forEach((f) => f());
      } else {
        await vi.advanceTimersByTimeAsync(1600);
      }
      expect(p.classes.has('is-playing'), via).toBe(true);
      expect(live.size, via).toBe(0);
    }
  });

  it('?splash=off removes it at once, with no exit and no reveal', () => {
    const p = fakePage();
    watchSplash(() => false, env(p.doc, { search: '?splash=off' }));
    expect(p.removed()).toBe(1);
    expect(p.classes.has('is-leaving')).toBe(false);
    expect(p.appClasses.has('mbs-reveal')).toBe(false);
    expect(p.dataset.splash).toBe('done');
  });

  it('a stalled start (never ready): the watchdog ends it by 8.2 s', async () => {
    vi.useFakeTimers();
    const p = fakePage();
    watchSplash(() => false, env(p.doc));
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS - 200);
    expect(p.classes.has('is-leaving')).toBe(false);
    expect(p.removed()).toBe(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(p.classes.has('is-leaving')).toBe(true);
    expect(p.removed()).toBe(1);
    expect(p.dataset.splash).toBe('done');
  });

  it('a check that throws counts as not ready (the watchdog still ends it)', async () => {
    vi.useFakeTimers();
    const p = fakePage();
    watchSplash(() => { throw new Error('boom'); }, env(p.doc));
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 200);
    expect(p.removed()).toBe(1);
  });

  it('frames that stop (a hidden window): the timer still ends it', async () => {
    vi.useFakeTimers();
    const p = fakePage();
    watchSplash(() => false, env(p.doc, { frame: () => 0 }));
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + 200);
    expect(p.removed()).toBe(1);
  });

  it('ready early: waits for the halves to lock (their own animation time), then leaves', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const p = fakePage({ intro: [{ currentTime: () => Date.now() - t0 }] });
    watchSplash(() => true, env(p.doc));
    await vi.advanceTimersByTimeAsync(300);
    expect(p.classes.has('is-leaving')).toBe(false);
    await vi.advanceTimersByTimeAsync(MIN_INTRO_MS);
    expect(p.classes.has('is-leaving')).toBe(true);
    expect(p.appClasses.has('mbs-reveal')).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.removed()).toBe(1);
    expect(p.appClasses.has('mbs-reveal')).toBe(false);
  });

  it('a short fade on a half that has finished does not end the intro early (the lock beat still gets its 1100 ms)', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const clock = () => Date.now() - t0;
    // each half: the 300 ms fade-in (finished early, its currentTime stops at 300) and the 900 ms settle
    const p = fakePage({
      intro: [
        { currentTime: () => Math.min(clock(), 300), playState: () => (clock() >= 300 ? 'finished' : 'running'), startTime: 0, timelineTime: clock },
        { currentTime: () => Math.min(clock(), 990), playState: () => (clock() >= 990 ? 'finished' : 'running'), startTime: 0, timelineTime: clock },
      ],
    });
    watchSplash(() => true, env(p.doc));
    await vi.advanceTimersByTimeAsync(500);
    expect(p.classes.has('is-leaving')).toBe(false);
    await vi.advanceTimersByTimeAsync(500); // 1000 ms: the settle has finished too, the beat has not
    expect(p.classes.has('is-leaving')).toBe(false);
    await vi.advanceTimersByTimeAsync(150);
    expect(p.classes.has('is-leaving')).toBe(true);
  });

  it('an intro that has finished counts as done', async () => {
    vi.useFakeTimers();
    const p = fakePage({ intro: [{ currentTime: () => 0, playState: 'finished' }] });
    watchSplash(() => true, env(p.doc));
    await vi.advanceTimersByTimeAsync(20);
    expect(p.classes.has('is-leaving')).toBe(true);
  });

  it('reduced motion: leaves as soon as the app is ready', async () => {
    vi.useFakeTimers();
    const p = fakePage();
    watchSplash(() => true, env(p.doc, { reduced: () => true }));
    expect(p.classes.has('is-leaving')).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.removed()).toBe(1);
  });

  it('a first screen that fits the window keeps the page scrollbar away while it rises (no flash, no sideways hop)', async () => {
    vi.useFakeTimers();
    const p = fakePage({ exit: [{ finished: new Promise((r) => setTimeout(r, 450)) }] });
    const done = endSplash(p.doc);
    expect(p.htmlClasses.has('mbs-fit')).toBe(true);
    await vi.advanceTimersByTimeAsync(460);
    await done;
    expect(p.htmlClasses.has('mbs-fit')).toBe(true); // the rise (470 ms) is still running
    await vi.advanceTimersByTimeAsync(40);
    expect(p.appClasses.has('mbs-reveal')).toBe(false);
    expect(p.htmlClasses.has('mbs-fit')).toBe(false);
  });

  it('a first screen that really scrolls keeps its scrollbar (nothing is hidden)', async () => {
    vi.useFakeTimers();
    const p = fakePage({ exit: [{ finished: new Promise((r) => setTimeout(r, 450)) }], scrolls: true });
    void endSplash(p.doc);
    expect(p.htmlClasses.has('mbs-fit')).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.htmlClasses.has('mbs-fit')).toBe(false);
  });

  it('endSplash waits for the exit animations, has a 900 ms backstop, and is safe to call twice', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const p = fakePage({ exit: [{ finished: new Promise<void>((r) => (finish = r)) }] });
    const a = endSplash(p.doc);
    const b = endSplash(p.doc);
    expect(b).toBe(a);
    await vi.advanceTimersByTimeAsync(100);
    expect(p.removed()).toBe(0);
    finish();
    await a;
    expect(p.removed()).toBe(1);
    expect(p.dataset.splash).toBe('done');
    await endSplash(p.doc); // already gone: nothing happens
    expect(p.removed()).toBe(1);

    const q = fakePage({ exit: [{ finished: new Promise(() => {}) }] });
    const c = endSplash(q.doc);
    await vi.advanceTimersByTimeAsync(899);
    expect(q.removed()).toBe(0);
    await vi.advanceTimersByTimeAsync(2);
    await c;
    expect(q.removed()).toBe(1);
  });
});
