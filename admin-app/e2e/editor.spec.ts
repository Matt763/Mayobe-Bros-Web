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
import { signInApp, toPostsPage, dashboardHeading } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';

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
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
}

/** After a restart with the same profile folder: unlock a remembered session, or sign in again. */
async function backIn() {
  const st = await win.evaluate(() => (window as any).cms.state());
  if (st.signedIn) {
    await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible();
    await win.getByLabel('Password', { exact: true }).fill(PW);
    await win.getByRole('button', { name: 'Unlock' }).click();
    // a restarted app unlocks onto the default page, the Dashboard; then the test goes on in Posts
    await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
    await toPostsPage(win);
  } else {
    await signIn();
  }
}

const body = () => win.getByRole('textbox', { name: 'Text', exact: true });
const frame = () => win.locator('iframe[title="Preview of the article"]');
const preview = (): FrameLocator => win.frameLocator('iframe[title="Preview of the article"]');
const checks = () => win.getByRole('region', { name: 'Checks' });
const saveState = () => win.getByTestId('save-state');
// the formatting toolbar (Plan 1b Task 4: named "Formatting", it was "Insert") and the top bar's Preview button
const toolbar = () => win.getByRole('toolbar', { name: 'Formatting' });
const previewButton = () => win.getByRole('button', { name: 'Preview', exact: true });
// the Posts list's filter pills (Plan 1b Task 3: they replaced the "Show" select)
const showPill = (name: string) => win.getByRole('group', { name: 'Show' }).getByRole('button', { name, exact: true }).click();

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
  // newest first, and a live post's author (not in the site's data files) is a dash read as "Not listed" The first column is the row's checkbox (owner and admin).
  const dates = await list.locator('tbody tr td:nth-child(6)').allTextContents();
  expect(dates.length).toBeGreaterThan(5);
  expect([...dates].sort().reverse()).toEqual(dates);
  await expect(list.locator('tbody tr').first().locator('td').nth(4)).toHaveText(/^—\s*Not listed$/);
  await win.getByLabel('Search posts').fill('internship');
  await expect(list.getByRole('button', { name: /internship/i }).first()).toBeVisible();
  await win.getByLabel('Search posts').fill('necta-csee-results-2025');
  const row = list.getByRole('row').filter({ hasText: 'NECTA CSEE RESULTS 2025' });
  await expect(row.getByText('Read only')).toBeVisible();
  // read only: no edit, open or publish control. The one allowed button is the link to the post's numbers (Stats, B5)
  await expect(row.getByRole('button')).toHaveCount(1);
  await expect(row.getByRole('button', { name: /^Stats for / })).toHaveCount(1);
  await win.getByLabel('Search posts').fill('');
  await win.getByLabel('Category').selectOption('educational');
  await expect(win.getByLabel('Label')).toBeEnabled();
  await showPill('Drafts');
  await expect(win.getByText('No posts match.')).toBeVisible();
  await showPill('All');
  await win.getByLabel('Category').selectOption('');
  await shoot('posts');
});

