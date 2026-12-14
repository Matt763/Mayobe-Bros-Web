// The checklist's check marks are EARNED (owner's design change 2026-12-14), in the real app with real input events:
//   - untouched (also after focus alone): every row is a hollow neutral ring, the track is empty, the summary and the live
//     region say nothing, an empty confirm field does not match an empty password;
//   - typing: "A" earns nothing, "AB" earns only the uppercase row, deleting takes it back; an unmet row is NOT red while typing;
//   - blur with rules unmet: only then the FIRST unmet row's words are tinted (no cross) and a calm sentence says what to add; the next keystroke clears it;
//   - a paste and a password manager's autofill (both are input events) earn every row and turn the button on;
//   - reduced motion: the end state at once, no animation; the live region says one sentence, never on mount.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf, tempMails } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const STRONG = 'Harbour-Lamp-Quiet-471';
let server: DevServer;
let app: ElectronApplication;
let win: Page;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-earned'), {}, ['--first-run']);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await win.getByLabel('Username').fill('dev.owner');
  await win.getByLabel('Password', { exact: true }).fill('24681357');
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('Temporary password', { exact: true }).fill(tempMails(OWNER_EMAIL, outboxOf(server.dataDir))[0]);
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
});
test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

const pw = () => win.getByLabel('New password', { exact: true });
const again = () => win.getByLabel('New password again');
const row = (id: string) => win.locator(`li[data-rule="${id}"]`);
const met = async () => win.locator('li[data-rule][data-met="true"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule));
const live = () => win.getByTestId('pw-live');
const summary = () => win.locator('#si-rules-summary');
const create = () => win.getByRole('button', { name: 'Create password', exact: true });
const colourOf = (id: string) => row(id).evaluate((e) => getComputedStyle(e).color);

test('untouched: a calm neutral state, nothing earned, nothing said', async () => {
  await win.waitForTimeout(900);
  expect(await met()).toEqual([]);
  await expect(win.locator('li[data-rule][data-emph="true"]')).toHaveCount(0);
  await expect(win.getByTestId('pw-track')).toHaveAttribute('data-on', '0');
  await expect(win.locator('.pwc .count')).toHaveCount(0);
  await expect(summary()).toHaveText('');
  await expect(live()).toHaveText('');
  await expect(create()).toBeDisabled();
  expect(await win.locator('.pwc .ring path.tick').evaluateAll((els) => els.map((e) => getComputedStyle(e).strokeDashoffset))).toEqual(Array(6).fill('1px'));
});

test('focus alone is not use: still untouched, still silent', async () => {
  await pw().focus();
  await again().focus();
  await win.keyboard.press('Tab');
  await pw().focus();
  await win.waitForTimeout(700);
  expect(await met()).toEqual([]);
  await expect(summary()).toHaveText('');
  await expect(live()).toHaveText('');
  // leaving an untouched field emphasises nothing
  await win.getByRole('button', { name: 'Back', exact: true }).focus();
  await expect(win.locator('li[data-rule][data-emph="true"]')).toHaveCount(0);
});

test('an empty confirm field does not match an empty password, even after being clicked', async () => {
  await again().click();
  await win.getByRole('button', { name: 'Back', exact: true }).focus();
  await expect(row('match')).toHaveAttribute('data-met', 'false');
  await expect(row('match')).toHaveAttribute('data-emph', 'false');
});

test('typing: "A" earns nothing, "AB" earns only the uppercase row, deleting takes it back; no red while typing', async () => {
  const neutral = await colourOf('lower');
  await pw().click();
  await win.keyboard.type('A');
  expect(await met()).toEqual([]);
  await win.keyboard.type('B');
  expect(await met()).toEqual(['upper']);
  await expect(live()).toHaveText('2 uppercase letters: done', { timeout: 3_000 });
  await expect(summary()).toContainText('Add 2 lowercase letters');
  expect(await colourOf('lower')).toBe(await colourOf('digit')); // unmet rows share one calm colour...
  expect(await win.locator('li[data-rule][data-emph="true"]').count()).toBe(0); // ...and none is emphasised
  expect(neutral).not.toBe('');
  await win.keyboard.press('Backspace');
  expect(await met()).toEqual([]);
  await expect(win.getByTestId('pw-track')).toHaveAttribute('data-on', '0');
  await expect(live()).toHaveText('2 uppercase letters: not done', { timeout: 3_000 });
});

test('blur with unmet rules: only then a subtle emphasis on the words (no cross); the next keystroke clears it', async () => {
  await pw().fill('AB');
  const calm = await colourOf('lower');
  await win.getByRole('button', { name: 'Back', exact: true }).focus(); // leaves the field
  await expect(win.locator('li[data-rule="lower"]')).toHaveAttribute('data-emph', 'true');
  await expect(win.locator('li[data-rule="upper"]')).toHaveAttribute('data-emph', 'false'); // a met row is never emphasised
  await expect(win.locator('li[data-rule="digit"]')).toHaveAttribute('data-emph', 'false'); // only the FIRST unmet row is tinted
  await expect(win.getByTestId('pw-calm')).toHaveText('Add 2 lowercase letters, 3 numbers, 1 symbol, 10 characters.'); // and a calm sentence says what to add
  await win.waitForTimeout(400);
  expect(await colourOf('lower')).not.toBe(calm);
  await expect(win.locator('.pwc .ring svg path')).toHaveCount(6); // the check path only: no cross is ever drawn
  await pw().click();
  await win.keyboard.type('c');
  await expect(win.locator('li[data-rule][data-emph="true"]')).toHaveCount(0);
});

test('the match row is earned by typing in the confirm field, shows no red while typing, and needs equality', async () => {
  await pw().fill(STRONG);
  await again().click();
  await win.keyboard.type(STRONG.slice(0, 5));
  await expect(row('match')).toHaveAttribute('data-met', 'false');
  await expect(row('match')).toHaveAttribute('data-emph', 'false');
  await win.getByRole('button', { name: 'Back', exact: true }).focus();
  await expect(row('match')).toHaveAttribute('data-emph', 'false'); // a mismatch is said once: by the field's own message
  await expect(win.locator('.field-error', { hasText: 'Passwords do not match.' })).toHaveCount(1);
  await again().fill(STRONG);
  await expect(row('match')).toHaveAttribute('data-met', 'true');
  await expect(create()).toBeEnabled();
  await again().fill('');
  await expect(row('match')).toHaveAttribute('data-met', 'false');
  await expect(create()).toBeDisabled();
});

test('a paste earns every row at once and turns the button on', async () => {
  await pw().fill('');
  await again().fill('');
  await pw().click();
  await win.keyboard.insertText(STRONG); // one input event, like a paste
  await again().click();
  await win.keyboard.insertText(STRONG);
  await expect(win.getByTestId('pw-track')).toHaveAttribute('data-on', '5');
  expect((await met()).sort()).toEqual(['digit', 'length', 'lower', 'match', 'symbol', 'upper']);
  await expect(create()).toBeEnabled();
});

test('a password manager\'s autofill (an input event with no key press) counts as use', async () => {
  await pw().fill('');
  await again().fill('');
  await expect(create()).toBeDisabled();
  for (const id of ['si-new', 'si-again']) {
    await win.evaluate(([i, v]) => {
      const el = document.getElementById(i) as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, [id, STRONG]);
  }
  await expect(create()).toBeEnabled();
  expect((await met()).length).toBe(6);
});

test('reduced motion: the end state at once and no animation at all', async () => {
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await pw().fill('');
  await pw().fill(STRONG);
  await again().fill(STRONG);
  await win.waitForTimeout(150);
  expect((await met()).length).toBe(6);
  const running = await win.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => `${(a as CSSTransition).transitionProperty ?? (a as CSSAnimation).animationName} ${(a.effect as KeyframeEffect).target?.className}`));
  expect(running).toEqual([]);
  expect(await win.locator('.pwc .ring path.tick').first().evaluate((e) => getComputedStyle(e).strokeDashoffset)).toBe('0px');
  await win.emulateMedia({ reducedMotion: 'no-preference' });
});
