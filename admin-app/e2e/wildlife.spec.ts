// A website of the "wildlife" kind, end to end, on this spec's OWN dev server (DEV_SITES adds it, with a small made-up repository:
// site/cms-worker/dev-wildlife.mjs). The owner signs in once, changes website, and writes for it: the list shows that site's own
// posts, a published post opens without making a draft, the text is HTML with blocks to insert and a preview that loads nothing,
// the server's refusals show at their field, and a publish is ONE commit to that website's repository (the text and the post's
// own facts file; the large posts.json is never written). Checked at 1440 x 900, 1100 x 700 and the smallest window, 960 x 640.
// Pictures go to E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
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
const ORIGIN = 'https://www.wildlifeuniverse.org';
const WILD = { id: 'wildlife', name: 'Wildlife Universe', origin: ORIGIN, kind: 'wildlife', ghOwner: 'dev-owner', ghRepo: 'dev-wildlife', ghBranch: 'main' };

let server: DevServer;
let app: ElectronApplication;
let win: Page;

// The pictures the app may show come from the website and from where its covers are kept. Here every one of those is answered
// on this computer with a 1 x 1 picture, anything else on the internet is cut off, and each address asked for is noted.
const PICTURE_HOSTS = /^https:\/\/(www\.wildlifeuniverse\.org|upload\.wikimedia\.org|live\.staticflickr\.com|inaturalist-open-data\.s3\.amazonaws\.com)\//;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const asked: string[] = [];

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const trigger = () => win.getByTestId('site-switcher').getByRole('button', { name: /^Website: / });
const editor = () => win.getByTestId('wild-editor');
const body = () => win.getByLabel('Text, written as HTML');
const saved = () => win.getByTestId('wild-save');
type Commit = { headline: string; body: string; additions: { path: string; text?: string }[] };
const commits = async (): Promise<Commit[]> => (await (await fetch(`${server.url}/__dev/sites/wildlife/commits`)).json()).commits;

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
/** Opens Posts from the menu (the drawer below 1100 px). */
async function toPosts() {
  if (!(await nav('Posts').isVisible())) await win.getByRole('button', { name: 'Open menu' }).click();
  await nav('Posts').click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-wildlife'), { DEV_SITES: JSON.stringify([WILD]) });
  const team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, []);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  // on the window: a route on the app's context was never asked here, so the made-up pictures went to the real internet
  await win.route(/^https:\/\//, (r) => {
    const url = r.request().url();
    asked.push(url);
    return PICTURE_HOSTS.test(url) ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.abort();
  });
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir));
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the list of the wildlife website: its own posts, with what this kind of website has', async () => {
  await trigger().click();
  await win.getByRole('menuitemradio', { name: /^Wildlife Universe/ }).click();
  await expect(win.getByTestId('site-said')).toHaveText('Now working on Wildlife Universe.');
  await toPosts();
  const lion = win.getByRole('row', { name: /Dev Lion/ });
  await expect(lion).toBeVisible();
  await expect(win.getByRole('row', { name: /Dev Barn Owl/ })).toBeVisible();
  await expect(win.getByRole('row', { name: /Dev Baobab/ })).toBeVisible();
  await expect(lion).toContainText('Animals');
  await expect(lion).toContainText('Mammals');
  await expect(lion.getByRole('link', { name: /^View / })).toHaveAttribute('href', `${ORIGIN}/animals/mammals/dev-lion/`);
  // what the server does not offer for this kind of website is not on the row
  await expect(win.getByRole('button', { name: /^Stats for / })).toHaveCount(0);
  await expect(win.getByRole('button', { name: /^Share pack for / })).toHaveCount(0);
  // the owner may unpublish or delete a live post here too (e2e/site-access.spec.ts does it)
  await expect(win.getByRole('button', { name: /^More actions for / })).toHaveCount(3);
  await fits();
  await shoot('wild-1440-list');
});

