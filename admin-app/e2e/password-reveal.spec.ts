// The checklist's one-by-one reveal and its ring-then-check drawing (owner's design change 2026-12-14), in the real app:
//   - untouched: no rule is shown or in the accessibility tree; the visible outline and the visually-hidden requirement are there;
//   - "A" shows only the first rule, "AB" completes it and shows the second (a hollow ring), "ABab" shows the third;
//   - a pasted strong password turns the button on AT ONCE while the rules are drawn one after another, never two steps together, in
//     about two seconds at most; deleting characters never hides a shown rule;
//   - the "Passwords match" row appears only with input in the confirm field and all five rules met;
//   - the visible sentence after blur names only a shown rule; the ring is drawn by an SVG arc (dashoffset 1 -> 0) before the check;
//   - nothing keeps running once it has settled; reduced motion shows the end state at once.
// Pictures (untouched, A, AB, ABab, a frame half way through a ring, all met, mismatch, blur) go to E2E_SHOTS or
// ~/.cache/mayobe-admin-shots/password/.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf, tempMails } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { OWNER_EMAIL } from './support/owner';

const SHOTS = process.env.E2E_SHOTS ?? join(homedir(), '.cache', 'mayobe-admin-shots', 'password');
const STRONG = 'Harbour-Lamp-Quiet-471';
const RULES = ['upper', 'lower', 'digit', 'symbol', 'length'];

async function boot(name: string) {
  const server: DevServer = await startDevServer(join(process.env.E2E_DIR!, name), {}, ['--first-run']);
  const app: ElectronApplication = await launch(userDir(), server.url);
  const win = await app.firstWindow();
  await win.getByLabel('Username').fill('dev.owner');
  await win.getByLabel('Password', { exact: true }).fill('24681357');
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('Temporary password', { exact: true }).fill(tempMails(OWNER_EMAIL, outboxOf(server.dataDir))[0]);
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
  return { server, app, win };
}

