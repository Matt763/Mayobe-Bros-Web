import { test, expect } from '@playwright/test';
import { launch } from './support/app';

test('the app opens on the sign-in screen', async () => {
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    // the renderer has no Node and only the frozen bridge
    expect(await win.evaluate(() => typeof (globalThis as any).require)).toBe('undefined');
    expect(await win.evaluate(() => typeof (globalThis as any).process)).toBe('undefined');
    expect(await win.evaluate(() => Object.isFrozen((window as any).mayobe))).toBe(true);
    expect(await win.evaluate(() => Object.keys((window as any).mayobe))).toEqual(['version', 'theme']);
    // window.cms is the only way to main: frozen, the agreed keys, closed route table, no token without a sign-in
    expect(await win.evaluate(() => Object.isFrozen((window as any).cms))).toBe(true);
    expect(await win.evaluate(() => Object.keys((window as any).cms).sort())).toEqual(
      ['acceptInvite', 'ai', 'call', 'cancelSignIn', 'changePassword', 'commentCounts', 'copyReport', 'copyText', 'createPassword', 'deriveAndLogin', 'on', 'openPreview', 'passkey', 'pickPhoto', 'resendCode', 'saveText', 'setThemePref', 'shareLink', 'site', 'state', 'submitCodes', 'subscriberCounts', 'unlock', 'update', 'video'],
    );
    expect(await win.evaluate(() => (window as any).cms.call('nope').then(() => 'resolved', () => 'rejected'))).toBe('rejected');
    const me = await win.evaluate(() => (window as any).cms.call('me.get'));
    expect(me.ok).toBe(false);
    expect(['signed_out', 'no_server']).toContain(me.error);
    expect(await win.evaluate(() => typeof (window as any).ipcRenderer)).toBe('undefined');
    // navigation away is blocked
    const before = win.url();
    await win.evaluate(() => { location.href = 'https://example.com/'; });
    await win.waitForTimeout(500);
    expect(win.url()).toBe(before);
    // window.open never makes a window
    await win.evaluate(() => { window.open('https://example.com/'); });
    await win.waitForTimeout(500);
    expect(app.windows().length).toBe(1);
  } finally {
    await app.close();
  }
});

test('System follows the computer light or dark setting live, in the brand theme before sign-in', async () => {
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    const root = win.locator('html');
    await expect(root).toHaveAttribute('data-role', 'brand');
    // System is the default choice
    expect(await win.evaluate(() => localStorage.getItem('mb-admin-theme'))).toBe('system');
    await win.emulateMedia({ colorScheme: 'light' });
    await expect(root).toHaveAttribute('data-mode', 'light');
    const lightPage = await win.evaluate(() => getComputedStyle(document.body).backgroundColor);
    // focus stays where it was while the colours change
    await win.locator('#si-email').focus();
    await win.emulateMedia({ colorScheme: 'dark' });
    await expect(root).toHaveAttribute('data-mode', 'dark');
    expect(await win.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(lightPage);
    expect(await win.evaluate(() => document.activeElement?.id)).toBe('si-email');
    await win.emulateMedia({ colorScheme: 'light' });
    await expect(root).toHaveAttribute('data-mode', 'light');
  } finally {
    await app.close();
  }
});
