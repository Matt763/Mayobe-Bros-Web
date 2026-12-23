// The Pages screen (Phase E): an admin changes the words of a company page and the save is ONE commit that touches only that file's body;
// an admin can read a policy page but not change it (and the server refuses it too); the owner changes a policy page only with a reason and
// after reading the diff; a text that breaks a {{token}} is refused on screen with the token named; a page changed on the website meanwhile
// is a conflict. Real Electron against the dev server (the fake GitHub holds a copy of the real repository, pages included).
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const SHOTS = join(homedir(), '.cache', 'mayobe-admin-shots', 'pages');
const OWNER_PW = 'copper-heron-violet-93';
const ADMIN = { email: 'admin@dev.local', name: 'Pages Admin', role: 'admin' as const, password: 'granite-lantern-marsh-58' };
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const PAGES_DIR = fileURLToPath(new URL('../site/content/pages/', import.meta.url));
const real = (slug: string) => readFileSync(PAGES_DIR + `${slug}.html`, 'utf8');
const bodyOf = (text: string) => text.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, '');
const headOf = (text: string) => text.slice(0, text.length - bodyOf(text).length);

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
let app: ElectronApplication;
let win: Page;

async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}
type Commit = { headline: string; body: string; additions: { path: string; text?: string }[] };
const commits = async () => (await dev('/__dev/github/commits')).commits as Commit[];
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const text = () => win.getByTestId('page-text');
async function shot(name: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(400);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-pages'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Pages Owner', bio: BIO }, [ADMIN]);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('an admin sees the pages in three groups: policy pages read-only, made-by-the-site pages with their reason', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, ADMIN.email, ADMIN.password, team.members[ADMIN.email], outbox);
  await nav('Pages').click();
  await expect(win.getByRole('heading', { name: 'Pages', level: 1 })).toBeVisible();
  await expect(win.getByRole('heading', { name: 'Legal pages', level: 2 })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('heading', { name: 'Company pages', level: 2 })).toBeVisible();
  await expect(win.getByRole('heading', { name: 'Made by the site', level: 2 })).toBeVisible();
  // an admin only reads a policy page
  await expect(win.getByTestId('page-open-privacy-policy')).toHaveText('Read');
  await expect(win.getByTestId('page-open-about')).toHaveText('Open');
  await expect(win.getByTestId('page-why-manage')).toContainText('changes itself from the link in an email');
  await expect(win.getByTestId('page-open-manage')).toHaveCount(0);
  await shot('list');
  await checkContrast(win, 'main.page', 'Pages list', { roles: ['owner', 'admin'] });
});

test('an admin changes a company page: ONE commit, only that file, only its body', async () => {
  test.setTimeout(120_000);
  const before = (await commits()).length;
  await win.getByTestId('page-open-about').click();
  await expect(win.getByTestId('page-name')).toHaveText('About us', { timeout: 20_000 });
  await expect(win.getByTestId('page-checks')).toContainText('The text passes every check.');
  await expect(win.getByTestId('page-publish')).toBeDisabled(); // nothing changed yet
  const original = await text().inputValue();
  expect(original).toBe(bodyOf(real('about')));
  const added = '<p>We answer every message within three working days.</p>\n';
  await text().fill(`${original.trimEnd()}\n${added}`);
  await expect(win.getByText('1 line changed')).toBeVisible();
  await expect(win.getByTestId('page-publish')).toBeEnabled();
  await expect(win.frameLocator('iframe[title="Preview of About us"]').getByText('We answer every message within three working days.')).toBeVisible({ timeout: 10_000 });
  await shot('editor');
  await checkContrast(win, 'main.page', 'Pages editor', { roles: ['owner', 'admin'] });
  await win.getByTestId('page-publish').click();
  const dlg = win.getByRole('dialog', { name: 'Publish About us' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId('page-diff')).toContainText('We answer every message');
  await shot('dialog-company');
  await dlg.getByTestId('page-confirm').click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('build-status').getByRole('heading', { name: 'Updating “About us”' })).toBeVisible();
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const c = list.at(-1)!;
  expect(c.headline).toBe('Page: About us');
  expect(c.body).toContain('Published-by: Pages Admin (admin)');
  expect(c.additions.map((a) => a.path)).toEqual(['content/pages/about.html']);
  expect(headOf(c.additions[0].text!)).toBe(headOf(real('about')));
  expect(bodyOf(c.additions[0].text!)).toBe(`${original.trimEnd()}\n${added}`);
  const head = (await dev('/__dev/github/commits')).head;
  await dev('/__dev/github/run', { sha: head, state: 'success' });
  await dev('/__dev/github/live', { sha: head });
  await expect(win.getByTestId('build-line')).toHaveText('Live', { timeout: 20_000 });
  await expect(win.getByTestId('build-status').getByRole('link', { name: 'View the page' })).toHaveAttribute('href', 'https://mayobebros.com/about/');
});

