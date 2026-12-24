// What the owner of a website of the "wildlife" kind does beside writing, end to end, on this spec's OWN dev server (DEV_SITES
// adds the website with a small made-up repository, DEV_AUDIENCE its audience figures, --comments its readers' server):
// Website (details, slides in a new order, a new label: each save is ONE commit to that website's repository), the pictures
// library (a picture is made a WebP here, added, shown, its address copied, and deleted), the readers' reactions on Audience,
// the Red List check of the editor, and the "Featured" mark and filter of the posts list. At 1440 x 900, and every screen
// again at the smallest window, 960 x 640, where nothing may be wider than the window. Pictures go to E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { shootAt } from './support/shots';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'quartz-meadow-lantern-58';
const SHOTS = process.env.E2E_SHOTS;
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const ORIGIN = 'https://www.wildlifeuniverse.org';
const WILD = { id: 'wildlife', name: 'Wildlife Universe', origin: ORIGIN, kind: 'wildlife', ghOwner: 'dev-owner', ghRepo: 'dev-wildlife', ghBranch: 'main' };

let server: DevServer;
let app: ElectronApplication;
let win: Page;

// Every picture the app may show is answered on this computer with a 1 x 1 picture; anything else on the internet is cut off.
const PICTURE_HOSTS = /^https:\/\/(www\.wildlifeuniverse\.org|upload\.wikimedia\.org|live\.staticflickr\.com|inaturalist-open-data\.s3\.amazonaws\.com)\//;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const asked: string[] = [];

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const trigger = () => win.getByTestId('site-switcher').getByRole('button', { name: /^Website: / });
const tab = (g: string) => win.getByTestId(`ws-tab-${g}`);
const card = (g: string) => win.getByTestId(`ws-${g}`);
type Commit = { headline: string; additions: { path: string; text?: string }[] };
const commits = async (): Promise<Commit[]> => (await (await fetch(`${server.url}/__dev/sites/wildlife/commits`)).json()).commits;

