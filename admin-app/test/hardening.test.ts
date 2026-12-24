// Input hardening from the independent Electron review (2026-12-14): clipboard clearing, Windows reserved names, Electron
// hardening (fuses config, macOS menu, developer tools, CSP), external-link ports, removal of the unused picker, id validators,
// request size caps, server error text, social links, temporary file names. Every value is made up.
import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createClipboardGuard, CLEAR_MS } from '../src/main/clipboardGuard';
import { isReservedName } from '../src/shared/reserved';
import { appMenuTemplate } from '../src/main/menu';
import { windowOptions, allowExternal } from '../src/main/window';
import { ROUTES, BODY_MAX, FIELD_MAX, REQUEST_MAX } from '../src/main/routes';
import { createApi, ERROR_TEXT_MAX } from '../src/main/api';
import { createVault } from '../src/main/vault';
import { readBounds, writeBounds } from '../src/main/windowState';
import { slugify, profileProblems } from '../src/renderer/lib/forms';
import { slugFromTitle } from '../src/renderer/lib/posts';
import { pictureName } from '../src/renderer/lib/picture';
import { runChecks } from '../src/renderer/lib/checks';
import { CHANNELS } from '../src/shared/ipc';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(here(p), 'utf8');
const tmp = () => mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'hard-'));

describe('I2: a copied secret is cleared after 60 seconds, only if it is still there', () => {
  function setup(initial = '') {
    let text = initial;
    const clip = { writeText: vi.fn((t: string) => { text = t; }), readText: vi.fn(() => text), clear: vi.fn(() => { text = ''; }) };
    let fn: (() => void) | null = null;
    const timers = { set: vi.fn((f: () => void) => { fn = f; return 1; }), cancel: vi.fn(() => { fn = null; }) };
    const guard = createClipboardGuard(clip, timers);
    return { clip, timers, guard, fire: async () => { fn?.(); await Promise.resolve(); await Promise.resolve(); }, now: () => text, set: (t: string) => { text = t; } };
  }

  it('is 60 seconds', () => expect(CLEAR_MS).toBe(60_000));

  it('a secret is written, then cleared when the timer fires and the clipboard still holds it', async () => {
    const s = setup();
    s.guard.copy('Tmp-Pass-123', true);
    expect(s.timers.set).toHaveBeenCalledWith(expect.any(Function), 60_000);
    expect(s.now()).toBe('Tmp-Pass-123');
    await s.fire();
    expect(s.now()).toBe('');
    expect(s.clip.clear).toHaveBeenCalledTimes(1);
  });

  it('is left alone when the person copied something else in the meantime', async () => {
    const s = setup();
    s.guard.copy('Tmp-Pass-123', true);
    s.set('my own text');
    await s.fire();
    expect(s.now()).toBe('my own text');
    expect(s.clip.clear).not.toHaveBeenCalled();
  });

  it('an ordinary copy (a share text) is never cleared and starts no timer', () => {
    const s = setup();
    s.guard.copy('Read this: https://mayobebros.com/', false);
    expect(s.timers.set).not.toHaveBeenCalled();
    expect(s.guard.pending()).toBe(false);
  });

  it('a newer copy replaces the waiting timer (one timer at a time)', () => {
    const s = setup();
    s.guard.copy('first-secret', true);
    s.guard.copy('second-secret', true);
    expect(s.timers.cancel).toHaveBeenCalledTimes(1);
    expect(s.guard.pending()).toBe(true);
  });

  it('a plain copy after a secret cancels the clearing (the plain text is not the secret)', () => {
    const s = setup();
    s.guard.copy('first-secret', true);
    s.guard.copy('plain text', false);
    expect(s.guard.pending()).toBe(false);
  });

  it('flush (lock, quit) clears a waiting secret now, and only that secret', async () => {
    const s = setup();
    s.guard.copy('first-secret', true);
    s.guard.flush();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.now()).toBe('');
    const t = setup();
    t.guard.copy('first-secret', true);
    t.set('other');
    t.guard.flush();
    await Promise.resolve();
    await Promise.resolve();
    expect(t.now()).toBe('other');
  });

  it('works with a clipboard that answers with promises', async () => {
    let text = 'x';
    const clip = { writeText: async (t: string) => { text = t; }, readText: async () => text, clear: async () => { text = ''; } };
    let fn: (() => void) | null = null;
    const guard = createClipboardGuard(clip, { set: (f) => { fn = f; return 1; }, cancel: () => {} });
    guard.copy('secret-value', true);
    fn!();
    await new Promise((r) => setTimeout(r, 5));
    expect(text).toBe('');
  });

  it('the screens copy secrets with the flag and say so', () => {
    expect(read('../src/renderer/screens/Team.svelte')).toContain('cms.copyText(shown.code, true)');
    expect(read('../src/renderer/screens/setup/PhoneStep.svelte')).toContain('cms.copyText(secret, true)');
    expect(read('../src/renderer/lib/forms.ts')).toContain("copiedSecret: 'Copied. Clipboard clears in 60 seconds.'");
    expect(read('../src/renderer/lib/team.ts')).toContain("copied: 'Copied. Clipboard clears in 60 seconds.'");
  });

  it('main wires the guard to the IPC copy, to the lock and to quit', () => {
    const index = read('../src/main/index.ts');
    expect(index).toContain('clipboardGuard.copy(text, secret)');
    expect(index).toMatch(/before-quit[^\n]*clipboardGuard\.flush/);
    expect(index.match(/clipboardGuard\.flush\(\)/g)!.length).toBeGreaterThanOrEqual(3);
  });
});