test('a text that breaks a token is refused on screen with the token named, and nothing is committed', async () => {
  const before = (await commits()).length;
  const original = await text().inputValue();
  // a whole token taken out: the checks name it and Publish stays off
  await text().fill(original.replace('{{email:general}}', 'info@example.com'));
  await expect(win.getByTestId('page-checks')).toContainText('{{email:general}}');
  await expect(win.getByTestId('page-publish')).toBeDisabled();
  await shot('token-removed');
  // a change inside a token is not taken at all
  await text().fill(original);
  await text().fill(original.replace('{{email:general}}', '{{email:genera}}'));
  await expect(win.getByTestId('page-lock')).toContainText('{{email:general}} is filled in by the site');
  await expect(text()).toHaveValue(original);
  // a script is named too
  await text().fill(`${original}<script>alert(1)</script>`);
  await expect(win.getByTestId('page-checks')).toContainText('The tag <script> is not allowed on a page.');
  await expect(win.getByTestId('page-publish')).toBeDisabled();
  expect(await commits()).toHaveLength(before);
});

test('an admin cannot change a policy page: it is read-only on screen and the server refuses it', async () => {
  await win.getByTestId('page-back').click();
  await win.getByRole('button', { name: 'Leave' }).click(); // the unpublished text is dropped
  await win.getByTestId('page-open-privacy-policy').click();
  await expect(win.getByTestId('page-name')).toHaveText('Privacy Policy', { timeout: 20_000 });
  await expect(win.getByTestId('page-readonly')).toContainText('changed only by the owner');
  await expect(text()).toHaveAttribute('readonly', '');
  await expect(win.getByTestId('page-publish')).toHaveCount(0);
  await shot('legal-readonly');
  const before = (await commits()).length;
  const r = await win.evaluate(async () => (window as any).cms.call('pages.put', { slug: 'privacy-policy' }, { body: '<p>Changed by an admin.</p>', rev: 'a'.repeat(40), reason: 'Trying it as an admin' }));
  expect(r).toMatchObject({ ok: false, status: 403, error: 'forbidden' });
  const s = await win.evaluate(async () => (window as any).cms.call('pages.put', { slug: 'manage' }, { body: '<p>x</p>', rev: 'a'.repeat(40) }));
  expect(s).toMatchObject({ ok: false, status: 403, error: 'not_editable' });
  expect(await commits()).toHaveLength(before);
});

test('a page that changed on the website meanwhile is a conflict: load the new version, then put my text back', async () => {
  await win.getByTestId('page-back').click();
  await win.getByTestId('page-open-advertise').click();
  await expect(win.getByTestId('page-name')).toHaveText('Advertise and partner with us', { timeout: 20_000 });
  const original = await text().inputValue();
  const mine = `${original.trimEnd()}\n<p>My own sentence.</p>\n`;
  await text().fill(mine);
  const theirs = `${original.trimEnd()}\n<p>Someone else's sentence.</p>\n`;
  const file = 'content/pages/advertise.html';
  await dev('/__dev/github/move-head', { files: { [file]: headOf(real('advertise')) + theirs } });
  const before = (await commits()).length;
  await win.getByTestId('page-publish').click();
  await win.getByRole('dialog', { name: 'Publish Advertise and partner with us' }).getByTestId('page-confirm').click();
  await expect(win.getByTestId('page-conflict')).toContainText('This page changed on the website after you opened it.', { timeout: 20_000 });
  expect(await commits()).toHaveLength(before);
  await shot('conflict');
  await win.getByTestId('page-use-live').click();
  await expect(text()).toHaveValue(theirs);
  await win.getByTestId('page-put-back').click();
  await expect(text()).toHaveValue(mine);
  // the new live version is the base now: publishing goes through
  await win.getByTestId('page-publish').click();
  await win.getByRole('dialog', { name: 'Publish Advertise and partner with us' }).getByTestId('page-confirm').click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  expect(await commits()).toHaveLength(before + 1);
});

test('the owner changes a policy page only with a reason and after reading the diff', async () => {
  test.setTimeout(240_000);
  await app.close();
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outbox);
  await nav('Pages').click();
  await expect(win.getByTestId('page-open-privacy-policy')).toHaveText('Open', { timeout: 20_000 });
  await win.getByTestId('page-open-cache-policy').click();
  await expect(win.getByTestId('page-name')).toHaveText('Cache Policy', { timeout: 20_000 });
  const original = await text().inputValue();
  expect(original).toBe(bodyOf(real('cache-policy')));
  const added = '<p>We looked at this page again this year.</p>\n';
  await text().fill(`${original.trimEnd()}\n${added}`);
  const before = (await commits()).length;
  await win.getByTestId('page-publish').click();
  const dlg = win.getByRole('dialog', { name: 'Publish Cache Policy' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId('page-diff')).toContainText('We looked at this page again this year.');
  const go = dlg.getByTestId('page-confirm');
  await expect(go).toBeDisabled(); // no reason, nothing read
  await dlg.getByTestId('page-reason').fill('too short');
  await dlg.getByTestId('page-read').check();
  await expect(go).toBeDisabled(); // a reason under 10 characters
  await dlg.getByTestId('page-reason').fill('Yearly review of the policy.');
  await dlg.getByTestId('page-read').uncheck();
  await expect(go).toBeDisabled(); // not read
  await dlg.getByTestId('page-read').check();
  await expect(go).toBeEnabled();
  await shot('dialog-legal');
  await checkContrast(win, 'dialog[open]', 'Policy page publish dialog', { roles: ['owner'], heading: true });
  await go.click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const c = list.at(-1)!;
  expect(c.headline).toBe('Page: Cache Policy');
  expect(c.body).toContain('Reason: Yearly review of the policy.');
  expect(c.additions.map((a) => a.path)).toEqual(['content/pages/cache-policy.html']);
  expect(headOf(c.additions[0].text!)).toBe(headOf(real('cache-policy')));
});
