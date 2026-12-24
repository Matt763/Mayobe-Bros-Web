// The assistant of both editors, end to end, on this spec's OWN dev server (the first website and a "wildlife" one). The three AI
// services are the dev server's stand-ins (site/cms-worker/dev-ai.mjs): nothing leaves this computer and nothing costs anything.
// A word in what the editor sends changes the answer: "refuse" (Claude declines), "claude-down" (Claude is busy, OpenAI answers),
// "fail" (every service fails), "cut-off" (the writer stops at its limit).
//   - not set up: the owner is led to Settings > AI tools, a publisher is told who to ask
//   - a draft streams into the preview and goes into the article only when asked; Undo in the text takes it back
//   - a selection is rewritten in place; proofreading corrections are applied one by one and all; search fields and a headline
//   - a picture is made, set as the cover and put into the article through the site's own picture pipeline (both websites)
//   - Claude declines and the second writer answers; both fail; an answer cut off; Stop
//   - the wildlife website: HTML in, HTML out; a change of website while an answer is on its way drops the answer
//   - "Only me" (AI_ACCESS owner) takes the entry away from everyone else
//   - every shape of a picture reaches the picture service and can be the cover; a section picture carries the heading under
//     the cursor and lands under it; what the server keeps is WebP from its first bytes
//   - the text is seen arriving (the word "slowly" makes the stand-in stream a part every 250 ms); the notice while the second
//     writer is asked; an answer cut off is kept; with reduced motion nothing in the panel moves
//   - a publisher on the wildlife website: the Picture tab only says who adds pictures there
// What main really sends to the AI routes is read in the main process (watchAiRequests), never guessed from the screen.
// Pictures go to E2E_SHOTS when it is set (1440 x 900 and 960 x 640, light and dark).
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, phoneCode, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'quartz-meadow-lantern-58';
const PUB_EMAIL = 'pendo@dev.local';
const PUB_PW = 'harbour-saffron-violin-27';
const SHOTS = process.env.E2E_SHOTS;
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const WILD = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'dev-owner', ghRepo: 'dev-wildlife', ghBranch: 'main' };
const KEYS = { ANTHROPIC_API_KEY: 'sk-ant-dev-claude-key-0123456789-LM12', OPENAI_API_KEY: 'sk-dev-openai-key-0123456789-NP34', GEMINI_API_KEY: 'dev-gemini-key-0123456789-0123-QR56' };
const MADE_UP = 'This text was made up by the development server.';

let server: DevServer;
let team: Awaited<ReturnType<typeof setupTeam>>;
let app: ElectronApplication;
let win: Page;
let app2: ElectronApplication;
let pub: Page;

const nav = (w: Page, name: string) => w.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const panel = (w: Page = win) => w.getByTestId('assistant');
const entry = (w: Page = win) => w.getByTestId('assistant-open');
const aiTab = (name: string, w: Page = win) => panel(w).getByRole('tab', { name, exact: true });
const result = (w: Page = win) => panel(w).getByTestId('ai-result');
const preview = (w: Page = win) => panel(w).getByTestId('ai-preview');
const by = (w: Page = win) => panel(w).getByTestId('ai-by');
const said = (w: Page = win) => panel(w).getByTestId('ai-status');
const problem = (w: Page = win) => panel(w).getByTestId('ai-problem');
const mdBody = () => win.getByRole('textbox', { name: 'Text', exact: true });
const wildBody = () => win.getByLabel('Text, written as HTML');
const title = (w: Page = win) => w.getByLabel('Title', { exact: true });
const call = (name: string, params?: unknown, body?: unknown) => win.evaluate(([n, p, b]) => (window as any).e2eCall(n, p, b), [name, params, body] as const);
const jobNow = (w: Page = win) => w.evaluate(() => (window as any).cms.site.current().then((s: { turn: number }) => (window as any).cms.ai('status', null, s.turn)));
const dev = (path: string, body: unknown) => fetch(`${server.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

type Sent = { site: string; route: 'text' | 'image'; body: Record<string, unknown> };
/** From now on, keeps the body of every request main sends to an AI route (main's one way out is net.fetch, src/main/index.ts). */
async function watchAiRequests(a: ElectronApplication) {
  await a.evaluate(({ net }) => {
    const g = globalThis as unknown as { __aiSent?: unknown[] };
    if (g.__aiSent) return;
    const sent: unknown[] = (g.__aiSent = []);
    const real = net.fetch.bind(net);
    net.fetch = ((url: string | Request, init?: RequestInit) => {
      const m = /\/v1\/(?:sites\/([a-z0-9-]+)\/)?ai\/(text|image)$/.exec(String(url));
      if (m && typeof init?.body === 'string') sent.push({ site: m[1] ?? '', route: m[2], body: JSON.parse(init.body) });
      return real(url as string, init as never);
    }) as typeof net.fetch;
  });
}
const aiSent = (a: ElectronApplication = app) => a.evaluate(() => (globalThis as unknown as { __aiSent: Sent[] }).__aiSent);
/** The server's draft of the post with this slug (its id, data, body and the names of its pictures). */
async function draftOf(slug: string) {
  const list = await call('posts.list');
  const row = list.data.find((r: any) => r.slug === slug && r.draftId);
  expect(row, `a draft of ${slug}`).toBeTruthy();
  return { id: row.draftId as string, ...(await call('drafts.get', { draftId: row.draftId })).data } as { id: string; data: Record<string, string>; body: string; media: { name: string }[] };
}
/** A picture of a draft as the SERVER holds it: the bytes are asked for again and read here, from the first one. */
const stored = (draftId: string, name: string) =>
  win.evaluate(async ([d, n]) => {
    const r = await (window as any).e2eCall('media.get', { draftId: d, name: n });
    if (!r.ok) return { ok: false as const, error: String(r.error), status: Number(r.status) };
    const b: Uint8Array = r.data;
    const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
    const bitmap = await createImageBitmap(new Blob([b.slice()], { type: 'image/webp' }));
    return { ok: true as const, riff: ascii(0, 4), form: ascii(8, 12), chunk: ascii(12, 16), declared: new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(4, true), bytes: b.byteLength, width: bitmap.width, height: bitmap.height };
  }, [draftId, name] as const);
/** WebP from its first bytes ("RIFF", the length of the rest, "WEBP", a VP8 chunk), whole, and a picture a browser can open. */
async function expectWebp(draftId: string, name: string) {
  const f = await stored(draftId, name);
  expect(f.ok, `${name}: ${JSON.stringify(f)}`).toBe(true);
  if (!f.ok) throw new Error('unreachable');
  expect([f.riff, f.form], name).toEqual(['RIFF', 'WEBP']);
  expect(f.chunk, name).toMatch(/^VP8[ LX]$/);
  expect(f.declared + 8, `${name}: the length the file states is the length the server holds`).toBe(f.bytes);
  expect(f.bytes, name).toBeLessThanOrEqual(250_000);
  return f;
}
/** What moves in the assistant right now: elements with an animation or a transition set, and every animation that is running. */
const moving = (w: Page = win) =>
  w.evaluate(() => {
    const root = document.getElementById('assistant')!;
    const all = [root, ...root.querySelectorAll('*')];
    const name = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}.${String(e.getAttribute('class') ?? '').split(' ')[0]}`;
    const set = (e: Element, pseudo?: string) => {
      const cs = getComputedStyle(e, pseudo);
      return [cs.animationName !== 'none' ? `${name(e)}${pseudo ?? ''} animation ${cs.animationName}` : '', cs.transitionDuration.split(',').some((d) => parseFloat(d) > 0) ? `${name(e)}${pseudo ?? ''} transition ${cs.transitionDuration}` : ''];
    };
    return {
      set: all.flatMap((e) => [...set(e), ...set(e, '::before'), ...set(e, '::after')]).filter(Boolean),
      running: root.getAnimations({ subtree: true }).map((a) => (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? 'animation'),
    };
  });
