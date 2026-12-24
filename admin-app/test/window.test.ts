import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { windowOptions, hardenApp, allowExternal, externalHosts, rendererDevUrl, debugSwitch } from '../src/main/window';

// media-src: a ::video in the editor's preview plays from the live site (the srcdoc frame inherits this policy)
const CSP = "default-src 'self'; img-src 'self' data: https://mayobebros.com https://www.wildlifeuniverse.org https://upload.wikimedia.org https://live.staticflickr.com https://inaturalist-open-data.s3.amazonaws.com; media-src https://mayobebros.com; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; manifest-src 'none'";

describe('windowOptions', () => {
  const o = windowOptions();
  it('locks the renderer down', () => {
    expect(o.webPreferences?.contextIsolation).toBe(true);
    expect(o.webPreferences?.sandbox).toBe(true);
    expect(o.webPreferences?.nodeIntegration).toBe(false);
    expect(o.webPreferences?.webSecurity).toBe(true);
    expect(o.webPreferences?.nodeIntegrationInWorker).toBe(false);
    expect(o.webPreferences?.nodeIntegrationInSubFrames).toBe(false);
    expect(o.webPreferences?.webviewTag).toBe(false);
    expect(o.webPreferences?.allowRunningInsecureContent).toBe(false);
  });
  it('loads the preload script and has the agreed size', () => {
    expect(o.webPreferences?.preload).toMatch(/preload[\\/]index\.(m?js|cjs)$/);
    expect([o.width, o.height, o.minWidth, o.minHeight]).toEqual([1280, 820, 960, 640]);
  });
});

describe('renderer index.html', () => {
  it('carries exactly the agreed Content-Security-Policy', () => {
    const html = readFileSync(fileURLToPath(new URL('../src/renderer/index.html', import.meta.url)), 'utf8');
    const m = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/);
    expect(m?.[1]).toBe(CSP);
  });
});

const HOSTS = ['mayobebros.com', 'www.mayobebros.com', 'mayobe-cms.example.workers.dev'];

describe('externalHosts', () => {
  it('is the site plus the CMS host when CMS_URL is set', () => {
    expect(externalHosts()).toEqual(['mayobebros.com', 'www.mayobebros.com']);
    expect(externalHosts('https://mayobe-cms.example.workers.dev')).toEqual([...HOSTS]);
    expect(externalHosts('not a url')).toEqual(['mayobebros.com', 'www.mayobebros.com']);
  });
});

describe('allowExternal', () => {
  it('returns the normalised https address only for allowed hosts right after a gesture', () => {
    expect(allowExternal('https://mayobebros.com/post/', 100, HOSTS)).toBe('https://mayobebros.com/post/');
    expect(allowExternal('https://WWW.mayobebros.com', 100, HOSTS)).toBe('https://www.mayobebros.com/');
    expect(allowExternal('https://mayobebros.com/post/', 5000, HOSTS)).toBe(null);
    expect(allowExternal('https://mayobebros.com/post/', Infinity, HOSTS)).toBe(null);
    for (const u of [
      'https://example.com/', 'https://mayobebros.com.evil.test/', 'https://evilmayobebros.com/',
      'https://user@mayobebros.com/', 'https://user:pw@mayobebros.com/', 'http://mayobebros.com/',
      'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@mayobebros.com', 'not a url',
    ]) expect(allowExternal(u, 10, HOSTS), u).toBe(null);
  });
});

describe('rendererDevUrl', () => {
  it('uses the dev server only when unpackaged and on localhost or 127.0.0.1', () => {
    expect(rendererDevUrl(false, 'http://localhost:5173/')).toBe('http://localhost:5173/');
    expect(rendererDevUrl(false, 'http://127.0.0.1:5199')).toBe('http://127.0.0.1:5199/');
    expect(rendererDevUrl(true, 'http://localhost:5173/')).toBe(null);
    expect(rendererDevUrl(false, undefined)).toBe(null);
    for (const u of ['https://localhost:5173/', 'http://example.com/', 'http://localhost.evil.test/', 'http://user@localhost:5173/', 'file:///x', 'junk'])
      expect(rendererDevUrl(false, u), u).toBe(null);
  });
});

