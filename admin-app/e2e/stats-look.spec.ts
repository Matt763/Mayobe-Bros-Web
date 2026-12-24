// The look pass for the Stats screens (Stats phase Task B8), on this spec's OWN dev server started with --seed-stats
// (400 made-up days, a gap day, sampled days, very long labels: an 80-character campaign, a long referrer, a long 404
// path, a long search term and two very long Swahili post titles; cms-worker/dev.mjs).
//
// Contrast (support/contrast.ts, the checker the other look specs use, plus the chart marks): every Stats panel
// (Overview, Real time, Posts, one post's numbers, Pages, Traffic sources, Audience, Engagement, Site search, 404 pages,
// Data quality) and the Dashboard's stats cards, as the owner, an admin and a publisher would draw them (the other
// roles' tokens are written on <html> by wear()), light and dark, at 1440 x 900, 1280 x 800 and 1000 x 700:
// text 4.5:1 (large 3:1), chart marks (lines, dotted "so far" segments, the faint previous-period line, dots, columns,
// bars, the strip calendar's squares, legend keys) and icons 3:1, change chips 4.5:1 (they are text), focus rings 3:1.
// The states a reader opens are measured too: the table behind every chart (with the Show table toggle), a comparison
// chip's tooltip, a chart's hover tooltip and the tooltip of a cut label.
//
// Long labels: a label longer than its place is cut with an ellipsis and its full text is in a tooltip that opens on
// keyboard focus as well as on hover (Escape closes it) and in the table; nothing scrolls sideways at 1000 x 700.
// Motion: with reduced motion asked for, no animation is running on any panel 500 ms after it loaded.
//
// Pictures of every panel go to ~/.cache/mayobe-admin-shots/stats/ (or E2E_SHOTS): light and dark at 1440 x 900 and
// 1000 x 700.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';
import { clickTab } from './support/statsTabs';

test.describe.configure({ mode: 'serial' });

const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const OWNER_PW = 'saffron-delta-orchard-52';
const ADMIN = { email: 'baraka.stats@dev.local', name: 'Baraka Admin', role: 'admin' as const, password: 'granite-harbor-willow-41' };
const PUB = { email: 'zawadi.look@dev.local', name: 'Zawadi Publisher', role: 'publisher' as const, password: 'meadow-copper-lantern-93' };
const SHOTS = process.env.E2E_SHOTS ?? join(homedir(), '.cache', 'mayobe-admin-shots', 'stats');
const SIZES = [[1440, 900], [1280, 800], [1000, 700]] as const;
// the long fixtures of cms-worker/dev.mjs (LONG)
const CAMPAIGN = 'mfululizo_wa_matangazo_ya_kidato_cha_sita_matokeo_2026_wiki_ya_kwanza_ya_mwezi_wa_desemba_x';
const PATH404 = '/post/educational/results/necta-csee-results-2025/shule-ya-sekondari-ya-wasichana-mkoa-wa-kilimanjaro-wilaya-ya-moshi-vijijini-kata-ya-kibosho-kati-kijiji-cha-mweka/';
const TERM = 'matokeo ya kidato cha nne mwaka 2025 shule za sekondari mkoa wa kilimanjaro wilaya ya moshi';
const LONG_TITLE = 'Mwongozo kamili wa kujiandaa na mitihani ya kidato cha nne na cha sita';
const TABS = [
  { tab: 'Overview', id: 'stats-overview' },
  { tab: 'Real time', id: 'stats-realtime' },
  { tab: 'Posts', id: 'stats-posts' },
  { tab: 'Pages', id: 'stats-panel-pages' },
  { tab: 'Traffic sources', id: 'stats-panel-sources' },
  { tab: 'Audience', id: 'stats-panel-audience' },
  { tab: 'Engagement', id: 'stats-panel-engagement' },
  { tab: 'Google Search', id: 'google-view' },
  { tab: 'Page speed', id: 'speed-view' },
  { tab: 'On-site search', id: 'stats-panel-search' },
  { tab: '404 pages', id: 'stats-panel-notfound' },
  { tab: 'Data quality', id: 'stats-panel-quality' },
] as const;

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const navButton = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
/** A menu choice: at 1000 px wide the menu is a drawer that opens from the top bar first. */
const nav = (win: Page, name: string) => ({
  click: async () => {
    const menu = win.getByRole('button', { name: 'Open menu' });
    if (await menu.isVisible()) await menu.click();
    await navButton(win, name).click();
  },
});

