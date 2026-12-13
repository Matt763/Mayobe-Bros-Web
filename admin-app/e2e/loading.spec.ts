// The logo loader and the content reveal (splash-and-loading plan, Task 2), on this spec's OWN dev server, slowed with
// its dev-only delay control (POST /__dev/delay in cms-worker/dev.mjs; the Worker has no such thing).
//
// Slow post list: the Dashboard's loader is mounted at once as the wait's one polite status, drawn after about 180 ms,
// kept at least 450 ms, then the recent posts rise in (Web Animations on the rows), and the shell rose in after the
// sign-in. A fast load draws no loader at all. Focus stays where the person put it while a loader gives way to the
// list, and the overlapping requests of one area (the post list and the site's settings on Posts) show one loader.
// The loader's words meet 4.5:1 in all six role x mode variants. LOADING_SHOTS=1 also saves pictures of every loader
// size and of the reveal half way to ~/.cache/mayobe-admin-shots/loading/ (frames made still by pausing the page's
// animations at a chosen time).
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp, dashboardHeading } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';
import { checkContrast, wear } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'harbor-lantern-quartz-41';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.LOADING_SHOTS ? join(homedir(), '.cache/mayobe-admin-shots/loading') : '';

let server: DevServer;
let outbox = '';
let who: Awaited<ReturnType<typeof setupOwner>>;
let app: ElectronApplication;
let win: Page;

