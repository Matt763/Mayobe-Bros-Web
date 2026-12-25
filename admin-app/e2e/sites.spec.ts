// Several websites behind one sign-in, end to end, on this spec's OWN dev server (DEV_SITES adds a second website to it).
// The owner signs in once and changes website with the switcher at the top of the menu: with the keyboard, with the mouse,
// in the open sidebar (1440 x 900), in the 64 px rail, in the drawer (1000 x 700) and at the smallest window (960 x 640).
// After a change the menu, "Visit site" and the open screen belong to the new website, a screen reader hears which one, and the
// choice is kept for the next start. Pictures go to E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'quartz-meadow-lantern-58';
const SHOTS = process.env.E2E_SHOTS;
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const WILD = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'dev-owner', ghRepo: 'dev-wildlife', ghBranch: 'main' };

let server: DevServer;
let app: ElectronApplication;
let win: Page;
let dir = '';

const side = () => win.locator('#app-sidebar');
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const trigger = () => win.getByTestId('site-switcher').getByRole('button', { name: /^Website: / });
const item = (name: string) => win.getByRole('menuitemradio', { name: new RegExp(`^${name}`) });
const said = () => win.getByTestId('site-said');

async function size(width: number, height: number) {
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}
async function shoot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(SHOTS, `${name}.png`) });
}
/** Nothing is wider than the window (no sideways scrolling), and the element sits inside the window. */
async function fits(el = side()) {
  // what sticks out, when something does (named in the failure)
  const wide = await win.evaluate(() => {
    const vw = window.innerWidth;
    if (document.documentElement.scrollWidth <= vw) return [];
    return [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((e) => e.getBoundingClientRect().right > vw + 0.5 && getComputedStyle(e).position !== 'fixed')
      .slice(0, 6)
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} right=${Math.round(e.getBoundingClientRect().right)} vw=${vw}`);
  });
  expect(wide).toEqual([]);
  const b = (await el.boundingBox())!;
  const [vw, vh] = await win.evaluate(() => [innerWidth, innerHeight]);
  expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= vw + 0.5 && b.y + b.height <= vh + 0.5, JSON.stringify({ b, vw, vh })).toBe(true);
}

/** Opens the drawer and waits until it has slid in (it moves for a moment). */
async function openDrawer() {
  await win.getByRole('button', { name: 'Open menu' }).click();
  await expect.poll(async () => Math.round((await side().boundingBox())!.x)).toBe(0);
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-sites'), { DEV_SITES: JSON.stringify([WILD]) });
  const team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, []);
  dir = userDir();
  app = await launch(dir, server.url);
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir), 'dashboard');
  // the app leaves its menu at the top; a click of the test tool may scroll it, so it is put back after going to Posts
  const menu = win.getByRole('navigation', { name: 'Main' });
  await win.waitForTimeout(1500);
  expect(await menu.evaluate((el) => el.scrollTop)).toBe(0);
  await nav('Posts').click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await menu.evaluate((el) => { el.scrollTop = 0; });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the switcher sits at the top of the menu and names the website being worked on', async () => {
  await expect(trigger()).toBeVisible();
  await expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger()).toHaveAttribute('aria-haspopup', 'menu');
  await expect(trigger()).toHaveAccessibleName('Website: Mayobe Bros. Choose a website');
  // its round logo: a picture of the app itself, loaded, in a circle
  const logo = trigger().locator('[data-site-logo="mayobe"] img');
  await expect(logo).toBeVisible();
  expect(await logo.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0 && !/^https?:\/\/(?!127\.0\.0\.1|localhost)/.test(el.src))).toBe(true);
  expect(await trigger().locator('.badge').evaluate((el) => getComputedStyle(el).borderRadius)).toBe('50%');
  const lb = (await trigger().locator('.badge').boundingBox())!;
  expect([Math.round(lb.width), Math.round(lb.height)]).toEqual([32, 32]);
  // above the first menu item, inside the 256 px sidebar, and big enough to press
  const t = (await trigger().boundingBox())!;
  const first = (await nav('Dashboard').boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual(first.y);
  expect(Math.round((await side().boundingBox())!.width)).toBe(256);
  expect(t.height).toBeGreaterThanOrEqual(44);
  await fits(trigger());
  // the posts of the first website are on show (asked for under that website's address)
  await expect(nav('Posts')).toHaveAttribute('aria-current', 'page');
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await shoot('sites-1440-closed');
});

test('keyboard: Enter opens the list on the chosen website, the arrows move, Esc closes it and the focus returns', async () => {
  await trigger().focus();
  await win.keyboard.press('Enter');
  await expect(win.getByRole('menu')).toBeVisible();
  await expect(trigger()).toHaveAttribute('aria-expanded', 'true');
  await expect(item('Mayobe Bros')).toBeFocused();
  await expect(item('Mayobe Bros')).toHaveAttribute('aria-checked', 'true');
  await expect(item('Wildlife Universe')).toHaveAttribute('aria-checked', 'false');
  await expect(item('Wildlife Universe')).toContainText('wildlifeuniverse.org');
  await shoot('sites-1440-open');
  await win.keyboard.press('ArrowDown');
  await expect(item('Wildlife Universe')).toBeFocused();
  await win.keyboard.press('ArrowDown'); // wraps
  await expect(item('Mayobe Bros')).toBeFocused();
  await win.keyboard.press('End');
  await expect(item('Wildlife Universe')).toBeFocused();
  await win.keyboard.press('m'); // a letter: the website that starts with it
  await expect(item('Mayobe Bros')).toBeFocused();
  await fits(win.getByRole('menu'));
  await win.keyboard.press('Escape');
  await expect(win.getByRole('menu')).toHaveCount(0);
  await expect(trigger()).toBeFocused();
  // choosing the website that is already chosen changes nothing
  await win.keyboard.press('Enter');
  await win.keyboard.press('Enter');
  await expect(win.getByRole('menu')).toHaveCount(0);
  await expect(said()).toHaveText('');
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
});

test('changing website: the menu, "Visit site" and the open screen follow, and it is said aloud', async () => {
  await trigger().click();
  await item('Wildlife Universe').click();
  await expect(said()).toHaveText('Now working on Wildlife Universe.');
  await expect(trigger()).toHaveAccessibleName('Website: Wildlife Universe. Choose a website');
  const wlogo = trigger().locator('[data-site-logo="wildlife"] img');
  await expect(wlogo).toBeVisible();
  expect(await wlogo.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await expect(win.getByRole('link', { name: 'Visit site' })).toHaveAttribute('href', 'https://www.wildlifeuniverse.org/');
  // this kind of website has posts and its audience (Stats): the other items are gone, its own posts are on show, the heading focused
  await expect(nav('Posts')).toHaveAttribute('aria-current', 'page');
  await expect(nav('Stats')).toBeVisible();
  await expect(nav('Quality')).toHaveCount(0);
  await expect(nav('Comments')).toHaveCount(0);
  await expect(nav('Team')).toBeVisible();
  await expect(nav('Account & Security')).toBeVisible();
  await expect(win.locator('.page h1')).toBeFocused();
  await expect(win.getByRole('row', { name: /Dev Lion/ })).toBeVisible();
  // main holds the choice and keeps it for the next start
  expect(await win.evaluate(() => (window as any).cms.site.current().then((s: any) => s.site))).toBe('wildlife');
  await expect.poll(() => readFileSync(join(dir, 'site.json'), 'utf8').trim()).toBe('{"site":"wildlife"}');
  // a website the server did not list is refused by main, whatever the page asks
  for (const bad of ['nope', 'mayobe/../wildlife', '']) {
    expect(await win.evaluate((id) => (window as any).cms.site.choose(id).then(() => 'taken', () => 'refused'), bad)).toBe('refused');
  }
  expect(await win.evaluate(() => (window as any).cms.site.current().then((s: any) => s.site))).toBe('wildlife');
  // a content call now goes to the chosen website: its own posts, and what this kind of website does not have is refused by the server
  const r = await win.evaluate(() => (window as any).e2eCall('posts.list'));
  expect(r.ok && r.data.map((x: any) => x.slug).sort()).toEqual(['dev-baobab', 'dev-barn-owl', 'dev-lion']);
  const c = await win.evaluate(() => (window as any).e2eCall('comments.list', {}).catch((e: any) => ({ ok: false, status: 0, error: String(e) })));
  expect(c.ok).toBe(false);
  await shoot('sites-1440-wildlife');
  // a reload of the page: main still knows the website
  await win.reload();
  await expect(trigger()).toHaveAccessibleName('Website: Wildlife Universe. Choose a website', { timeout: 20_000 });
  await expect(nav('Quality')).toHaveCount(0);
});

test('back to the first website: its posts load again', async () => {
  await trigger().click();
  await item('Mayobe Bros').click();
  await expect(said()).toHaveText('Now working on Mayobe Bros.');
  await expect(nav('Posts')).toBeVisible();
  await nav('Posts').click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  const r = await win.evaluate(() => (window as any).e2eCall('posts.list'));
  expect(r.ok).toBe(true);
  expect(Array.isArray(r.data) && r.data.length > 0).toBe(true);
  // and the list on the screen shows them
  await expect(win.locator('main.page').getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('link', { name: 'Visit site' })).toHaveAttribute('href', 'https://mayobebros.com/');
});

test('the 64 px rail: the badge alone, named, and its list opens beside the rail', async () => {
  await win.getByRole('button', { name: 'Collapse menu' }).click();
  await expect.poll(async () => Math.round((await side().boundingBox())!.width)).toBe(64);
  await expect(trigger()).toHaveAccessibleName('Website: Mayobe Bros. Choose a website');
  await expect(trigger()).toHaveAttribute('title', 'Mayobe Bros');
  await expect(trigger().locator('.name')).toBeHidden();
  const t = (await trigger().boundingBox())!;
  expect(t.x >= 0 && t.x + t.width <= 64).toBe(true);
  expect(t.height).toBeGreaterThanOrEqual(44);
  await trigger().click();
  const m = (await win.getByRole('menu').boundingBox())!;
  expect(m.x).toBeGreaterThanOrEqual(64);
  expect(m.width).toBeGreaterThanOrEqual(240);
  await fits(win.getByRole('menu'));
  await expect(item('Wildlife Universe')).toBeVisible();
  await shoot('sites-1440-rail-open');
  // a press somewhere else closes the list
  await win.locator('main.page').click({ position: { x: 400, y: 300 } });
  await expect(win.getByRole('menu')).toHaveCount(0);
  await win.getByRole('button', { name: 'Expand menu' }).click();
  await expect.poll(async () => Math.round((await side().boundingBox())!.width)).toBe(256);
});

test('1100 x 700: the sidebar is still beside the page and nothing overflows', async () => {
  await size(1100, 700);
  // the Posts list is open: when its columns need more room than the page has, the list scrolls inside its card and can be reached
  await expect(win.getByRole('table', { name: 'Posts' })).toBeVisible();
  await expect(trigger()).toBeVisible();
  await fits(trigger());
  await trigger().click();
  await fits(win.getByRole('menu'));
  await win.keyboard.press('Escape');
});

test('the drawer (1000 x 700): Esc closes the list first and leaves the drawer open; a change closes the drawer', async () => {
  await size(1000, 700);
  await expect(side()).toHaveAttribute('inert', '');
  await openDrawer();
  await expect(trigger()).toBeVisible();
  await fits(trigger());
  await trigger().click();
  await expect(win.getByRole('menu')).toBeVisible();
  await fits(win.getByRole('menu'));
  await shoot('sites-1000-drawer-open');
  await win.keyboard.press('Escape');
  await expect(win.getByRole('menu')).toHaveCount(0);
  await expect(trigger()).toBeFocused();
  await expect(side()).not.toHaveAttribute('inert', ''); // the drawer is still open
  await trigger().click();
  await item('Wildlife Universe').click();
  await expect(said()).toHaveText('Now working on Wildlife Universe.');
  await expect(side()).toHaveAttribute('inert', ''); // closed: the page of the new website shows
  await expect(win.locator('.page h1')).toBeFocused();
});

test('the smallest window (960 x 640): the switcher and its list fit', async () => {
  await size(960, 640);
  await openDrawer();
  await expect(trigger()).toHaveAccessibleName('Website: Wildlife Universe. Choose a website');
  await fits(trigger());
  await trigger().click();
  await fits(win.getByRole('menu'));
  // the whole menu is still reachable: the sign-out button is inside the window
  await fits(win.getByRole('button', { name: 'Sign out' }));
  await shoot('sites-960-drawer-open');
  await item('Mayobe Bros').click();
  await expect(said()).toHaveText('Now working on Mayobe Bros.');
  await size(1440, 900);
});
