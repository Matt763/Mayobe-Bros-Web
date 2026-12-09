// Posts list and the editor end to end, on this spec's OWN dev server (its own folder, owner, outbox and code-email
// budget). Code emails used here: owner 1 (helper accept) + 1 (first sign-in) + at most 1 (after the restart, only
// when this computer cannot keep the session) + 1 (after the session is ended on the server) = at most 4 of 5 an hour.
//
// The owner opens Posts (live posts from the local repository, results rows read-only), starts a new post, types a
// title and body: the preview (the site's own code in a sandboxed frame) follows within 400 ms and the checks list
// "only N words". Text typed just before the app closes comes back after a restart (Review Focus 3, kept on this
// computer); text typed while the session is ended on the server comes back after signing in again and is saved.
// Last, with the server gone, Sign out warns that unsaved text will be lost and clears it.
import { test, expect, type Page, type ElectronApplication, type FrameLocator } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launch, userDir } from './support/app';
import { codeMails, nextCode, outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, phoneCode, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const PW = 'lantern-orchid-basalt-47';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;
let dir = '';

async function shoot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(400); // the preview is drawn again for the new scheme
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function toTop() {
  await win.evaluate(() => window.scrollTo(0, 0));
}

async function signIn() {
  const seen = codeMails(OWNER_EMAIL, outbox).length;
  await win.getByLabel('Email').fill(OWNER_EMAIL);
  await win.getByLabel('Password').fill(PW);
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Enter your codes' })).toBeVisible({ timeout: 20_000 });
  if ((await win.getByLabel(`Code sent to ${OWNER_EMAIL}`).count()) === 0) {
    const resend = win.getByRole('button', { name: 'Send a new code' });
    await expect(resend).toBeEnabled({ timeout: 70_000 });
    await resend.click();
  }
  const code = await nextCode(OWNER_EMAIL, seen, outbox);
  await win.getByLabel('Code from your phone app').fill(await phoneCode(owner.secret, owner.clock));
  await win.getByLabel(`Code sent to ${OWNER_EMAIL}`).fill(code);
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });
}

/** After a restart with the same profile folder: unlock a remembered session, or sign in again. */
async function backIn() {
  const st = await win.evaluate(() => (window as any).cms.state());
  if (st.signedIn) {
    await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible();
    await win.getByLabel('Password').fill(PW);
    await win.getByRole('button', { name: 'Unlock' }).click();
    await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });
  } else {
    await signIn();
  }
}

const body = () => win.getByRole('textbox', { name: 'Text', exact: true });
const frame = () => win.locator('iframe[title="Preview of the article"]');
const preview = (): FrameLocator => win.frameLocator('iframe[title="Preview of the article"]');
const checks = () => win.getByRole('region', { name: 'Checks' });
const saveState = () => win.getByTestId('save-state');

