import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { windowOptions, hardenApp, allowExternal } from '../src/main/window';

const CSP = "default-src 'self'; img-src 'self' data: https://mayobebros.com; style-src 'self' 'unsafe-inline'; connect-src 'none'; frame-src 'self'; object-src 'none'; base-uri 'none'";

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

describe('allowExternal', () => {
  it('opens only https links right after a click or key press', () => {
    expect(allowExternal('https://mayobebros.com/post/', 100)).toBe(true);
    expect(allowExternal('https://mayobebros.com/post/', 5000)).toBe(false);
    expect(allowExternal('https://mayobebros.com/post/', Infinity)).toBe(false);
    for (const u of ['http://mayobebros.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.c', 'not a url', 'smb://host/share'])
      expect(allowExternal(u, 10), u).toBe(false);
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
    };
    return c;
  }
  function setup() {
    const app = new EventEmitter() as any;
    const opened: string[] = [];
    hardenApp(app, async (u: string) => { opened.push(u); });
    const c = fakeContents();
    app.emit('web-contents-created', {}, c);
    return { c, opened };
  }
  function prevented(c: any, name: string, ...args: unknown[]) {
    let p = false;
    c.emit(name, { preventDefault: () => { p = true; } }, ...args);
    return p;
  }
  it('blocks every navigation and every webview', () => {
    const { c } = setup();
    expect(prevented(c, 'will-navigate', 'https://mayobebros.com/')).toBe(true);
    expect(prevented(c, 'will-navigate', 'file:///x')).toBe(true);
    expect(prevented(c, 'will-attach-webview', {}, {})).toBe(true);
  });
  it('denies new windows, opening https in the browser only after user input', () => {
    const { c, opened } = setup();
    expect(c.handlers.open({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
    expect(opened).toEqual([]);
    c.emit('input-event', {}, { type: 'mouseUp' });
    expect(c.handlers.open({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(c.handlers.open({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
    expect(opened).toEqual(['https://example.com/']);
    // one click opens one link, not a burst
    c.handlers.open({ url: 'https://example.com/again' });
    expect(opened).toEqual(['https://example.com/']);
  });
  it('denies every permission', () => {
    const { c } = setup();
    let answer: boolean | undefined;
    c.handlers.req({}, 'media', (ok: boolean) => { answer = ok; });
    expect(answer).toBe(false);
    expect(c.handlers.check({}, 'notifications')).toBe(false);
  });
});