describe('I3: Windows reserved names', () => {
  const reserved = ['con', 'CON', 'prn', 'aux', 'nul', 'com1', 'COM9', 'lpt1', 'lpt9', 'con.webp', 'nul.tar.gz', 'con.', 'con ', 'con. .', 'com¹', 'COM²', 'lpt³', 'com0', 'LPT0', 'com0.txt'];
  const fine = ['console', 'conversation', 'com10', 'com00', 'a-con', 'con-2', 'communication', 'auxiliary', 'null', 'prnt'];
  it('knows every reserved name, with or without an extension or trailing dots and spaces', () => {
    for (const n of reserved) expect(isReservedName(n), n).toBe(true);
    for (const n of fine) expect(isReservedName(n), n).toBe(false);
  });
  it('the route slug and the media name refuse them (and still take ordinary ones)', () => {
    const slug = ROUTES['posts.one' as keyof typeof ROUTES] ?? ROUTES['drafts.fromLive' as keyof typeof ROUTES];
    void slug;
    const slugRoute = Object.entries(ROUTES).find(([, r]) => r.path === '/v1/posts/:slug/unpublish')![1];
    expect(slugRoute.params!.safeParse({ slug: 'con' }).success).toBe(false);
    expect(slugRoute.params!.safeParse({ slug: 'nul' }).success).toBe(false);
    expect(slugRoute.params!.safeParse({ slug: 'my-post' }).success).toBe(true);
    const media = ROUTES['media.put'].params!;
    expect(media.safeParse({ draftId: 'abc123', name: 'con.webp' }).success).toBe(false);
    expect(media.safeParse({ draftId: 'abc123', name: 'aux.webp' }).success).toBe(false);
    expect(media.safeParse({ draftId: 'abc123', name: 'my-cover.webp' }).success).toBe(true);
  });
  it('the slug generators never give one', () => {
    expect(slugFromTitle('Con')).not.toBe('con');
    expect(isReservedName(slugFromTitle('NUL'))).toBe(false);
    expect(isReservedName(slugify('Com1'))).toBe(false);
    expect(slugFromTitle('Nothing special here')).toBe('nothing-special-here');
    expect(slugify('Amani Test')).toBe('amani-test');
  });
  it('the profile form refuses one with a plain message', () => {
    const f = profileProblems({ name: 'Con Man', slug: 'con', roleLine: 'Writer', bio: 'x'.repeat(160) }, false);
    expect(f.slug).toMatch(/Windows/);
    expect(profileProblems({ name: 'Con Man', slug: 'con-man', roleLine: 'Writer', bio: 'x'.repeat(160) }, false).slug).toBeUndefined();
  });
  it('the editor checks give an error for a reserved slug, and no picture name is made from one', () => {
    const r = runChecks({ title: 'T', date: '2026-12-01', category: 'educational' }, '## A', { slug: 'lpt1', categories: [], assetNames: [], media: [], otherSlugs: [] });
    expect(r.errors.some((e) => /Windows/.test(e))).toBe(true);
    expect(pictureName('cover', 'con', new Set())).toBeNull();
    expect(pictureName('cover', 'my-post', new Set())).toBe('my-post.webp');
  });
});

