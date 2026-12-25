// Publishing end to end, on this spec's OWN dev server (its own owner and code-email budget: 1 helper accept +
// 1 sign-in = 2 of 5 an hour). The fake GitHub inside the dev server is driven through its dev-only controls
// (cms-worker/dev.mjs /__dev/github/*: another push to the post file, deploy runs, the live build.json).
//
// The owner writes a full post (1,300 words with the three required sections) with a cover, publishes it with a
// reason for the warnings: the fake GitHub holds ONE commit with the post file (its front matter = what was typed) and
// the cover; the build status follows the fake runs to Live and offers "View on the site". Then the same post is
// edited while someone else changes the live file: the conflict view shows both versions; "Use my version" publishes
// the draft over it; another conflict is resolved with "Start again from the live version". Last, Unpublish writes
// draft: true and Delete removes a post file. Screenshots (light and dark) go to E2E_SHOTS when set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';
import { parseFrontMatter } from '../site/scripts/lib/frontmatter.mjs';

test.describe.configure({ mode: 'serial' });

const PW = 'copper-heron-violet-93';
const NAME = 'Publish Spec Owner';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;
const TITLE = 'How to plan a week of revision before the exams';
const SLUG = 'how-to-plan-a-week-of-revision-before-the-exams';
const EXCERPT = 'A simple plan for one week of revision before the national exams: what to study each day, how to rest, and how to check your progress.';
const TAGS = ['study tips', 'revision', 'exams'];
const ALT = 'A desk with an open notebook, a pencil and a weekly study timetable';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;
let files = '';

// ~1,300 words: plain sentences in sections, the three required ones last, a source link
function fixture(): string {
  const s = [
    'Pick one subject for each morning and write it on your plan.',
    'Read your notes for thirty minutes, then close the book and write what you remember.',
    'Check the answers against your notes and mark what you missed.',
    'Take a short walk and drink some water before the next block.',
    'Ask a friend or a teacher about any topic that still feels hard.',
    'Use old exam papers to see how questions are asked.',
  ].join(' ');
  const part = s;
  // one phrase the build warns about (AI-sounding), so publishing needs a reason
  const out: string[] = ['This guide will delve into one week of revision.\n'];
  for (const h of ['Make a simple plan', 'Study in short blocks', 'Practise with past papers', 'Rest and sleep well', 'Check your progress']) {
    out.push(`## ${h}\n\n${part}\n\n${part}\n\n${part}\n`);
  }
  out.push(`## Common questions\n\n### How many hours a day should I study?\n\n${part}\n\n${part}\n`);
  out.push(`## What to do next\n\n${part}\n`);
  out.push('## Sources and further reading\n\n- [National Examinations Council of Tanzania](https://www.necta.go.tz/)\n');
  return out.join('\n');
}

async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}
/** Holds (true) or lets go (false) every publish request in the main process, by wrapping net.fetch, which the API
 * client looks up on each call. */
async function holdPublish(on: boolean) {
  await app.evaluate(({ net }, hold) => {
    const g = globalThis as unknown as { __mbFetch?: typeof net.fetch; __mbRelease?: () => void; __mbHold?: Promise<void> };
    if (hold) {
      g.__mbFetch = net.fetch.bind(net);
      g.__mbHold = new Promise<void>((r) => (g.__mbRelease = r));
      const orig = g.__mbFetch;
      net.fetch = (async (url: string, init?: RequestInit) => {
        if (String(url).includes('/publish')) await g.__mbHold;
        return orig(url, init);
      }) as typeof net.fetch;
    } else {
      g.__mbRelease?.();
      if (g.__mbFetch) net.fetch = g.__mbFetch;
    }
  }, on);
}
const commits = async () => (await dev('/__dev/github/commits')).commits as { headline: string; body: string; additions: { path: string; text?: string; bytes: number }[]; deletions: string[] }[];
const fileOf = (c: { additions: { path: string; text?: string }[] }, path: string) => c.additions.find((a) => a.path === path)?.text ?? '';

async function shoot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(400);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function signIn() {
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
}