async function size(app: ElectronApplication, width: number, height: number) {
  const win = await app.firstWindow();
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  // every start is a new computer, so each one asks for an email OTP, and the server sends a person five an hour: this file
  // signs the owner in more often than that, so the count of sent ones starts again here (the limit has its own tests)
  const d = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  try {
    d.exec('PRAGMA busy_timeout = 5000');
    d.exec("DELETE FROM mail_log WHERE kind = 'code'");
  } finally {
    d.close();
  }
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(app, 1440, 900);
  await signInApp(win, email, password, who, outbox, 'dashboard');
  return { app, win };
}

/** Waits until every part of the panel on screen has answered (no loader), then lets the rise-in settle. */
async function loaded(win: Page) {
  await win.waitForFunction(() => !document.querySelector('main.page .mbl-loader.is-shown, main.page .mbl-loader[role=status]') && !!document.querySelector('main.page figure, main.page .fig, main.page .stat, main.page [data-testid=rank-list], main.page [data-testid=posts-empty], main.page [data-testid=strip-calendar]'), null, { timeout: 40_000 });
  await win.waitForTimeout(500);
}

async function openTab(win: Page, tab: string) {
  await clickTab(win, tab);
  await win.mouse.move(2, 2);
  await loaded(win);
}

/** Every chart's table (the Show table toggle). */
async function showTables(win: Page) {
  const buttons = win.locator('main.page figure.chart-frame').getByRole('button', { name: 'Show table' });
  for (let n = await buttons.count(); n > 0; n = await buttons.count()) await buttons.first().click();
  await win.waitForTimeout(250);
}

async function shots(win: Page, name: string, w: number) {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(450);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`), fullPage: true });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

/** The slug of a panel for file names. */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** Anything that sticks out of the page sideways (outside a scroll box of its own or a picture). */
async function sticksOut(win: Page): Promise<string[]> {
  return win.evaluate(() => {
    const main = document.querySelector('main.page') as HTMLElement;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) {
      const wide = [...document.querySelectorAll<HTMLElement>('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)}->${Math.round(e.getBoundingClientRect().right)}`);
      out.push(`document scrolls sideways: ${document.documentElement.scrollWidth} > ${innerWidth} (${wide.join(' | ')})`);
    }
    const box = main.getBoundingClientRect();
    for (const el of main.querySelectorAll<HTMLElement>('*')) {
      if (el instanceof SVGElement || el.closest('.wrap, svg, .visually-hidden, .tip, .tip-text')) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > box.right + 1 || r.left < box.left - 1) out.push(`${el.tagName.toLowerCase()}.${el.className} (${Math.round(r.left)}..${Math.round(r.right)} outside ${Math.round(box.left)}..${Math.round(box.right)}): ${(el.textContent ?? '').trim().slice(0, 40)}`);
    }
    return out.slice(0, 8);
  });
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-stats-look'), {}, ['--seed-stats']);
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Baraka Stats Owner', bio: BIO }, [ADMIN, PUB]);
});

test.afterAll(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  await server?.stop();
});

