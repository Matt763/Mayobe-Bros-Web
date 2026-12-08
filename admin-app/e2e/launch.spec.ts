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
    // window.cms is the only way to main: frozen, the agreed keys, closed route table, no token without a sign-in
    expect(await win.evaluate(() => Object.isFrozen((window as any).cms))).toBe(true);
    expect(await win.evaluate(() => Object.keys((window as any).cms).sort())).toEqual(
      ['acceptInvite', 'call', 'cancelSignIn', 'changePassword', 'copyText', 'deriveAndLogin', 'on', 'pickImage', 'pickPhoto', 'resendCode', 'saveText', 'state', 'submitCodes', 'unlock'],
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