test('a published post opens as it is on the site, and opening it changes nothing', async () => {
  await win.getByRole('button', { name: /^Edit Dev Lion/ }).click();
  await expect(editor()).toBeVisible();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
  await expect(win.getByLabel('Title', { exact: true })).toHaveValue('Dev Lion (Panthera leo)');
  await expect(win.getByTestId('wild-address')).toHaveText('/animals/mammals/dev-lion/');
  await expect(editor()).toContainText('Fixed after publishing');
  await expect(body()).toHaveValue(/^<h2>Introduction<\/h2>/);
  await expect(win.getByLabel('Category')).toHaveValue('animals');
  await expect(win.getByLabel('Label', { exact: true })).toHaveValue('Mammals');
  await expect(win.getByLabel('Red List status')).toHaveValue('VU');
  await expect(win.getByLabel('Scientific name')).toHaveValue('Panthera leo');
  await expect(win.getByLabel('Picture address')).toHaveValue(/^https:\/\/upload\.wikimedia\.org\//);
  await expect(win.getByLabel('Question', { exact: true })).toHaveValue('Where does the dev lion live?');
  // nothing to save, nothing to publish yet; and no draft was made on the server
  await expect(win.getByRole('button', { name: 'Save draft' })).toBeDisabled();
  await expect(win.getByRole('button', { name: 'Re-publish' })).toBeDisabled();
  const list = await win.evaluate(() => (window as any).e2eCall('posts.list'));
  expect(list.data.find((r: any) => r.slug === 'dev-lion').status).toBe('live');
  await fits();
  await shoot('wild-1440-editor');
});

test('writing: a block from the row goes in at the cursor, the change is saved, the preview shows the cover and loads nothing else', async () => {
  await body().focus();
  await win.keyboard.press('Control+End');
  await win.getByRole('toolbar', { name: 'Insert a block' }).getByRole('button', { name: 'Fun fact' }).click();
  await expect(body()).toBeFocused();
  await win.keyboard.type('A pride rests most of the day.');
  await expect(body()).toHaveValue(/<blockquote class="wu-funfact"><p>A pride rests most of the day\.<\/p><\/blockquote>\n$/);
  await win.getByLabel('Excerpt').fill('A made-up lion, now with a new excerpt.');
  await expect(saved()).toHaveText('Saved', { timeout: 15_000 });
  // the first save made the draft from the live post; the row says so
  const list = await win.evaluate(() => (window as any).e2eCall('posts.list'));
  expect(list.data.find((r: any) => r.slug === 'dev-lion').status).toBe('live+draft');
  await expect(win.getByRole('button', { name: 'Update', exact: true })).toBeEnabled();

  await win.getByRole('button', { name: 'Preview' }).click();
  const pv = win.getByTestId('wild-preview');
  await expect(pv.getByRole('heading', { name: 'Dev Lion (Panthera leo)' })).toBeVisible();
  await expect(pv).toContainText('A made-up lion, now with a new excerpt.');
  await expect(pv.locator('blockquote.wu-funfact').last()).toHaveText('A pride rests most of the day.');
  await expect(pv.locator('table.wu-table th').first()).toHaveText('Fact');
  // a link shows its address and is not a link to follow; the cover is shown from where covers are kept, and a picture kept on
  // the website is shown from the website; nothing else is asked of the internet
  await expect(pv.locator('a.pv-link')).toHaveAttribute('title', 'https://www.iucnredlist.org/');
  expect(await pv.locator('a[href], script, iframe, link, style').count()).toBe(0);
  const cover = pv.getByTestId('wild-preview-cover');
  await expect(cover).toHaveAttribute('src', 'https://upload.wikimedia.org/wikipedia/commons/dev/dev-lion.jpg');
  await expect.poll(() => cover.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  expect(await pv.locator('img').count()).toBe(1);
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.filter((u) => !PICTURE_HOSTS.test(u))).toEqual([]);
  await fits();
  await shoot('wild-1440-preview');
  await win.getByRole('button', { name: 'Preview' }).click();
  await expect(body()).toBeFocused();
});

test('what the site would not take is refused at the text, in words, and the text is kept', async () => {
  await body().focus();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('<script>x</script>');
  const err = win.locator('#w-body-err');
  await expect(err).toBeVisible({ timeout: 15_000 });
  await expect(err).toContainText('script');
  await expect(saved()).toHaveText('Not saved.');
  expect(await err.textContent()).not.toMatch(/sorry|please|!/i);
  // taken out again: saved
  for (let i = 0; i < '<script>x</script>'.length; i++) await win.keyboard.press('Backspace');
  await expect(saved()).toHaveText('Saved', { timeout: 15_000 });
  await expect(err).toHaveCount(0);
});

test('publishing an edit: one commit to that website with the text and its facts file', async () => {
  const before = (await commits()).length;
  await win.getByRole('button', { name: 'Update', exact: true }).click();
  const dlg = win.getByRole('dialog');
  await expect(dlg).toContainText('Nothing is missing. The post goes to Wildlife Universe.');
  await dlg.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(win.locator('#bs-title')).toBeVisible({ timeout: 20_000 });
  // this website has no build yet: the app says the change is saved on GitHub and not on the site
  await expect(win.getByText(/the website has no build set up yet/)).toBeVisible({ timeout: 20_000 });
  const all = await commits();
  expect(all.length).toBe(before + 1);
  const c = all.at(-1)!;
  expect(c.headline).toBe('Update: Dev Lion (Panthera leo)');
  expect(c.body).toContain('Published-by: Dev Owner (owner)');
  expect(c.additions.map((a) => a.path).sort()).toEqual(['content/cms/dev-lion.json', 'content/posts/dev-lion.html']);
  const entry = JSON.parse(c.additions.find((a) => a.path.endsWith('.json'))!.text!);
  expect(entry.slug).toBe('dev-lion');
  expect(entry.excerpt).toBe('A made-up lion, now with a new excerpt.');
  expect(entry.published).toBe('2026-05-30T14:09:19.752Z'); // its first date is kept
  expect(entry.updated).not.toBe('2026-07-04T09:27:00.537Z');
  expect(c.additions.find((a) => a.path.endsWith('.html'))!.text).toContain('A pride rests most of the day.');
  await shoot('wild-1440-published');
  // the first website's repository got nothing
  expect((await (await fetch(`${server.url}/__dev/github/commits`)).json()).commits.length).toBe(0);
});

test('a new post at 1100 x 700: the publish question names what is missing and leads to each field', async () => {
  await size(1100, 700);
  // back from the build status to the list: the published post is a plain live row again (its draft is closed)
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await expect(win.getByRole('row', { name: /Dev Lion/ })).toBeVisible();
  await fits();
  await shoot('wild-1100-list');
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await expect(win.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await win.getByLabel('Title', { exact: true }).fill('Dev Otter (Lutra lutra)');
  await expect(win.getByTestId('wild-address')).toHaveText('/category/dev-otter-lutra-lutra/');
  await expect(saved()).toHaveText('Saved', { timeout: 15_000 });
  await fits();
  await shoot('wild-1100-new');

  await win.getByRole('button', { name: 'Publish', exact: true }).click();
  const dlg = win.getByRole('dialog');
  await expect(dlg).toContainText('6 things are missing.');
  await expect(dlg.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await shoot('wild-1100-missing');
  await dlg.getByRole('button', { name: /Choose a category/ }).click();
  await expect(win.getByRole('dialog')).toHaveCount(0);
  await expect(win.getByLabel('Category')).toBeFocused();

  await win.getByLabel('Category').selectOption('animals');
  await win.getByLabel('Label', { exact: true }).selectOption('Mammals');
  await expect(win.getByTestId('wild-address')).toHaveText('/animals/mammals/dev-otter-lutra-lutra/');
  await win.getByLabel('Scientific name').fill('Lutra lutra');
  await win.getByLabel('Red List status').selectOption('NT');
  await win.getByLabel('Excerpt').fill('A made-up otter that fishes in clear rivers.');
  await win.getByLabel('Description', { exact: true }).fill('How the made-up otter lives, hunts and raises its young.');
  await win.getByLabel('Tags').fill('otter, rivers, otter');
  await win.getByLabel('Tags').blur();
  await win.getByLabel('Picture address').fill('https://upload.wikimedia.org/wikipedia/commons/dev/otter.jpg');
  await win.getByLabel('Credit and licence').fill('Dev Photographer, CC BY 4.0');
  await win.getByRole('button', { name: 'Add a question' }).click();
  await expect(win.getByLabel('Question', { exact: true })).toBeFocused();
  await win.getByLabel('Question', { exact: true }).fill('What do otters eat?');
  await win.getByLabel('Answer').fill('Mostly fish.');
  await body().fill('<h2>Introduction</h2>\n<p>The otter is a strong swimmer.</p>\n');
  await expect(saved()).toHaveText('Saved', { timeout: 15_000 });
});

test('the smallest window (960 x 640): everything is still in reach, then the new post is published', async () => {
  await size(960, 640);
  await fits();
  await expect(win.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
  await expect(win.getByLabel('Category')).toBeVisible(); // the panel is under the text at this width
  await shoot('wild-960-editor');
  await win.getByRole('button', { name: 'Hide panel' }).click();
  await expect(win.getByLabel('Category')).toBeHidden();
  await fits();
  await win.getByRole('button', { name: 'Show panel' }).click();

  const before = (await commits()).length;
  await win.getByRole('button', { name: 'Publish', exact: true }).click();
  const dlg = win.getByRole('dialog', { name: /^Publish / }); // by name: the closed drawer is a dialog too while it slides away
  await expect(dlg).toContainText('Nothing is missing.');
  await fits();
  await shoot('wild-960-publish');
  await dlg.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(win.locator('#bs-title')).toBeVisible({ timeout: 20_000 });
  const all = await commits();
  expect(all.length).toBe(before + 1);
  const c = all.at(-1)!;
  expect(c.headline).toBe('Publish: Dev Otter (Lutra lutra)');
  expect(c.additions.map((a) => a.path).sort()).toEqual(['content/cms/dev-otter-lutra-lutra.json', 'content/posts/dev-otter-lutra-lutra.html']);
  const entry = JSON.parse(c.additions.find((a) => a.path.endsWith('.json'))!.text!);
  expect(entry).toMatchObject({
    slug: 'dev-otter-lutra-lutra', title: 'Dev Otter (Lutra lutra)', category: 'animals', label: 'Mammals', iucn: 'NT', scientific: 'Lutra lutra',
    tags: ['otter', 'rivers'], faq: [{ q: 'What do otters eat?', a: 'Mostly fish.' }], faqOk: true, minutes: 1,
  });
  expect(entry.published).toBe(entry.updated);
  expect(c.additions.find((a) => a.path.endsWith('.html'))!.text).toBe('<h2>Introduction</h2>\n<p>The otter is a strong swimmer.</p>\n');
  await fits();
});

test('text that never reached the server, on a post that changed on the site since: asked, never put back by itself', async () => {
  await size(1440, 900);
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByRole('button', { name: /^Edit Dev Barn Owl/ }).click();
  await expect(body()).toHaveValue(/^<h2>Introduction<\/h2>/);
  // the server is out of reach: the change stays on this computer
  await fetch(`${server.url}/__dev/fail`, { method: 'POST', body: JSON.stringify({ path: '/v1/sites/wildlife/drafts', count: 20 }) });
  await body().focus();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('<p>My unsaved owl line.</p>');
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await fetch(`${server.url}/__dev/fail`, { method: 'POST', body: JSON.stringify({ path: '/v1/sites/wildlife/drafts', count: 0 }) });
  // meanwhile someone else publishes a change to the same post
  const moved = await fetch(`${server.url}/__dev/sites/wildlife/move-head`, { method: 'POST', body: JSON.stringify({ files: { 'content/posts/dev-barn-owl.html': '<p>Changed by someone else.</p>\n' } }) });
  expect(moved.status).toBe(200);
  await win.getByRole('button', { name: /^Edit Dev Barn Owl/ }).click();
  // the site's version opens, and the earlier text is offered, not put back
  await expect(body()).toHaveValue('<p>Changed by someone else.</p>\n');
  const older = win.getByTestId('wild-older');
  await expect(older).toContainText('This post changed on the site after you last wrote here.');
  await expect(win.getByRole('button', { name: 'Save draft' })).toBeDisabled();
  await shoot('wild-1440-older-copy');
  await older.getByRole('button', { name: 'Use my text' }).click();
  await expect(older).toHaveCount(0);
  await expect(body()).toHaveValue(/<p>My unsaved owl line\.<\/p>$/);
  await expect(saved()).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
});

test('somebody publishes while a post is open here: the first save asks, and their text is not written over', async () => {
  await win.getByRole('button', { name: /^Edit Dev Lion/ }).click();
  await expect(body()).toHaveValue(/</);
  const moved = await fetch(`${server.url}/__dev/sites/wildlife/move-head`, { method: 'POST', body: JSON.stringify({ files: { 'content/posts/dev-lion.html': '<p>Lion text by someone else.</p>\n' } }) });
  expect(moved.status).toBe(200);
  await body().focus();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('<p>My lion line.</p>');
  const asks = win.getByText('A newer version was saved on another computer.');
  await expect(asks).toBeVisible({ timeout: 20_000 });
  await win.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(asks).toHaveCount(0);
  await expect(body()).toHaveValue('<p>Lion text by someone else.</p>\n');
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
});

test('back on the first website: its own editor and its own posts, nothing of the other site', async () => {
  await size(1440, 900);
  await trigger().click();
  await win.getByRole('menuitemradio', { name: /^Mayobe Bros/ }).click();
  await expect(win.getByTestId('site-said')).toHaveText('Now working on Mayobe Bros.');
  await toPosts();
  await expect(win.getByRole('row', { name: /Dev Lion|Dev Otter/ })).toHaveCount(0);
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await expect(editor()).toHaveCount(0);
  await expect(win.locator('#body-editor')).toBeVisible();
  // no draft of the wildlife website is listed here
  const list = await win.evaluate(() => (window as any).e2eCall('posts.list'));
  expect(list.data.some((r: any) => /^dev-(lion|otter|barn|baobab)/.test(r.slug))).toBe(false);
});
