// The splash at launch (index.html, brand/splash.css, lib/splash.ts), played for real: every other spec launches with
// MB_SPLASH=off. Frames are sampled deterministically (every animation paused at a fixed time) from a copy of the
// built splash put back over the sign-in screen, and saved to ~/.cache/mayobe-admin-shots/splash/ to be looked at.
// The stalled start (cms.state never answering) is covered by test/splash.test.ts with fake timers: making it here
// would need a test-only switch in the production code.
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';

const SHOTS = join(homedir(), '.cache/mayobe-admin-shots/splash');
mkdirSync(SHOTS, { recursive: true });
const BUILT = fileURLToPath(new URL('../out/renderer/index.html', import.meta.url));
/** The splash exactly as built (the copy the frames are drawn from). */
const SPLASH_HTML = (() => {
  const html = readFileSync(BUILT, 'utf8');
  const start = html.indexOf('<div id="splash"');
  const end = html.indexOf('<div id="app"');
  if (start < 0 || end < start) throw new Error('no splash in the built index.html');
  return html.slice(start, end).trim();
})();
const INTRO_FRAMES = [0, 160, 400, 700, 900, 1200];
const ALL_INTRO_FRAMES = [0, 80, 160, 240, 320, 400, 480, 560, 640, 700, 760, 820, 900, 1000, 1100, 1200];
const EXIT_FRAMES = [0, 90, 180, 270, 360, 450, 600];
/** Where the intro had got to when the exit began, in the leaving frames. */
const LEAVE_AT = 1300;

const signInHeading = (win: Page) => win.getByRole('heading', { name: 'Sign in' });
const sizeTo = (app: ElectronApplication, w: number, h: number) =>
  app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0].setContentSize(cw, ch), [w, h] as const);

type Marks = { ready: number | null; leave: number | null; done: number | null };
const marks = (win: Page): Promise<Marks> =>
  win.evaluate(() => {
    const at = (n: string) => performance.getEntriesByName(n)[0]?.startTime ?? null;
    return { ready: at('mbs-ready'), leave: at('mbs-leave'), done: at('mbs-done') };
  });

/** Puts a fresh copy of the splash over the page (its animations start at once; the frames pause them). */
async function probe(win: Page): Promise<void> {
  await win.evaluate((html) => {
    document.getElementById('splash')?.remove();
    document.getElementById('app')?.classList.remove('mbs-reveal');
    document.body.insertAdjacentHTML('afterbegin', html);
  }, SPLASH_HTML);
}

/** Pauses every animation of the splash (and #app's rise) at a fixed time. Leaving: the exits at `t`, the rest at
 * LEAVE_AT + t (the intro kept running until the exit began; the logo's breathing is paused by the exit). */
async function pauseAt(win: Page, t: number, leaving = false): Promise<number> {
  return win.evaluate(
    ([time, leave, leaveAt]) => {
      const splash = document.getElementById('splash')!;
      const anims = [...splash.getAnimations({ subtree: true }), ...(document.getElementById('app')?.getAnimations() ?? [])];
      for (const a of anims) {
        const name = String((a as Animation & { animationName?: string }).animationName ?? '');
        const exit = name.startsWith('mbs-out') || name === 'mbs-reveal';
        a.pause();
        a.currentTime = !leave ? time : exit ? time : name === 'mbs-breathe' ? leaveAt : leaveAt + time;
      }
      return anims.length;
    },
    [t, leaving, LEAVE_AT] as const,
  );
}

/** The middle of the logo stage, and whether the page shows a scrollbar. */
const stageMiddle = (win: Page) =>
  win.evaluate(() => {
    const r = document.querySelector('#splash .mbs-stage')!.getBoundingClientRect();
    const html = document.documentElement;
    return { x: Math.round((r.left + r.width / 2) * 10) / 10, scrollbar: window.innerWidth - html.clientWidth };
  });