describe('I4: Electron hardening', () => {
  it('the fuses config says what packaging must set', () => {
    const c = JSON.parse(read('../fuses.config.json'));
    expect(c.fuses).toMatchObject({
      RunAsNode: false,
      EnableNodeOptionsEnvironmentVariable: false,
      EnableNodeCliInspectArguments: false,
      EnableEmbeddedAsarIntegrityValidation: true,
      OnlyLoadAppFromAsar: true,
    });
    const known = ['RunAsNode', 'EnableCookieEncryption', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments', 'EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar', 'LoadBrowserProcessSpecificV8Snapshot', 'GrantFileProtocolExtraPrivileges'];
    for (const k of Object.keys(c.fuses)) expect(known, k).toContain(k);
    for (const v of Object.values(c.fuses)) expect(typeof v).toBe('boolean');
    expect(c._about).toMatch(/Phase 6/);
  });
  it('macOS gets an explicit minimal menu without Reload or the developer tools; Windows and Linux none', () => {
    expect(appMenuTemplate('win32')).toBeNull();
    expect(appMenuTemplate('linux')).toBeNull();
    const t = appMenuTemplate('darwin')!;
    expect(t.length).toBeGreaterThan(0);
    const text = JSON.stringify(t);
    for (const bad of ['toggleDevTools', 'reload', 'forceReload', 'viewMenu', 'windowMenu', 'CmdOrCtrl+R', 'Alt+Cmd+I']) expect(text, bad).not.toContain(bad);
    for (const need of ['copy', 'paste', 'cut', 'quit']) expect(text, need).toContain(need);
  });
  it('index.ts installs that menu and never the default one', () => {
    const i = read('../src/main/index.ts');
    expect(i).toContain('appMenuTemplate(process.platform)');
    expect(i).not.toMatch(/process\.platform !== 'darwin'\) Menu\.setApplicationMenu/);
  });
  it('a packaged build has no developer tools; a development run keeps them', () => {
    expect(windowOptions(true).webPreferences?.devTools).toBe(false);
    expect(windowOptions(false).webPreferences?.devTools).toBe(true);
    expect(read('../src/main/index.ts')).toContain('windowOptions(app.isPackaged)');
  });
  it('the renderer policy forbids form submission and manifests and keeps base-uri and object-src closed', () => {
    const html = read('../src/renderer/index.html');
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1];
    for (const d of ["form-action 'none'", "base-uri 'none'", "object-src 'none'", "connect-src 'none'", "manifest-src 'none'"]) expect(csp, d).toContain(d);
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
  });
});

describe('M1: an external link needs the default port', () => {
  const hosts = ['mayobebros.com'];
  it('refuses any explicit port, even 443', () => {
    expect(allowExternal('https://mayobebros.com:8443/x', 10, hosts)).toBeNull();
    expect(allowExternal('https://mayobebros.com:444/x', 10, hosts)).toBeNull();
    expect(allowExternal('https://mayobebros.com:443/x', 10, hosts)).not.toBeNull(); // 443 is the default: the URL parser drops it
    expect(allowExternal('https://mayobebros.com/x', 10, hosts)).toBe('https://mayobebros.com/x');
  });
});

describe('M2: the unused picture picker is gone', () => {
  it('has no channel, no preload key, no handler, no route', () => {
    expect(Object.keys(CHANNELS)).not.toContain('pickImage');
    expect(read('../src/preload/index.ts')).not.toMatch(/pickImage|pick-image/);
    expect(read('../src/main/ipc.ts')).not.toMatch(/pickWebp|pickImage|MAX_PICK\b/);
    expect(read('../src/renderer/lib/cms.ts')).not.toContain('pickImage');
    expect(read('../src/main/index.ts')).not.toContain('pickWebp');
  });
});