// 2026-12-16, owner's bug report: "when I open posts and I have not edited anything it says that I have changed and takes
// the post to draft". Opening a published post used to make a server draft at once. Now the draft is made at the first
// change: opening and leaving leaves the post exactly as it was; the first typed character makes the draft.
test('opening a published post and leaving it untouched makes no draft; the first change makes one', async () => {
  test.setTimeout(180_000);
  type Row = { title: string; slug: string; status: string; draftId?: string };
  const rowOf = async (word: string): Promise<Row | undefined> => {
    const r = (await win.evaluate(() => (window as any).e2eCall('posts.list'))) as { ok: boolean; data: Row[] };
    expect(r.ok).toBe(true);
    return r.data.find((x) => x.title.toLowerCase().includes(word));
  };
  const before = await rowOf('internship');
  expect(before, 'a live post about internships exists in the local repository').toBeTruthy();
  expect(before!.status).toBe('live');
  const openIt = async () => {
    await win.getByLabel('Search posts').fill('internship');
    await win.getByRole('button', { name: before!.title, exact: true }).first().click();
    await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
    await expect(body()).toBeVisible();
  };

  // open it, type nothing, go back: nothing was made on the server
  await openIt();
  await expect(win.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
  // the menu's Posts brings the list back too (it did nothing while an editor was open)
  await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Posts', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  const afterOpen = await rowOf('internship');
  expect(afterOpen!.status, 'opening a post must not make it a draft').toBe('live');
  expect(afterOpen!.draftId).toBeUndefined();
  const view = (await win.evaluate((s) => (window as any).e2eCall('posts.get', { slug: s }), before!.slug)) as { ok: boolean; data: { draft: unknown } };
  expect(view.data.draft).toBeNull();

  // open it again and type: now there is a draft
  await openIt();
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.insertText(' Edited.');
  // at once, before the autosave: the menu saves first, then shows the list
  await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Posts', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  const afterEdit = await rowOf('internship');
  expect(afterEdit!.status).toBe('live+draft');
  expect(typeof afterEdit!.draftId).toBe('string');

  // leave the shared database as the next tests expect it: no draft of this post
  const db = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  db.prepare('DELETE FROM draft_versions WHERE draft_id IN (SELECT id FROM drafts WHERE live_slug = ?)').run(before!.slug);
  db.prepare('DELETE FROM drafts WHERE live_slug = ?').run(before!.slug);
  db.close();
  await win.getByLabel('Search posts').fill('');
});

test('a new post: the preview follows within 400 ms and the checks list "only N words"', async () => {
  // a new post left untouched leaves no empty draft behind
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await win.getByRole('button', { name: 'All posts' }).click();
  await showPill('Drafts');
  await expect(win.getByText('No posts match.')).toBeVisible();
  await showPill('All');
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  // the preview opens from the top bar (Plan 1b Task 4), side by side with the text
  await expect(frame()).toHaveCount(0);
  await previewButton().click();
  await expect(previewButton()).toHaveAttribute('aria-pressed', 'true');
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
  await toolbar().getByRole('button', { name: 'Paragraph style' }).click();
  await win.getByRole('menuitemradio', { name: 'Heading 3' }).click();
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

test('keyboard only: Ctrl+B and the toolbar bold a word; Hide panel keeps the fields; the preview drawer closes with Esc', async () => {
  test.setTimeout(120_000);
  // Ctrl+B on the word just typed
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\nMake this strong');
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await win.keyboard.press('Control+b');
  await expect(body()).toContainText('Make this **strong**');
  // the toolbar from the keyboard: one Tab stop before the text, the arrow keys inside it, Enter presses
  await win.keyboard.press('End');
  await win.keyboard.type(' and loud');
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await win.keyboard.press('Shift+Tab');
  expect(await win.evaluate(() => !!document.activeElement?.closest('[role="toolbar"]'))).toBe(true);
  await win.keyboard.press('Home');
  await expect(toolbar().getByRole('button', { name: 'Paragraph style' })).toBeFocused();
  await expect(toolbar().locator('button[tabindex="0"]')).toHaveCount(1);
  while (!(await toolbar().getByRole('button', { name: 'Bold' }).evaluate((b) => b === document.activeElement))) await win.keyboard.press('ArrowRight');
  await expect(toolbar().getByRole('button', { name: 'Bold' })).toHaveAttribute('title', 'Bold (Ctrl+B)');
  await win.keyboard.press('Enter');
  await expect(body()).toContainText('Make this **strong** and **loud**');
  await expect(body()).toBeFocused();
  await expect(preview().locator('.article-content strong').last()).toHaveText('loud', { timeout: 400 });

  // Ctrl+K in the text is the link and goes no further (the app-wide Ctrl+K of Task 5 never sees it); pressed
  // elsewhere it reaches the window untouched
  await win.evaluate(() => {
    (window as unknown as { seenK: string[] }).seenK = [];
    window.addEventListener('keydown', (e) => {
      if (e.key === 'k' && e.ctrlKey) (window as unknown as { seenK: string[] }).seenK.push(e.defaultPrevented ? 'handled' : 'free');
    });
  });
  await win.keyboard.press('End');
  await win.keyboard.press('Control+k');
  await expect(body()).toContainText('[link text](https://)');
  expect(await win.evaluate(() => (window as unknown as { seenK: string[] }).seenK)).toEqual([]);
  await win.getByLabel('Title', { exact: true }).focus();
  await win.keyboard.press('Control+k');
  // outside the text it reaches the window, where the app's palette takes it (Task 5); Esc gives the focus back
  expect(await win.evaluate(() => (window as unknown as { seenK: string[] }).seenK)).toEqual(['handled']);
  const palette = win.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expect(win.getByLabel('Title', { exact: true })).toBeFocused();
  // Plan 1b Task 9: another keyboard layout (Cyrillic: the K key prints a Cyrillic letter) still opens the palette by
  // the key's place; a held Ctrl+Backslash (key repeat) switches the panel once, the repeats do nothing
  const press = (init: { key: string; code: string; ctrlKey: boolean; repeat?: boolean }) =>
    win.getByLabel('Title', { exact: true }).evaluate((el, i) => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...i })), init);
  await press({ key: String.fromCharCode(0x43b), code: 'KeyK', ctrlKey: true });
  await expect(palette).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await press({ key: String.fromCharCode(92), code: 'Backslash', ctrlKey: true });
  await expect(win.locator('#side-panel')).toBeHidden();
  for (let i = 0; i < 3; i++) await press({ key: String.fromCharCode(92), code: 'Backslash', ctrlKey: true, repeat: true });
  await win.waitForTimeout(300);
  await expect(win.locator('#side-panel')).toBeHidden();
  await press({ key: String.fromCharCode(92), code: 'Backslash', ctrlKey: true });
  await expect(win.locator('#side-panel')).toBeVisible();
  await win.getByLabel('Title', { exact: true }).focus();

  // Hide panel, then Ctrl+\ brings it back with every field as it was
  await win.getByLabel('Excerpt').fill('Kept while the settings panel is folded away, word for word.');
  await win.getByRole('button', { name: 'Hide panel' }).click();
  await expect(win.locator('#side-panel')).toBeHidden();
  await expect(win.getByRole('button', { name: 'Show panel' })).toHaveAttribute('aria-expanded', 'false');
  await win.keyboard.press('Control+Backslash');
  await expect(win.locator('#side-panel')).toBeVisible();
  await expect(win.getByLabel('Excerpt')).toHaveValue('Kept while the settings panel is folded away, word for word.');
  await expect(win.getByLabel('Category')).toHaveValue('educational');
  await win.getByRole('button', { name: 'Hide panel' }).click();
  await win.getByRole('button', { name: 'Show panel' }).click();
  await expect(win.getByLabel('Excerpt')).toHaveValue('Kept while the settings panel is folded away, word for word.');
  // Ctrl+\ from inside the panel: the focus goes to the Show panel button, not to the page
  await win.getByLabel('Excerpt').focus();
  await win.keyboard.press('Control+Backslash');
  await expect(win.locator('#side-panel')).toBeHidden();
  await expect(win.getByRole('button', { name: 'Show panel' })).toBeFocused();
  // the state is remembered on this computer
  expect(await win.evaluate(() => localStorage.getItem('mb-admin-editor-panel'))).toBe('closed');
  await win.keyboard.press('Control+Backslash');
  await expect(win.locator('#side-panel')).toBeVisible();
  expect(await win.evaluate(() => localStorage.getItem('mb-admin-editor-panel'))).toBe('open');

  // "N of M checks passed" opens the Checks card
  await win.getByRole('button', { name: /^\d+ of \d+ checks passed$/ }).click();
  await expect(win.getByRole('heading', { name: 'Checks', level: 2 })).toBeFocused();

  // the drawer: over the editor, the same sandbox, Escape closes it and gives the focus back to Preview. The width,
  // the colours and the scroll place come along, and the focus stays on the place buttons
  await win.getByRole('group', { name: 'Preview width' }).getByRole('button', { name: 'Phone' }).click();
  await frame().evaluate((f) => (f as HTMLIFrameElement).contentWindow!.scrollTo({ top: 300, behavior: 'instant' }));
  await win.getByRole('group', { name: 'Preview place' }).getByRole('button', { name: 'Drawer' }).click();
  const drawer = win.getByRole('dialog', { name: 'Preview' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Drawer' })).toBeFocused();
  await expect(drawer.locator('iframe[title="Preview of the article"]')).toHaveAttribute('data-width', 'phone');
  await expect.poll(() => drawer.locator('iframe').evaluate((f) => (f as HTMLIFrameElement).contentWindow!.scrollY)).toBe(300);
  await drawer.getByRole('group', { name: 'Preview width' }).getByRole('button', { name: 'Desktop' }).click();
  await expect(drawer.locator('iframe[title="Preview of the article"]')).toHaveAttribute('sandbox', 'allow-same-origin');
  expect(await frame().getAttribute('sandbox')).not.toContain('allow-scripts');
  await expect(preview().locator('h1.hero-title')).toHaveText('Habari za leo');
  await shoot('editor-drawer');
  await win.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(previewButton()).toBeFocused();
  await expect(previewButton()).toHaveAttribute('aria-pressed', 'false');
  // back to side by side
  await previewButton().click();
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Side by side' }).click();
  await expect(drawer).toHaveCount(0);
  await expect(frame()).toBeVisible();
  await expect(win.getByRole('group', { name: 'Preview place' }).getByRole('button', { name: 'Side by side' })).toBeFocused();
  expect(await frame().getAttribute('sandbox')).not.toContain('allow-scripts');
  await expect(saveState()).toHaveText('Saved', { timeout: 10_000 });
});

test('Link to a post with the keyboard; a link to no published post is a warning; the share pack copies the tracked text', async () => {
  test.setTimeout(180_000);
  const clip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  // Ctrl+Shift+L in the text: the dialog, focus in its search field, related posts first (the draft is "educational")
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\nRead also ');
  await win.keyboard.press('Control+Shift+L');
  const dlg = win.getByRole('dialog', { name: 'Link to a post' });
  await expect(dlg).toBeVisible();
  const search = dlg.getByRole('combobox', { name: 'Search published posts' });
  await expect(search).toBeFocused();
  await expect(dlg.getByRole('group', { name: 'Related posts' })).toBeVisible();
  // Tab stays in the dialog
  await win.keyboard.press('Tab');
  await expect(search).toBeFocused();
  // no match, in plain words
  await search.fill('zzqx nothing here');
  await expect(dlg.getByText('No published post matches. Try other words.')).toBeVisible();
  await search.fill('internship');
  const opts = dlg.getByRole('option');
  await expect(opts.first()).toHaveAttribute('aria-selected', 'true');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('ArrowUp');
  await expect(opts.first()).toHaveAttribute('aria-selected', 'true');
  await expect(search).toHaveAttribute('aria-activedescendant', (await opts.first().getAttribute('id'))!);
  const title = (await opts.first().locator('.label').textContent())!.trim();
  const path = (await opts.first().locator('.path').textContent())!.trim();
  expect(path).toMatch(/^\/post\/[a-z0-9-]+\/([a-z0-9-]+\/)?[a-z0-9-]+\/$/); // root-relative, as the site's own posts link
  await win.keyboard.press('Enter');
  await expect(dlg).toHaveCount(0);
  await expect(body()).toBeFocused();
  await expect(body()).toContainText(`Read also [${title}](${path})`);
  // ... and the preview shows it as a link
  await expect(preview().locator('.article-content a', { hasText: title }).first()).toBeVisible({ timeout: 1000 });

  // selected words become the link's text; the toolbar button opens the same dialog
  await win.keyboard.type(' and the timetable guide');
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await toolbar().getByRole('button', { name: 'Link to a post' }).click();
  await expect(dlg).toBeVisible();
  await expect(search).toBeFocused();
  const firstPath = (await dlg.getByRole('option').first().locator('.path').textContent())!.trim();
  await win.keyboard.press('Enter');
  await expect(body()).toContainText(`and the [timetable guide](${firstPath})`);
  // an insertion right after typing is its own undo step: Ctrl+Z takes back the link only, Ctrl+Y redoes it
  await win.keyboard.type(' see ');
  await win.keyboard.press('Control+Shift+L');
  await expect(dlg).toBeVisible();
  const undoPath = (await dlg.getByRole('option').first().locator('.path').textContent())!.trim();
  await win.keyboard.press('Enter');
  await expect(body()).toContainText(`see [`);
  await win.keyboard.press('Control+z');
  await expect(body()).not.toContainText(`see [`);
  await expect(body()).toContainText(`(${firstPath}) see`);
  await win.keyboard.press('Control+y');
  await expect(body()).toContainText(`see [`);
  expect(await body().textContent()).toContain(`](${undoPath})`);
  // a selection over two lines is refused with a short note; nothing changes
  await win.keyboard.type('\nA second line');
  const before = await body().textContent();
  await win.keyboard.press('Shift+ArrowUp');
  await win.keyboard.press('Control+Shift+L');
  await expect(win.getByText('Select words on one line to make them a link.').first()).toBeVisible();
  await expect(dlg).toHaveCount(0);
  expect(await body().textContent()).toBe(before);
  await win.keyboard.press('Control+End');
  // Esc closes it and the text has the focus again
  await win.keyboard.press('Control+Shift+L');
  await expect(dlg).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await expect(body()).toBeFocused();
  // the shortcut is in the help list (read from the one table)
  await win.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await win.keyboard.press('?');
  const help = win.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(help.getByText('Ctrl+Shift+L', { exact: true })).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(help).toHaveCount(0);

  // an internal link to no published post: a warning in the Checks card that moves the cursor to its line
  await body().click();
  await win.keyboard.press('Control+End');
  // the short form of a labelled post and the all-articles listing are addresses the site serves: no warning
  const shortForm = firstPath.replace(/^(\/post\/[^/]+\/)[^/]+\/([^/]+\/)$/, '$1$2');
  expect(shortForm).not.toBe(firstPath);
  await win.keyboard.type(`\n\nAlso [short](${shortForm}) and [all articles](/post/) and [page two](/post/page/2/).`);
  await win.keyboard.type('\n\nSee [gone](/post/x/y/missing/) and [elsewhere](https://example.com).');
  const linkWarn = checks().getByRole('button', { name: /This address does not match a published post\. Check it\. \/post\/x\/y\/missing\// });
  await expect(linkWarn).toHaveCount(1);
  await expect(checks().getByRole('heading', { name: 'Links to posts' })).toBeVisible();
  await expect(checks().getByRole('button', { name: /example\.com/ })).toHaveCount(0);
  await expect(checks().getByRole('button', { name: new RegExp(path.replace(/[/.]/g, '\\$&')) })).toHaveCount(0);
  await expect(checks().getByRole('button', { name: /does not match/ })).toHaveCount(1); // not the short form, not /post/
  await shoot('editor-links-warning');
  await win.getByLabel('Title', { exact: true }).focus();
  await linkWarn.click();
  await expect(body()).toBeFocused();
  expect(await win.evaluate(() => getSelection()?.toString() ?? '')).toContain('/post/x/y/missing/');
  await expect(saveState()).toHaveText('Saved', { timeout: 10_000 });

  // a draft that was never published has no share pack
  await expect(win.getByRole('heading', { name: 'Share pack' })).toHaveCount(0);

  // a published row's Share pack: copy the WhatsApp text, "Copied.", Esc gives the focus back to the row's button
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await win.getByLabel('Search posts').fill('internship');
  const shareBtn = win.getByRole('button', { name: /^Share pack for .*internship/i }).first();
  await shareBtn.click();
  const pack = win.getByRole('dialog', { name: 'Share pack' });
  await expect(pack.getByTestId('share-whatsapp')).toBeVisible({ timeout: 15_000 });
  await expect(pack.getByTestId('share-source')).toHaveText('Uses the title and excerpt of the live page.');
  const shown = (await pack.getByTestId('share-whatsapp').textContent())!;
  const [, excerpt, link] = shown.split('\n\n');
  expect([...excerpt].length).toBeLessThanOrEqual(93);
  expect(link).toMatch(/^https:\/\/mayobebros\.com\/post\/.+\/\?utm_source=whatsapp&utm_medium=social&utm_campaign=[a-z0-9-]+$/);
  await expect(pack.getByRole('img', { name: /^Link-preview picture for / }).or(pack.getByText('Not on the site yet. The next build draws it.'))).toBeVisible();
  await expect(pack.getByRole('link', { name: 'Open picture' })).toHaveAttribute('href', /^https:\/\/mayobebros\.com\/assets\/share\/post-[a-z0-9-]+\.jpg$/);
  await pack.getByRole('button', { name: 'Copy WhatsApp text' }).click();
  await expect(win.getByText('Copied.', { exact: true }).first()).toBeVisible();
  expect(await clip()).toBe(shown);
  await shoot('posts-share-pack');
  await win.keyboard.press('Escape');
  await expect(pack).toHaveCount(0);
  await expect(shareBtn).toBeFocused();

  // the same pack in the right panel of a published post, Facebook this time
  await win.getByRole('table', { name: 'Posts' }).locator('button.t-btn', { hasText: /internship/i }).first().click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
  const card = win.locator('#side-panel');
  await expect(card.getByRole('heading', { name: 'Share pack', level: 2 })).toBeVisible();
  await expect(card.getByTestId('share-source')).toHaveText('Uses the title and excerpt in the editor. The live page shows the published ones until you publish.');
  await card.getByRole('button', { name: 'Copy Facebook text' }).click();
  await expect(win.getByText('Copied.', { exact: true }).first()).toBeVisible();
  expect(await clip()).toMatch(/\?utm_source=facebook&utm_medium=social&utm_campaign=[a-z0-9-]+$/);
  await card.getByRole('heading', { name: 'Share pack', level: 2 }).scrollIntoViewIfNeeded();
  await shoot('editor-share-pack');
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await openDraft('Habari za leo');
});

test('text typed just before the app closes comes back after a restart (Review Focus 3)', async () => {
  test.setTimeout(180_000);
  await body().click();
  await win.keyboard.press('Control+End');
  // a long text, so the restore has to scroll down to the change and the notice at the top would leave the view
  // without being pinned
  const filler = Array.from({ length: 60 }, (_, i) => `Filler paragraph ${i + 1} so the post runs well past one screen.`).join('\n\n');
  await win.keyboard.insertText(`\n\n${filler}`);
  await expect(saveState()).toHaveText('Saved', { timeout: 10_000 });
  await win.keyboard.type('\n\nTyped just before closing.');
  await expect(saveState()).not.toHaveText('Saved');
  await app.close(); // well inside the 3 s before the save
  app = await launch(dir, server.url);
  win = await app.firstWindow();
  await backIn();
  await openDraft('Habari za leo');
  await expect(win.getByText('Restored text that was not saved yet.')).toBeVisible();
  // the restore scrolls the text to the change; the notice stays in sight under the top bar (Plan 1b Task 9)
  await expect(win.getByText('Typed just before closing.')).toBeInViewport();
  // the page really scrolled (without the pin the notice would be out of sight now)
  expect(await win.evaluate(() => Math.max(document.scrollingElement?.scrollTop ?? 0, ...[...document.querySelectorAll('main, .page, .editor')].map((e) => e.scrollTop)))).toBeGreaterThan(300);
  await expect(win.getByText('Restored text that was not saved yet.')).toBeInViewport({ ratio: 1 });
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
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await expect(win.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled(); // nothing to save yet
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