/** A plain 480 x 320 PNG (one colour with a lighter band), made here: no picture file is kept in the repository. */
function picture(): Buffer {
  const w = 480;
  const h = 320;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) raw.set(y > 200 ? [196, 164, 92] : [64, 112, 84], row + 1 + x * 3);
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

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
/** Light and dark at 1440 and 900 px wide, then the window is 1440 x 900 again. */
async function both(name: string) {
  await shootAt(app, win, name);
  await size(1440, 900);
}
/** Nothing is wider than the window (no sideways scrolling of the page). */
async function fits() {
  const wide = await win.evaluate(() => {
    const vw = window.innerWidth;
    if (document.documentElement.scrollWidth <= vw) return [];
    return [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((e) => e.getBoundingClientRect().right > vw + 0.5 && getComputedStyle(e).position !== 'fixed')
      .slice(0, 6)
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} right=${Math.round(e.getBoundingClientRect().right)} vw=${vw}`);
  });
  expect(wide).toEqual([]);
}
/** Opens a page from the menu (the drawer below 1100 px). */
async function go(name: string, heading = name) {
  const menu = win.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) await menu.click();
  await nav(name).click();
  await expect(win.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
}
async function saveAndPublish(g: string) {
  const before = (await commits()).length;
  await card(g).getByTestId('ws-save').click();
  await expect(card(g).getByTestId('ws-changes')).toHaveText('No changes yet', { timeout: 15_000 });
  await expect(card(g).getByTestId('ws-failure')).toHaveCount(0);
  const all = await commits();
  expect(all.length).toBe(before + 1); // one save, one commit
  return all[all.length - 1];
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-wild-site'), { DEV_SITES: JSON.stringify([WILD]), DEV_AUDIENCE: '1' }, ['--comments']);
  const team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, []);
  app = await launch(userDir(), server.url);
  await app.context().route(/^https:\/\//, (r) => {
    const url = r.request().url();
    asked.push(url);
    return PICTURE_HOSTS.test(url) ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.abort();
  });
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir));
  await trigger().click();
  await win.getByRole('menuitemradio', { name: /^Wildlife Universe/ }).click();
  await expect(win.getByTestId('site-said')).toHaveText('Now working on Wildlife Universe.');
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('Website on the wildlife site: its own six tabs, and a changed detail is one commit to content/site.json', async () => {
  await expect(nav('Pictures')).toBeVisible(); // the library is in the menu for this website
  await go('Website');
  await expect(win.getByTestId('wild-site')).toBeVisible();
  for (const name of ['Site details', 'Social links', 'Home page', 'Hero slides', 'Videos', 'Categories and labels']) {
    await expect(win.getByRole('navigation', { name: 'Website settings' }).getByRole('button', { name })).toBeVisible();
  }
  const tagline = win.locator('#ws-details-tagline');
  await expect(tagline).toHaveValue('Made-up animals, plants and birds for development');
  await expect(card('details').getByTestId('ws-save')).toBeDisabled();
  await expect(card('details').getByTestId('ws-changes')).toHaveText('No changes yet');
  // too short: said at the field, and nothing can be saved
  await tagline.fill('Short');
  await expect(card('details')).toContainText('needs at least 10 characters');
  await expect(card('details').getByTestId('ws-save')).toBeDisabled();
  await tagline.fill('Made-up animals, plants and birds of the dev plains');
  await expect(card('details').getByTestId('ws-changes')).toHaveText('1 change not published');
  await fits();
  await both('wild-site-details');
  await checkContrast(win, 'main', 'Website of a wildlife site: Site details with one change');
  const commit = await saveAndPublish('details');
  expect(commit.additions.map((a) => a.path)).toEqual(['content/site.json']);
  expect(commit.additions[0].text).toContain('"tagline": "Made-up animals, plants and birds of the dev plains"');
  await expect(tagline).toHaveValue('Made-up animals, plants and birds of the dev plains');
  await shoot('wild-site-details-saved');
});

test('Social links and the home page: an address is checked, a post is found with the keyboard and moved', async () => {
  await tab('social').click();
  const first = win.locator('#ws-social-0');
  const was = await first.inputValue();
  await first.fill('http://example.org/x');
  await expect(card('social').getByTestId('ws-save')).toBeDisabled();
  await first.fill(was);
  await expect(card('social').getByTestId('ws-changes')).toHaveText('No changes yet');
  await shoot('wild-site-social');

  await tab('home').click();
  const spot = win.getByTestId('ws-spotlightSpecies');
  await expect(spot.getByRole('listitem')).toHaveCount(2);
  await expect(spot.getByRole('listitem').first()).toContainText('Dev Lion');
  // the picker: type, arrow down, Enter
  const find = spot.getByRole('combobox');
  await find.fill('baobab');
  await expect(win.getByRole('option', { name: /Dev Baobab/ })).toBeVisible();
  await find.press('ArrowDown');
  await find.press('Enter');
  await expect(spot.getByRole('listitem')).toHaveCount(3);
  await expect(spot.getByRole('listitem').nth(2)).toContainText('Dev Baobab');
  await spot.getByRole('button', { name: /^Move Dev Baobab.* up$/ }).click();
  await expect(spot.getByRole('listitem').nth(1)).toContainText('Dev Baobab');
  await expect(card('home').getByTestId('ws-changes')).toHaveText('1 change not published');
  await fits();
  await shoot('wild-site-home');
  // put back: the posts list below reads the website's own two featured posts
  await spot.getByRole('button', { name: /^Remove Dev Baobab/ }).click();
  await expect(card('home').getByTestId('ws-changes')).toHaveText('No changes yet');
});

test('Hero slides: no adding or deleting, a new order is saved as one commit', async () => {
  await tab('slides').click();
  const list = win.getByTestId('ws-slide-list');
  await expect(list.locator('> li')).toHaveCount(3);
  await expect(card('slides')).toContainText('A new slide needs pictures made by the website’s tools.');
  await expect(card('slides').getByRole('button', { name: /^(Add|Delete|Remove)/ })).toHaveCount(0);
  await expect(list.locator('> li').first()).toHaveAttribute('data-testid', 'ws-slide-africa');
  await expect(card('slides').getByRole('button', { name: 'Move Africa up' })).toBeDisabled();
  await card('slides').getByRole('button', { name: 'Move Africa down' }).click();
  await expect(list.locator('> li').nth(1)).toHaveAttribute('data-testid', 'ws-slide-africa');
  await expect(card('slides').getByTestId('ws-changes')).toHaveText('1 change not published');
  // the form of one slide, and the post picker that fills the button's address
  await card('slides').getByRole('button', { name: 'Edit Africa' }).click();
  const href = win.locator('#ws-slide-africa-cta-href');
  await expect(href).toBeVisible();
  const pick = win.getByTestId('ws-slide-africa').getByRole('combobox');
  await pick.fill('barn owl');
  await pick.press('ArrowDown');
  await pick.press('Enter');
  await expect(href).toHaveValue('/birds/birds-of-prey/dev-barn-owl/');
  await expect(card('slides').getByTestId('ws-changes')).toHaveText('2 changes not published');
  await fits();
  await shoot('wild-site-slides');
  const commit = await saveAndPublish('slides');
  expect(commit.additions.map((a) => a.path)).toEqual(['content/site.json']);
  const site = JSON.parse(commit.additions[0].text!) as { slides: { id: string; cta: { href: string } }[] };
  expect(site.slides.map((s) => s.id)).toEqual(['serengeti', 'africa', 'birds']);
  expect(site.slides[1].cta.href).toBe('/birds/birds-of-prey/dev-barn-owl/');
});

test('Videos: grouped, the last of a section stays, a removal is asked first', async () => {
  await tab('videos').click();
  await expect(win.getByTestId('ws-videos-shorts').locator('li.row-wrap')).toHaveCount(1);
  await expect(win.getByTestId('ws-videos-documentaries').locator('li.row-wrap')).toHaveCount(2);
  await expect(win.getByTestId('ws-video-v_dev_short_1')).toContainText('TikTok');
  await expect(win.getByTestId('ws-video-v_dev_doc_1')).toContainText('YouTube');
  await expect(win.getByTestId('ws-video-v_dev_short_1').getByRole('button', { name: /^Remove / })).toBeDisabled();
  await fits();
  await shoot('wild-site-videos');
  await win.getByTestId('ws-video-v_dev_doc_1').getByRole('button', { name: /^Remove / }).click();
  const ask = win.getByRole('dialog');
  await expect(ask.getByRole('heading')).toHaveText(/^Delete ".+"\?$/);
  await shoot('wild-site-videos-ask');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(win.getByTestId('ws-videos-documentaries').locator('li.row-wrap')).toHaveCount(2);
  await expect(card('videos').getByTestId('ws-changes')).toHaveText('No changes yet');
});

test('Categories and labels: a length chip on the search fields, and a new label is one commit to content/categories.json', async () => {
  await tab('categories').click();
  const animals = win.getByTestId('ws-cat-animals');
  await expect(animals).toBeVisible();
  await expect(animals.locator('[data-testid$="-rate"]').first()).toHaveText(/^(Short|Good|Long|Too long)$/);
  await expect(animals.getByRole('group', { name: /^Search result preview/ })).toContainText('www.wildlifeuniverse.org/animals/');
  await animals.getByRole('button', { name: 'Add label' }).click();
  const input = animals.getByLabel(/^New label for /);
  await expect(input).toBeFocused();
  await input.fill('Mammals'); // one the category already has
  await input.press('Enter');
  await expect(animals).toContainText('already has a label');
  await input.fill('Marine Mammals');
  await input.press('Enter');
  await expect(animals).toContainText('Marine Mammals');
  await expect(input).toHaveValue('');
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(animals.getByRole('button', { name: 'Add label' })).toBeFocused();
  await expect(card('categories').getByTestId('ws-changes')).toHaveText('1 change not published');
  await fits();
  await both('wild-site-categories');
  await checkContrast(win, 'main', 'Website of a wildlife site: Categories and labels with a new label');
  const commit = await saveAndPublish('categories');
  expect(commit.additions.map((a) => a.path)).toEqual(['content/categories.json']);
  const cats = JSON.parse(commit.additions[0].text!) as { slug: string; labels: { name: string; slug: string }[] }[];
  expect(cats.find((c) => c.slug === 'animals')!.labels).toContainEqual({ name: 'Marine Mammals', slug: 'marine-mammals' });
});

test('Pictures: the library, a new picture made a WebP and added, its address copied, and deleted again', async () => {
  await go('Pictures');
  const pics = win.getByTestId('wm-pic');
  await expect(pics).toHaveCount(3);
  await expect(win.getByTestId('wm-count')).toHaveText('3 pictures');
  // a picture is loaded from the website's own address only
  await expect(pics.first().locator('img')).toHaveAttribute('src', `${ORIGIN}/media/inline/dev-baobab-1.webp`);
  await win.getByTestId('wm-search').fill('owl');
  await expect(pics).toHaveCount(1);
  await win.getByTestId('wm-search').fill('zebra');
  await expect(win.getByTestId('wm-none')).toBeVisible();
  await win.getByTestId('wm-search').fill('');
  await fits();
  await both('wild-media-grid');
  await checkContrast(win, 'main', 'Pictures of a wildlife site: the grid');

  // add: the file's own name becomes a valid one, the size is shown against the limit
  await win.getByTestId('wm-file').setInputFiles({ name: 'Dev Zebra (Photo 2).PNG', mimeType: 'image/png', buffer: picture() });
  const add = win.getByRole('dialog', { name: 'Add picture' });
  await expect(add).toBeVisible({ timeout: 15_000 });
  const name = add.getByLabel('File name');
  await expect(name).toHaveValue('dev-zebra-photo-2.webp');
  await expect(add.getByTestId('wm-size')).toContainText('480 × 320 px');
  await expect(add.getByTestId('wm-size')).toContainText('of 1.5 MB');
  await name.fill('Dev Zebra.webp');
  await expect(add.getByTestId('wm-upload')).toBeDisabled();
  await name.fill('dev-lion-1.webp');
  await expect(add).toContainText('already has this name');
  await name.fill('dev-zebra.webp');
  await shoot('wild-media-add');
  const before = (await commits()).length;
  await add.getByTestId('wm-upload').click();
  await expect(add).toHaveCount(0, { timeout: 15_000 });
  await expect(pics).toHaveCount(4);
  const zebra = win.locator('#pic-dev-zebra-webp');
  await expect(zebra).toBeFocused(); // the new card has the focus
  let all = await commits();
  expect(all.length).toBe(before + 1);
  expect(all[all.length - 1].additions.map((a) => a.path)).toEqual(['static/media/inline/dev-zebra.webp']);
  expect((all[all.length - 1].additions[0] as { magic?: string }).magic).toMatch(/^RIFF/);

  // copy: what an article's picture needs
  await win.getByRole('button', { name: 'Copy address of dev-zebra.webp' }).click();
  await expect(win.getByTestId('wm-say')).toHaveText('Address copied.');
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('/media/inline/dev-zebra.webp');
  await shoot('wild-media-added');

  // the list view, then a closer look, then delete (asked first)
  await win.getByRole('button', { name: 'List', exact: true }).click();
  await expect(win.getByTestId('wm-list')).toBeVisible();
  await fits();
  await shoot('wild-media-list');
  await win.getByRole('button', { name: 'Grid', exact: true }).click();
  await zebra.click();
  const look = win.getByRole('dialog', { name: 'dev-zebra.webp' });
  await expect(look.getByLabel('Address for an article')).toHaveValue('/media/inline/dev-zebra.webp');
  await both('wild-media-detail');
  await look.getByRole('button', { name: 'Delete' }).click();
  const ask = win.getByRole('dialog', { name: 'Delete "dev-zebra.webp"?' });
  await expect(ask).toContainText('This also removes the file from the website.');
  await shoot('wild-media-delete');
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(pics).toHaveCount(3, { timeout: 15_000 });
  await expect(win.getByRole('dialog')).toHaveCount(0);
  all = await commits();
  expect(all.length).toBe(before + 2);
  const list = await win.evaluate(() => (window as any).e2eCall('library.list'));
  expect(list.data.items.map((i: { name: string }) => i.name)).not.toContain('dev-zebra.webp');
});

test('Audience: what readers left on the posts', async () => {
  await go('Stats', 'Audience');
  const rx = win.getByTestId('reactions');
  await expect(rx).toBeVisible({ timeout: 15_000 });
  await expect(rx.getByRole('heading', { name: 'Reader reactions' })).toBeVisible();
  for (const label of ['Like', 'Amazed', 'Sad', 'Angry', 'Comments']) await expect(rx.getByTestId('reactions-totals')).toContainText(label);
  const answer = await win.evaluate(() => (window as any).e2eCall('audience.reactions'));
  expect(answer.ok).toBe(true);
  await expect(rx.getByRole('row')).toHaveCount(answer.data.posts.length + 1);
  expect(answer.data.posts.length).toBeGreaterThan(0);
  await expect(rx.getByRole('row').nth(1)).toContainText(answer.data.posts[0].title);
  await rx.scrollIntoViewIfNeeded();
  await fits();
  await both('wild-site-reactions');
  await checkContrast(win, 'main', 'Audience of a wildlife site with reader reactions');
});

test('Audience: who is reading now, and the real readers of each day', async () => {
  await go('Stats', 'Audience');
  const now = win.getByTestId('live-now');
  await expect(now).toBeVisible({ timeout: 15_000 });
  await expect(win.getByTestId('live-count')).toHaveText('3');
  await expect(now).toContainText('people reading in the last 5 minutes.');
  await expect(win.getByTestId('live-note')).toHaveText('9 in the last 30 minutes. 41 today.');
  await expect(now).toContainText('Home page');
  await expect(win.getByTestId('live-days')).toContainText('Real readers per day');
  await expect(win.getByTestId('views-today')).toContainText('128');
  await expect(win.getByTestId('views-today')).toContainText('Home page');
  await expect(win.getByTestId('views-days')).toContainText('Page views per day');
  await expect(win.getByTestId('audience-by')).toHaveText('Counted by Cloudflare');
  await now.scrollIntoViewIfNeeded();
  await fits();
  await both('wild-site-live');
  await checkContrast(win, 'main', 'Audience of a wildlife site with readers now');
});

test('Posts: the featured posts carry a mark and have a filter of their own', async () => {
  await go('Posts');
  await expect(win.getByRole('row', { name: /Dev Lion/ })).toBeVisible();
  await expect(win.getByRole('row', { name: /Dev Lion/ }).getByTestId('row-featured')).toHaveText('Featured');
  await expect(win.getByRole('row', { name: /Dev Barn Owl/ }).getByTestId('row-featured')).toBeVisible();
  await expect(win.getByRole('row', { name: /Dev Baobab/ }).getByTestId('row-featured')).toHaveCount(0);
  await win.getByTestId('posts-featured').click();
  await expect(win.getByTestId('posts-featured')).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByRole('row', { name: /Dev Baobab/ })).toHaveCount(0);
  await expect(win.getByRole('row', { name: /Dev Lion/ })).toBeVisible();
  await expect(win.getByRole('row', { name: /Dev Barn Owl/ })).toBeVisible();
  await fits();
  await both('wild-site-featured');
  await win.getByRole('button', { name: 'All', exact: true }).click();
  await expect(win.getByRole('row', { name: /Dev Baobab/ })).toBeVisible();
});

test('the smallest window, 960 x 640: nothing is wider than the window on any of these screens', async () => {
  await size(960, 640);
  await expect(win.getByRole('button', { name: 'Open menu' })).toBeVisible(); // the menu is a drawer at this width
  await go('Website');
  for (const g of ['details', 'social', 'home', 'slides', 'videos', 'categories']) {
    await tab(g).click();
    await expect(card(g)).toBeVisible();
    await fits();
  }
  await shoot('wild-site-960-categories');
  await tab('slides').click();
  await card('slides').getByRole('button', { name: /^Edit / }).first().click();
  await fits();
  await shoot('wild-site-960-slides');
  await go('Pictures');
  await expect(win.getByTestId('wm-pic')).toHaveCount(3);
  await fits();
  await shoot('wild-media-960-grid');
  await win.getByRole('button', { name: 'List', exact: true }).click();
  await fits();
  await go('Stats', 'Audience');
  await expect(win.getByTestId('reactions')).toBeVisible({ timeout: 15_000 });
  await win.getByTestId('reactions').scrollIntoViewIfNeeded();
  await fits();
  await shoot('wild-site-960-reactions');
  await size(1440, 900);
});

test('the editor: "Check the Red List" asks the server and sets the status', async () => {
  await go('Posts');
  await win.getByRole('button', { name: /^Edit Dev Lion/ }).click();
  await expect(win.getByTestId('wild-editor')).toBeVisible();
  const status = win.getByLabel('Red List status');
  const check = win.getByTestId('wild-redlist');
  await expect(status).toHaveValue('VU');
  await expect(win.getByLabel('Scientific name')).toHaveValue('Panthera leo');
  await status.selectOption('LC');
  await check.click();
  await expect(win.getByTestId('wild-redlist-line')).toHaveText('Checked against the IUCN Red List: Vulnerable (2023).');
  await expect(status).toHaveValue('VU');
  await check.scrollIntoViewIfNeeded();
  await shoot('wild-site-redlist');
  // a name the Red List does not have: said, and the status stays
  await win.getByLabel('Scientific name').fill('Nonexistus fakeii');
  await check.click();
  await expect(win.getByTestId('wild-redlist-line')).toHaveText('The Red List has no species with this name.');
  await expect(status).toHaveValue('VU');
  // no name: nothing to check
  await win.getByLabel('Scientific name').fill('');
  await expect(check).toBeDisabled();
  await fits();
  // only the picture hosts were ever asked for anything on the internet
  expect(asked.filter((u) => !PICTURE_HOSTS.test(u))).toEqual([]);
});
