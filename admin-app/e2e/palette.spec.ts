// The Ctrl+K palette and the keyboard shortcuts (Plan 1b Task 5), on this spec's OWN dev server: owner and publisher are
// set up over HTTP by a helper (one email OTP each), then each signs in to the app once (one more each).
//
// Owner, keyboard only: Ctrl+K opens the palette (focus in its field, the field is a combobox), "team" + Enter opens
// Team; Up/Down move aria-activedescendant and wrap; a query with no match says so; Esc closes and gives the focus back;
// the top bar's Search button opens it; `?` lists the shortcuts; a theme command switches the theme. A post title +
// Enter opens it in the editor. In the editor: Ctrl+K inside the text adds a link (no palette), Ctrl+Shift+K opens the
// palette there, Ctrl+Shift+P shows the preview, Ctrl+S saves, F11 is focus mode (the window does not go full screen)
// and Esc leaves it. The owner leaves a draft with a unique title. Publisher: right after sign-in, on the Dashboard, the
// palette finds a post by its title (one shared post list); it has no Team, Activity or AdSense readiness, and not the
// owner's draft.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const OWNER_PW = 'harbor-quill-meadow-82';
const PUB = { email: 'neema@dev.local', name: 'Neema Publisher', role: 'publisher' as const, password: 'saffron-ridge-lantern-19' };
const SECRET = 'Kifaru draft of the owner';

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const palette = (win: Page) => win.getByRole('dialog', { name: 'Command palette' });
const field = (win: Page) => palette(win).getByRole('combobox', { name: 'Search pages, posts and actions' });
const options = (win: Page) => palette(win).getByRole('option');

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }, land: true | 'dashboard' = true) {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await win.waitForFunction(() => innerWidth === 1440);
  await signInApp(win, email, password, who, outbox, land);
  if (land === true) await expect(win.getByRole('table', { name: 'Posts' }).getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  return { app, win };
}

/** Opens the palette with Ctrl+K and types `q`. */
async function ask(win: Page, q: string) {
  await win.keyboard.press('Control+k');
  await expect(palette(win)).toBeVisible();
  await expect(field(win)).toBeFocused();
  await field(win).fill(q);
}

/** Esc closes the palette (it falls away for 200 ms, then is gone). */
async function closePalette(win: Page) {
  await win.keyboard.press('Escape');
  await expect(palette(win)).toHaveCount(0);
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-palette'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Baraka Palette Owner', bio: BIO }, [PUB]);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server?.stop();
});

let win: Page;
let app: ElectronApplication;