describe('hardenApp', () => {
  function fakeContents() {
    const c = new EventEmitter() as any;
    c.handlers = {} as Record<string, Function>;
    c.setWindowOpenHandler = (h: Function) => { c.handlers.open = h; };
    c.session = {
      setPermissionRequestHandler: (h: Function) => { c.handlers.req = h; },
      setPermissionCheckHandler: (h: Function) => { c.handlers.check = h; },
      setDevicePermissionHandler: (h: Function) => { c.handlers.device = h; },
    };
    return c;
  }
  function setup() {
    const app = new EventEmitter() as any;
    const opened: string[] = [];
    hardenApp(app, { openExternal: async (u: string) => { opened.push(u); }, hosts: HOSTS });
    const c = fakeContents();
    app.emit('web-contents-created', {}, c);
    return { c, opened };
  }
  function prevented(c: any, name: string, ...args: unknown[]) {
    let p = false;
    c.emit(name, { preventDefault: () => { p = true; } }, ...args);
    return p;
  }
  it('a second website\'s front page opens only while the server lists that website', () => {
    const app = new EventEmitter() as any;
    const opened: string[] = [];
    let more: string[] = [];
    hardenApp(app, { openExternal: async (u: string) => { opened.push(u); }, hosts: HOSTS, moreHosts: () => more });
    const c = fakeContents();
    app.emit('web-contents-created', {}, c);
    const press = (url: string) => {
      c.emit('input-event', {}, { type: 'mouseUp' });
      return c.handlers.open({ url });
    };
    expect(press('https://www.wildlifeuniverse.org/')).toEqual({ action: 'deny' });
    expect(opened).toEqual([]);
    more = ['www.wildlifeuniverse.org'];
    press('https://www.wildlifeuniverse.org/');
    press('http://www.wildlifeuniverse.org/');
    press('https://evil.example/');
    expect(opened).toEqual(['https://www.wildlifeuniverse.org/']);
    more = [];
    press('https://www.wildlifeuniverse.org/');
    expect(opened).toHaveLength(1);
  });
  it('blocks every navigation and every webview', () => {
    const { c } = setup();
    expect(prevented(c, 'will-navigate', 'https://mayobebros.com/')).toBe(true);
    expect(prevented(c, 'will-navigate', 'file:///x')).toBe(true);
    expect(prevented(c, 'will-attach-webview', {}, {})).toBe(true);
  });
  it('blocks frame navigation except same-document moves', () => {
    const { c } = setup();
    const frameNav = (isSameDocument: boolean) => {
      let p = false;
      c.emit('will-frame-navigate', { url: 'https://example.com/', isSameDocument, isMainFrame: false, preventDefault: () => { p = true; } });
      return p;
    };
    expect(frameNav(false)).toBe(true);
    expect(frameNav(true)).toBe(false);
  });
  it('always denies new windows', () => {
    const { c, opened } = setup();
    expect(c.handlers.open({ url: 'https://mayobebros.com/' })).toEqual({ action: 'deny' });
    expect(opened).toEqual([]); // no gesture yet
  });
  it('opens an allowed host after a click, once', () => {
    const { c, opened } = setup();
    c.emit('input-event', {}, { type: 'mouseUp' });
    expect(c.handlers.open({ url: 'https://mayobebros.com/a' })).toEqual({ action: 'deny' });
    c.handlers.open({ url: 'https://mayobebros.com/b' });
    expect(opened).toEqual(['https://mayobebros.com/a']);
  });
  it('never opens another host, userinfo or http, even after a click', () => {
    const { c, opened } = setup();
    for (const u of ['https://example.com/', 'https://user@mayobebros.com/', 'http://mayobebros.com/']) {
      c.emit('input-event', {}, { type: 'mouseUp' });
      c.handlers.open({ url: u });
    }
    expect(opened).toEqual([]);
  });
  it('counts Enter as a gesture but no other key', () => {
    const { c, opened } = setup();
    c.emit('input-event', {}, { type: 'keyUp', keyCode: 'a' });
    c.handlers.open({ url: 'https://mayobebros.com/x' });
    expect(opened).toEqual([]);
    c.emit('input-event', {}, { type: 'keyUp', keyCode: 'Enter' });
    c.handlers.open({ url: 'https://mayobebros.com/y' });
    expect(opened).toEqual(['https://mayobebros.com/y']);
  });
  it('denies every permission and every device', () => {
    const { c } = setup();
    let answer: boolean | undefined;
    c.handlers.req({}, 'media', (ok: boolean) => { answer = ok; });
    expect(answer).toBe(false);
    expect(c.handlers.check({}, 'notifications')).toBe(false);
    expect(c.handlers.device({ deviceType: 'usb' })).toBe(false);
  });
});


describe('cancelSignInWith', () => {
  it('a reload, a crashed renderer or a closed window gives up a sign-in waiting for its codes', async () => {
    const { cancelSignInWith } = await import('../src/main/window');
    let n = 0;
    const contents = new EventEmitter();
    const win = Object.assign(new EventEmitter(), { webContents: contents });
    cancelSignInWith(win as never, () => { n++; });
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(n).toBe(1);
    // an in-page change or a sub frame is not a reload
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(n).toBe(1);
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(n).toBe(2);
    win.emit('closed');
    expect(n).toBe(3);
  });
});
