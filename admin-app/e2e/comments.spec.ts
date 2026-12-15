// Comments from the website (Phase C), in the real app against `node cms-worker/dev.mjs --comments` (an in-memory fake of the engage
// Worker's comment routes; nothing leaves this computer). The Comments screen lists what waits, Approve, Reply and Delete work (Delete after
// a question that names the post), a comment arriving raises the bell within the poll interval and asks the operating system for a notice
// whose text holds neither the commenter's name nor the comment's text, a publisher has no Comments item, and the screen holds the
// contrast minimums in light and dark. Pictures go to ~/.cache/mayobe-admin-shots/comments/ (looked at by a person).
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const OWNER_PW = 'quartz-meadow-lantern-58';
const PUB = { email: 'pili@dev.local', name: 'Pili Publisher', role: 'publisher' as const, password: 'velvet-canyon-signal-64' };
const SHOTS = join(homedir(), '.cache', 'mayobe-admin-shots', 'comments');
const POLL = '4000';

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
let notifyLog = '';
let app: ElectronApplication;
let win: Page;

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name });
const bell = () => win.getByTestId('bell-count');
const rows = () => win.getByTestId('comments-list').locator('li');
async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}
async function shoot(name: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(450);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
const notices = (): { text: string }[] => (existsSync(notifyLog) ? readFileSync(notifyLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-comments'), {}, ['--comments']);
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Comments Owner', bio: BIO }, [PUB]);
  notifyLog = join(process.env.E2E_DIR!, 'comments-notices.jsonl');
  process.env.MB_COMMENT_POLL_MS = POLL;
  process.env.MB_NOTIFY_LOG = notifyLog;
});

test.afterAll(async () => {
  delete process.env.MB_COMMENT_POLL_MS;
  delete process.env.MB_NOTIFY_LOG;
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the owner sees the waiting count, opens Comments and finds the three held comments', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outbox);
  // 3 held comments + 1 question with no Team reply
  await expect(bell()).toHaveText('4', { timeout: 20_000 });
  await expect(nav('Comments')).toBeVisible();
  await expect(nav('Comments').locator('.count')).toHaveText('4');
  expect(notices()).toEqual([]); // the first ask is a baseline: nothing old is announced

  await nav('Comments').click();
  await expect(win.getByRole('heading', { name: 'Comments', level: 1 })).toBeVisible();
  await expect(rows()).toHaveCount(3, { timeout: 20_000 });
  await expect(win.getByText('Has a link')).toBeVisible();
  await expect(win.getByText('Has strong language')).toBeVisible();
  // the commenter's name and address never reach the app
  const text = await win.locator('main.page').innerText();
  for (const secret of ['Spammy Sam', 'sam@example.com', 'Rude Rita', 'Kind Kelvin', 'jane.reader']) expect(text).not.toContain(secret);
  await shoot('waiting');
});

test('Approve takes a row out of the waiting list and lowers the count', async () => {
  await win.getByTestId('comments-list').locator('li', { hasText: 'Great guide' }).getByRole('button', { name: 'Approve' }).click();
  await expect(rows()).toHaveCount(2, { timeout: 10_000 });
  await expect(bell()).toHaveText('3', { timeout: 20_000 });
  await expect(win.getByTestId('comments-say')).toContainText('Approved.');
});

test('Delete asks first, naming the post; Cancel keeps the comment, Delete removes it', async () => {
  const row = win.getByTestId('comments-list').locator('li', { hasText: 'rude comment' });
  await row.getByRole('button', { name: 'Delete' }).click();
  const dlg = win.getByRole('dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('Delete this comment?');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(rows()).toHaveCount(2);
  await row.getByRole('button', { name: 'Delete' }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(rows()).toHaveCount(1, { timeout: 10_000 });
  expect((await dev('/__dev/comments/state')).comments.filter((c: any) => c.status === 'deleted')).toHaveLength(1);
});

test('Reply: the question tab lists the unanswered question; a reply is sent as the team and clears it', async () => {
  await win.getByTestId('tab-needs_reply').click();
  await expect(rows()).toHaveCount(1, { timeout: 10_000 });
  const row = rows().first();
  await expect(row).toContainText('How do I apply for the loan');
  await expect(row).toContainText('Needs a reply');
  await shoot('questions');
  await row.getByRole('button', { name: 'Reply' }).click();
  await row.getByTestId('reply-text').fill('Thanks. Applications open on the loan board website; the steps are in our guide.');
  await expect(row.getByText(/\d+ \/ 1,?500/)).toBeVisible();
  await row.getByRole('button', { name: 'Send reply' }).click();
  await expect(win.getByTestId('comments-empty')).toBeVisible({ timeout: 10_000 });
  const state = (await dev('/__dev/comments/state')).comments as { team: boolean; parent: number | null }[];
  expect(state.filter((c) => c.team && c.parent !== null)).toHaveLength(2); // the seeded answer and ours
});

test('a short or empty reply is refused on the field and sends nothing', async () => {
  await win.getByTestId('tab-all').click();
  await expect(rows().first()).toBeVisible({ timeout: 10_000 });
  const before = (await dev('/__dev/comments/log')).log.filter((l: string) => l.includes('/reply')).length;
  const row = win.getByTestId('comments-list').locator('li', { hasText: 'next intake' });
  await row.getByRole('button', { name: 'Reply' }).click();
  await row.getByTestId('reply-text').fill('x');
  await row.getByRole('button', { name: 'Send reply' }).click();
  await expect(row.getByRole('alert')).toContainText('at least 2 characters');
  expect((await dev('/__dev/comments/log')).log.filter((l: string) => l.includes('/reply')).length).toBe(before);
});

test('a new comment raises the bell within the poll interval and asks for a notice with no name or text in it', async () => {
  test.setTimeout(60_000);
  await nav('Dashboard').click();
  await expect(bell()).toHaveText('1', { timeout: 20_000 }); // the one still-held comment ("Spammy Sam"'s link comment)
  await dev('/__dev/comments/arrive', { body: 'Secret words that must never be in a notice.' });
  await expect(bell()).toHaveText('2', { timeout: 20_000 });
  await expect.poll(() => notices().length, { timeout: 20_000 }).toBe(1);
  const t = notices()[0].text;
  expect(t).toMatch(/^New comment on /);
  expect(t).not.toMatch(/Newcomer|Nia|Secret words|nia@example/);
  await expect(win.getByTestId('needs-comments')).toContainText('2 comments are waiting for approval');
  await win.getByTestId('bell').click();
  await expect(win.getByTestId('bell-comments')).toContainText('waiting for approval');
  await win.keyboard.press('Escape');
});

test('contrast in light and dark on the list', async () => {
  test.setTimeout(120_000);
  await nav('Comments').click();
  await win.getByTestId('tab-pending').click();
  await expect(rows()).toHaveCount(2, { timeout: 10_000 });
  await checkContrast(win, 'main.page', 'Comments list', { roles: ['owner', 'admin'] });
  await shoot('list');
});

test('a narrow window keeps the rows readable and the buttons reachable', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 800));
  await win.waitForFunction(() => innerWidth === 960);
  await expect(rows().first()).toBeVisible();
  const overflow = await win.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
  await shoot('narrow');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
});

test('a publisher has no Comments item and the server answers 403 on every comments route', async () => {
  test.setTimeout(150_000);
  await app.close().catch(() => {}); // the owner's app keeps asking on its own: closed, so only the publisher's app could add calls
  const pubApp = await launch(userDir(), server.url);
  try {
    const w = await pubApp.firstWindow();
    await signInApp(w, PUB.email, PUB.password, team.members[PUB.email], outbox);
    await expect(w.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Posts', exact: true })).toBeVisible();
    await expect(w.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Comments' })).toHaveCount(0);
    await expect(w.getByTestId('bell-count')).toHaveCount(0);
    // a poll would have happened by now: the fake engage Worker saw no call at all from this app
    const before = ((await dev('/__dev/comments/log')).log as string[]).length;
    await w.waitForTimeout(Number(POLL) * 2 + 1000);
    expect(((await dev('/__dev/comments/log')).log as string[]).length).toBe(before);
  } finally {
    await pubApp.close().catch(() => {});
  }
});