async function frames(win: Page, tag: string, times: number[], exitTimes: number[]): Promise<void> {
  await probe(win);
  for (const t of times) {
    await pauseAt(win, t);
    await win.screenshot({ path: join(SHOTS, `${tag}-intro-${String(t).padStart(4, '0')}.png`) });
  }
  if (!exitTimes.length) return;
  const before = await stageMiddle(win);
  expect(before.scrollbar, 'no page scrollbar beside the splash while it plays').toBe(0);
  // what endSplash does (lib/splash.ts): a first screen that fits the window keeps the scrollbar away while it rises
  await win.evaluate(() => {
    const html = document.documentElement;
    if (html.scrollHeight <= html.clientHeight && html.scrollWidth <= html.clientWidth) html.classList.add('mbs-fit');
    document.getElementById('splash')!.classList.add('is-leaving');
    document.getElementById('app')!.classList.add('mbs-reveal');
  });
  await pauseAt(win, 0, true);
  const after = await stageMiddle(win);
  console.log(`${tag}: page scrollbar during the exit ${after.scrollbar} px, logo middle ${before.x} -> ${after.x}`);
  expect(after.x, 'the logo does not hop sideways when the exit starts').toBe(before.x);
  for (const t of exitTimes) {
    await pauseAt(win, t, true);
    await win.screenshot({ path: join(SHOTS, `${tag}-exit-${String(t).padStart(4, '0')}.png`) });
  }
  await win.evaluate(() => {
    document.getElementById('splash')?.remove();
    document.getElementById('app')?.classList.remove('mbs-reveal');
    document.documentElement.classList.remove('mbs-fit');
  });
  // the first screen once everything is over (compared with the last exit frame: nothing may jump at the end)
  await win.screenshot({ path: join(SHOTS, `${tag}-exit-after.png`) });
}

test('the splash is the first thing on screen, hidden from screen readers, and gives way to the sign-in screen', async () => {
  const app = await launch(userDir(), undefined, { splash: true });
  try {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    const first = await win.evaluate(() => {
      const s = document.getElementById('splash');
      if (!s) return null;
      const cs = getComputedStyle(s);
      return { first: document.body.firstElementChild === s, hidden: s.getAttribute('aria-hidden'), position: cs.position, events: cs.pointerEvents, inset: [cs.top, cs.left], z: Number(cs.zIndex) };
    });
    expect(first).toEqual({ first: true, hidden: 'true', position: 'fixed', events: 'none', inset: ['0px', '0px'], z: 2147483000 });
    await expect(signInHeading(win)).toBeVisible();
    await expect(win.locator('#splash')).toHaveCount(0, { timeout: 8_500 });
    await expect(win.locator('html')).toHaveAttribute('data-splash', 'done');
    await expect(win.locator('#app')).not.toHaveClass(/mbs-reveal/);
    await expect(win.locator('html')).not.toHaveClass(/mbs-fit/);
    const m = await marks(win);
    // it waited for the halves to lock (MIN_INTRO_MS of their animation), left well before the watchdog, and the
    // exit took at most its 900 ms backstop
    expect(m.ready).not.toBeNull();
    expect(m.leave! - m.ready!).toBeGreaterThanOrEqual(0);
    expect(m.leave!).toBeGreaterThan(1100);
    expect(m.done!).toBeLessThan(6000);
    expect(m.done! - m.leave!).toBeLessThanOrEqual(900);
    console.log(`splash timeline (ms since launch): ready ${m.ready?.toFixed(0)}, leave ${m.leave?.toFixed(0)}, done ${m.done?.toFixed(0)}`);
    // nothing is left behind: the boot line is not on screen, the sign-in fields can be used
    await expect(win.getByText('Loading…')).toHaveCount(0);
    await win.locator('#si-email').fill('someone@example.com');
    await expect(win.locator('#si-email')).toHaveValue('someone@example.com');
  } finally {
    await app.close();
  }
});

