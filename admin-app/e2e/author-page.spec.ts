// The owner is not invited, so no website author matches them: they choose their author page once. Found 2026-12-15: the
// first profile send made a SECOND author ("Mclean") next to "Mclean Mbaga", the page the articles use, and the real
// page never changed. Here (own dev server, own owner): the card lists the site's authors, linking updates the profile's
// address, a name that articles use cannot be changed, and the send then writes into the EXISTING author entry.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const PW = 'copper-heron-violet-93';
const NAME = 'Author Page Owner';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SITE_NAME = 'Mclean Mbaga'; // the author the repository already has (and the articles name)
const SITE_SLUG = 'mclean-mbaga';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;

async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}
const commits = async () => (await dev('/__dev/github/commits')).commits as { headline: string; additions: { path: string; text?: string }[] }[];
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const card = () => win.getByTestId('author-page');

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-author-page'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: NAME, bio: BIO });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the owner links the existing author page; the name that articles use is kept; the send updates that page', async () => {
  test.setTimeout(240_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
  await nav('Author profile').click();
  await expect(win.getByRole('heading', { name: 'Author profile', level: 1 })).toBeVisible();

  // the card lists the site's authors; nothing is chosen yet
  await expect(card().getByRole('heading', { name: 'Your page on the website' })).toBeVisible({ timeout: 20_000 });
  const select = card().getByLabel('Author page');
  await expect(select).toHaveValue('');
  await expect(select.locator('option', { hasText: SITE_NAME })).toHaveCount(1);
  await expect(card().getByRole('button', { name: 'Use this page' })).toBeDisabled();

  // link it: the card says whose page it is, the profile's address follows the page
  await select.selectOption(SITE_SLUG);
  await card().getByRole('button', { name: 'Use this page' }).click();
  await expect(card().getByText(`Linked to “${SITE_NAME}”.`)).toBeVisible({ timeout: 20_000 });
  await expect(win.getByLabel('Slug', { exact: true })).toHaveValue(SITE_SLUG);

  // the name the articles use cannot be changed while they use it
  const before = (await commits()).length;
  await win.getByRole('button', { name: 'Save profile' }).click();
  await expect(win.getByText(new RegExp(`The website uses the name “${SITE_NAME}”`))).toBeVisible({ timeout: 20_000 });
  expect(await commits()).toHaveLength(before);

  // with the site's name, the save goes into the EXISTING page: one commit, the same authors, no second entry
  await win.getByLabel('Name', { exact: true }).fill(SITE_NAME);
  await win.getByRole('button', { name: 'Save profile' }).click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 30_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const config = JSON.parse(list.at(-1)!.additions.find((a) => a.path === 'site.config.json')!.text!);
  const mine = config.authors.filter((a: { slug: string }) => a.slug === SITE_SLUG);
  expect(mine).toHaveLength(1);
  expect(config.authors.filter((a: { name: string }) => a.name === SITE_NAME)).toHaveLength(1);
  expect(config.authors.some((a: { slug: string }) => a.slug === 'author-page-owner')).toBe(false);
  expect(mine[0].bio).toBe(BIO);
});
