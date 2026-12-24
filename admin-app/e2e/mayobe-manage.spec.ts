// What the owner of the first website manages beside writing, end to end, on this spec's OWN dev server (the fake GitHub holds
// a copy of the real repository): Website > Categories and labels (a description and a new label are ONE commit that touches
// only content/categories.json), the pictures library (folders, search, a closer look, the address copied, an unused picture
// deleted in one commit, a used one refused with where it is used), and several posts unpublished and deleted at once from
// the posts list. At 1440 x 900, and every screen again at the smallest window, 960 x 640, where nothing may be wider than the window.
// Pictures of the screens go to E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';
import { shootAt } from './support/shots';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const PW = 'amber-kestrel-harbour-47';
const NAME = 'Manage Owner';
const SHOTS = process.env.E2E_SHOTS;
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const ORIGIN = 'https://mayobebros.com';
const NEW_TEXT = 'Practical ideas for starting and growing a small business in Tanzania, tried and explained.';
const LABEL = 'Dev Maps Corner';
const LABEL_TEXT = 'Maps and places explained for development, with a made-up description.';
// an article picture no post, page or setting of the repository names, and one a live post shows as its cover
const UNUSED = '19276ca5dc4e.webp';
const USED = 'a-level-accountancy-topics-tanzania.webp';

let server: DevServer;
let app: ElectronApplication;
let win: Page;

// Every picture of the website is answered on this computer with a 1 x 1 picture; anything else on the internet is cut off.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const asked: string[] = [];

type Commit = { headline: string; body: string; additions: { path: string; text?: string }[]; deletions: string[] };
async function dev(path: string): Promise<any> {
  const res = await fetch(server.url + path);
  expect(res.status, path).toBe(200);
  return res.json();
}
const commits = async (): Promise<Commit[]> => (await dev('/__dev/github/commits')).commits;
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const cats = () => win.getByTestId('site-categories');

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

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-mayobe-manage'));
  const owner = await setupOwner(server, { password: PW, name: NAME, bio: BIO });
  app = await launch(userDir(), server.url);
  await app.context().route(/^https:\/\//, (r) => {
    const url = r.request().url();
    asked.push(url);
    return url.startsWith(`${ORIGIN}/assets/`) ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.abort();
  });
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, PW, owner, outboxOf(server.dataDir));
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('Categories and labels: a description and a new label are one commit that touches only content/categories.json', async () => {
  test.setTimeout(180_000);
  await expect(nav('Pictures')).toHaveCount(1); // exactly one Pictures in the menu
  await go('Website');
  await win.getByTestId('tab-categories').click();
  await expect(cats()).toBeVisible();
  await expect(cats().getByTestId('sc-fixed')).toHaveText('Names and addresses cannot change here: the addresses of articles are made of them.');
  await expect(cats().getByTestId('sc-save')).toBeDisabled();
  await expect(cats().getByTestId('sc-changes')).toHaveText('No changes yet');

  // a category: its address, how many articles it has, its description with a counter
  const edu = win.getByTestId('sc-cat-educational');
  await expect(edu).toContainText('/category/educational/');
  await expect(edu.locator('.cat-where')).toContainText(/\d+ articles?/);
  // names and addresses are text, never fields
  await expect(cats().locator('input[id$="-name"], input[id$="-slug"]')).toHaveCount(0);

  // a label opens to its texts; one with sections shows them, and a short name only where the website has one
  const tips = win.getByTestId('sc-label-study-tips');
  await expect(tips).toContainText('/category/educational/study-tips/');
  await tips.getByRole('button').first().click();
  await expect(win.locator('#sc-study-tips-description')).toBeVisible();
  await expect(win.locator('#sc-study-tips-short')).toHaveCount(0);
  const papers = win.getByTestId('sc-label-examination-past-papers');
  await papers.getByRole('button').first().click();
  await expect(win.locator('#sc-examination-past-papers-short')).toBeVisible();
  await expect(papers.locator('[data-testid^="sc-section-"]').first()).toBeVisible();
  await papers.getByRole('button').first().click(); // closed again
  await expect(win.locator('#sc-examination-past-papers-short')).toHaveCount(0);

  // a description: too short is said at the field and cannot be saved
  const desc = win.locator('#sc-business-ideas-description');
  await desc.fill('Too short');
  await expect(win.getByTestId('sc-cat-business-ideas')).toContainText('Description needs at least 20 characters.');
  await expect(cats().getByTestId('sc-save')).toBeDisabled();
  await desc.fill(NEW_TEXT);
  await expect(cats().getByTestId('sc-changes')).toHaveText('1 change not published');

  // a new label: Escape cancels, the address is shown before it exists, Enter adds it to the form
  const wh = win.getByTestId('sc-cat-world-histories');
  await wh.getByRole('button', { name: 'Add label' }).click();
  const name = wh.getByLabel('Label name');
  await expect(name).toBeFocused();
  await name.fill('Gone Again');
  await name.press('Escape');
  await expect(wh.getByTestId('sc-add-form')).toHaveCount(0);
  await expect(wh.getByRole('button', { name: 'Add label' })).toBeFocused();
  await wh.getByRole('button', { name: 'Add label' }).click();
  await name.fill(LABEL);
  await expect(wh.getByTestId('sc-add-address')).toHaveText('Its address will be /category/world-histories/dev-maps-corner/');
  await name.press('Enter'); // no description yet
  await expect(wh).toContainText('Description needs at least 20 characters.');
  await expect(wh.getByTestId('sc-new-label')).toHaveCount(0);
  await wh.getByLabel('Description', { exact: true }).last().fill(LABEL_TEXT);
  await shoot('mayobe-categories-add');
  await wh.getByLabel('Description', { exact: true }).last().press('Enter');
  await expect(wh.getByTestId('sc-new-label')).toContainText(LABEL);
  await expect(wh.getByTestId('sc-new-label')).toContainText('Not shown yet: no articles');
  await expect(cats().getByTestId('sc-changes')).toHaveText('2 changes not published');
  await expect(win.getByTestId('tab-categories')).toContainText('2 changes not published');
  // another tab and back: what was typed is still there
  await win.getByRole('navigation', { name: 'Website settings' }).getByRole('button', { name: /^Site details/ }).click();
  await win.getByTestId('tab-categories').click();
  await expect(cats().getByTestId('sc-changes')).toHaveText('2 changes not published');
  await fits();
  await both('mayobe-categories');
  await checkContrast(win, 'main', 'Website: Categories and labels with two changes');

  const before = (await commits()).length;
  await cats().getByTestId('sc-save').click();
  await expect(cats().getByTestId('sc-changes')).toHaveText('No changes yet', { timeout: 20_000 });
  await expect(cats().getByTestId('sc-failure')).toHaveCount(0);
  const all = await commits();
  expect(all.length).toBe(before + 1); // one save, one commit
  const c = all[all.length - 1];
  expect(c.headline).toBe('Settings: Categories and labels');
  expect(c.additions.map((a) => a.path)).toEqual(['content/categories.json']);
  expect(c.deletions).toEqual([]);
  const file = JSON.parse(c.additions[0].text!) as { slug: string; description: string; labels: { name: string; slug: string; description: string }[] }[];
  expect(file.find((x) => x.slug === 'business-ideas')!.description).toBe(NEW_TEXT);
  expect(file.find((x) => x.slug === 'world-histories')!.labels).toContainEqual({ name: LABEL, slug: 'dev-maps-corner', description: LABEL_TEXT });
  // the form now has the label as the website does, and the build is followed
  await expect(win.getByTestId('sc-label-dev-maps-corner')).toContainText('/category/world-histories/dev-maps-corner/');
  await expect(cats().getByTestId('sc-added')).toHaveText(`The label ${LABEL} was added.`);
  await expect(cats().getByTestId('build-status')).toBeVisible();
  await cats().getByTestId('build-status').scrollIntoViewIfNeeded();
  await shoot('mayobe-categories-saved');
});