for (const [w, h] of SIZES) {
  test(`owner, admin and publisher looks: every Stats panel and the Dashboard cards at ${w} x ${h}`, async () => {
    test.setTimeout(1_500_000);
    for (const a of apps.splice(0)) await a.close().catch(() => {});
    const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
    await size(app, w, h);

    // the Dashboard's stats cards
    await expect(win.locator('.stat', { hasText: 'Views today (so far)' }).locator('.value')).toHaveText(/^\d[\d,]*$/, { timeout: 30_000 });
    await shots(win, `dashboard-${w}`, w);
    await checkContrast(win, 'main.page', `Dashboard stats cards ${w}`, { roles: ['admin', 'publisher'], heading: false });

    await nav(win, 'Stats').click();
    await expect(win.getByRole('heading', { name: 'Stats', level: 1 })).toBeVisible();
    await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();

    for (const t of TABS) {
      await openTab(win, t.tab);
      await expect(win.getByTestId(t.id)).toBeVisible();
      if (w !== 1280) await shots(win, `${slug(t.tab)}-${w}`, w);
      await checkContrast(win, 'main.page', `Stats ${t.tab} ${w}`, { roles: ['admin', 'publisher'] });
      expect.soft(await sticksOut(win), `${t.tab} at ${w}: something sticks out sideways`).toEqual([]);
    }

    // the Posts rankings, each one (the rows carry sparklines, changes and "not enough data" lines)
    await openTab(win, 'Posts');
    const sub = win.getByRole('tablist', { name: 'Post rankings' });
    for (const name of ['Weakest', 'Rising', 'Falling', 'Best']) {
      await sub.getByRole('tab', { name, exact: true }).click();
      await win.waitForTimeout(400);
      await checkContrast(win, 'main.page', `Stats Posts ${name} ${w}`, { roles: ['admin'] });
    }

    // one post's numbers (the one with the very long title)
    await win.getByRole('button', { name: /^Numbers for Mwongozo kamili/ }).first().click();
    await expect(win.getByTestId('stats-post')).toBeVisible();
    await loaded(win);
    if (w !== 1280) await shots(win, `post-numbers-${w}`, w);
    await checkContrast(win, 'main.page', `Stats one post ${w}`, { roles: ['admin', 'publisher'] });
    expect.soft(await sticksOut(win), `one post at ${w}: something sticks out sideways`).toEqual([]);
    await win.getByRole('button', { name: 'All posts' }).click();

    // the states a reader opens: the table behind every chart (Show table), measured on every panel
    for (const t of TABS) {
      await openTab(win, t.tab);
      await showTables(win);
      await checkContrast(win, 'main.page', `Stats ${t.tab} with tables ${w}`, { roles: w === 1440 ? ['admin', 'publisher'] : [] });
      expect.soft(await sticksOut(win), `${t.tab} tables at ${w}: something sticks out sideways`).toEqual([]);
    }
  });
}

test('tooltips: a comparison chip, a chart and a cut label, opened by keyboard and by pointer, pass contrast', async () => {
  test.setTimeout(600_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  await nav(win, 'Stats').click();
  await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();
  for (const [w, h] of [[1440, 900], [1000, 700]] as const) {
    await size(app, w, h);
    // Overview: the chip's (i) button by keyboard, then the chart under the pointer
    await openTab(win, 'Overview');
    await win.locator('[data-testid=chip-views] .tip-btn').focus();
    await win.keyboard.press('Shift');
    await expect(win.locator('[data-testid=chip-views] .tip-text')).toHaveCSS('opacity', '1');
    await checkContrast(win, 'main.page', `Overview chip tooltip ${w}`, { roles: ['admin', 'publisher'] });
    const plot = win.getByTestId('chart-views').locator('.plot');
    await plot.scrollIntoViewIfNeeded();
    const box = (await plot.boundingBox())!;
    await win.mouse.move(box.x + 5, box.y + 5);
    await win.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 4 });
    await expect(win.getByTestId('chart-views').locator('.tip')).toBeVisible();
    await checkContrast(win, 'main.page', `Overview chart tooltip ${w}`, { roles: ['admin', 'publisher'] });
    await win.mouse.move(2, 2);

    // a cut label: Tab to it, the full text shows, Escape closes it
    await openTab(win, 'Traffic sources');
    const label = win.getByTestId('dim-utm_campaign').locator('.label .t[tabindex="0"]').first();
    await expect(label, 'the 80-character campaign is cut and reachable by keyboard').toBeVisible();
    await label.focus();
    await win.keyboard.press('Shift');
    const tip = win.getByTestId('dim-utm_campaign').locator('.label .tip');
    await expect(tip).toContainText(CAMPAIGN);
    await expect(tip).toBeVisible();
    await checkContrast(win, 'main.page', `Cut label tooltip ${w}`, { roles: ['admin', 'publisher'] });
    await win.keyboard.press('Escape');
    await expect(tip).toBeHidden();
  }
});

