import { describe, it, expect, vi } from 'vitest';
import { CHANNELS, EVENTS } from '../src/shared/ipc';

const exposed = new Map<string, any>();
const invoke = vi.fn(async (..._a: unknown[]) => 'answer');
const listeners = new Map<string, Set<(...a: unknown[]) => void>>();

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (k: string, v: unknown) => exposed.set(k, v) },
  ipcRenderer: {
    invoke: (...a: unknown[]) => invoke(...a),
    on: (ch: string, fn: (...a: unknown[]) => void) => {
      if (!listeners.has(ch)) listeners.set(ch, new Set());
      listeners.get(ch)!.add(fn);
    },
    removeListener: (ch: string, fn: (...a: unknown[]) => void) => listeners.get(ch)?.delete(fn),
    sendSync: (ch: string) => (ch === 'cms:theme-now' ? 'dark' : undefined),
  },
}));

await import('../src/preload/index');

describe('preload', () => {
  it('exposes only window.cms (and the app version) and nothing else', () => {
    expect([...exposed.keys()].sort()).toEqual(['cms', 'mayobe']);
    const cms = exposed.get('cms');
    expect(Object.keys(cms).sort()).toEqual(['acceptInvite', 'ai', 'call', 'cancelSignIn', 'changePassword', 'commentCounts', 'copyReport', 'copyText', 'createPassword', 'deriveAndLogin', 'on', 'openPreview', 'passkey', 'pickPhoto', 'resendCode', 'saveText', 'setThemePref', 'shareLink', 'site', 'state', 'submitCodes', 'subscriberCounts', 'unlock', 'update', 'video']);
    expect(Object.isFrozen(cms)).toBe(true);
    expect(Object.keys(exposed.get('mayobe'))).toEqual(['version', 'theme']);
    expect(Object.isFrozen(exposed.get('mayobe'))).toBe(true);
    // main's current choice, asked synchronously on load
    expect(exposed.get('mayobe').theme).toBe('dark');
    // the update group is the one frozen object: five functions and nothing else
    expect(Object.isFrozen(cms.update)).toBe(true);
    expect(Object.keys(cms.update).sort()).toEqual(['check', 'download', 'install', 'later', 'state']);
    // the site group, frozen too: three functions and nothing else
    expect(Object.isFrozen(cms.site)).toBe(true);
    expect(Object.keys(cms.site).sort()).toEqual(['choose', 'current', 'load']);
    for (const [k, v] of Object.entries(cms)) {
      if (k === 'update' || k === 'site') for (const f of Object.values(cms[k])) expect(typeof f).toBe('function');
      else expect(typeof v).toBe('function');
    }
  });

  it('forwards to the fixed channels', async () => {
    const cms = exposed.get('cms');
    await cms.site.load();
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.site, 'load');
    // the AI job: always the op, what to start (or null) and the turn (-1 when the page does not know it: never a turn)
    await cms.ai('status');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.ai, 'status', null, -1);
    await cms.ai('start', { kind: 'text', tool: 'outline', input: { title: 'T' } }, 4);
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.ai, 'start', { kind: 'text', tool: 'outline', input: { title: 'T' } }, 4);
    await cms.site.choose('wildlife');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.site, 'choose', 'wildlife');
    expect(await cms.call('me.get')).toBe('answer');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.call, 'me.get', undefined, undefined, undefined);
    await cms.call('posts.list', {}, undefined, 4); // the turn: which choice of website the page made this call for
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.call, 'posts.list', {}, undefined, 4);
    await cms.deriveAndLogin('a@b.co', 'pw');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.login, 'a@b.co', 'pw');
    await cms.submitCodes({ totp: '123456' });
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.codes, { totp: '123456' });
    await cms.resendCode();
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.resend);
    await cms.cancelSignIn();
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.cancelSignIn);
    await cms.acceptInvite('a@b.co', 'CODE', 'pw');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.accept, 'a@b.co', 'CODE', 'pw');
    await cms.unlock('pw');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.unlock, 'pw', undefined);
    await cms.unlock('pw', 'a@b.co');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.unlock, 'pw', 'a@b.co');
    await cms.changePassword('a', 'b', undefined, 'R');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.password, 'a', 'b', undefined, 'R');
    await cms.state();
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.state);
    await cms.pickPhoto();
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.pickPhoto);
    await cms.saveText('codes.txt', 'ABCD-EFGH');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.saveText, 'codes.txt', 'ABCD-EFGH');
    await cms.shareLink('telegram', 'https://mayobebros.com/get-app/abcdefghjk', 5);
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.shareLink, 'telegram', 'https://mayobebros.com/get-app/abcdefghjk', 5);
    await cms.copyText('ABCDE23456');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.copyText, 'ABCDE23456');
    await cms.setThemePref('dark');
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.setTheme, 'dark');
    for (const op of ['state', 'check', 'download', 'install', 'later']) {
      await cms.update[op]();
      expect(invoke).toHaveBeenLastCalledWith(CHANNELS.update, op);
    }
  });

  it('on() takes only the allowed events, hides the IPC event and can unsubscribe', () => {
    const cms = exposed.get('cms');
    expect(() => cms.on('cms:call', () => {})).toThrow();
    expect(() => cms.on('app:signed-out', 'not a function')).toThrow();
    const cb = vi.fn();
    const off = cms.on(EVENTS.signedOut, cb);
    for (const fn of listeners.get(EVENTS.signedOut) ?? []) fn({ sender: 'ipc internals' }, 'extra');
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith();
    off();
    expect(listeners.get(EVENTS.signedOut)?.size).toBe(0);
    expect(typeof cms.on(EVENTS.locked, () => {})).toBe('function');
    expect(typeof cms.on(EVENTS.accountOff, () => {})).toBe('function');
    expect(typeof cms.on(EVENTS.deviceRemoved, () => {})).toBe('function');
    expect(typeof cms.on(EVENTS.sessionDaily, () => {})).toBe('function');
    expect(typeof cms.on(EVENTS.sessionUnlock, () => {})).toBe('function');
    expect(typeof cms.on('app:update-state', () => {})).toBe('function');
  });
});