test('Pictures: folders, search, a closer look, the address copied, an unused picture deleted and a used one kept', async () => {
  test.setTimeout(180_000);
  await go('Pictures');
  await expect(win.getByTestId('library')).toBeVisible();
  const pics = win.getByTestId('lb-pic');
  await expect(pics).toHaveCount(60, { timeout: 20_000 }); // sixty at a time, however many there are
  for (const [id, label] of [['posts', 'Posts'], ['heroes', 'Heroes'], ['topics', 'Topics'], ['authors', 'Authors']]) {
    await expect(win.getByTestId(`lb-folder-${id}`)).toHaveText(new RegExp(`^${label}\\s*[\\d,]+$`));
  }
  await expect(win.getByTestId('lb-count')).toHaveText(/^60 of [\d,]+ pictures$/);
  await expect(win.getByTestId('lb-look-only')).toHaveCount(0); // the owner may delete
  // a picture is loaded from the website's own address only
  await expect(pics.first().locator('img')).toHaveAttribute('src', new RegExp(`^${ORIGIN}/assets/`));
  await win.getByTestId('lb-more').click();
  await expect(pics).toHaveCount(120);
  await fits();
  await both('mayobe-library');
  await checkContrast(win, 'main', 'Pictures of the first website: the grid');

  // a folder: only its pictures, none of them can be deleted here
  await win.getByTestId('lb-folder-heroes').click();
  const heroes = Number((await win.getByTestId('lb-folder-heroes').locator('.pn').innerText()).replace(/,/g, ''));
  await expect(pics).toHaveCount(Math.min(heroes, 60));
  await expect(pics.first().locator('img')).toHaveAttribute('src', new RegExp(`^${ORIGIN}/assets/img/heroes/`));
  await expect(win.getByTestId('lb-grid').getByRole('button', { name: /^Delete / })).toHaveCount(0);
  await win.getByRole('button', { name: 'List', exact: true }).click();
  await expect(win.getByTestId('lb-list')).toBeVisible();
  await fits();
  await shoot('mayobe-library-list');
  await win.getByRole('button', { name: 'Grid', exact: true }).click();
  await win.getByRole('button', { name: /^All/ }).click();

  // search, then the closer look: file name, folder, address; Copy puts the address on the clipboard
  await win.getByTestId('lb-search').fill('zz-no-such-picture');
  await expect(win.getByTestId('lb-none')).toHaveText('No picture matches.');
  await win.getByTestId('lb-search').fill(UNUSED.replace('.webp', ''));
  await expect(pics).toHaveCount(1);
  await pics.first().getByRole('button', { name: `Look at ${UNUSED}` }).click();
  const look = win.getByRole('dialog');
  await expect(look.getByRole('heading')).toHaveText(UNUSED);
  await expect(look).toContainText('Article pictures');
  await expect(look.locator('#lb-addr')).toHaveValue(`${ORIGIN}/assets/posts/${UNUSED}`);
  await look.getByRole('button', { name: 'Copy', exact: true }).click();
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${ORIGIN}/assets/posts/${UNUSED}`);
  await shoot('mayobe-library-detail');
  await checkContrast(win, 'dialog[open]', 'Pictures of the first website: a closer look');

  // delete from the closer look: one question, one commit that removes only that file
  const before = (await commits()).length;
  await look.getByRole('button', { name: 'Delete', exact: true }).click();
  const ask = win.getByRole('dialog');
  await expect(ask.getByRole('heading')).toHaveText(`Delete "${UNUSED}"?`);
  await expect(ask).toContainText('This also removes the file from the website.');
  await shoot('mayobe-library-ask');
  await ask.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(win.getByTestId('lb-say')).toHaveText('Picture deleted.', { timeout: 20_000 });
  await expect(win.getByTestId('lb-none')).toBeVisible(); // the search still names it: it is gone
  const after = await commits();
  expect(after.length).toBe(before + 1);
  expect(after[after.length - 1].deletions).toEqual([`assets/posts/${UNUSED}`]);
  expect(after[after.length - 1].additions).toEqual([]);

  // a picture an article shows is never deleted: the app says where it is used
  await win.getByTestId('lb-search').fill(USED.replace('.webp', ''));
  await expect(pics).toHaveCount(1);
  await pics.first().hover();
  await pics.first().getByRole('button', { name: `Delete ${USED}` }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  const used = win.getByRole('dialog');
  await expect(used.getByRole('heading')).toHaveText('This picture is still used', { timeout: 20_000 });
  await expect(used.getByTestId('lb-used')).toContainText(/In 1 article: .+\./);
  await expect(used.getByTestId('lb-used')).toContainText('Take it out there first.');
  await shoot('mayobe-library-used');
  await checkContrast(win, 'dialog[open]', 'Pictures of the first website: still used');
  await used.getByRole('button', { name: 'Close' }).click();
  expect((await commits()).length).toBe(before + 1); // nothing was written
  await expect(pics).toHaveCount(1);
  await win.getByTestId('lb-search').fill('');
  // nothing but the website's own pictures was asked for
  expect(asked.filter((u) => !u.startsWith(`${ORIGIN}/assets/`))).toEqual([]);
});

test('Posts: published posts are selected and unpublished, then deleted, together: one after another, after one question', async () => {
  test.setTimeout(180_000);
  await go('Posts');
  await win.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Published' }).click();
  const boxes = win.getByTestId('pick-row');
  await expect(boxes.first()).toBeVisible({ timeout: 30_000 });
  await expect(win.getByTestId('bulk-bar')).toHaveCount(0);
  // the box in the heading ticks every post shown, and clears them again
  await win.getByTestId('pick-all').check();
  const shownNow = await boxes.count();
  await expect(win.getByTestId('bulk-count')).toHaveText(`${shownNow} selected`);
  await win.getByTestId('bulk-clear').click();
  await expect(win.getByTestId('bulk-bar')).toHaveCount(0);

  const rows = win.locator('tbody tr').filter({ has: win.getByTestId('pick-row') });
  const slugs = [await rows.nth(0).locator('.slug').innerText(), await rows.nth(1).locator('.slug').innerText()];
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(win.getByTestId('bulk-count')).toHaveText('2 selected');
  await fits();
  await both('mayobe-bulk-bar');
  await checkContrast(win, 'main', 'Posts of the first website: two posts selected');

  const before = (await commits()).length;
  await win.getByTestId('bulk-unpublish').click();
  const ask = win.getByRole('dialog');
  await expect(ask.getByRole('heading')).toHaveText('Unpublish 2 posts?');
  await expect(ask).toContainText('They go back to drafts and leave the site.');
  await expect(ask.getByRole('radio')).toHaveCount(3); // the same choices as for one post
  await shoot('mayobe-bulk-ask');
  await checkContrast(win, 'dialog[open]', 'Posts of the first website: unpublish two posts');
  await ask.getByRole('radio').nth(2).check(); // nothing at its address
  await ask.getByRole('button', { name: 'Unpublish', exact: true }).click();
  await expect(win.getByTestId('bulk-said')).toContainText('2 posts unpublished.', { timeout: 60_000 });
  await expect(win.getByTestId('bulk-said')).toContainText('The website is being updated.');
  await expect(win.getByTestId('bulk-bar')).toHaveCount(0);
  const all = await commits();
  expect(all.length).toBe(before + 2); // one commit a post, in the order they were listed
  for (const [i, slug] of slugs.entries()) {
    expect(all[before + i].headline).toMatch(/^Unpublish: /);
    expect(all[before + i].additions.map((x) => x.path)).toEqual([`content/posts/${slug}.md`]);
    expect(all[before + i].additions[0].text).toMatch(/^draft: true$/m);
  }
  await shoot('mayobe-bulk-done');
  await win.getByTestId('bulk-said').getByRole('button', { name: 'Close this note' }).click();
  await expect(win.getByTestId('bulk-said')).toHaveCount(0);

  // delete: one question naming the count, then the list is read again and the posts are gone from it
  const gone = [await rows.nth(2).locator('.slug').innerText(), await rows.nth(3).locator('.slug').innerText()];
  await boxes.nth(2).check();
  await boxes.nth(3).check();
  await win.getByTestId('bulk-delete').click();
  const del = win.getByRole('dialog');
  await expect(del.getByRole('heading')).toHaveText('Delete 2 posts?');
  await expect(del).toContainText('This cannot be undone.');
  await shoot('mayobe-bulk-delete-ask');
  await del.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(win.getByTestId('bulk-said')).toContainText('2 posts deleted.', { timeout: 60_000 });
  const then = await commits();
  expect(then.length).toBe(before + 4);
  for (const [i, slug] of gone.entries()) expect(then[before + 2 + i].deletions).toContain(`content/posts/${slug}.md`);
  for (const slug of gone) await expect(win.locator('tbody .slug', { hasText: new RegExp(`^${slug}$`) })).toHaveCount(0);
  await expect(win.getByTestId('bulk-bar')).toHaveCount(0);
  await win.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Drafts' }).click();
  // a draft has no box: only published posts can be selected
  await expect(win.getByTestId('pick-row')).toHaveCount(0);
  await win.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'All', exact: true }).click();
});

test('the smallest window, 960 x 640: nothing is wider than the window on any of these screens', async () => {
  test.setTimeout(120_000);
  await size(960, 640);
  await go('Website');
  await win.getByTestId('tab-categories').click();
  await expect(cats()).toBeVisible();
  await win.getByTestId('sc-label-examination-past-papers').getByRole('button').first().click();
  await win.getByTestId('sc-cat-educational').getByRole('button', { name: 'Add label' }).click();
  await fits();
  await shoot('mayobe-categories-960');
  await win.getByTestId('sc-cat-educational').getByLabel('Label name').press('Escape');

  await go('Pictures');
  await expect(win.getByTestId('lb-pic')).toHaveCount(60, { timeout: 20_000 });
  await fits();
  await shoot('mayobe-library-960');
  await win.getByTestId('lb-pic').first().getByRole('button', { name: /^Look at / }).click();
  await expect(win.getByRole('dialog')).toBeVisible();
  await fits();
  await shoot('mayobe-library-960-detail');
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  await go('Posts');
  await win.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Published' }).click();
  await expect(win.getByTestId('pick-row').first()).toBeVisible({ timeout: 30_000 });
  await win.getByTestId('pick-row').nth(0).check();
  await win.getByTestId('pick-row').nth(1).check();
  await win.getByTestId('pick-row').nth(2).check();
  await expect(win.getByTestId('bulk-count')).toHaveText('3 selected');
  await fits();
  await shoot('mayobe-bulk-960');
  await win.getByTestId('bulk-delete').click();
  await expect(win.getByRole('dialog').getByRole('heading')).toHaveText('Delete 3 posts?');
  await shoot('mayobe-bulk-960-ask');
  await win.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await win.getByTestId('bulk-clear').click();
  await size(1440, 900);
});