const switchSite = async (w: Page, name: string) => {
  await w.getByTestId('site-switcher').getByRole('button', { name: /^Website: / }).click();
  await w.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
  await expect(w.getByTestId('site-said')).toHaveText(`Now working on ${name}.`);
};

async function size(a: ElectronApplication, w: Page, width: number, height: number) {
  await w.waitForFunction(() => document.visibilityState === 'visible');
  await a.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setContentSize(x, y), [width, height]);
  await w.waitForFunction(([x, y]) => innerWidth === x && innerHeight === y, [width, height]);
}
/** The panel at 1440 x 900 and at the smallest window, light and dark. */
async function shots(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [[1440, 900], [960, 640]] as const) {
    await size(app, win, w, h);
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      await win.waitForTimeout(450);
      await win.screenshot({ path: join(SHOTS, `ai-${name}-${w}-${scheme}.png`) });
    }
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await size(app, win, 1440, 900);
}
/** At the smallest window, with the assistant's sheet AND the editor's settings panel open: every one of these fields can be
 * scrolled to, lies wholly beside the sheet, and takes a click (nothing covers it). The top bar's actions too. */
async function reachableBesideSheet(ids: string[]) {
  await size(app, win, 960, 640);
  await expect(win.getByRole('button', { name: 'Hide panel' })).toBeVisible(); // the settings panel is open
  const sheet = (await panel().boundingBox())!;
  const targets = [
    ...['Save draft', 'Preview', 'Hide panel'].map((n) => win.getByRole('button', { name: n, exact: true })),
    ...ids.map((id) => win.locator(`#${id}`)),
  ];
  for (const t of targets) {
    await t.scrollIntoViewIfNeeded();
    const box = (await t.boundingBox())!;
    expect(box.x + box.width, `${t}`).toBeLessThanOrEqual(sheet.x + 0.5);
    expect(box.x, `${t}`).toBeGreaterThanOrEqual(0);
    await t.click({ trial: true, timeout: 5000 });
  }
  const sideways = await win.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(sideways).toBeLessThanOrEqual(0);
  if (SHOTS) await win.screenshot({ path: join(SHOTS, `ai-both-panels-960-${ids[0]}.png`) });
  await size(app, win, 1440, 900);
}
async function toPosts(w: Page) {
  if (!(await nav(w, 'Posts').isVisible())) await w.getByRole('button', { name: 'Open menu' }).click();
  await nav(w, 'Posts').click();
  await expect(w.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
}
async function newPost(w: Page) {
  await toPosts(w);
  await w.getByRole('button', { name: 'New post' }).click();
  await expect(w.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
}
async function openAssistant(w: Page = win) {
  await expect(entry(w)).toBeVisible({ timeout: 15_000 });
  if ((await entry(w).getAttribute('aria-expanded')) !== 'true') await entry(w).click();
  await expect(panel(w)).toBeVisible();
}
/** Starts a tool from its tab and waits for its answer. */
async function ask(tabName: string, button: string | RegExp) {
  await aiTab(tabName).click();
  if (await panel().getByRole('button', { name: 'Back', exact: true }).or(panel().getByRole('button', { name: 'Discard', exact: true })).count()) {
    await panel().getByRole('button', { name: /^(Back|Discard)$/ }).click();
  }
  await panel().getByRole('button', { name: button }).click();
}
async function stepUp() {
  const r = await call('settings.stepUp', {}, { otp: await phoneCode(team.owner.secret, team.owner.clock) });
  expect(r.ok, JSON.stringify(r)).toBe(true);
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-ai'), { DEV_SITES: JSON.stringify([WILD]) });
  team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, [{ email: PUB_EMAIL, name: 'Pendo Writer', role: 'publisher', password: PUB_PW, sites: 'all' }]);
  app = await launch(userDir(), server.url);
  await app.context().route(/^https:\/\//, (r) => r.abort()); // nothing here needs the internet
  // The app locks itself when the COMPUTER has been left alone for 15 minutes (src/main/idle.ts). A run started on a computer
  // nobody is touching would meet the lock screen half way, so here the computer always counts as in use.
  for (const a of [app]) await a.evaluate(({ powerMonitor }) => void (powerMonitor.getSystemIdleTime = () => 0));
  await watchAiRequests(app);
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(app, win, 1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir));
  app2 = await launch(userDir(), server.url);
  await app2.evaluate(({ powerMonitor }) => void (powerMonitor.getSystemIdleTime = () => 0));
  await app2.context().route(/^https:\/\//, (r) => r.abort());
  pub = await app2.firstWindow();
  await expect(pub.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(app2, pub, 1200, 800);
  await signInApp(pub, PUB_EMAIL, PUB_PW, team.members[PUB_EMAIL], outboxOf(server.dataDir));
});

// Each person may ask the writers 15 times in 10 minutes and for 6 pictures (cms-worker/src/limits.js). The tests ask more often
// than a person would, so each one starts with a fresh budget, in the dev server's own database; the last test uses one up.
test.beforeEach(() => {
  const d = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  d.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:ai%'").run();
  d.close();
});

test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return;
  // a failure with the lock screen up: say whether the computer itself had been left alone (the app locks after 15 minutes of that)
  const idle = await app.evaluate(({ powerMonitor }) => powerMonitor.getSystemIdleTime()).catch(() => -1);
  const lockedNow = await win.getByRole('dialog', { name: 'Locked' }).count().catch(() => -1);
  console.log(`[ai.spec] failed with system idle ${idle}s, lock screen ${lockedNow}`);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await app2?.close().catch(() => {});
  await server?.stop();
});

test('not set up: the owner is led to Settings > AI tools; a publisher is told who to ask', async () => {
  await newPost(win);
  await openAssistant();
  await expect(panel().getByRole('heading', { name: 'Assistant', level: 2 })).toBeVisible();
  await expect(aiTab('Write')).toBeFocused();
  const off = panel().getByTestId('ai-off');
  await expect(off).toContainText('The AI tools are not switched on yet.');
  await expect(panel().getByRole('button', { name: /Write a draft/ })).toHaveCount(0);
  // the tabs are one stop of the Tab key; the arrows move between them
  await win.keyboard.press('ArrowRight');
  await expect(aiTab('Improve')).toBeFocused();
  await win.keyboard.press('End');
  await expect(aiTab('Picture')).toBeFocused();
  await expect(off).toContainText('Pictures are not switched on yet.');
  await win.keyboard.press('Home');
  await shots('not-set-up');
  await checkContrast(win, '#assistant', 'assistant, not set up');
  // Escape closes it and the focus is back on its button
  await win.keyboard.press('Escape');
  await expect(panel()).toBeHidden();
  await expect(entry()).toBeFocused();

  await newPost(pub);
  await openAssistant(pub);
  await expect(panel(pub).getByTestId('ai-off')).toHaveText('Ask the Administrator to switch the AI tools on.');
  await expect(panel(pub).getByRole('button', { name: 'Open Settings' })).toHaveCount(0);
  await pub.getByRole('button', { name: 'All posts' }).click();

  await openAssistant();
  await panel().getByRole('button', { name: 'Open Settings' }).click();
  await expect(win.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(win.getByRole('tab', { name: 'AI tools' })).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('tip-claude')).toHaveText('A Max, Ultra or Team plan includes API credits you can claim on claude.ai.');
});