test('frames of the intro and the exit, light, dark and forced colours, at 1280 and 960 px wide', async () => {
  test.setTimeout(150_000);
  const app = await launch(userDir(), undefined, { splash: true });
  try {
    const win = await app.firstWindow();
    await expect(signInHeading(win)).toBeVisible();
    await expect(win.locator('#splash')).toHaveCount(0, { timeout: 8_500 });
    await sizeTo(app, 1280, 820);
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' });
      await frames(win, `1280-${scheme}`, scheme === 'light' ? ALL_INTRO_FRAMES : INTRO_FRAMES, EXIT_FRAMES);
    }
    // the copy really animates (control for the reduced-motion check below)
    await probe(win);
    expect(await pauseAt(win, 400)).toBeGreaterThan(6);
    await win.emulateMedia({ colorScheme: 'light', forcedColors: 'active' });
    await frames(win, '1280-forced', [1200], []);
    await win.emulateMedia({ colorScheme: 'dark', forcedColors: 'active' });
    await frames(win, '1280-forced-dark', [1200], []);
    await win.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
    // the narrowest window the app allows
    await sizeTo(app, 960, 640);
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      await frames(win, `960-${scheme}`, [0, 400, 700, 1200], [180]);
    }
    await win.emulateMedia({ colorScheme: 'light' });
    await sizeTo(app, 1280, 820);
  } finally {
    await app.close();
  }
});

test('at 200% display scaling the logo stays sharp (frames saved at device pixels)', async () => {
  test.setTimeout(120_000);
  const app = await launch(userDir(), undefined, { splash: true, args: ['--force-device-scale-factor=2'] });
  try {
    const win = await app.firstWindow();
    await expect(signInHeading(win)).toBeVisible();
    await expect(win.locator('#splash')).toHaveCount(0, { timeout: 8_500 });
    // at least 2 device pixels per CSS pixel (a computer with its own fractional scaling shows a little more)
    const dpr = await win.evaluate(() => devicePixelRatio);
    expect(dpr).toBeGreaterThanOrEqual(2);
    console.log(`device pixel ratio ${dpr}`);
    await sizeTo(app, 1280, 820);
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      await frames(win, `2x-${scheme}`, [400, 1200], [180]);
    }
  } finally {
    await app.close();
  }
});