test('long labels: cut with an ellipsis, whole in the tooltip and in the table, nothing sticks out at 1000 x 700', async () => {
  test.setTimeout(600_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  await nav(win, 'Stats').click();
  await size(app, 1000, 700);
  await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();

  const check = async (frame: ReturnType<Page['locator']>, full: string, where: string) => {
    const cutOne = frame.locator('.t[tabindex="0"], .trunc a, .trunc button').filter({ hasText: full.slice(0, 30) }).first();
    await expect(cutOne, `${where}: the long label is on screen`).toBeVisible();
    const cut = await cutOne.evaluate((el) => (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1 || (el as HTMLElement).scrollHeight > (el as HTMLElement).clientHeight + 1);
    const dbg = await cutOne.evaluate((el) => { const e = el as HTMLElement; const r = e.getBoundingClientRect(); return `${e.tagName}.${e.className} sw=${e.scrollWidth} cw=${e.clientWidth} w=${Math.round(r.width)} parent=${Math.round(e.parentElement!.getBoundingClientRect().width)} vw=${innerWidth}`; });
    expect(cut, `${where}: the long label is cut (${dbg})`).toBe(true);
    await cutOne.focus();
    await expect(frame.locator('.tip').filter({ hasText: full.slice(0, 30) }), `${where}: the whole text shows on keyboard focus`).toContainText(full);
    await win.keyboard.press('Escape');
    await expect(frame.locator('.tip').filter({ hasText: full.slice(0, 30) })).toBeHidden();
    await win.locator('body').click({ position: { x: 2, y: 2 } });
    // and the table keeps the whole text
    const toggle = frame.locator('xpath=ancestor-or-self::*[.//button[normalize-space()="Show table" or normalize-space()="Show chart"]][1]').getByRole('button', { name: /^Show (table|chart)$/ }).first();
    if ((await toggle.textContent())?.trim() === 'Show table') await toggle.click();
    await expect(frame.locator('table').first().getByText(full, { exact: true }).first(), `${where}: the table has the whole text`).toBeVisible();
  };

  await openTab(win, 'Traffic sources');
  await check(win.getByTestId('dim-utm_campaign'), CAMPAIGN, 'campaign');
  await check(win.getByTestId('dim-ref'), 'very-long-subdomain-of-a-school-forum.example-education-network-tanzania.co.tz', 'referrer');
  await openTab(win, 'On-site search');
  await check(win.getByTestId('search-terms'), TERM, 'search term');
  await openTab(win, 'Google Search');
  await expect(win.getByTestId('google-table').getByText(TERM, { exact: true }).first(), 'the long search word is whole in the Google table').toBeVisible();
  await win.getByTestId('google-table').getByRole('button', { name: /^Clicks/ }).click();
  expect(await sticksOut(win), 'Google Search at 1000 x 700').toEqual([]);
  await openTab(win, 'Page speed');
  await expect(win.getByTestId('speed-card-lcp'), 'Page speed shows the three vitals at 1000 x 700').toBeVisible();
  expect(await sticksOut(win), 'Page speed at 1000 x 700').toEqual([]);
  await showTables(win);
  expect(await sticksOut(win), 'Page speed tables at 1000 x 700').toEqual([]);
  const hidden = await win.getByTestId('speed-table').evaluate((root) => [root, ...Array.from(root.querySelectorAll('*'))].filter((e) => { const el = e as HTMLElement; const o = getComputedStyle(el).overflowX; return (o === 'auto' || o === 'scroll') && el.scrollWidth > el.clientWidth + 1; }).map((e) => `${(e as HTMLElement).className} ${(e as HTMLElement).scrollWidth} > ${(e as HTMLElement).clientWidth}`));
  expect(hidden, 'every column of the Page speed table fits at 1000 x 700 (nothing is cut off behind a scroll)').toEqual([]);
  await openTab(win, '404 pages');
  await check(win.getByTestId('notfound-list'), PATH404, '404 path');
  await openTab(win, 'Posts');
  const row = win.getByTestId('rank-row').filter({ hasText: LONG_TITLE }).first();
  await expect(row, 'a post with a very long Swahili title is ranked').toBeVisible();
  const btn = row.locator('button.title');
  expect(await btn.evaluate((el) => el.scrollWidth > el.clientWidth + 1), 'the long title is cut').toBe(true);
  await btn.focus();
  await expect(row.locator('.tip')).toContainText(LONG_TITLE);
  // the one-post view: the heading holds at most two lines
  await btn.click();
  await expect(win.getByTestId('stats-post')).toBeVisible();
  await loaded(win);
  const h2 = win.getByTestId('stats-post').locator('h2.name .t');
  await expect(h2).toContainText(LONG_TITLE);
  expect(await h2.evaluate((el) => el.getBoundingClientRect().height < 3.2 * parseFloat(getComputedStyle(el).lineHeight || '24'))).toBe(true);
  expect(await sticksOut(win)).toEqual([]);
});

test('Google Search not connected: the plain card and the Overview line pass contrast, light and dark, in the three roles\' themes', async () => {
  test.setTimeout(600_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  const gsc = async (body: { connected?: boolean; data?: 'empty' | 'full' }) => {
    const r = await fetch(`${server.url}/__dev/gsc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(r.status).toBe(200);
  };
  try {
    await gsc({ connected: true, data: 'empty' });
    await nav(win, 'Stats').click();
    await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();
    for (const [w, h] of SIZES) {
      await size(app, w, h);
      await clickTab(win, 'Google Search');
      await expect(win.getByTestId('google-empty')).toBeVisible({ timeout: 30_000 });
      await win.waitForTimeout(500);
      if (w !== 1280) await shots(win, `google-empty-${w}`, w);
      await checkContrast(win, 'main.page', `Google Search connected, empty ${w}`, { roles: ['admin', 'publisher'] });
      expect.soft(await sticksOut(win), `empty at ${w}`).toEqual([]);
      await clickTab(win, 'Overview');
      await expect(win.getByTestId('google-kpis-empty')).toBeVisible({ timeout: 30_000 });
      await win.waitForTimeout(500);
      if (w !== 1280) await shots(win, `overview-google-empty-${w}`, w);
      await checkContrast(win, 'main.page', `Overview, Google connected, empty ${w}`, { roles: ['admin', 'publisher'] });
    }
    await gsc({ connected: true, data: 'full' });
    await gsc({ connected: false });
    await nav(win, 'Stats').click();
    await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();
    for (const [w, h] of SIZES) {
      await size(app, w, h);
      await clickTab(win, 'Google Search');
      await expect(win.getByTestId('google-not-connected')).toBeVisible({ timeout: 30_000 });
      await win.waitForTimeout(500);
      if (w !== 1280) await shots(win, `google-not-connected-${w}`, w);
      await checkContrast(win, 'main.page', `Google Search not connected ${w}`, { roles: ['admin', 'publisher'] });
      expect.soft(await sticksOut(win), `not connected at ${w}`).toEqual([]);
      await clickTab(win, 'Overview');
      await expect(win.getByTestId('google-kpis-off')).toBeVisible({ timeout: 30_000 });
      await win.waitForTimeout(500);
      await checkContrast(win, 'main.page', `Overview, Google not connected ${w}`, { roles: ['admin', 'publisher'] });
    }
  } finally {
    await gsc({ connected: true, data: 'full' });
  }
});

test('reduced motion: nothing is animating 500 ms after any Stats panel has loaded', async () => {
  test.setTimeout(600_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  await size(app, 1440, 900);
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await nav(win, 'Dashboard').click();
  await expect(win.locator('.stat', { hasText: 'Views today (so far)' }).locator('.value')).toHaveText(/^\d[\d,]*$/, { timeout: 30_000 });
  await win.waitForTimeout(500);
  expect(await win.evaluate(() => document.getAnimations().map((a) => (a as CSSAnimation).animationName || (a as CSSTransition).transitionProperty || a.id || 'unnamed')), 'Dashboard').toEqual([]);
  await nav(win, 'Stats').click();
  await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();
  for (const t of TABS) {
    await openTab(win, t.tab);
    await win.waitForTimeout(500);
    const running = await win.evaluate(() => document.getAnimations().map((a) => (a as CSSAnimation).animationName || (a as CSSTransition).transitionProperty || a.id || 'unnamed'));
    expect(running, `${t.tab} has running animations under reduced motion`).toEqual([]);
  }
  await showTables(win);
  await win.waitForTimeout(500);
  expect(await win.evaluate(() => document.getAnimations().length), 'tables').toBe(0);
  await win.emulateMedia({ reducedMotion: 'no-preference' });
});

test('publisher: the Posts tab and the one-post view pass contrast with their own graphite theme', async () => {
  test.setTimeout(600_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { app, win } = await start(PUB.email, PUB.password, team.members[PUB.email]);
  for (const [w, h] of SIZES) {
    await size(app, w, h);
    await nav(win, 'Dashboard').click();
    await expect(win.locator('.stat', { hasText: 'Views of my posts (7 days)' })).toBeVisible({ timeout: 30_000 });
    await checkContrast(win, 'main.page', `Publisher Dashboard ${w}`, { heading: false });
    await nav(win, 'Stats').click();
    await expect(win.getByTestId('stats-posts')).toBeVisible();
    await loaded(win);
    if (w !== 1280) await shots(win, `publisher-posts-${w}`, w);
    await checkContrast(win, 'main.page', `Publisher Stats Posts ${w}`);
  }
});

test('admin: Stats is open to an admin, the Overview and the Dashboard pass contrast with the blue theme', async () => {
  test.setTimeout(600_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { app, win } = await start(ADMIN.email, ADMIN.password, team.members[ADMIN.email]);
  await size(app, 1280, 800);
  await expect(win.locator('.stat', { hasText: 'Views today (so far)' })).toBeVisible({ timeout: 30_000 });
  await checkContrast(win, 'main.page', 'Admin Dashboard', { heading: false });
  await nav(win, 'Stats').click();
  await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();
  await loaded(win);
  await checkContrast(win, 'main.page', 'Admin Stats Overview');
});

test('Page speed: not connected, connected with nothing saved, failing (with older numbers and with none), data: contrast, no sideways scroll, light and dark, three sizes', async () => {
  test.setTimeout(900_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  const cwa = async (body: { connected?: boolean; data?: 'empty' | 'full'; failing?: boolean }) => {
    const r = await fetch(`${server.url}/__dev/cwa`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(r.status).toBe(200);
  };
  const states: { name: string; set: () => Promise<void>; speed: string; overview: string }[] = [
    { name: 'not connected', set: async () => { await cwa({ connected: false }); }, speed: 'speed-not-connected', overview: 'cloudflare-quiet' },
    { name: 'connected, empty', set: async () => { await cwa({ connected: true, data: 'empty' }); }, speed: 'speed-empty', overview: 'cloudflare-quiet' },
    { name: 'failing, nothing saved', set: async () => { await cwa({ connected: true, data: 'empty', failing: true }); }, speed: 'speed-failing', overview: 'cloudflare-quiet' },
    { name: 'failing, older numbers', set: async () => { await cwa({ connected: true, data: 'full' }); await cwa({ failing: true }); }, speed: 'speed-failing', overview: 'cloudflare-failure' },
  ];
  try {
    await nav(win, 'Stats').click();
    await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();
    for (const st of states) {
      await st.set();
      for (const [w, h] of SIZES) {
        await size(app, w, h);
        await clickTab(win, 'Page speed');
        await expect(win.getByTestId(st.speed), `${st.name} at ${w}`).toBeVisible({ timeout: 30_000 });
        await win.waitForTimeout(500);
        if (w !== 1280) await shots(win, `speed-${slug(st.name)}-${w}`, w);
        await checkContrast(win, 'main.page', `Page speed ${st.name} ${w}`, { roles: ['admin', 'publisher'] });
        expect.soft(await sticksOut(win), `Page speed ${st.name} at ${w}`).toEqual([]);
        await clickTab(win, 'Overview');
        await expect(win.getByTestId(st.overview), `Overview, ${st.name} at ${w}`).toBeVisible({ timeout: 30_000 });
        await win.waitForTimeout(500);
        if (w !== 1280) await shots(win, `overview-cloudflare-${slug(st.name)}-${w}`, w);
        await checkContrast(win, 'main.page', `Overview, Cloudflare ${st.name} ${w}`, { roles: ['admin', 'publisher'] });
        expect.soft(await sticksOut(win), `Overview, Cloudflare ${st.name} at ${w}`).toEqual([]);
      }
    }
  } finally {
    await cwa({ connected: true, data: 'full', failing: false });
  }
});