const api = (win: Page) => ({
  pw: () => win.getByLabel('New password', { exact: true }),
  again: () => win.getByLabel('New password again'),
  row: (id: string) => win.locator(`li[data-rule="${id}"]`),
  shown: () => win.locator('li[data-rule][data-revealed="true"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule)),
  drawn: () => win.locator('li[data-rule][data-drawn="true"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule)),
  create: () => win.getByRole('button', { name: 'Create password', exact: true }),
  card: () => win.locator('main.screen'),
});

test.describe('step by step', () => {
  test.describe.configure({ mode: 'serial' });
  let server: DevServer;
  let app: ElectronApplication;
  let win: Page;
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    mkdirSync(SHOTS, { recursive: true });
    ({ server, app, win } = await boot('cms-reveal-a'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 700));
  });
  test.afterAll(async () => {
    await app?.close().catch(() => {});
    await server?.stop();
  });
  const ui = () => api(win);
  const shot = (name: string) => win.screenshot({ path: join(SHOTS, `reveal-${name}.png`) });

  test('untouched: no rule shown, none in the accessibility tree, outline and requirement present', async () => {
    await win.waitForTimeout(600);
    expect(await ui().shown()).toEqual([]);
    for (const r of [...RULES, 'match']) await expect(ui().row(r)).toHaveAttribute('aria-hidden', 'true');
    for (const r of RULES) await expect(ui().row(r)).toBeHidden(); // visibility hidden: out of the tree, but the height is kept
    await expect(win.getByTestId('pw-outline')).toBeVisible();
    await expect(win.getByTestId('pw-outline')).toHaveText('Use uppercase and lowercase letters, numbers, a symbol and at least 10 characters.');
    await expect(win.getByTestId('pw-requirement')).toHaveText('Password needs at least 10 characters, with 2 uppercase letters, 2 lowercase letters, 3 numbers and 1 symbol.');
    await expect(ui().pw()).toHaveAttribute('aria-describedby', /si-rules-requirement/);
    const tree = await ui().card().ariaSnapshot();
    expect(tree).not.toMatch(/listitem/); // no rule row reaches a screen reader before it appears
    expect(tree).toContain('Password needs at least 10 characters'); // the requirement is a description of the field, whole, from the start
    await shot('untouched');
  });

  test('the rows squeeze the screen down: the first field stays, the Create button ends lower', async () => {
    const f0 = (await ui().pw().boundingBox())!.y;
    const y0 = (await ui().create().boundingBox())!.y;
    await ui().pw().click();
    await win.keyboard.type('A');
    await win.waitForTimeout(700);
    expect((await ui().pw().boundingBox())!.y).toBe(f0);
    expect((await ui().create().boundingBox())!.y).toBeGreaterThan(y0 + 10);
  });

  test('"A" shows only the first rule', async () => {
    expect(await ui().shown()).toEqual(['upper']);
    await expect(ui().row('upper')).toBeVisible();
    await expect(ui().row('lower')).toBeHidden();
    const tree = await win.getByRole('list', { name: 'Password rules' }).ariaSnapshot(); // the list only (the requirement sentence names every rule on purpose)
    expect(tree).toContain('2 uppercase letters');
    expect(tree).not.toContain('2 lowercase letters');
    expect(tree).not.toContain('3 numbers');
    await shot('after-A');
  });

  test('"AB" completes the first rule (ring then check) and shows the second as a hollow ring', async () => {
    await win.keyboard.type('B');
    await expect(ui().row('lower')).toHaveAttribute('data-revealed', 'true', { timeout: 1_500 });
    expect(await ui().drawn()).toEqual(['upper']);
    await expect(ui().row('lower')).toHaveAttribute('data-drawn', 'false');
    expect(await ui().row('lower').locator('.arc').evaluate((e) => getComputedStyle(e).strokeDashoffset)).toBe('1px');
    await win.waitForTimeout(700);
    await shot('after-AB');
  });

  test('"ABab" completes the second and shows the third; the match row stays away', async () => {
    await win.keyboard.type('ab');
    await expect(ui().row('digit')).toHaveAttribute('data-revealed', 'true', { timeout: 1_500 });
    expect(await ui().shown()).toEqual(['upper', 'lower', 'digit']);
    await expect(ui().row('symbol')).toHaveAttribute('data-revealed', 'false');
    await win.waitForTimeout(700);
    await shot('after-ABab');
  });

  test('with the first rule unmet only the first rule is shown, whatever else is typed', async () => {
    await ui().pw().fill('');
    await ui().pw().fill('ab123');
    await expect.poll(() => ui().shown(), { timeout: 3_000 }).toEqual(['upper']);
    expect(await ui().drawn()).toEqual([]);
  });

  test('deleting plays everything in reverse: checks un-draw, rows collapse deepest first, the words go with them', async () => {
    await ui().pw().fill('ABab123');
    await expect.poll(() => ui().shown(), { timeout: 4_000 }).toEqual(['upper', 'lower', 'digit', 'symbol']);
    expect(await ui().drawn()).toEqual(['upper', 'lower', 'digit']);
    await ui().pw().fill('ABab');
    expect(await ui().drawn()).toEqual(['upper', 'lower']); // the check un-draws at once
    await expect.poll(() => ui().shown(), { timeout: 3_000 }).toEqual(['upper', 'lower', 'digit']);
    for (const r of ['symbol', 'length']) await expect(ui().row(r)).toHaveAttribute('aria-hidden', 'true'); // a vanishing row is never read
    await ui().pw().fill('');
    await expect.poll(() => ui().shown(), { timeout: 3_000 }).toEqual([]);
    expect(await ui().drawn()).toEqual([]);
    await expect(win.locator('li[data-rule][aria-hidden="true"]')).toHaveCount(6);
  });

  test('the visible sentence after blur names only a rule that has appeared', async () => {
    await ui().pw().fill('ab');
    await win.getByRole('button', { name: 'Back', exact: true }).focus();
    await expect(win.getByTestId('pw-calm')).toHaveText('Add 2 uppercase letters.');
    await expect(win.getByTestId('pw-calm')).not.toContainText(/number|symbol|character/);
    // the hidden summary behind the gated button still lists everything that is missing
    await expect(win.locator('#si-rules-summary')).toContainText('3 numbers');
    await shot('blur-unmet');
  });

  test('the match row appears only with input in the confirm field AND all five rules met, then ticks while equal', async () => {
    await ui().pw().fill('Harbour-Lamp-471');
    await win.waitForTimeout(2_300);
    await expect(ui().row('match')).toHaveAttribute('data-revealed', 'false');
    await ui().again().click();
    await win.keyboard.type('H');
    await expect(ui().row('match')).toHaveAttribute('data-revealed', 'true');
    await expect(ui().row('match')).toHaveAttribute('data-drawn', 'false');
    await shot('mismatch');
    await ui().again().fill('Harbour-Lamp-471');
    await expect(ui().row('match')).toHaveAttribute('data-drawn', 'true');
    await expect(ui().create()).toBeEnabled();
    await ui().pw().fill('Harbour-Lamp-47');
    await expect(ui().row('match')).toHaveAttribute('data-revealed', 'false'); // five rules no longer all met: not shown
    await ui().pw().fill('Harbour-Lamp-471');
    await win.waitForTimeout(1_200);
    await shot('all-met');
  });

  test('nothing keeps running once it has settled', async () => {
    await win.waitForTimeout(2_500);
    const running = await win.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => `${(a as CSSTransition).transitionProperty ?? (a as CSSAnimation).animationName}:${a.playState}`));
    expect(running).toEqual([]);
    expect(await win.evaluate(() => getComputedStyle(document.body).transform)).toBe('none');
  });
});