test('owner: Ctrl+K, "team", Enter opens Team; arrows, no match, Esc returns focus, Search button, ? and themes', async () => {
  test.setTimeout(150_000);
  ({ app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner));

  // Esc gives the focus back to what had it
  const newPost = win.getByRole('button', { name: 'New post' });
  await newPost.focus();
  await ask(win, '');
  await expect(field(win)).toHaveAttribute('aria-expanded', 'true');
  const first = await field(win).getAttribute('aria-activedescendant');
  expect(first).toBeTruthy();
  await expect(options(win).first()).toHaveAttribute('aria-selected', 'true');
  await win.keyboard.press('ArrowDown');
  expect(await field(win).getAttribute('aria-activedescendant')).not.toBe(first);
  await win.keyboard.press('ArrowUp');
  await win.keyboard.press('ArrowUp'); // wraps to the last
  const n = await options(win).count();
  expect(n).toBeLessThanOrEqual(8);
  await expect(options(win).nth(n - 1)).toHaveAttribute('aria-selected', 'true');
  await win.keyboard.press('Escape');
  await expect(palette(win)).toHaveCount(0);
  await expect(newPost).toBeFocused();

  // no match, in plain words, and read out
  await ask(win, 'zzqx nothing');
  await expect(palette(win).getByText('No match.', { exact: true }).first()).toBeVisible();
  await expect(palette(win).getByRole('status')).toHaveText('No match.');
  await expect(field(win)).toHaveAttribute('aria-expanded', 'false');
  // Ctrl+K right after Esc (while it falls away): a fresh, empty palette
  await win.keyboard.press('Escape');
  await win.keyboard.press('Control+k');
  await expect(field(win)).toHaveValue('');
  await expect(field(win)).toBeFocused();
  await closePalette(win);

  // "team" + Enter opens Team
  await ask(win, 'team');
  await expect(options(win).first()).toHaveText(/Team/);
  await expect(palette(win).getByRole('status')).toHaveText(/^\d+ results?$/);
  await win.keyboard.press('Enter');
  await expect(win.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  await expect(palette(win)).toHaveCount(0);

  // the top bar's Search button opens it too
  await win.getByRole('button', { name: /^Search/ }).click();
  await expect(palette(win)).toBeVisible();
  await closePalette(win);

  // ? lists the shortcuts (outside a field); from the palette too
  await win.getByRole('heading', { name: 'Team', level: 1 }).focus();
  await win.keyboard.press('?');
  const help = win.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(help).toBeVisible();
  await expect(help.getByRole('row')).toHaveCount(16); // the header and fifteen shortcuts (the live editor added six)
  await expect(help.getByText('Ctrl+Shift+L')).toBeVisible();
  await expect(help.getByText('Ctrl+Shift+K')).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  await ask(win, 'keyboard');
  await win.keyboard.press('Enter');
  await expect(help).toBeVisible();
  await help.getByRole('button', { name: 'Close' }).click();

  // a theme command
  await ask(win, 'dark theme');
  await win.keyboard.press('Enter');
  await expect(win.locator('html')).toHaveAttribute('data-mode', 'dark');
  await expect.poll(() => win.evaluate(() => localStorage.getItem('mb-admin-theme'))).toBe('dark');
  await ask(win, 'system theme');
  await win.keyboard.press('Enter');
  await expect.poll(() => win.evaluate(() => localStorage.getItem('mb-admin-theme'))).toBe('system');
});

test('owner: a post title + Enter opens it in the editor; the editor keys come from the same table', async () => {
  test.setTimeout(150_000);
  await ask(win, 'internship tanzania');
  await expect(options(win).first()).toHaveText(/Internship in Tanzania/);
  await win.keyboard.press('Enter');
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByLabel('Title', { exact: true })).toHaveValue(/Internship in Tanzania/);

  // inside the text Ctrl+K is the link; Ctrl+Shift+K is the palette, and Esc puts the focus back in the text
  const body = win.getByRole('textbox', { name: 'Text', exact: true });
  await body.click();
  await win.keyboard.press('Control+End');
  await win.keyboard.press('Control+k');
  await expect(palette(win)).toHaveCount(0);
  await expect(body).toContainText('](');
  await win.keyboard.press('Control+z');
  await win.keyboard.press('Control+Shift+K');
  await expect(palette(win)).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(palette(win)).toHaveCount(0);
  expect(await win.evaluate(() => !!document.activeElement?.closest('.cm-editor'))).toBe(true);

  // Ctrl+Shift+P: preview on and off; Ctrl+S saves; F11 focus mode (no full screen), Esc leaves
  const preview = win.getByRole('button', { name: 'Preview', exact: true });
  await win.keyboard.press('Control+Shift+P');
  await expect(preview).toHaveAttribute('aria-pressed', 'true');
  await win.keyboard.press('Control+Shift+P');
  await expect(preview).toHaveAttribute('aria-pressed', 'false');
  await body.click();
  await win.keyboard.type(' A word.');
  await win.keyboard.press('Control+s');
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await win.keyboard.press('Escape'); // closes a word suggestion list, if typing opened one (Esc closes that first)
  await win.keyboard.press('F11');
  await expect(win.locator('.editor.focus')).toBeVisible();
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())).toBe(false);
  await win.keyboard.press('Escape');
  await expect(win.locator('.editor.focus')).toHaveCount(0);
  // the hint line under the toolbar names the palette's key inside the text
  await expect(win.locator('#body-hint')).toContainText('Ctrl+Shift+K command palette');

  // New post from the palette (the open editor saves and closes first); the owner leaves a draft
  await win.getByLabel('Title', { exact: true }).focus();
  await ask(win, 'new post');
  await win.keyboard.press('Enter');
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('Title', { exact: true }).fill(SECRET);
  await win.getByRole('textbox', { name: 'Text', exact: true }).click();
  await win.keyboard.type('A private draft.');
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('table', { name: 'Posts' }).getByRole('button', { name: SECRET, exact: true })).toBeVisible({ timeout: 20_000 });
  await ask(win, 'kifaru');
  await expect(options(win).first()).toHaveText(new RegExp(SECRET));
  await closePalette(win);
  await app.close();
});

test("publisher: no Team, Activity or readiness, and not the owner's draft", async () => {
  test.setTimeout(150_000);
  // a fresh sign-in stays on the Dashboard (the first page): the palette searches the one shared post list, so a post
  // is found by its title without opening Posts first
  const { app: a, win: w } = await start(PUB.email, PUB.password, team.members[PUB.email], 'dashboard');
  await ask(w, 'internship tanzania');
  await expect(options(w).first()).toHaveText(/Internship in Tanzania/, { timeout: 20_000 });
  await expect(palette(w).getByTestId('palette-note')).toHaveCount(0);
  await closePalette(w);
  for (const q of ['team', 'activity', 'readiness', 'adsense', 'kifaru']) {
    await ask(w, q);
    await expect(palette(w).getByText('No match.', { exact: true }).first(), q).toBeVisible();
    await closePalette(w);
  }
  await ask(w, '');
  const labels = await options(w).allInnerTexts();
  expect(labels.join('|')).not.toMatch(/Team|Activity|readiness/);
  await field(w).fill('posts');
  await expect(options(w).first()).toHaveText(/Posts/);
  await closePalette(w);
  await a.close();
});