test('a draft streams into the preview, and goes into the article only when asked', async () => {
  await stepUp();
  for (const [secret, value] of Object.entries(KEYS)) {
    const r = await call('settings.put', { secret }, { value });
    expect(r.ok, `${secret}: ${JSON.stringify(r)}`).toBe(true);
  }
  await newPost(win);
  await title().fill('Lions at dawn');
  await openAssistant();
  await expect(panel().getByLabel(/^What should it cover/)).toBeVisible();
  await panel().getByLabel(/^What should it cover/).fill('For readers new to the subject');
  await panel().getByLabel('Tone').selectOption('Friendly');
  await panel().getByRole('button', { name: 'Write a draft from the title' }).click();
  await expect(preview()).toContainText(MADE_UP, { timeout: 15_000 });
  await expect(by()).toHaveText('Written by Claude. Check facts before you publish.');
  await expect(result().getByRole('heading', { name: 'Draft', level: 3 })).toBeVisible();
  // the note the writer left stands out, and is counted
  await expect(preview().locator('mark.ai-note')).toHaveText('[check: source for this figure]');
  await expect(panel().getByTestId('ai-notes')).toHaveText('One note marks something to check.');
  // nothing is in the article yet
  await expect(mdBody()).not.toContainText('made up');
  await expect(await jobNow()).toEqual({ state: 'idle' }); // main keeps nothing once the panel has the answer
  await shots('draft');
  await checkContrast(win, '#assistant', 'assistant, a finished draft');

  await panel().getByRole('button', { name: 'Insert at the cursor' }).click();
  await expect(said()).toHaveText('Added to the article.');
  await expect(mdBody()).toContainText('## Lions at dawn');
  await expect(mdBody()).toContainText(MADE_UP);
  await expect(result()).toHaveCount(0);
  // one step of the text's own Undo takes it back, Redo brings it again
  await mdBody().focus();
  await win.keyboard.press('Control+z');
  await expect(mdBody()).not.toContainText(MADE_UP);
  await win.keyboard.press('Control+Shift+z');
  await expect(mdBody()).toContainText(MADE_UP);
});