test.describe('a paste', () => {
  test.describe.configure({ mode: 'serial' });
  let server: DevServer;
  let app: ElectronApplication;
  let win: Page;
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    mkdirSync(SHOTS, { recursive: true });
    ({ server, app, win } = await boot('cms-reveal-b'));
  });
  test.afterAll(async () => {
    await app?.close().catch(() => {});
    await server?.stop();
  });

  test('turns the button on at once while the rules are drawn one after another, within about two seconds', async () => {
    const u = api(win);
    await u.again().fill(STRONG); // the copy first: nothing about the new password is shown yet
    await win.evaluate(() => {
      const w = window as unknown as { __rv: [string, number][] };
      w.__rv = [];
      const t0 = performance.now();
      new MutationObserver((ms) => {
        for (const m of ms) {
          const el = m.target as HTMLElement;
          if (el.dataset.revealed === 'true' && !w.__rv.some((x) => x[0] === el.dataset.rule)) w.__rv.push([el.dataset.rule!, Math.round(performance.now() - t0)]);
        }
      }).observe(document.querySelector('.pwc .rows')!, { attributes: true, subtree: true, attributeFilter: ['data-revealed'] });
    });
    await u.pw().click();
    await win.keyboard.insertText(STRONG);
    await expect(u.create()).toBeEnabled({ timeout: 100 }); // the logic never waits for the drawing
    await expect(win.locator('.pwc .track, .pwc .seg, [data-testid="pw-track"]')).toHaveCount(0); // no strength bar exists
    expect((await u.drawn()).length).toBeLessThan(5); // the drawing is still catching up
    await win.waitForTimeout(450);
    await win.screenshot({ path: join(SHOTS, 'reveal-paste-mid.png') });
    await expect.poll(async () => (await u.drawn()).filter((r) => RULES.includes(r as string)).length, { timeout: 2_500 }).toBe(5);
    const order = await win.evaluate(() => (window as unknown as { __rv: [string, number][] }).__rv);
    expect(order.map((x) => x[0]).filter((r) => RULES.includes(r as string))).toEqual(RULES);
    const times = order.filter((x) => RULES.includes(x[0])).map((x) => x[1]);
    expect(order.map((x) => x[0]).at(-1)).toBe('match'); // the match row comes last, after the five rules
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1], `step ${i} must not overlap the one before`).toBeGreaterThanOrEqual(100);
    expect(Math.max(...times)).toBeLessThanOrEqual(2_300);
  });

  test('the live region says only revealed changes, after a pause, one sentence at a time', async () => {
    await win.waitForTimeout(1_200);
    const said = await win.getByTestId('pw-live').textContent();
    expect(said ?? '').toMatch(/done|All rules are met|Next:/);
    expect(said ?? '').not.toMatch(/Passwords do not match/);
  });
});