async function delay(ms: number, path = '/v1/posts') {
  const res = await fetch(server.url + '/__dev/delay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ms, path }) });
  expect(res.status).toBe(200);
}

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

/** Watches every logo loader with this label (mounted, drawn, removed), how many polite statuses say it while it is
 * drawn, the most loaders on screen at once, and when `content` appears (with its running animations). */
function watch(label: string, content: string) {
  return win.evaluate(([label, content]) => {
    const w = window as unknown as { __mbw: Record<string, unknown> };
    const rec = { mount: 0, shown: 0, removed: 0, statuses: -1, most: 0, content: 0, contentAnims: -1, everShown: false };
    w.__mbw = rec;
    const mine = (el: Element) => el.matches('.mbl-loader') && el.textContent?.trim() === label;
    const count = () => [...document.querySelectorAll('.mbl-loader')].filter(mine).length;
    const seen = new WeakSet<Element>();
    const obs = new MutationObserver((list) => {
      const now = performance.now();
      rec.most = Math.max(rec.most, count());
      for (const m of list) {
        if (m.type === 'attributes' && m.target instanceof Element && mine(m.target) && m.target.classList.contains('is-shown') && !rec.shown) {
          rec.shown = now;
          rec.everShown = true;
          rec.statuses = [...document.querySelectorAll('[role="status"]')].filter((s) => s.textContent?.includes(label)).length;
        }
        for (const n of m.addedNodes) {
          if (!(n instanceof Element)) continue;
          const l = [n, ...n.querySelectorAll('.mbl-loader')].find(mine);
          if (l && !seen.has(l)) {
            seen.add(l);
            if (!rec.mount) rec.mount = now;
          }
          const c = n.matches(content) ? n : n.querySelector(content);
          if (c && !rec.content) {
            rec.content = now;
            requestAnimationFrame(() => {
              rec.contentAnims = (c.firstElementChild?.getAnimations() ?? []).length;
            });
          }
        }
        for (const n of m.removedNodes) {
          if (n instanceof Element && [n, ...n.querySelectorAll('.mbl-loader')].some(mine) && !rec.removed) rec.removed = now;
        }
      }
    });
    obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  }, [label, content] as const);
}

const record = () => win.evaluate(() => (window as unknown as { __mbw: Record<string, number | boolean> }).__mbw);

/** Every animation of the page paused at `t` ms (a still frame), then a picture. */
async function still(name: string, t: number) {
  if (!SHOTS) return;
  await win.evaluate((t) => {
    for (const a of document.getAnimations()) {
      a.pause();
      a.currentTime = t;
    }
  }, t);
  await win.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-loading'));
  outbox = outboxOf(server.dataDir);
  who = await setupOwner(server, { password: OWNER_PW, name: 'Baraka Loading Owner', bio: BIO });
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  win.on('pageerror', (e) => console.log(`PAGE ERROR ${e.message}\n${e.stack}`));
  win.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`PAGE ${m.type()} ${m.text()}`); });
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await win.waitForFunction(() => innerWidth === 1440);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('a slow post list: the Dashboard loader waits 180 ms, stays at least 450 ms, then the rows rise in; the shell rose in', async () => {
  test.setTimeout(120_000);
  await delay(900);
  await watch('Loading posts', '[data-testid="recent-posts"]');
  // the shell rising in after the sign-in: its parts carry a running animation right after they appear
  await win.evaluate(() => {
    const w = window as unknown as { __shell: Record<string, number> };
    w.__shell = {};
    const obs = new MutationObserver(() => {
      const top = document.querySelector('header.topbar');
      if (!top) return;
      obs.disconnect();
      requestAnimationFrame(() => {
        for (const [k, sel] of [['side', 'aside.side'], ['top', 'header.topbar'], ['page', 'main.page']]) {
          w.__shell[k] = document.querySelector(sel)?.getAnimations().length ?? -1;
        }
      });
    });
    obs.observe(document.body, { subtree: true, childList: true });
  });
  await signInApp(win, OWNER_EMAIL, OWNER_PW, who, outbox, 'dashboard');
  await expect(win.getByTestId('recent-posts')).toBeVisible({ timeout: 20_000 });
  await win.waitForTimeout(100);
  const r = await record();
  console.log(`dashboard loader (ms): mounted 0, drawn ${(+r.shown - +r.mount).toFixed(0)}, removed ${(+r.removed - +r.mount).toFixed(0)}, rows ${(+r.content - +r.mount).toFixed(0)}; statuses ${r.statuses}, most loaders ${r.most}, row animations ${r.contentAnims}`);
  expect(r.mount).toBeGreaterThan(0);
  expect(+r.shown - +r.mount).toBeGreaterThanOrEqual(170);
  expect(+r.shown - +r.mount).toBeLessThan(450);
  expect(+r.removed - +r.shown).toBeGreaterThanOrEqual(440);
  expect(+r.content).toBeGreaterThanOrEqual(+r.removed - 5);
  expect(r.statuses).toBe(1); // one polite status for the wait
  expect(r.most).toBe(1);
  expect(r.contentAnims).toBeGreaterThan(0); // the first row was rising in
  const shell = await win.evaluate(() => (window as unknown as { __shell: Record<string, number> }).__shell);
  console.log(`shell rise animations: ${JSON.stringify(shell)}`);
  expect(shell.side).toBeGreaterThan(0);
  expect(shell.top).toBeGreaterThan(0);
  // nothing is left running once the wait is over
  expect(await win.locator('.mbl-loader').count()).toBe(0);
  expect(await win.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity).length)).toBe(0);
});