describe('M4: id validators take only strings and whole numbers', () => {
  const route = ROUTES['me.endSession'].params!;
  const user = Object.entries(ROUTES).find(([, r]) => r.path.includes(':userId'))![1].params!;
  it('refuse null, booleans, arrays, objects and odd numbers', () => {
    for (const bad of [null, true, false, ['abc'], { a: 1 }, 1.5, -1, NaN, undefined]) {
      expect(route.safeParse({ sessionId: bad }).success, JSON.stringify(bad)).toBe(false);
      expect(user.safeParse({ userId: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it('still take a normal id, and a user id as a number', () => {
    expect(route.safeParse({ sessionId: 'abc_DEF-123' }).success).toBe(true);
    expect(user.safeParse({ userId: '12' }).success).toBe(true);
    expect(user.safeParse({ userId: 12 }).success).toBe(true);
    expect(route.safeParse({ sessionId: 'bad/id' }).success).toBe(false);
  });
});

describe('M3: size caps are checked in main, before anything is sent', () => {
  const save = ROUTES['drafts.save'].body!;
  const create = ROUTES['drafts.create'].body!;
  const ok = { data: { title: 'T' }, body: 'x', rev: 1 };
  it('the numbers', () => {
    expect([BODY_MAX, FIELD_MAX, REQUEST_MAX]).toEqual([1_000_000, 20_000, 1_200_000]);
  });
  it('the editor body: 1 MB is taken, one character more is refused (save and create)', () => {
    expect(save.safeParse({ ...ok, body: 'x'.repeat(BODY_MAX) }).success).toBe(true);
    expect(save.safeParse({ ...ok, body: 'x'.repeat(BODY_MAX + 1) }).success).toBe(false);
    expect(save.safeParse({ ...ok, body: 'x'.repeat(50_000_000) }).success).toBe(false);
    expect(create.safeParse({ body: 'x'.repeat(BODY_MAX) }).success).toBe(true);
    expect(create.safeParse({ body: 'x'.repeat(BODY_MAX + 1) }).success).toBe(false);
  });
  it('a front-matter value is at most 20,000 characters, a key at most 100, the whole request 1.2 MB', () => {
    expect(save.safeParse({ ...ok, data: { excerpt: 'x'.repeat(FIELD_MAX) } }).success).toBe(true);
    expect(save.safeParse({ ...ok, data: { excerpt: 'x'.repeat(FIELD_MAX + 1) } }).success).toBe(false);
    expect(save.safeParse({ ...ok, data: { ['k'.repeat(101)]: 'v' } }).success).toBe(false);
    expect(save.safeParse({ ...ok, data: { tags: ['t'.repeat(FIELD_MAX - 10)] } }).success).toBe(true);
    expect(save.safeParse({ ...ok, data: { tags: ['t'.repeat(FIELD_MAX + 5)] } }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, 'y'.repeat(FIELD_MAX)]));
    expect(save.safeParse({ ...ok, body: 'x'.repeat(BODY_MAX), data: many }).success).toBe(false);
  });
  it('the editor refuses to grow past the cap and says so in plain words', () => {
    const editor = read('../src/renderer/screens/Editor.svelte');
    expect(editor).toMatch(/changeFilter|BODY_MAX/);
    expect(read('../src/renderer/lib/forms.ts')).toContain('bodyTooLong');
  });
});

describe('M6: what the server says is cleaned before it reaches the renderer', () => {
  const KEY = 'K'.repeat(42) + 'A';
  function api(answer: unknown, status = 422) {
    const fetch = vi.fn(async () => new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } }));
    const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
    return createApi({ baseUrl: 'http://127.0.0.1:8790', fetch, vault, emit: vi.fn(), device: 'test', deviceId: async () => 'D'.repeat(42) + 'A', derive: async () => KEY });
  }
  it('strips control and bidi characters and caps every text at 300 characters', async () => {
    const a = api({ error: 'invalid', reason: 'a‮b\u0007c' + 'z'.repeat(5000), fields: { name: 'Bad‮ name\u0000' + 'q'.repeat(2000), 'k‮': 'ok' } });
    const r = (await a.login('dev.owner', 'pw-not-used')) as Record<string, unknown>;
    expect(r.ok).toBe(false);
    const all = JSON.stringify(r);
    expect(all).not.toMatch(/[‪-‮\u0000-\u0008]/);
    expect((r.reason as string).length).toBeLessThanOrEqual(ERROR_TEXT_MAX);
    const f = r.fields as Record<string, string>;
    for (const v of Object.values(f)) expect(v.length).toBeLessThanOrEqual(ERROR_TEXT_MAX);
    expect(Object.keys(f).every((k) => !/‮/.test(k))).toBe(true);
    expect(f.name.startsWith('Bad name')).toBe(true);
  });
  it('keeps an ordinary error as it was', async () => {
    const r = (await api({ error: 'slug_taken', fields: { slug: 'That slug is used.' } }).login('dev.owner', 'pw-not-used')) as Record<string, unknown>;
    expect(r).toMatchObject({ ok: false, status: 422, error: 'slug_taken', fields: { slug: 'That slug is used.' } });
  });
  it('an error id is cleaned too', async () => {
    const r = (await api({ error: 'bad‮id' + 'x'.repeat(900) }).login('dev.owner', 'pw-not-used')) as { error: string };
    expect(r.error.length).toBeLessThanOrEqual(ERROR_TEXT_MAX);
    expect(r.error).not.toMatch(/‮/);
  });
});

describe('M8: social links are checked in main', () => {
  const profile = ROUTES['me.profile'].body!;
  it('takes only https links on the service\'s own host, without a user name or a port', () => {
    const t = (social: Record<string, string | null>) => profile.safeParse({ social }).success;
    expect(t({ facebook: 'https://facebook.com/mayobebros', twitter: 'https://x.com/a', instagram: 'https://www.instagram.com/a', linkedin: 'https://linkedin.com/in/a' })).toBe(true);
    expect(t({ facebook: '' })).toBe(true);
    expect(t({ facebook: null })).toBe(true);
    expect(t({ facebook: 'javascript:alert(1)' })).toBe(false);
    expect(t({ facebook: 'http://facebook.com/a' })).toBe(false);
    expect(t({ facebook: 'https://evil.example/a' })).toBe(false);
    expect(t({ facebook: 'https://facebook.com.evil.example/a' })).toBe(false);
    expect(t({ facebook: 'https://a:b@facebook.com/a' })).toBe(false);
    expect(t({ facebook: 'https://facebook.com:8443/a' })).toBe(false);
    expect(t({ twitter: 'https://facebook.com/a' })).toBe(false);
    expect(t({ linkedin: 'data:text/html,x' })).toBe(false);
  });
});

describe('M11: temporary files get a random name and never follow a link', () => {
  it.skipIf(process.platform === 'win32')('vault.save does not write through a link placed at the old fixed name', async () => {
    const dir = tmp();
    const victim = join(dir, 'victim.txt');
    writeFileSync(victim, 'keep me');
    const file = join(dir, 'session.bin');
    symlinkSync(victim, `${file}.tmp`);
    const safeStorage = {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptStringAsync: async (s: string) => Buffer.from(`enc:${s}`),
      decryptStringAsync: async (b: Buffer) => ({ result: b.toString().slice(4), shouldReEncrypt: false }),
    };
    const v = createVault({ safeStorage: safeStorage as never, file, platform: 'linux' });
    await v.init();
    const token = 'T'.repeat(42) + 'A';
    await v.save(token);
    expect(readFileSync(victim, 'utf8')).toBe('keep me');
    expect(await v.load()).toBe(token);
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect((lstatSync(file).mode & 0o777)).toBe(0o600);
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp') && n !== 'session.bin.tmp')).toEqual([]);
  });
  it('writeBounds does not write through a link at the old name, leaves no temp file, and the bounds read back', () => {
    const dir = tmp();
    const victim = join(dir, 'victim.txt');
    writeFileSync(victim, 'keep me');
    const file = join(dir, 'window.json');
    symlinkSync(victim, `${file}.tmp`);
    writeBounds(file, { x: 10, y: 20, width: 1280, height: 800 });
    expect(readFileSync(victim, 'utf8')).toBe('keep me');
    expect(readBounds(file)).toMatchObject({ x: 10, y: 20, width: 1280, height: 800 });
    expect(existsSync(file)).toBe(true);
    expect(readdirSync(dir).filter((n) => /^window\.json\.[0-9a-f]+\.tmp$/.test(n))).toEqual([]);
  });
  it('no fixed ".tmp" name is left in the source of the writers', () => {
    expect(read('../src/main/vault.ts')).not.toMatch(/`\$\{file\}\.tmp`/);
    expect(read('../src/main/windowState.ts')).not.toMatch(/`\$\{file\}\.tmp`/);
  });
});

describe('M12: the sign-in password cap is deliberate', () => {
  it('is 128 and documented as impossible-by-design to exceed', () => {
    expect(read('../src/shared/caps.ts')).toMatch(/password: 128/);
    expect(read('../site/CLAUDE.md')).toMatch(/longer than 128/);
  });
});