/** A JPEG made by the app's own renderer (canvas), for the stubbed file dialog. */
async function makeJpeg(name: string, w: number, h: number): Promise<string> {
  const b64 = await win.evaluate(async ({ w, h }) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0b1a3a');
    grad.addColorStop(1, '#f2b134');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffffff';
    g.fillRect(w * 0.2, h * 0.25, w * 0.6, h * 0.5);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }, { w, h });
  const path = join(files, name);
  writeFileSync(path, Buffer.from(b64, 'base64'));
  return path;
}

const body = () => win.getByRole('textbox', { name: 'Text', exact: true });
const cover = () => win.getByRole('group', { name: 'Cover picture' });
const dialog = () => win.getByRole('dialog', { name: `Publish “${TITLE}”?` });
const build = () => win.getByTestId('build-status');
const buildLine = () => win.getByTestId('build-line');

// A post published a moment ago is listed under its slug until the site's own search index (data/search.json) is rebuilt.
async function openPost(title: string) {
  await win.getByLabel('Search posts').fill(title);
  await win.getByRole('button', { name: title, exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
  await expect(win.getByTestId('save-state')).toBeAttached();
}

async function typeAtEnd(text: string) {
  await body().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.insertText(text);
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-publish'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: NAME, bio: BIO });
  files = join(process.env.E2E_DIR!, 'publish-files');
  mkdirSync(files, { recursive: true });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('a full post with a cover publishes as one commit; the build status follows the runs to Live', async () => {
  test.setTimeout(240_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signIn();
  // the owner may unpublish and delete
  await expect(win.getByRole('button', { name: /^More actions for / }).first()).toBeVisible({ timeout: 20_000 });

  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  // nothing typed yet: nothing to publish
  await expect(win.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await win.getByLabel('Title', { exact: true }).fill(TITLE);
  await expect(win.getByLabel('Slug')).toHaveValue(SLUG);
  await win.getByLabel('Category').selectOption('educational');
  await win.getByLabel('Label').selectOption('study-tips');
  for (const t of TAGS) {
    await win.getByRole('combobox', { name: 'Tags' }).fill(t);
    await win.getByRole('combobox', { name: 'Tags' }).press('Enter');
  }
  await win.getByLabel('Excerpt').fill(EXCERPT);
  await body().click();
  await win.keyboard.insertText(fixture());

  await app.evaluate(({ dialog }, p) => {
    (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, await makeJpeg('cover.jpg', 1800, 1200));
  await cover().getByRole('button', { name: 'Choose a picture' }).click();
  await expect(win.getByTestId('picture-result-cover')).toContainText('1400 x 933 px', { timeout: 20_000 });
  await cover().getByLabel('Alt text').fill(ALT);
  await cover().getByLabel('I made this picture').check();
  await cover().getByRole('button', { name: 'Upload picture' }).click();
  await expect(cover().getByLabel('Cover picture file')).toHaveValue(`assets/posts/${SLUG}.webp`, { timeout: 20_000 });
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });

  // the dialog: no errors, the warnings listed, a reason needed before Publish goes through
  await win.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(dialog()).toBeVisible();
  await expect(dialog().getByRole('heading', { name: 'Errors (the build would stop)' })).toHaveCount(0);
  await expect(dialog().getByRole('heading', { name: 'Warnings' })).toBeVisible();
  const reason = dialog().getByLabel('Reason for publishing with warnings');
  await expect(reason).toBeFocused();
  await reason.fill('short');
  await expect(dialog().getByText('5 of at least 10 characters')).toBeVisible();
  await dialog().getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(dialog().getByText('Reason needs at least 10 characters.').first()).toBeVisible();
  await expect(reason).toBeFocused();
  await reason.fill('The plan is short on purpose; checked by the editor.');
  await shoot('publish-dialog-warnings');
  // the dialog's colours, drawn, in light and dark, for this owner and as an admin draws it (Plan 1b Task 9; publishers
  // have no Publish)
  await checkContrast(win, 'dialog[open]', 'Publish dialog, warnings and a reason', { roles: ['admin'] });
  await reason.focus();
  // Tab stays inside the dialog
  for (let i = 0; i < 12; i++) await win.keyboard.press('Tab');
  expect(await win.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
  // While the publish is on its way the dialog cannot be dismissed: the request is held in the main process, then Escape
  // is pressed twice (Chromium lets the second Escape close a dialog whose first cancel was prevented: the close event
  // must not end it either). The dialog stays, still busy, and the result arrives in it.
  await holdPublish(true);
  await dialog().getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(dialog().getByRole('button', { name: 'Publishing', exact: true })).toBeDisabled();
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
  await win.waitForTimeout(300);
  await expect(dialog()).toBeVisible();
  await expect(dialog().getByRole('button', { name: 'Publishing', exact: true })).toBeDisabled();
  await holdPublish(false);

  await expect(build()).toBeVisible({ timeout: 20_000 });
  await expect(build().getByRole('heading', { name: `Publishing “${TITLE}”` })).toBeFocused();
  await expect(buildLine()).toHaveText('Building...');
  await expect(win.getByTestId('build-eta')).toHaveText(/^Live in about \d+ minutes?\.$/);
  await checkContrast(win, '[data-testid="build-status"]', 'Build status, building', { roles: ['admin'] });

  // ONE commit: the post file (front matter as typed) and the cover
  const list = await commits();
  expect(list).toHaveLength(1);
  const c = list[0];
  expect(c.headline).toBe(`Publish: ${TITLE}`);
  expect(c.body).toContain(`Published-by: ${NAME} (owner)`);
  expect(c.body).toContain('Reason: The plan is short on purpose; checked by the editor.');
  // this owner is a new author on the site: the same commit adds their entry to site.config.json
  expect(c.additions.map((a) => a.path).sort()).toEqual([`assets/posts/${SLUG}.webp`, `content/posts/${SLUG}.md`, 'site.config.json']);
  expect(JSON.parse(fileOf(c, 'site.config.json')).authors.map((a: { name: string }) => a.name)).toContain(NAME);
  expect(c.deletions).toEqual([]);
  const { data, body: text } = parseFrontMatter(fileOf(c, `content/posts/${SLUG}.md`));
  expect(data).toMatchObject({ title: TITLE, category: 'educational', label: 'study-tips', excerpt: EXCERPT, tags: TAGS, image: `assets/posts/${SLUG}.webp`, imageAlt: ALT, author: NAME });
  expect(text).toContain('## Sources and further reading');
  // the reason is in the activity log
  const db = new DatabaseSync(join(server.dataDir, 'cms.sqlite'), { readOnly: true });
  const audit = db.prepare("SELECT detail_json FROM audit WHERE action = 'post.published'").all() as { detail_json: string }[];
  db.close();
  expect(JSON.parse(audit[0].detail_json).reason).toBe('The plan is short on purpose; checked by the editor.');
  // the copy on this computer is gone
  expect(await win.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mb-admin-draft-')))).toEqual([]);

  // the fake runs: building -> putting it live -> live
  const head = (await dev('/__dev/github/commits')).head;
  await dev('/__dev/github/run', { sha: head, state: 'in_progress' });
  await expect(buildLine()).toHaveText('Building...');
  await dev('/__dev/github/run', { sha: head, state: 'success' });
  await expect(buildLine()).toHaveText('Putting it live...', { timeout: 15_000 });
  await expect(build().locator('li[aria-current="step"]')).toContainText('Putting it live...');
  await dev('/__dev/github/live', { sha: head });
  await expect(buildLine()).toHaveText('Live', { timeout: 15_000 });
  const view = build().getByRole('link', { name: 'View on the site' });
  await expect(view).toHaveAttribute('href', `https://mayobebros.com/post/educational/study-tips/${SLUG}/`);
  await expect(build().getByText('Readers who opened the page in the last 10 minutes may see the old version for a short while.')).toBeVisible();
  await expect(win.getByTestId('build-eta')).toHaveCount(0);
  await checkContrast(win, '[data-testid="build-status"]', 'Build status, live', { roles: ['admin'] });
  await shoot('build-status-live');
});

test('the live file changed after the edit began: the conflict view, then "Use my version" publishes the draft', async () => {
  test.setTimeout(180_000);
  await win.getByRole('button', { name: 'All posts' }).click();
  await openPost(SLUG);
  await typeAtEnd('\n\nA line added in the app.');
  const live = fileOf((await commits())[0], `content/posts/${SLUG}.md`);
  await dev('/__dev/github/move-head', { files: { [`content/posts/${SLUG}.md`]: live.replace('## What to do next', 'A line Claude added on GitHub.\n\n## What to do next') } });

  await win.getByRole('button', { name: 'Update', exact: true }).click();
  await dialog().getByLabel('Reason for publishing with warnings').fill('Adding one line to the plan.');
  await dialog().getByRole('button', { name: 'Publish', exact: true }).click();
  const view = win.getByTestId('conflict-view');
  await expect(view).toBeVisible({ timeout: 20_000 });
  await expect(view.getByRole('heading', { name: 'The published post changed after this draft started' })).toBeFocused();
  const diff = view.getByRole('table', { name: 'Text, line by line' });
  await expect(diff.getByRole('cell', { name: 'Only in the live version: A line Claude added on GitHub.' })).toBeVisible();
  await expect(diff.getByRole('cell', { name: 'Only in your draft: A line added in the app.' })).toBeVisible();
  // only the text changed: the Fields table shows only when a field differs (Plan 1b Task 3, Task 18 minor M2)
  await expect(view.getByRole('table', { name: 'Fields' })).toHaveCount(0);
  await expect(view).toContainText('No field differs');
  expect((await commits()).length).toBe(1);
  await checkContrast(win, '[data-testid="conflict-view"]', 'Conflict view', { roles: ['admin'] });
  await shoot('conflict-view');

  await view.getByRole('button', { name: 'Use my version' }).click();
  await expect(build()).toBeVisible({ timeout: 20_000 });
  const list = await commits();
  expect(list).toHaveLength(2);
  const md = fileOf(list[1], `content/posts/${SLUG}.md`);
  expect(md).toContain('A line added in the app.');
  expect(md).not.toContain('A line Claude added on GitHub.');
  expect(list[1].additions.map((a) => a.path)).toEqual([`content/posts/${SLUG}.md`]);
});

test('somebody publishes while a post is open here: the first save asks, and their text is not written over', async () => {
  test.setTimeout(180_000);
  const path = `content/posts/${SLUG}.md`;
  const live = fileOf((await commits())[1], path);
  const theirs = live.replace('## What to do next', 'A line another person published.\n\n## What to do next');
  const noDraft = () => {
    const db = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
    db.prepare('DELETE FROM draft_versions WHERE draft_id IN (SELECT id FROM drafts WHERE live_slug = ?)').run(SLUG);
    db.prepare('DELETE FROM drafts WHERE live_slug = ?').run(SLUG);
    db.close();
  };
  const asks = win.getByText('A newer version was saved on another computer.');
  const type = async (text: string) => {
    await body().click();
    await win.keyboard.press('Control+End');
    await win.keyboard.insertText(text);
  };
  const toList = async () => {
    await win.getByRole('button', { name: 'All posts' }).click();
    await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  };
  await win.getByRole('button', { name: 'All posts' }).click();
  await openPost(SLUG);
  await dev('/__dev/github/move-head', { files: { [path]: theirs } });
  await type('\n\nMy line on the old text.');
  await expect(asks).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('button', { name: 'Update', exact: true })).toBeDisabled();
  await win.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(asks).toHaveCount(0);
  await expect(body()).not.toContainText('My line on the old text.');
  // the draft holds their text, untouched: the server does not call that a change, so none is listed
  expect(await win.evaluate((s) => (window as any).e2eCall('posts.get', { slug: s }).then((r: any) => [r.data.draft, r.data.live.body.includes('A line another person published.')]), SLUG)).toEqual([null, true]);
  await toList();
  noDraft();

  // the same with text written while the server was out of reach, and the post changed before it was opened again
  await openPost(SLUG);
  await dev('/__dev/fail', { path: '/v1/sites/mayobe/drafts', count: 20 });
  await type('\n\nMy line written offline.');
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await dev('/__dev/fail', { path: '/v1/sites/mayobe/drafts', count: 0 });
  await dev('/__dev/github/move-head', { files: { [path]: theirs.replace('another person published', 'another person published today') } });
  await openPost(SLUG);
  await expect(asks).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('button', { name: 'Update', exact: true })).toBeDisabled();
  await win.getByRole('button', { name: 'Keep mine' }).click();
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 20_000 });
  expect(await win.evaluate((s) => (window as any).e2eCall('posts.get', { slug: s }).then((r: any) => r.data.draft.body), SLUG)).toContain('My line written offline.');
  expect((await commits()).length).toBe(2);
  await toList();
  noDraft();
  await dev('/__dev/github/move-head', { files: { [path]: live } });
  await openPost(SLUG);
});

test('another conflict: "Start again from the live version" asks, then the draft holds the live text', async () => {
  test.setTimeout(180_000);
  await win.getByRole('button', { name: 'All posts' }).click();
  await openPost(SLUG);
  await typeAtEnd('\n\nMy second change.');
  const live = fileOf((await commits())[1], `content/posts/${SLUG}.md`);
  await dev('/__dev/github/move-head', { files: { [`content/posts/${SLUG}.md`]: live.replace('A line added in the app.', 'A line rewritten on GitHub.').replace(EXCERPT, EXCERPT.replace('A simple plan', 'A short plan')) } });
  await win.getByRole('button', { name: 'Update', exact: true }).click();
  await dialog().getByLabel('Reason for publishing with warnings').fill('A second small change.');
  await dialog().getByRole('button', { name: 'Publish', exact: true }).click();
  const view = win.getByTestId('conflict-view');
  await expect(view).toBeVisible({ timeout: 20_000 });
  // a field differs this time: the Fields table shows, the changed row flagged
  const fields = view.getByRole('table', { name: 'Fields' });
  await expect(fields.getByRole('row', { name: /^Excerpt\s*Differs/ })).toBeVisible();
  await expect(view).toContainText('1 field differs');

  await view.getByRole('button', { name: 'Start again from the live version' }).click();
  const ask = win.getByRole('dialog', { name: 'Start again from the live version?' });
  await expect(ask).toContainText('Your changes in this draft will be replaced.');
  await ask.getByRole('button', { name: 'Replace my changes' }).click();
  await expect(view).toHaveCount(0);
  await expect(win.getByText('The draft now holds the live version.')).toBeVisible();
  await expect(body()).toContainText('A line rewritten on GitHub.');
  await expect(body()).not.toContainText('My second change.');
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  expect((await commits()).length).toBe(2);
  await win.getByRole('button', { name: 'All posts' }).click();
});

test('Unpublish writes draft: true; Delete removes the post file; both ask first, naming the post', async () => {
  test.setTimeout(180_000);
  await win.getByLabel('Search posts').fill(SLUG);
  await win.getByRole('button', { name: `More actions for ${SLUG}` }).click();
  await win.getByRole('button', { name: `Unpublish ${SLUG}` }).click();
  const ask = win.getByRole('dialog', { name: `Unpublish “${SLUG}”?` });
  await expect(ask).toContainText('It goes back to a draft and leaves the site.');
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await ask.getByRole('button', { name: 'Unpublish' }).click();
  await expect(build().getByRole('heading', { name: `Unpublishing “${SLUG}”` })).toBeVisible({ timeout: 20_000 });
  let list = await commits();
  expect(list).toHaveLength(3);
  expect(list[2].headline).toBe(`Unpublish: ${TITLE}`);
  expect((parseFrontMatter(fileOf(list[2], `content/posts/${SLUG}.md`)).data as { draft?: unknown }).draft).toBe(true);
  await win.getByRole('button', { name: 'All posts' }).click();

  const other = 'AFCON 2027 in Tanzania: Dates, Venues and What Is Confirmed';
  await win.getByLabel('Search posts').fill('AFCON 2027');
  await win.getByRole('button', { name: `More actions for ${other}` }).click();
  await win.getByRole('button', { name: `Delete ${other}` }).click();
  const del = win.getByRole('dialog', { name: `Delete “${other}”?` });
  await expect(del).toContainText('This removes the post file from the site.');
  await del.getByRole('button', { name: 'Cancel' }).click();
  expect((await commits()).length).toBe(3);
  await win.getByRole('button', { name: `More actions for ${other}` }).click();
  await win.getByRole('button', { name: `Delete ${other}` }).click();
  await del.getByRole('button', { name: 'Delete' }).click();
  await expect(build().getByRole('heading', { name: `Deleting “${other}”` })).toBeVisible({ timeout: 20_000 });
  list = await commits();
  expect(list).toHaveLength(4);
  expect(list[3].deletions).toContain('content/posts/afcon-2027-tanzania-what-is-confirmed.md');
  const head = (await dev('/__dev/github/commits')).head;
  await dev('/__dev/github/live', { sha: head });
  await expect(buildLine()).toHaveText('Live', { timeout: 15_000 });
  await expect(build().getByRole('link', { name: 'View on the site' })).toHaveCount(0);
});

test('the post was deleted while it was being edited: the conflict view offers "Publish as a new post", which asks, then puts the draft out at the same slug', async () => {
  test.setTimeout(180_000);
  await win.getByRole('button', { name: 'All posts' }).click();
  const title = 'Ajira Portal: How to Apply for Public Service Jobs Step by Step';
  const slug = 'ajira-portal-how-to-apply-public-service-jobs';
  await win.getByLabel('Search posts').fill('Ajira Portal');
  await win.getByRole('button', { name: title, exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible();
  // the server now refuses a named author who is not on the team (hardening 2026-12-14): this fixture post names someone else
  await win.getByLabel('Author', { exact: true }).selectOption({ label: NAME });
  await typeAtEnd('\n\nA line added before the post was deleted.');
  await dev('/__dev/github/move-head', { files: { [`content/posts/${slug}.md`]: null } });
  const before = (await commits()).length;

  await win.getByRole('button', { name: 'Update', exact: true }).click();
  const pd = win.getByRole('dialog', { name: `Publish “${title}”?` });
  await expect(pd).toBeVisible();
  const why = pd.getByLabel('Reason for publishing with warnings');
  if (await why.count()) await why.fill('Putting the edited guide back.');
  await pd.getByRole('button', { name: 'Publish', exact: true }).click();
  const view = win.getByTestId('conflict-view');
  await expect(view).toBeVisible({ timeout: 20_000 });
  await expect(view).toContainText('The published post was removed from the site after this draft started.');
  expect((await commits()).length).toBe(before);

  await view.getByRole('button', { name: 'Publish as a new post' }).click();
  const ask = win.getByRole('dialog', { name: `Publish “${title}” as a new post?` });
  await expect(ask).toContainText('It goes back on the site at its old address, with the text of this draft.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(view).toBeVisible();
  expect((await commits()).length).toBe(before);
  await view.getByRole('button', { name: 'Publish as a new post' }).click();
  await ask.getByRole('button', { name: 'Publish as a new post' }).click();
  await expect(build()).toBeVisible({ timeout: 20_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  expect(fileOf(list[before], `content/posts/${slug}.md`)).toContain('A line added before the post was deleted.');
});

test('the draft was saved elsewhere after this editor read it: nothing is published, the banner says so, Reload keeps the text and Put my text back restores it', async () => {
  test.setTimeout(180_000);
  await win.getByRole('button', { name: 'All posts' }).click();
  await openPost(SLUG);
  await typeAtEnd('\n\nA line that must survive the reload.');
  const before = (await commits()).length;
  // another computer saved the same draft: its revision moves on (the dev database stands in for that save)
  const db = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  // (that save also took the sentence out: the server's version differs from what this editor shows)
  const moved = db.prepare("UPDATE drafts SET rev = rev + 1, body = replace(body, ?, '') WHERE slug = ? AND status = 'draft'").run('\n\nA line that must survive the reload.', SLUG);
  db.close();
  expect(Number(moved.changes)).toBeGreaterThan(0);

  await win.getByRole('button', { name: 'Update', exact: true }).click();
  const pd = dialog();
  await expect(pd).toBeVisible();
  const why = pd.getByLabel('Reason for publishing with warnings');
  if (await why.count()) await why.fill('Adding one line to the plan.');
  await pd.getByRole('button', { name: 'Publish', exact: true }).click();
  const banner = win.getByRole('alert').filter({ hasText: 'This post changed after you opened it. Reload it to see the changes.' });
  await expect(banner).toBeVisible({ timeout: 20_000 });
  expect((await commits()).length).toBe(before);

  await banner.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(win.getByText('Your earlier text is kept on this computer.')).toBeVisible({ timeout: 20_000 });
  await expect(body()).not.toContainText('A line that must survive the reload.');
  await win.getByRole('button', { name: 'Put my text back', exact: true }).click();
  await expect(body()).toContainText('A line that must survive the reload.');
  await expect(win.getByRole('button', { name: 'Put my text back', exact: true })).toHaveCount(0);
});