test('a selection is rewritten in place; with nothing selected the whole text is asked about first', async () => {
  await mdBody().focus();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\nI saw teh lion alot.');
  await win.keyboard.press('Shift+Home');
  await aiTab('Improve').click();
  await expect(panel().getByTestId('ai-scope')).toHaveText('Works on the selected text (20 characters)');
  await panel().getByRole('button', { name: 'Shorter', exact: true }).click();
  await expect(preview()).toContainText('A made-up subject', { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Insert at the cursor' }).waitFor();
  await panel().getByRole('button', { name: 'Replace the selection' }).click();
  await expect(said()).toHaveText('Added to the article.');
  await expect(mdBody()).toContainText('## A made-up subject');
  await expect(mdBody()).not.toContainText('I saw teh lion alot.');
  await mdBody().focus();
  await win.keyboard.press('Control+z');
  await expect(mdBody()).toContainText('I saw teh lion alot.');
  await expect(mdBody()).not.toContainText('A made-up subject');

  // nothing selected: the whole text; "Replace everything" asks first
  await win.keyboard.press('Control+End');
  await aiTab('Write').click();
  await aiTab('Improve').click();
  await expect(panel().getByTestId('ai-scope')).toContainText('Works on the whole text.');
  await panel().getByRole('button', { name: 'Simpler', exact: true }).click();
  await expect(preview()).toContainText('A made-up subject', { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Replace everything' }).click();
  const ask2 = win.getByRole('dialog', { name: 'Replace the whole text?' });
  await expect(ask2).toBeVisible();
  await checkContrast(win, 'dialog[open]', 'assistant, replace everything');
  await ask2.getByRole('button', { name: 'Cancel' }).click();
  await expect(mdBody()).toContainText('I saw teh lion alot.');
  await panel().getByRole('button', { name: 'Discard' }).click();
  await expect(result()).toHaveCount(0);
});

test('proofreading: corrections are applied one by one, or all', async () => {
  await panel().getByRole('button', { name: 'Proofread' }).click();
  const fixes = panel().getByTestId('ai-corrections');
  await expect(fixes.getByRole('listitem')).toHaveCount(2, { timeout: 15_000 });
  await expect(fixes).toContainText('teh');
  await expect(by()).toContainText('Written by Claude.');
  await shots('proofread');
  await checkContrast(win, '#assistant', 'assistant, proofreading');
  await fixes.getByRole('button', { name: 'Apply correction 1' }).click();
  await expect(fixes.getByRole('listitem').first()).toContainText('Applied');
  await expect(mdBody()).toContainText('I saw the lion alot.');
  await panel().getByRole('button', { name: 'Apply all' }).click();
  await expect(mdBody()).toContainText('I saw the lion a lot.');
  await expect(said()).toHaveText('2 corrections made.');
  await panel().getByRole('button', { name: 'Back' }).click();
});

test('search fields are applied to the post, and a headline becomes the title', async () => {
  await aiTab('Title and SEO').click();
  await panel().getByRole('button', { name: 'Suggest search fields' }).click();
  const seo = panel().getByTestId('ai-seo');
  await expect(seo).toContainText('Lions at dawn: A Made-Up Search Title', { timeout: 15_000 });
  await seo.getByRole('button', { name: 'Apply Search title' }).click();
  await expect(win.getByLabel('Search title')).toHaveValue('Lions at dawn: A Made-Up Search Title');
  await panel().getByRole('button', { name: 'Apply all' }).click();
  await expect(said()).toHaveText('Search fields filled in.');
  await expect(win.getByLabel('Search description')).toHaveValue(/^A made-up description of Lions at dawn/);
  await expect(win.getByLabel('Excerpt', { exact: true })).toHaveValue(/^A made-up excerpt about Lions at dawn/);
  await expect(win.locator('#side-panel')).toContainText('made-up keyword');
  await panel().getByRole('button', { name: 'Back' }).click();

  await panel().getByRole('button', { name: 'Suggest headlines' }).click();
  const ideas = panel().getByTestId('ai-headlines');
  await expect(ideas.getByRole('button')).toHaveCount(8, { timeout: 15_000 });
  await ideas.getByRole('button', { name: /^Seven Things to Know: Lions at dawn/ }).click();
  await expect(title()).toHaveValue('Seven Things to Know: Lions at dawn');
  await panel().getByRole('button', { name: 'Put the earlier title back' }).click();
  await expect(title()).toHaveValue('Lions at dawn');
  await panel().getByRole('button', { name: 'Back' }).click();

  // social posts are only copied
  await aiTab('Share').click();
  await panel().getByRole('button', { name: 'Write social posts' }).click();
  await expect(panel().getByTestId('ai-social').getByLabel('LinkedIn')).toHaveValue(/^A made-up LinkedIn post about Lions at dawn/, { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Back' }).click();
});

test('a picture is made, set as the cover and put into the article, as any other picture of the post', async () => {
  await aiTab('Picture').click();
  await expect(panel().getByLabel('What it shows')).toHaveValue('Lions at dawn');
  await expect(panel().getByRole('radio', { name: 'Cover' })).toBeChecked();
  await expect(panel().getByRole('radio', { name: /^Wide/ })).toBeChecked();
  await panel().getByRole('button', { name: 'Make the picture' }).click();
  const made = panel().getByTestId('ai-picture').locator('img');
  await expect(made).toBeVisible({ timeout: 15_000 });
  expect(await made.evaluate((i: HTMLImageElement) => i.src.startsWith('data:image/jpeg;base64,') && i.naturalWidth >= 1280)).toBe(true);
  await expect(panel().getByLabel('Description')).toHaveValue('Lions at dawn');
  await expect(panel().getByLabel('Credit')).toHaveValue('Image made with AI (Gemini).');
  await shots('picture');
  await checkContrast(win, '#assistant', 'assistant, a picture');
  // the description is required
  await panel().getByLabel('Description').fill('');
  await panel().getByRole('button', { name: 'Use as cover' }).click();
  await expect(panel().getByText('Describe the picture first.')).toBeVisible();
  await expect(panel().getByLabel('Description')).toBeFocused();
  await panel().getByLabel('Description').fill('A lion at dawn');

  // as the cover: converted to the site's WebP, uploaded to the draft, and the draft is saved with it
  await panel().getByRole('button', { name: 'Use as cover' }).click();
  await expect(said()).toHaveText('The picture is the cover now.', { timeout: 20_000 });
  await expect(problem()).toHaveCount(0);
  await expect(win.getByRole('button', { name: 'Change the cover picture' })).toBeVisible();
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  const mine = async () => {
    const list = await call('posts.list');
    const row = list.data.find((r: any) => r.slug === 'lions-at-dawn' && r.draftId);
    return (await call('drafts.get', { draftId: row.draftId })).data;
  };
  const withCover = await mine();
  expect(withCover.data.image).toBe('assets/posts/lions-at-dawn.webp');
  expect(withCover.data.imageAlt).toBe('A lion at dawn');
  expect(withCover.data.imageCredit).toBe('Image made with AI (Gemini).');
  await shots('picture-cover');

  await reachableBesideSheet(['f-title', 'f-metaTitle', 'f-metaDescription', 'f-excerpt', 'f-category']);

  // the same picture into the article: its own file, at the cursor, with the credit under it
  await panel().getByRole('button', { name: 'Insert in the article' }).click();
  await expect(said()).toHaveText('The picture is in the article.', { timeout: 20_000 });
  await expect(mdBody()).toContainText('![A lion at dawn](assets/posts/lions-at-dawn-2.webp)');
  await expect(mdBody()).toContainText('*Image made with AI (Gemini).*');
  await expect(panel().getByRole('button', { name: 'Make the picture' })).toBeVisible();
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  expect((await mine()).body).toContain('assets/posts/lions-at-dawn-2.webp');
  // both files are the draft's own, on the server
  expect((await mine()).media.map((m: any) => m.name).sort()).toEqual(['lions-at-dawn-2.webp', 'lions-at-dawn.webp']);
});

test('what the server keeps of the assistant\'s pictures is WebP from its first bytes, not only by its name', async () => {
  const draft = await draftOf('lions-at-dawn');
  expect(draft.data.image).toBe('assets/posts/lions-at-dawn.webp');
  // the cover: the stand-in's 1344 x 756 JPEG went up as a WebP of the same size
  const cover = await expectWebp(draft.id, 'lions-at-dawn.webp');
  expect([cover.width, cover.height]).toEqual([1344, 756]);
  // and the one in the article
  const inline = await expectWebp(draft.id, 'lions-at-dawn-2.webp');
  expect([inline.width, inline.height]).toEqual([1344, 756]);
  // the request that made them carried the shape and the use, and nothing more than the three fields
  expect((await aiSent()).filter((x) => x.route === 'image')).toEqual([{ site: 'mayobe', route: 'image', body: { subject: 'Lions at dawn', shape: '16:9', use: 'cover' } }]);
});

test('the other three shapes: each one is asked for, comes back in that shape and can be the cover', async () => {
  test.setTimeout(150_000);
  await aiTab('Picture').click();
  const made = panel().getByTestId('ai-picture').locator('img');
  const filesBefore = (await draftOf('lions-at-dawn')).media.map((m) => m.name).sort();
  expect(filesBefore).toEqual(['lions-at-dawn-2.webp', 'lions-at-dawn.webp']);
  for (const [label, shape, w, h] of [['Square', '1:1', 1024, 1024], ['Classic', '4:3', 1184, 864], ['Tall', '3:4', 864, 1184]] as const) {
    await expect(panel().getByRole('button', { name: 'Make the picture' })).toBeVisible();
    await expect(panel().getByRole('radio', { name: 'Cover' })).toBeChecked();
    await panel().locator('fieldset.shapes label', { hasText: label }).click();
    await expect(panel().getByRole('radio', { name: new RegExp(`^${label}`) })).toBeChecked();
    await panel().getByRole('button', { name: 'Make the picture' }).click();
    await expect(made).toBeVisible({ timeout: 15_000 });
    // main sent the shape, and the picture that came back has it
    expect((await aiSent()).at(-1), shape).toEqual({ site: 'mayobe', route: 'image', body: { subject: 'Lions at dawn', shape, use: 'cover' } });
    await expect.poll(() => made.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight]), { message: shape }).toEqual([w, h]);
    // the whole picture is shown (none of it cut away), and what to do with it stays in reach under it
    const shown = (await made.boundingBox())!;
    expect(shown.height, `${shape}: no taller than 20rem`).toBeLessThanOrEqual(320.5);
    expect(await made.evaluate((i) => getComputedStyle(i).objectFit), shape).toBe('contain');
    await expect(panel().getByRole('button', { name: 'Use as cover' })).toBeInViewport({ ratio: 1 });
    if (shape === '3:4') {
      await shots('picture-tall');
      await checkContrast(win, '#assistant', 'assistant, a tall picture');
    }

    await panel().getByLabel('Description').fill(`A lion at dawn, ${label.toLowerCase()}`);
    await panel().getByRole('button', { name: 'Use as cover' }).click();
    await expect(said()).toHaveText('The picture is the cover now.', { timeout: 20_000 });
    await expect(problem()).toHaveCount(0);
    await expect(win.getByRole('button', { name: 'Change the cover picture' })).toBeVisible();
    await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
    const draft = await draftOf('lions-at-dawn');
    // the new cover takes the place of the one before it, under the same name: no cover nobody uses is left in the draft
    // (a draft holds ten pictures at most, and only the pictures of the text can be removed from the page)
    expect(draft.data.image, shape).toBe('assets/posts/lions-at-dawn.webp');
    expect(draft.data.imageAlt).toBe(`A lion at dawn, ${label.toLowerCase()}`);
    expect(draft.media.map((m) => m.name).sort(), shape).toEqual(filesBefore);
    const file = await expectWebp(draft.id, 'lions-at-dawn.webp');
    expect([file.width, file.height], `${shape}: the server's file has the shape too`).toEqual([w, h]);
    // and the page shows the new one where the cover is shown
    await expect.poll(() => win.getByRole('button', { name: 'Change the cover picture' }).locator('img').evaluate((i: HTMLImageElement) => Math.round((i.naturalWidth / i.naturalHeight) * 100)), { message: `${shape}: the cover shown` }).toBe(Math.round((w / h) * 100));
    await panel().getByRole('button', { name: 'Make another' }).click();
  }
});

test('a section picture: the heading under the cursor goes with the request, and the picture lands under that heading', async () => {
  // a section at the top of the article, and the cursor at the end of its heading
  await mdBody().focus();
  await win.keyboard.press('Control+Home');
  await win.keyboard.type('## Where the pride sleeps\n\nThe pride rests under an acacia.\n\n');
  await win.keyboard.press('Control+Home');
  await win.keyboard.press('End');
  await aiTab('Picture').click();
  await panel().locator('fieldset.seg label', { hasText: 'In the article' }).click();
  await expect(panel().getByRole('radio', { name: 'In the article' })).toBeChecked();
  // the section's own heading is what the picture shows until someone says otherwise, in the shape of a picture in a text
  await expect(panel().getByLabel('What it shows')).toHaveValue('Where the pride sleeps');
  await expect(panel().getByRole('radio', { name: /^Classic/ })).toBeChecked();
  await panel().getByLabel('What it shows').fill('Lions asleep in the shade of an acacia');
  await panel().getByRole('button', { name: 'Make the picture' }).click();
  const made = panel().getByTestId('ai-picture').locator('img');
  await expect(made).toBeVisible({ timeout: 15_000 });
  expect((await aiSent()).at(-1)).toEqual({ site: 'mayobe', route: 'image', body: { subject: 'Lions asleep in the shade of an acacia', shape: '4:3', use: 'section', heading: 'Where the pride sleeps' } });
  await expect.poll(() => made.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([1184, 864]);
  await expect(panel().getByLabel('Description')).toHaveValue('Lions asleep in the shade of an acacia');

  await panel().getByRole('button', { name: 'Insert in the article' }).click();
  await expect(said()).toHaveText('The picture is in the article.', { timeout: 20_000 });
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  const draft = await draftOf('lions-at-dawn');
  // right under the heading it belongs to: before the section's own words and before every other heading
  const placed = /^## Where the pride sleeps\n\n!\[Lions asleep in the shade of an acacia\]\(assets\/posts\/(lions-at-dawn-\d+\.webp)\)\n\n\*Image made with AI \(Gemini\)\.\*\n\nThe pride rests under an acacia\.\n\n## Lions at dawn\n/.exec(draft.body);
  expect(placed, draft.body.slice(0, 400)).not.toBeNull();
  const file = await expectWebp(draft.id, placed![1]);
  expect([file.width, file.height]).toEqual([1184, 864]);
  if (SHOTS) await win.screenshot({ path: join(SHOTS, 'ai-section-picture-1440-light.png') });
  // back to a cover for whoever comes next
  await panel().locator('fieldset.seg label', { hasText: 'Cover' }).click();
});

test('Claude declines and the second writer answers; both fail; an answer cut off', async () => {
  await title().fill('Lions refuse to move');
  await ask('Write', 'Outline');
  await expect(by()).toHaveText('Claude could not answer this one, so OpenAI wrote it. Check facts before you publish.', { timeout: 15_000 });
  await expect(preview()).toContainText(MADE_UP);
  await panel().getByRole('button', { name: 'Discard' }).click();

  await title().fill('Lions when claude-down');
  await ask('Write', 'Outline');
  await expect(by()).toHaveText('Written by OpenAI. Check facts before you publish.', { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Discard' }).click();

  await title().fill('Lions cut-off here');
  await ask('Write', 'Outline');
  await expect(panel().getByTestId('ai-cutoff')).toHaveText('It stopped early. Insert this, then use Continue to go on.', { timeout: 15_000 });
  await expect(preview()).toContainText('## Lions cut-off here');
  await panel().getByRole('button', { name: 'Discard' }).click();

  await title().fill('Everything will fail now');
  await ask('Write', 'Outline');
  await expect(problem()).toBeVisible({ timeout: 15_000 });
  const words = (await problem().innerText()).trim();
  expect(words).toMatch(/^(Claude|OpenAI|The writer) (is busy right now|could not be reached|could not answer)\. Try again in a minute\.$/);
  await expect(result()).toHaveCount(0);
  await aiTab('Title and SEO').click();
  await panel().getByRole('button', { name: 'Suggest headlines' }).click();
  await expect(problem()).toBeVisible({ timeout: 15_000 });
  await expect(panel().getByTestId('ai-headlines')).toHaveCount(0);
  await title().fill('Lions at dawn');
});

test('the text is seen arriving, part by part, before the answer is whole', async () => {
  const stop = panel().getByRole('button', { name: 'Stop' });
  const whole = 'A closing paragraph, so the answer has more than one block.';
  await title().fill('Lions walk slowly');
  await ask('Write', 'Outline');
  // the first words are in the preview while the writer is still at work
  await expect(preview()).toContainText('## Lions walk slowly', { timeout: 15_000 });
  const early = (await preview().textContent()) ?? '';
  expect(early).not.toContain(whole);
  expect((await jobNow()).state).toBe('running');
  await expect(stop).toBeVisible();
  await expect(panel().getByRole('button', { name: 'Insert at the cursor' })).toHaveCount(0); // nothing to insert yet
  await expect(by()).toHaveCount(0);
  if (SHOTS) await win.screenshot({ path: join(SHOTS, 'ai-arriving-1440-light.png') });
  // it grows
  await expect.poll(async () => ((await preview().textContent()) ?? '').length).toBeGreaterThan(early.length);
  await expect(mdBody()).not.toContainText('Lions walk slowly'); // and none of it is in the article
  await expect(preview()).toContainText(whole, { timeout: 15_000 });
  await expect(by()).toHaveText('Written by Claude. Check facts before you publish.');
  await expect(stop).toHaveCount(0);
  expect(((await preview().textContent()) ?? '').startsWith(early), 'what had arrived is the start of the whole answer').toBe(true);
  await panel().getByRole('button', { name: 'Discard' }).click();
});

test('while the second writer is asked a notice says so; when the server itself turns to OpenAI there is nothing to wait for', async () => {
  const notice = panel().getByTestId('ai-second');
  const whole = 'A closing paragraph, so the answer has more than one block.';
  // Claude declines: main asks the second writer, and says so for as long as that takes
  await title().fill('Lions refuse slowly');
  await ask('Write', 'Outline');
  await expect(notice).toHaveText('Claude could not answer this one. Asking OpenAI.', { timeout: 15_000 });
  await expect(panel().getByRole('button', { name: 'Stop' })).toBeVisible();
  expect(await jobNow()).toMatchObject({ state: 'running', second: true });
  // OpenAI's words arrive under the notice
  await expect(preview()).toContainText('## Lions refuse slowly', { timeout: 15_000 });
  expect((await preview().textContent()) ?? '').not.toContain(whole);
  await expect(notice).toBeVisible();
  if (SHOTS) await win.screenshot({ path: join(SHOTS, 'ai-second-writer-1440-light.png') });
  await expect(by()).toHaveText('Claude could not answer this one, so OpenAI wrote it. Check facts before you publish.', { timeout: 15_000 });
  await expect(notice).toHaveCount(0);
  await expect(preview()).toContainText(whole);
  // asked twice, the second time around Claude
  expect((await aiSent()).slice(-2).map((x) => [x.route, x.body.tool, x.body.avoid ?? null])).toEqual([['text', 'outline', null], ['text', 'outline', 'claude']]);
  await panel().getByRole('button', { name: 'Discard' }).click();

  // Claude is busy ("claude-down"): the SERVER goes to OpenAI inside the one request, so the panel has no second question to
  // tell of; OpenAI's words arrive as any answer does, and the line under it names who wrote it
  const before = (await aiSent()).length;
  await title().fill('Lions slowly when claude-down');
  await ask('Write', 'Outline');
  await expect(preview()).toContainText('## Lions slowly when claude-down', { timeout: 15_000 });
  expect((await preview().textContent()) ?? '').not.toContain(whole);
  expect(await jobNow()).toMatchObject({ state: 'running', provider: 'openai', second: false });
  await expect(notice).toHaveCount(0);
  await expect(by()).toHaveText('Written by OpenAI. Check facts before you publish.', { timeout: 15_000 });
  await expect(preview()).toContainText(whole);
  expect((await aiSent()).length - before, 'one request, not two').toBe(1);
  await panel().getByRole('button', { name: 'Discard' }).click();
});

test('an answer cut off is kept as far as it came, and the writer is told it stopped early', async () => {
  // the stand-in stops after its first two parts of 48 characters
  const kept = '## Lions cut-off here\n\nThis text was made up by the development server. No model wrote it and nothing was sent anywhere.'.slice(0, 96);
  await title().fill('Lions cut-off here');
  await ask('Write', 'Outline');
  const told = panel().getByTestId('ai-cutoff');
  await expect(told).toHaveText('It stopped early. Insert this, then use Continue to go on.', { timeout: 15_000 });
  expect(await preview().textContent()).toBe(kept);
  await expect(by()).toHaveText('Written by Claude. Check facts before you publish.');
  await expect(problem()).toHaveCount(0); // told, not refused
  await expect(await jobNow()).toEqual({ state: 'idle' });
  await shots('cut-off');
  await checkContrast(win, '#assistant', 'assistant, an answer cut off');
  // it can be used as it is
  await mdBody().focus();
  await win.keyboard.press('Control+End');
  await panel().getByRole('button', { name: 'Insert at the cursor' }).click();
  await expect(said()).toHaveText('Added to the article.');
  await expect(mdBody()).toContainText('## Lions cut-off here');
  // the paragraph ends where the writer stopped: a line of its own, not the whole sentence an earlier answer left in the text
  expect(await mdBody().locator('.cm-line').allTextContents()).toContain(kept.split('\n\n')[1]);
  await expect(told).toHaveCount(0);
  // (taken out again: the word that cuts an answer off would be sent with every later request of this article)
  await mdBody().focus();
  await win.keyboard.press('Control+z');
  await expect(mdBody()).not.toContainText('cut-off');
  // and "Continue", which the sentence points to, is there and goes on
  await title().fill('Lions at dawn');
  await ask('Write', 'Continue');
  await expect(result().getByRole('heading', { name: 'Next part', level: 3 })).toBeVisible({ timeout: 15_000 });
  await expect(preview()).toContainText(MADE_UP, { timeout: 15_000 });
  await expect(told).toHaveCount(0);
  await panel().getByRole('button', { name: 'Discard' }).click();
});

test('reduced motion: the panel opens and an answer appears with no animation and no transition', async () => {
  const closeIt = async () => {
    await panel().getByRole('button', { name: 'Close the assistant' }).click();
    await expect(panel()).toBeHidden();
  };
  // first the other way round, so the measure is known to see movement when there is some
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  await closeIt();
  await entry().click();
  await expect(panel()).toBeVisible();
  const lively = await moving();
  expect(lively.set.some((x) => /^aside#assistant\.\S* animation \S*ai-in$/.test(x)), lively.set.join(' | ')).toBe(true);
  expect(lively.set.some((x) => / transition /.test(x)), 'buttons fade between colours').toBe(true);
  expect(lively.running.length).toBeGreaterThan(0);

  await win.emulateMedia({ reducedMotion: 'reduce' });
  expect(await win.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  await closeIt();
  await entry().click();
  await expect(panel()).toBeVisible();
  expect(await moving(), 'the panel just opened').toEqual({ set: [], running: [] });
  expect(await panel().evaluate((p) => [getComputedStyle(p).opacity, getComputedStyle(p).transform])).toEqual(['1', 'none']);

  // an answer, while it arrives and when it is whole
  await title().fill('Lions tread slowly');
  await ask('Write', 'Outline');
  await expect(preview()).toContainText('## Lions tread slowly', { timeout: 15_000 });
  expect((await jobNow()).state).toBe('running');
  expect(await moving(), 'the text is arriving').toEqual({ set: [], running: [] });
  await expect(by()).toHaveText('Written by Claude. Check facts before you publish.', { timeout: 15_000 });
  expect(await moving(), 'the answer is whole').toEqual({ set: [], running: [] });
  expect(await preview().evaluate((p) => getComputedStyle(p).opacity)).toBe('1');
  await panel().getByRole('button', { name: 'Discard' }).click();
  await title().fill('Lions at dawn');

  // a list of answers (it rises row by row otherwise)
  await ask('Title and SEO', 'Suggest headlines');
  await expect(panel().getByTestId('ai-headlines').getByRole('button')).toHaveCount(8, { timeout: 15_000 });
  expect(await moving(), 'headline ideas').toEqual({ set: [], running: [] });
  await panel().getByRole('button', { name: 'Back' }).click();

  // a picture (it settles into place otherwise)
  await aiTab('Picture').click();
  await panel().getByRole('button', { name: 'Make the picture' }).click();
  await expect(panel().getByTestId('ai-picture').locator('img')).toBeVisible({ timeout: 15_000 });
  expect(await moving(), 'a picture').toEqual({ set: [], running: [] });
  await panel().getByRole('button', { name: 'Make another' }).click();
  await aiTab('Write').click();
  await win.emulateMedia({ reducedMotion: null });
});

test('Stop gives the request up', async () => {
  await dev('/__dev/delay', { ms: 6000, path: '/v1/sites/mayobe/ai/text' });
  await aiTab('Write').click();
  await panel().getByRole('button', { name: 'Outline', exact: true }).click();
  const stop = panel().getByRole('button', { name: 'Stop' });
  await expect(stop).toBeVisible();
  await expect(stop).toBeFocused();
  await expect(panel().getByText('Writing')).toBeVisible();
  expect((await jobNow()).state).toBe('running');
  await shots('writing');
  await stop.click();
  await expect(said()).toHaveText('Stopped.');
  await expect(result()).toHaveCount(0);
  await expect(await jobNow()).toEqual({ state: 'idle' });
  await dev('/__dev/delay', { ms: 0 });
  // and the next one works
  await panel().getByRole('button', { name: 'Outline', exact: true }).click();
  await expect(preview()).toContainText(MADE_UP, { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Discard' }).click();
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
});

test('the wildlife website: HTML in the preview, HTML into the text, its own search fields', async () => {
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByTestId('site-switcher').getByRole('button', { name: /^Website: / }).click();
  await win.getByRole('menuitemradio', { name: /^Wildlife Universe/ }).click();
  await expect(win.getByTestId('site-said')).toHaveText('Now working on Wildlife Universe.');
  await newPost(win);
  await expect(win.getByTestId('wild-editor')).toBeVisible();
  await title().fill('Dev Otter (Lutra lutra)');
  await openAssistant();
  await panel().getByRole('button', { name: 'Write a draft from the title' }).click();
  await expect(preview().locator('h2')).toHaveText('Dev Otter (Lutra lutra)', { timeout: 15_000 });
  await expect(preview().locator('li')).toHaveCount(2);
  await expect(preview().locator('mark.ai-note')).toHaveText('[check: source for this figure]');
  await expect(by()).toHaveText('Written by Claude. Check facts before you publish.');
  await shots('wild-draft');
  await checkContrast(win, '#assistant', 'assistant, a wildlife draft');
  await panel().getByRole('button', { name: 'Insert at the cursor' }).click();
  await expect(said()).toHaveText('Added to the article.');
  await expect(wildBody()).toHaveValue(/^<h2>Dev Otter \(Lutra lutra\)<\/h2>\n<p>This text was made up by the development server\./);
  // typed in, so the text's own Undo takes it back
  await wildBody().focus();
  await win.keyboard.press('Control+z');
  await expect(wildBody()).toHaveValue('');
  await win.keyboard.press('Control+Shift+z');
  await expect(wildBody()).toHaveValue(/<h2>Dev Otter/);

  // a selection is rewritten in place
  await wildBody().evaluate((el: HTMLTextAreaElement) => {
    const at = el.value.indexOf('<p>A closing paragraph');
    el.focus();
    el.setSelectionRange(at, el.value.length);
    el.dispatchEvent(new Event('select', { bubbles: true }));
  });
  await aiTab('Improve').click();
  await expect(panel().getByTestId('ai-scope')).toContainText('Works on the selected text');
  await panel().getByRole('button', { name: 'More formal', exact: true }).click();
  await expect(preview().locator('h2')).toHaveText('A made-up subject', { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Replace the selection' }).click();
  await expect(wildBody()).toHaveValue(/<\/ul>\n<h2>A made-up subject<\/h2>/);
  await expect(wildBody()).not.toHaveValue(/<p>A closing paragraph, so the answer has more than one block\.<\/p>\n$/);

  await aiTab('Title and SEO').click();
  await panel().getByRole('button', { name: 'Suggest search fields' }).click();
  await expect(panel().getByTestId('ai-seo')).toContainText('A Made-Up Search Title', { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Apply all' }).click();
  await expect(win.getByLabel('Search title')).toHaveValue('Dev Otter (Lutra lutra): A Made-Up Search Title');
  await expect(win.getByLabel('Keywords')).toHaveValue('made-up keyword, development server, second keyword');
  await expect(win.getByLabel('Description', { exact: true })).toHaveValue(/^A made-up description of Dev Otter/);
  await panel().getByRole('button', { name: 'Back' }).click();

  // a picture: made, added to the website's pictures (the library), and used as the cover and in the text
  await aiTab('Picture').click();
  await expect(panel().getByLabel('What it shows')).toHaveValue('Dev Otter (Lutra lutra)');
  await panel().getByRole('button', { name: 'Make the picture' }).click();
  await expect(panel().getByTestId('ai-picture').locator('img')).toBeVisible({ timeout: 15_000 });
  await expect(panel().getByLabel('Credit')).toHaveCount(0);
  await panel().getByLabel('Description').fill('An otter on a river bank');
  await panel().getByRole('button', { name: 'Use as cover' }).click();
  await expect(said()).toHaveText('The picture is the cover now.', { timeout: 20_000 });
  await expect(win.getByLabel('Picture address')).toHaveValue('https://www.wildlifeuniverse.org/media/inline/dev-otter-lutra-lutra-ai.webp');
  await expect(win.getByLabel('Description of the picture')).toHaveValue('An otter on a river bank');
  await shots('wild-picture-cover');
  await reachableBesideSheet(['w-title', 'w-body', 'w-metaTitle', 'w-description', 'w-excerpt', 'w-keywords', 'w-category', 'w-cover', 'w-coverAlt']);
  await panel().getByRole('button', { name: 'Insert in the article' }).click();
  await expect(said()).toHaveText('The picture is in the article.', { timeout: 20_000 });
  await expect(wildBody()).toHaveValue(/<figure class="inline-figure"><img src="\/media\/inline\/dev-otter-lutra-lutra-ai-2\.webp" alt="An otter on a river bank" width="\d+" height="\d+" loading="lazy"><\/figure>/);
  // both are in the website's pictures, as WebP
  const lib = await call('library.list');
  const names = lib.data.items.map((i: any) => i.name);
  expect(names).toContain('dev-otter-lutra-lutra-ai.webp');
  expect(names).toContain('dev-otter-lutra-lutra-ai-2.webp');
  // and WebP from their first bytes in what was written to the website, not only by their names
  const written = ((await (await fetch(`${server.url}/__dev/sites/wildlife/commits`)).json()) as { commits: { additions: { path: string; magic: string; bytes: number }[] }[] }).commits
    .flatMap((c) => c.additions)
    .filter((x) => x.path.includes('dev-otter-lutra-lutra-ai'));
  expect(written.map((x) => x.path).sort()).toEqual(['static/media/inline/dev-otter-lutra-lutra-ai-2.webp', 'static/media/inline/dev-otter-lutra-lutra-ai.webp']);
  for (const x of written) expect([x.magic.slice(0, 4), x.magic.slice(8, 12), x.bytes > 500], x.path).toEqual(['RIFF', 'WEBP', true]);
  await expect(win.getByTestId('wild-save')).toHaveText('Saved', { timeout: 15_000 });
});

test('changing the website while an answer is on its way drops the answer', async () => {
  await dev('/__dev/delay', { ms: 5000, path: '/v1/sites/wildlife/ai/text' });
  await aiTab('Write').click();
  await panel().getByRole('button', { name: 'Outline', exact: true }).click();
  await expect(panel().getByRole('button', { name: 'Stop' })).toBeVisible();
  expect((await jobNow()).state).toBe('running');
  await win.getByTestId('site-switcher').getByRole('button', { name: /^Website: / }).click();
  await win.getByRole('menuitemradio', { name: /^Mayobe Bros/ }).click();
  await expect(win.getByTestId('site-said')).toHaveText('Now working on Mayobe Bros.');
  await expect(await jobNow()).toEqual({ state: 'idle' });
  await win.waitForTimeout(6500); // the answer has come by now, to nobody
  await dev('/__dev/delay', { ms: 0 });
  await expect(await jobNow()).toEqual({ state: 'idle' });
  await newPost(win);
  await title().fill('Lions again');
  await openAssistant();
  await expect(result()).toHaveCount(0);
  await expect(said()).toHaveText('');
  await expect(mdBody()).not.toContainText('made up');
  // and this website's own assistant works
  await panel().getByRole('button', { name: 'Outline', exact: true }).click();
  await expect(preview()).toContainText('## Lions again', { timeout: 15_000 });
  await panel().getByRole('button', { name: 'Discard' }).click();
});

test('a publisher on the wildlife website: the Picture tab says who adds pictures there, and offers nothing to press', async () => {
  await switchSite(pub, 'Wildlife Universe');
  await newPost(pub);
  await expect(pub.getByTestId('wild-editor')).toBeVisible();
  await title(pub).fill('Dev Heron (Ardea cinerea)');
  await openAssistant(pub);
  // the writing tools are theirs here as on the first website
  await panel(pub).getByRole('button', { name: 'Outline', exact: true }).click();
  await expect(preview(pub).locator('h2')).toHaveText('Dev Heron (Ardea cinerea)', { timeout: 15_000 });
  await expect(by(pub)).toHaveText('Written by Claude. Check facts before you publish.');
  await panel(pub).getByRole('button', { name: 'Discard' }).click();

  // the Picture tab is there, and is one sentence
  await aiTab('Picture', pub).click();
  await expect(aiTab('Picture', pub)).toHaveAttribute('aria-selected', 'true');
  const off = panel(pub).getByTestId('ai-off');
  await expect(off).toHaveText('Pictures are added to this website by the Administrator and the admins.');
  await expect(pub.locator('#ai-panel').getByRole('button')).toHaveCount(0);
  await expect(pub.locator('#ai-panel').locator('input, textarea, select')).toHaveCount(0);
  await expect(problem(pub)).toHaveCount(0); // a plain sentence, not an error
  await checkContrast(pub, '#assistant', 'assistant, a publisher on the wildlife website');
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    for (const scheme of ['light', 'dark'] as const) {
      await pub.emulateMedia({ colorScheme: scheme });
      await pub.waitForTimeout(450);
      await pub.screenshot({ path: join(SHOTS, `ai-wild-publisher-picture-1200-${scheme}.png`) });
    }
    await pub.emulateMedia({ colorScheme: 'light' });
  }
  // the other tabs still work after it
  await aiTab('Title and SEO', pub).click();
  await expect(panel(pub).getByRole('button', { name: 'Suggest headlines' })).toBeEnabled();

  // the website's pictures are closed to a publisher on the server too, whatever a window shows
  const commits = async () => (await (await fetch(`${server.url}/__dev/sites/wildlife/commits`)).json()) as { commits: { additions: { path: string }[] }[] };
  const before = (await commits()).commits.length;
  const asPub = (name: string, params?: unknown, body?: unknown) => pub.evaluate(([n, p, b]) => (window as any).e2eCall(n, p, b), [name, params, body] as const);
  expect(await asPub('library.list')).toMatchObject({ ok: false, status: 403 });
  const put = await pub.evaluate(() => {
    // the smallest thing that is WebP by its first bytes, so the refusal is the server's and not the form's
    const bytes = new Uint8Array(32);
    bytes.set([0x52, 0x49, 0x46, 0x46, 24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 12, 0, 0, 0]);
    return (window as any).e2eCall('library.put', { name: 'dev-heron-ai.webp' }, bytes);
  });
  expect(put, JSON.stringify(put)).toMatchObject({ ok: false, status: 403 });
  const after = (await commits()).commits;
  expect(after.length, 'nothing was written to the website').toBe(before);
  expect(after.flatMap((c) => c.additions.map((a) => a.path)).filter((p) => p.includes('dev-heron'))).toEqual([]);

  await expect(pub.getByTestId('wild-save')).toHaveText('Saved', { timeout: 15_000 });
  await pub.getByRole('button', { name: 'All posts' }).click();
  await switchSite(pub, 'Mayobe Bros');
});

test('"Only me" takes the entry away from everyone else', async () => {
  // open to the team: the publisher has the tools
  await newPost(pub);
  await pub.getByLabel('Title', { exact: true }).fill('A post by Pendo');
  await openAssistant(pub);
  await panel(pub).getByRole('button', { name: 'Outline', exact: true }).click();
  await expect(preview(pub)).toContainText('## A post by Pendo', { timeout: 15_000 });
  await expect(by(pub)).toHaveText('Written by Claude. Check facts before you publish.');
  await panel(pub).getByRole('button', { name: 'Discard' }).click();
  await expect(pub.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await pub.getByRole('button', { name: 'All posts' }).click();

  await stepUp();
  const r = await call('settings.putPlain', { plain: 'AI_ACCESS' }, { value: 'owner' });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  await newPost(pub);
  await expect(pub.getByRole('button', { name: 'Save draft' })).toBeVisible();
  await pub.waitForTimeout(1500);
  await expect(entry(pub)).toHaveCount(0);
  await expect(panel(pub)).toHaveCount(0);
  // the server refuses too, whatever the window shows
  const tried = await pub.evaluate(() => (window as any).cms.site.current().then((s: { turn: number }) => (window as any).cms.ai('start', { kind: 'text', tool: 'outline', input: { title: 'x' } }, s.turn)));
  expect(tried.state === 'running' || tried.state === 'failed').toBe(true);
  await expect.poll(async () => (await jobNow(pub)).state, { timeout: 10_000 }).toBe('failed');
  expect(await jobNow(pub)).toMatchObject({ state: 'failed', error: 'forbidden' });
  // the owner still has them
  await expect(entry()).toBeVisible();
});

test('the limit: said in one sentence, with when to try again', async () => {
  // the owner asks 16 times, straight through the bridge (the open panel hears of each answer too and shows the last one)
  await win.evaluate(async () => {
    const cms = (window as any).cms;
    const turn = (await cms.site.current()).turn;
    for (let i = 0; i < 16; i++) {
      await cms.ai('start', { kind: 'text', tool: 'outline', input: { title: `Lions ${i}` } }, turn);
      for (let n = 0; n < 200 && (await cms.ai('status', null, turn)).state === 'running'; n++) await new Promise((r) => setTimeout(r, 25));
    }
  });
  await openAssistant();
  await aiTab('Write').click();
  if (await panel().getByRole('button', { name: 'Discard' }).count()) await panel().getByRole('button', { name: 'Discard' }).click();
  await panel().getByRole('button', { name: 'Outline', exact: true }).click();
  await expect(problem()).toHaveText(/^You have reached the limit for now\. Try again in \d+ (seconds|minutes)\.$/);
  await expect(result()).toHaveCount(0);
});