test('reduced motion: nothing moves, and the splash is gone soon after the first screen is ready', async () => {
  const app = await launch(userDir(), undefined, { splash: true });
  try {
    const win = await app.firstWindow();
    await expect(signInHeading(win)).toBeVisible();
    // Electron ignores --force-prefers-reduced-motion: the setting is emulated, then the page loads again (the
    // emulation lasts across the reload, so the splash plays from the start under reduced motion)
    await win.emulateMedia({ reducedMotion: 'reduce' });
    await win.reload();
    await expect(signInHeading(win)).toBeVisible();
    expect(await win.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    await expect(win.locator('#splash')).toHaveCount(0, { timeout: 8_500 });
    const m = await marks(win);
    expect(m.done! - m.ready!).toBeLessThanOrEqual(600);
    console.log(`reduced motion timeline (ms since launch): ready ${m.ready?.toFixed(0)}, leave ${m.leave?.toFixed(0)}, done ${m.done?.toFixed(0)}`);
    // a copy of the splash under reduced motion has no animation at all, and is the whole logo, still
    await probe(win);
    expect(await win.evaluate(() => document.getElementById('splash')!.getAnimations({ subtree: true }).length)).toBe(0);
    const still = await win.evaluate(() =>
      [...document.querySelectorAll('#splash .mbl-half, #splash .mbs-stage, #splash .mbs-word, #splash .mbs-sub')].map((e) => {
        const cs = getComputedStyle(e);
        return `${cs.opacity} ${cs.transform}`;
      }),
    );
    expect(still).toEqual(['1 none', '1 none', '1 none', '1 none', '1 none']);
    await win.screenshot({ path: join(SHOTS, 'reduced-still.png') });
    // its exit is one plain fade
    await win.evaluate(() => document.getElementById('splash')!.classList.add('is-leaving'));
    const exits = await win.evaluate(() =>
      document.getElementById('splash')!.getAnimations({ subtree: true }).map((a) => `${(a as Animation & { animationName?: string }).animationName} ${a.effect?.getComputedTiming().duration}`),
    );
    expect(exits).toEqual(['mbs-out-panel 150']);
  } finally {
    await app.close();
  }
});

test('Light and Dark are remembered for the first frame: the window colour and the splash match on the next launch', async () => {
  test.setTimeout(120_000);
  const dir = userDir();
  for (const pref of ['dark', 'light', 'system'] as const) {
    // choose (what the app's theme switch does: the renderer's copy and main's), then launch again on the same folder
    let app = await launch(dir, undefined, { splash: true });
    let win = await app.firstWindow();
    await expect(signInHeading(win)).toBeVisible();
    await win.evaluate((p) => {
      localStorage.setItem('mb-admin-theme', p);
      return (window as unknown as { cms: { setThemePref(p: string): Promise<void> } }).cms.setThemePref(p);
    }, pref);
    await app.close();

    // no Playwright colour emulation on this launch: prefers-color-scheme comes from nativeTheme, as for a person
    app = await launch(dir, undefined, { splash: true, colorScheme: null });
    try {
      win = await app.firstWindow();
      const native = await app.evaluate(({ nativeTheme, BrowserWindow }) => ({
        source: nativeTheme.themeSource,
        dark: nativeTheme.shouldUseDarkColors,
        bg: BrowserWindow.getAllWindows()[0]?.getBackgroundColor().toLowerCase(),
      }));
      await win.waitForLoadState('domcontentloaded');
      const first = await win.evaluate(() => ({
        dark: matchMedia('(prefers-color-scheme: dark)').matches,
        splash: document.getElementById('splash') ? getComputedStyle(document.getElementById('splash')!).backgroundImage : null,
      }));
      const dark = pref === 'system' ? native.dark : pref === 'dark';
      expect(native.source).toBe(pref);
      expect(native.dark).toBe(dark);
      expect(native.bg).toBe(dark ? '#070d2b' : '#f4f7fc');
      expect(first.dark).toBe(dark);
      // the very first frame: the splash's own background for that mode (it is still up at this point)
      expect(first.splash).toContain(dark ? 'rgb(13, 27, 77)' : 'rgb(238, 243, 251)');
      await expect(win.locator('html')).toHaveAttribute('data-mode', dark ? 'dark' : 'light');
      console.log(`${pref}: themeSource ${native.source}, window ${native.bg}, computer dark ${native.dark}`);
    } finally {
      await app.close();
    }
  }
});

test("main's saved choice wins when this computer's copy differs: no switch of mode after the first frame", async () => {
  test.setTimeout(90_000);
  // what the computer itself is, from a launch with no saved choice
  let app = await launch(userDir(), undefined, { splash: true, colorScheme: null });
  const osDark = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  await app.close();
  // the opposite of the computer saved by main only (a fresh profile: the renderer's own copy is empty, as after a
  // lost localStorage); before the fix the renderer started from System and switched the window back at once
  const pref = osDark ? 'light' : 'dark';
  const dir = userDir();
  writeFileSync(join(dir, 'theme.json'), JSON.stringify({ pref }));
  app = await launch(dir, undefined, { splash: true, colorScheme: null });
  try {
    const win = await app.firstWindow();
    await expect(signInHeading(win)).toBeVisible();
    await expect(win.locator('#splash')).toHaveCount(0, { timeout: 8_500 });
    await expect(win.locator('html')).toHaveAttribute('data-mode', pref);
    const native = await app.evaluate(({ nativeTheme, BrowserWindow }) => ({ source: nativeTheme.themeSource, bg: BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase() }));
    expect(native.source).toBe(pref);
    expect(native.bg).toBe(pref === 'dark' ? '#070d2b' : '#f4f7fc');
    expect(await win.evaluate(() => [localStorage.getItem('mb-admin-theme'), (window as unknown as { mayobe: { theme: string } }).mayobe.theme, new URLSearchParams(location.search).get('theme')])).toEqual([pref, pref, null]);
    expect(JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8'))).toEqual({ pref });
    console.log(`computer dark ${osDark}; saved ${pref}: the app stayed ${pref}`);
  } finally {
    await app.close();
  }
});