async function openDraft(title: string) {
  await win.getByLabel('Search posts').fill(title);
  await win.getByRole('button', { name: title, exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-editor'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: 'Editor Spec Owner', bio: BIO });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('Posts lists the live posts with filters; results and past-papers rows are read-only', async () => {
  test.setTimeout(180_000);
  dir = userDir();
  app = await launch(dir, server.url);
  win = await app.firstWindow();
  await signIn();
  const list = win.getByRole('table', { name: 'Posts' });
  await expect(list.getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  // newest first, and a live post's author (not in the site's data files) is a dash read as "Not listed"
  const dates = await list.locator('tbody tr td:nth-child(4)').allTextContents();
  expect(dates.length).toBeGreaterThan(5);
  expect([...dates].sort().reverse()).toEqual(dates);
  await expect(list.locator('tbody tr').first().locator('td').nth(4)).toHaveText(/^—\s*Not listed$/);
  await win.getByLabel('Search posts').fill('internship');
  await expect(list.getByRole('button', { name: /internship/i }).first()).toBeVisible();
  await win.getByLabel('Search posts').fill('necta-csee-results-2025');
  const row = list.getByRole('row').filter({ hasText: 'NECTA CSEE RESULTS 2025' });
  await expect(row.getByText('Read only')).toBeVisible();
  await expect(row.getByRole('button')).toHaveCount(0);
  await win.getByLabel('Search posts').fill('');
  await win.getByLabel('Category').selectOption('educational');
  await expect(win.getByLabel('Label')).toBeEnabled();
  await win.getByLabel('Show').selectOption('drafts');
  await expect(win.getByText('No posts match.')).toBeVisible();
  await win.getByLabel('Show').selectOption('all');
  await win.getByLabel('Category').selectOption('');
  await shoot('posts');
});

test('a new post: the preview follows within 400 ms and the checks list "only N words"', async () => {
  // a new post left untouched leaves no empty draft behind
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByLabel('Show').selectOption('drafts');
  await expect(win.getByText('No posts match.')).toBeVisible();
  await win.getByLabel('Show').selectOption('all');
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
  // the frame may keep its own origin (scroll place) but never runs scripts
  await expect(frame()).toHaveAttribute('sandbox', 'allow-same-origin');
  await win.getByLabel('Title', { exact: true }).fill('Habari za leo');
  await expect(preview().locator('h1.hero-title')).toHaveText('Habari za leo', { timeout: 400 });
  // the body editor is named by its visible label
  await expect(body()).toHaveAttribute('aria-labelledby', 'body-label');
  await body().click();
  await win.keyboard.type('## First part\n\nA short body with a [source](https://example.org).');
  const typed = Date.now();
  await expect(preview().locator('.article-content h2')).toHaveText('First part', { timeout: 400 });
  expect(Date.now() - typed).toBeLessThan(400);
  await expect(checks().getByRole('button', { name: /only \d+ words/ })).toBeVisible();
  // a check about a field moves the focus there
  await checks().getByRole('button', { name: /missing "category"/ }).click();
  await expect(win.getByLabel('Category')).toBeFocused();
  await win.getByLabel('Category').selectOption('educational');
  await expect(checks().getByRole('button', { name: /missing "category"/ })).toHaveCount(0);
  // the toolbar inserts the site's syntax at the cursor
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.press('Enter');
  await win.keyboard.press('Enter');
  await win.getByRole('toolbar', { name: 'Insert' }).getByRole('button', { name: 'Heading 3' }).click();
  await win.keyboard.type('Smaller part');
  await expect(preview().locator('.article-content h3')).toHaveText('Smaller part', { timeout: 400 });
  await expect(saveState()).toHaveText('Saved', { timeout: 10_000 });
  // the preview keeps its scroll place when it is drawn again
  for (let i = 0; i < 30; i++) await win.keyboard.type('\n\nMore words for a long page to scroll through.');
  await expect(preview().locator('.article-content p').last()).toHaveText('More words for a long page to scroll through.', { timeout: 400 });
  const inner = (await (await frame().elementHandle())!.contentFrame())!;
  await inner.evaluate(() => window.scrollTo(0, 600));
  await win.keyboard.type(' Then one more.');
  await expect(preview().locator('.article-content p').last()).toHaveText('More words for a long page to scroll through. Then one more.', { timeout: 400 });
  expect(await inner.evaluate(() => window.scrollY)).toBe(600);
  // phone width and dark preview
  await win.getByRole('button', { name: 'Phone' }).click();
  await expect(win.locator('iframe[title="Preview of the article"]')).toHaveAttribute('data-width', 'phone');
  await toTop();
  await shoot('editor-phone');
  await win.getByRole('button', { name: 'Desktop' }).click();
  await toTop();
  await shoot('editor-desktop');
});

test('text typed just before the app closes comes back after a restart (Review Focus 3)', async () => {
  test.setTimeout(180_000);
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\nTyped just before closing.');
  await expect(saveState()).not.toHaveText('Saved');
  await app.close(); // well inside the 3 s before the save
  app = await launch(dir, server.url);
  win = await app.firstWindow();
  await backIn();
  await openDraft('Habari za leo');
  await expect(win.getByText('Restored text that was not saved yet.')).toBeVisible();
  await expect(body()).toContainText('Typed just before closing.');
  await expect(saveState()).toHaveText('Saved', { timeout: 10_000 });
});

test('the session ends on the server while typing: the text stays, sign in again, it is saved (Review Focus 3)', async () => {
  test.setTimeout(180_000);
  const db = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  db.exec('DELETE FROM sessions');
  db.close();
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\nTyped after the session ended.');
  await expect(win.getByText('You were signed out. Sign in again.')).toBeVisible({ timeout: 15_000 });
  await signIn();
  await openDraft('Habari za leo');
  await expect(win.getByText('Restored text that was not saved yet.')).toBeVisible();
  await expect(body()).toContainText('Typed after the session ended.');
  await expect(saveState()).toHaveText('Saved', { timeout: 10_000 });
});

test('a new post typed while the server is unreachable: kept on this computer, back after a restart, saved once the server returns (one draft)', async () => {
  test.setTimeout(240_000);
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await server.stop();
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
  await expect(win.getByRole('button', { name: 'Save', exact: true })).toBeDisabled(); // nothing to save yet
  await win.getByLabel('Title', { exact: true }).fill('Offline post');
  await body().click();
  await win.keyboard.type('Written while the server was away.');
  expect(await win.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mb-admin-draft-')))).toEqual(['mb-admin-draft-new']);
  await expect(saveState()).toHaveText('Not saved yet. Kept on this computer.', { timeout: 15_000 });
  // leaving asks, and staying keeps everything
  await win.getByRole('button', { name: 'All posts' }).click();
  const dialog = win.getByRole('dialog');
  await expect(dialog.getByText('Unsaved changes stay on this computer and are saved the next time this post is opened. Leave?')).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(body()).toContainText('Written while the server was away.');
  await app.close();
  server = await server.restart();
  app = await launch(dir, server.url);
  win = await app.firstWindow();
  await backIn();
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByText('Restored text that was not saved yet.')).toBeVisible();
  await expect(win.getByLabel('Title', { exact: true })).toHaveValue('Offline post');
  await expect(body()).toContainText('Written while the server was away.');
  await expect(saveState()).toHaveText('Saved', { timeout: 15_000 });
  expect(await win.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mb-admin-draft-')))).toEqual([]);
  const db = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  const rows = db.prepare("SELECT body FROM drafts WHERE json_extract(data_json, '$.title') = 'Offline post'").all() as { body: string }[];
  const empty = db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE slug = '' AND body = '' AND data_json = '{}'").get() as { n: number };
  db.close();
  expect(rows.map((r) => r.body.trim())).toEqual(['Written while the server was away.']);
  expect(empty.n).toBe(0);
  await win.getByRole('button', { name: 'All posts' }).click();
  await openDraft('Habari za leo');
});

test('Sign out with text the server could not take: a warning, then the stored text is cleared', async () => {
  await server.stop();
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\nThe server is gone.');
  await win.getByRole('button', { name: 'Sign out', exact: true }).click();
  const dialog = win.getByRole('dialog');
  await expect(dialog.getByText('Unsaved changes on this computer will be lost. Sign out?')).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(win.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  const left = await win.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mb-admin-draft-')));
  expect(left).toEqual([]);
});