test('a fast load draws no loader at all', async () => {
  test.setTimeout(60_000);
  await delay(0);
  for (let i = 0; i < 2; i++) {
    await nav('Dashboard').click();
    await expect(dashboardHeading(win)).toBeVisible();
    await watch('Loading posts', 'table[aria-label="Posts"]');
    await nav('Posts').click();
    await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
  }
  const r = await record();
  const took = +r.removed - +r.mount;
  console.log(`posts load without delay: ${took.toFixed(0)} ms, drawn: ${r.everShown}`);
  if (took < 160) expect(r.everShown).toBe(false);
  else console.log('the local load itself took longer than SHOW_AFTER_MS: the no-loader check is not meaningful on this run');
  // the fast case under a fixed delay below the threshold
  await delay(60);
  await nav('Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible();
  await watch('Loading posts', 'table[aria-label="Posts"]');
  await nav('Posts').click();
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
  const f = await record();
  console.log(`posts load with 60 ms delay: ${(+f.removed - +f.mount).toFixed(0)} ms, drawn: ${f.everShown}`);
  if (+f.removed - +f.mount < 160) expect(f.everShown).toBe(false);
  await delay(0);
});

test('a load that ends just after the loader appeared keeps it its minimum time (no flicker)', async () => {
  test.setTimeout(60_000);
  await delay(300);
  await nav('Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible();
  await watch('Loading posts', 'table[aria-label="Posts"]');
  await nav('Posts').click();
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
  await win.waitForTimeout(50);
  const r = await record();
  console.log(`posts load with 300 ms delay: drawn ${(+r.shown - +r.mount).toFixed(0)}, removed ${(+r.removed - +r.mount).toFixed(0)}, table ${(+r.content - +r.mount).toFixed(0)}`);
  expect(r.everShown).toBe(true);
  expect(+r.removed - +r.shown).toBeGreaterThanOrEqual(440);
  expect(+r.content).toBeGreaterThanOrEqual(+r.removed - 5);
  await delay(0);
});

test('focus stays in the search field while the loader gives way to the list; one loader for overlapping requests', async () => {
  test.setTimeout(60_000);
  await delay(1000);
  await nav('Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible();
  await watch('Loading posts', 'table[aria-label="Posts"]');
  await nav('Posts').click();
  const field = win.getByRole('searchbox', { name: 'Search posts' });
  await expect(win.locator('main.page .mbl-loader.is-shown')).toBeVisible({ timeout: 5_000 });
  await field.focus();
  await win.keyboard.type('a');
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('a');
  const r = await record();
  expect(r.most).toBe(1); // the post list and the site's settings load together: one loader
  expect(r.statuses).toBe(1);
  await field.fill('');
  await delay(0);
});

test('a refresh with the list already there keeps it: back from the editor shows no loader and no wait', async () => {
  test.setTimeout(60_000);
  await delay(0);
  await nav('Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible();
  await nav('Posts').click();
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await delay(1500); // the refresh behind the list is slow
  await watch('Loading posts', 'table[aria-label="Posts"]');
  const t0 = Date.now();
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible({ timeout: 1_000 });
  const back = Date.now() - t0;
  await win.waitForTimeout(1800); // the refresh ends
  const r = await record();
  console.log(`back from the editor: table in ${back} ms, loader mounted ${r.mount ? 'yes' : 'no'}, drawn ${r.everShown}`);
  expect(back).toBeLessThan(1000);
  expect(r.mount).toBe(0);
  expect(r.everShown).toBe(false);
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible();
  await delay(0);
});

test('"Opening the draft" keeps its minimum time; the editor waits unseen under it, then rises in', async () => {
  test.setTimeout(60_000);
  await delay(300, '/v1/drafts/'); // the draft's own read (not the create)
  await watch('Opening the draft', '.editor .body');
  await win.evaluate(() => {
    const w = window as unknown as { __held: boolean | null };
    w.__held = null;
    const obs = new MutationObserver(() => {
      const b = document.querySelector('.editor .body');
      if (b && w.__held === null) {
        w.__held = b.classList.contains('held') && getComputedStyle(b).visibility === 'hidden';
        obs.disconnect();
      }
    });
    obs.observe(document.body, { subtree: true, childList: true });
  });
  await win.locator('table[aria-label="Posts"] tbody tr').first().getByRole('button', { name: /^Edit / }).click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
  await expect(win.locator('.editor .body')).toBeVisible({ timeout: 20_000 });
  await expect(win.locator('.editor .body')).not.toHaveClass(/held/);
  const r = await record();
  const heldAtMount = await win.evaluate(() => (window as unknown as { __held: boolean | null }).__held);
  console.log(`opening the draft (ms): drawn ${(+r.shown - +r.mount).toFixed(0)}, editor in ${(+r.content - +r.mount).toFixed(0)} (hidden ${heldAtMount}), loader removed ${(+r.removed - +r.mount).toFixed(0)}`);
  expect(r.everShown).toBe(true);
  expect(+r.removed - +r.shown).toBeGreaterThanOrEqual(440);
  expect(heldAtMount).toBe(true); // the editor arrived while the loader was kept: not seen yet
  expect(r.statuses).toBe(1);
  await delay(0);
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
});

test('the loader words meet 4.5:1 in every role and mode; pictures of each size and of the reveal', async () => {
  test.setTimeout(180_000);
  await delay(15_000);
  await nav('Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible();
  await nav('Posts').click();
  const loader = win.locator('main.page .mbl-loader.is-shown');
  await expect(loader).toBeVisible({ timeout: 5_000 });
  await checkContrast(win, 'main.page .mbl-loader', 'Posts loader', { roles: ['admin', 'publisher'], heading: false });
  // it swirls only while shown, with transform alone; under reduced motion the logo stands still and the words stay
  const anims = () => win.evaluate(() => [...document.querySelectorAll('main.page .mbl-loader .mbl, main.page .mbl-loader .mbl-half')].map((e) => getComputedStyle(e).animationName));
  expect(await anims()).toEqual(['mbl-breathe', 'mbl-turn-cw', 'mbl-turn-ccw']);
  await win.emulateMedia({ reducedMotion: 'reduce' });
  expect(await anims()).toEqual(['none', 'none', 'none']);
  await expect(loader).toHaveText('Loading posts');
  await expect(loader).toHaveCSS('opacity', '1');
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  if (SHOTS) {
    // a gallery of the sizes and the inline forms, drawn with the real classes beside the real Posts loader
    await win.evaluate(() => {
      const logo = '<span class="mbl" aria-hidden="true"><i class="mbl-half mbl-blue"></i><i class="mbl-half mbl-green"></i></span>';
      const g = document.createElement('div');
      g.id = 'mb-gallery';
      g.style.cssText = 'display:flex;gap:2.5rem;align-items:center;flex-wrap:wrap;padding:1rem 0';
      g.innerHTML =
        `<div class="mbl-loader lg is-shown">${logo}<span class="mbl-label">Loading…</span></div>` +
        `<div class="mbl-loader md is-shown">${logo}<span class="mbl-label">Loading posts</span></div>` +
        `<span class="mbl-loader sm inline is-shown">${logo}<span class="mbl-label">Checking the site files</span></span>` +
        `<button class="btn btn-primary" type="button" disabled><span class="mbl-loader sm inline is-shown">${logo}<span class="mbl-label">Checking…</span></span></button>`;
      document.querySelector('main.page')?.prepend(g);
    });
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      await win.waitForTimeout(300);
      for (const t of [0, 400, 800, 1200]) await still(`gallery-owner-${scheme}-${String(t).padStart(4, '0')}`, t);
      await win.evaluate(() => document.getAnimations().forEach((a) => a.play()));
      for (const role of ['admin', 'publisher'] as const) {
        const saved = await win.evaluate(() => [document.documentElement.getAttribute('style'), document.documentElement.dataset.role] as const);
        await wear(win, role, scheme);
        await win.waitForTimeout(150);
        await still(`gallery-${role}-${scheme}-0400`, 400);
        await win.evaluate(() => document.getAnimations().forEach((a) => a.play()));
        await win.evaluate(([style, r]) => {
          document.documentElement.setAttribute('style', style ?? '');
          document.documentElement.dataset.role = r ?? '';
        }, saved);
      }
    }
    await win.emulateMedia({ colorScheme: 'light' });
    await win.evaluate(() => document.getElementById('mb-gallery')?.remove());
  }
  // the load ends: the rows rise in (a frame half way when pictures are asked for)
  await delay(0);
  await nav('Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible();
  await delay(700);
  await nav('Posts').click();
  await expect(win.locator('main.page .mbl-loader.is-shown')).toBeVisible({ timeout: 5_000 });
  if (SHOTS) await still('posts-loader-md-light', 600);
  await win.evaluate(() => document.getAnimations().forEach((a) => a.play()));
  const rows = win.getByRole('table', { name: 'Posts' });
  await rows.waitFor({ state: 'attached', timeout: 20_000 });
  if (SHOTS) {
    for (const t of [80, 200, 320]) await still(`posts-reveal-${String(t).padStart(4, '0')}`, t);
    await win.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
    await win.screenshot({ path: join(SHOTS, 'posts-after.png') });
  }
  await expect(rows).toBeVisible();
  await delay(0);
});