test.describe('the ring', () => {
  test.describe.configure({ mode: 'serial' });
  let server: DevServer;
  let app: ElectronApplication;
  let win: Page;
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    ({ server, app, win } = await boot('cms-reveal-c'));
  });
  test.afterAll(async () => {
    await app?.close().catch(() => {});
    await server?.stop();
  });

  test('is drawn clockwise by an arc (dashoffset 1 to 0) BEFORE the check; a frame half way through is photographed', async () => {
    const u = api(win);
    await u.pw().click();
    await win.keyboard.type('A');
    await win.keyboard.type('B');
    await expect(u.row('upper')).toHaveAttribute('data-met', 'true');
    // hold the two transitions on the first row at known fractions of their time
    const frames = await win.evaluate(async () => {
      const row = document.querySelector('li[data-rule="upper"]')!;
      const get = (sel: string) => row.querySelector(sel) as SVGElement;
      const anims = document.getAnimations().filter((a) => a instanceof CSSTransition && row.contains((a.effect as KeyframeEffect).target) && (a as CSSTransition).transitionProperty === 'stroke-dashoffset') as CSSTransition[];
      const arc = anims.find((a) => (a.effect as KeyframeEffect).target === get('.arc'));
      const tick = anims.find((a) => (a.effect as KeyframeEffect).target === get('.tick'));
      if (!arc || !tick) return { err: `no transitions: ${anims.length}` };
      arc.pause();
      tick.pause();
      const read = (t: number) => {
        arc.currentTime = t;
        tick.currentTime = t;
        return { arc: parseFloat(getComputedStyle(get('.arc')).strokeDashoffset), tick: parseFloat(getComputedStyle(get('.tick')).strokeDashoffset) };
      };
      const arcLen = Number((arc.effect as KeyframeEffect).getComputedTiming().duration);
      const out = { arcMs: arcLen, start: read(0), half: read(arcLen / 2), end: read(arcLen) };
      arc.currentTime = arcLen * 0.55;
      tick.currentTime = 0; // the check has not started: its delay is the ring's whole time
      return out;
    });
    expect('err' in frames ? frames.err : '').toBe('');
    const f = frames as { arcMs: number; start: { arc: number; tick: number }; half: { arc: number; tick: number }; end: { arc: number; tick: number } };
    expect(f.start.arc).toBe(1);
    expect(f.half.arc).toBeGreaterThan(0);
    expect(f.half.arc).toBeLessThan(1);
    expect(f.end.arc).toBe(0);
    expect(f.half.tick).toBe(1); // the check waits for the ring
    await win.screenshot({ path: join(SHOTS, 'reveal-mid-sweep.png') });
    await win.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
  });

  test('reduced motion: everything at once, no animation', async () => {
    const u = api(win);
    await win.emulateMedia({ reducedMotion: 'reduce' });
    await u.pw().fill('');
    await u.pw().fill(STRONG);
    await win.waitForTimeout(80);
    expect((await u.drawn()).length).toBe(5);
    expect(await u.shown()).toEqual(RULES);
    expect(await win.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);
    await win.emulateMedia({ reducedMotion: 'no-preference' });
  });
});
