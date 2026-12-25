import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, statSync, chmodSync, symlinkSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { registerIpc, senderCheck, pickPhotoFile, MAX_PHOTO_PICK, saveTextFile, imageSize, textFileName } from '../src/main/ipc';
import { CHANNELS } from '../src/shared/ipc';

const RENDERER = join(tmpdir(), 'out', 'renderer', 'index.html');

function frame(url: string, parent: unknown = null) {
  return { url, parent };
}

describe('senderCheck', () => {
  const built = senderCheck({ rendererFile: RENDERER, devUrl: null });
  const dev = senderCheck({ rendererFile: RENDERER, devUrl: 'http://localhost:5173/' });
  const own = pathToFileURL(RENDERER).href;
  it('accepts only the app’s own top frame', () => {
    expect(built({ senderFrame: frame(own) })).toBe(true);
    expect(built({ senderFrame: frame(own + '#/team') })).toBe(true);
    expect(dev({ senderFrame: frame('http://localhost:5173/') })).toBe(true);
  });
  it('rejects foreign frames, sub frames and missing frames', () => {
    expect(built({ senderFrame: frame('https://evil.example/') })).toBe(false);
    expect(built({ senderFrame: frame(pathToFileURL('/tmp/other.html').href) })).toBe(false);
    expect(built({ senderFrame: frame(own, frame(own)) })).toBe(false);
    expect(built({ senderFrame: null })).toBe(false);
    expect(built({})).toBe(false);
    expect(dev({ senderFrame: frame('http://localhost:5174/') })).toBe(false);
    expect(dev({ senderFrame: frame(own) })).toBe(false);
  });
});

describe('registerIpc', () => {
  type H = (e: any, ...a: unknown[]) => unknown;
  const handlers = new Map<string, H>();
  const syncs = new Map<string, (e: any) => void>();
  const ipcMain = { handle: (ch: string, fn: H) => void handlers.set(ch, fn), on: (ch: string, fn: (e: any) => void) => void syncs.set(ch, fn) };
  const api = {
    call: vi.fn(async () => ({ ok: true as const, data: 1 })),
    login: vi.fn(async () => ({ ok: true as const, data: {} })),
    acceptInvite: vi.fn(async () => ({ ok: true as const, data: {} })),
    createPassword: vi.fn(async () => ({ ok: true as const, data: { username: null } })),
    submitCodes: vi.fn(async () => ({ ok: true as const, data: {} })),
    resendCode: vi.fn(async () => ({ ok: true as const, data: {} })),
    cancelSignIn: vi.fn(() => undefined),
    unlock: vi.fn(async () => ({ ok: true as const, data: null })),
    changePassword: vi.fn(async () => ({ ok: true as const, data: null })),
    passkey: vi.fn(async () => ({ ok: true as const, data: { available: false } })),
    state: vi.fn(() => ({ signedIn: false, locked: false, canRemember: true })),
  };
  const pickPhoto = vi.fn(async () => null);
  const saveText = vi.fn(async () => ({ saved: true }));
  const copyText = vi.fn(() => undefined);
  const shareLink = vi.fn(async () => true);
  const openPreview = vi.fn(async () => true);
  const setThemePref = vi.fn(() => undefined);
  const themeNow = vi.fn((): 'light' | 'dark' | 'system' | null => 'dark');
  const update = vi.fn(async (op: string) => ({ current: '0.2.1', lastChecked: null, state: 'idle' as const, op }));
  const own = { senderFrame: frame('app://own') };
  const foreign = { senderFrame: frame('https://evil.example/') };

  beforeEach(() => {
    handlers.clear();
    syncs.clear();
    vi.clearAllMocks();
    registerIpc({ ipcMain, api, pickPhoto, saveText, copyText, shareLink, openPreview, setThemePref, themeNow, update: update as never, isTrusted: (e) => (e as typeof own).senderFrame?.url === 'app://own' });
  });

  it('registers exactly the agreed channels, all with the fixed prefix', () => {
    expect([...handlers.keys(), ...syncs.keys()].sort()).toEqual(Object.values(CHANNELS).sort());
    expect([...syncs.keys()]).toEqual([CHANNELS.themeNow]);
    for (const ch of handlers.keys()) expect(ch.startsWith('cms:')).toBe(true);
  });

  it("the sync theme question answers main's current choice to the app's own frame, and null to a stranger", () => {
    const fn = syncs.get(CHANNELS.themeNow)!;
    const mine: any = { ...own, returnValue: undefined };
    fn(mine);
    expect(mine.returnValue).toBe('dark');
    themeNow.mockReturnValueOnce(null);
    const again: any = { ...own, returnValue: undefined };
    fn(again);
    expect(again.returnValue).toBeNull();
    const stranger: any = { ...foreign, returnValue: undefined };
    fn(stranger);
    expect(stranger.returnValue).toBeNull();
    expect(themeNow).toHaveBeenCalledTimes(2);
  });

  it('a foreign frame is rejected and nothing runs', async () => {
    for (const [ch, fn] of handlers) {
      await expect(Promise.resolve().then(() => fn(foreign, 'me.get')), ch).rejects.toThrow();
    }
    expect(api.call).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(api.state).not.toHaveBeenCalled();
    expect(pickPhoto).not.toHaveBeenCalled();
    expect(saveText).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
    expect(shareLink).not.toHaveBeenCalled();
    expect(setThemePref).not.toHaveBeenCalled();
  });

  it('update takes exactly one of the five operations, from the app\'s own frame only', async () => {
    for (const op of ['state', 'check', 'download', 'install', 'later']) expect(await handlers.get(CHANNELS.update)!(own, op)).toMatchObject({ op });
    expect(update.mock.calls.map((c) => c[0])).toEqual(['state', 'check', 'download', 'install', 'later']);
    for (const bad of [['restart'], ['Check'], [''], [1], [null], [], ['check', 'install'], [{ op: 'check' }]]) {
      await expect(Promise.resolve().then(() => handlers.get(CHANNELS.update)!(own, ...bad)), JSON.stringify(bad)).rejects.toThrow();
    }
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.update)!(foreign, 'install'))).rejects.toThrow();
    expect(update).toHaveBeenCalledTimes(5);
  });

  it('setThemePref takes exactly one of light, dark or system and answers nothing', async () => {
    for (const p of ['light', 'dark', 'system']) expect(await handlers.get(CHANNELS.setTheme)!(own, p)).toBeUndefined();
    expect(setThemePref.mock.calls).toEqual([['light'], ['dark'], ['system']]);
    for (const bad of [['purple'], ['Dark'], [''], [' light'], [1], [null], [{}], [], ['dark', 'light'], [['dark']]]) {
      await expect(Promise.resolve().then(() => handlers.get(CHANNELS.setTheme)!(own, ...bad)), JSON.stringify(bad)).rejects.toThrow();
    }
    expect(setThemePref).toHaveBeenCalledTimes(3);
  });

  it('copyText takes one string of at most 1000 characters (a share text) and answers nothing', async () => {
    expect(await handlers.get(CHANNELS.copyText)!(own, 'ABCDE23456')).toBeUndefined();
    expect(copyText).toHaveBeenCalledWith('ABCDE23456', false);
    expect(await handlers.get(CHANNELS.copyText)!(own, 'x'.repeat(1000))).toBeUndefined();
    for (const bad of [['x'.repeat(1001)], [42], [], ['a', 'b']]) {
      await expect(Promise.resolve().then(() => handlers.get(CHANNELS.copyText)!(own, ...bad))).rejects.toThrow();
    }
    expect(copyText).toHaveBeenCalledTimes(2);
  });

  it('shareLink takes one of the three ways, a link and a time, and nothing else', async () => {
    const link = 'https://mayobebros.com/get-app/abcdefghjk';
    for (const way of ['whatsapp', 'telegram', 'email']) expect(await handlers.get(CHANNELS.shareLink)!(own, way, link, 2_000_000_000_000)).toBe(true);
    expect(shareLink).toHaveBeenLastCalledWith('email', link, 2_000_000_000_000);
    for (const bad of [['sms', link, 1], ['whatsapp', link], ['whatsapp', 'x'.repeat(301), 1], ['whatsapp', link, 1.5], ['whatsapp', link, -1], ['whatsapp', link, 9e15], ['whatsapp', link, 1, 'text'], [], [{ way: 'email' }]]) {
      await expect(Promise.resolve().then(() => handlers.get(CHANNELS.shareLink)!(own, ...bad)), JSON.stringify(bad)).rejects.toThrow();
    }
    expect(shareLink).toHaveBeenCalledTimes(3);
  });

  it('openPreview takes one address and copyReport one text, from the app\'s own frame only', async () => {
    const link = `https://mayobebros.com/necta-run/p/${'k'.repeat(43)}/post/`;
    expect(await handlers.get(CHANNELS.openPreview)!(own, link)).toBe(true);
    expect(openPreview).toHaveBeenCalledWith(link);
    await handlers.get(CHANNELS.copyReport)!(own, 'x'.repeat(100_000));
    expect(copyText).toHaveBeenCalledTimes(1);
    for (const [ch, bad] of [[CHANNELS.openPreview, []], [CHANNELS.openPreview, ['x'.repeat(501)]], [CHANNELS.openPreview, [link, 1]], [CHANNELS.copyReport, ['']], [CHANNELS.copyReport, ['x'.repeat(100_001)]], [CHANNELS.copyReport, [{}]]] as const) {
      await expect(Promise.resolve().then(() => handlers.get(ch)!(own, ...bad)), `${ch} ${bad.length}`).rejects.toThrow();
    }
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.openPreview)!(foreign, link))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.copyReport)!(foreign, 'a'))).rejects.toThrow();
    expect(openPreview).toHaveBeenCalledTimes(1);
    expect(copyText).toHaveBeenCalledTimes(1);
  });

  it('saveText takes a short name and at most 4 KB of text', async () => {
    expect(await handlers.get(CHANNELS.saveText)!(own, 'codes.txt', 'ABCD-EFGH')).toEqual({ saved: true });
    expect(saveText).toHaveBeenCalledWith(own, 'codes.txt', 'ABCD-EFGH');
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.saveText)!(own, 'x'.repeat(101), 'a'))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.saveText)!(own, 'a.txt', 'é'.repeat(2049)))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.saveText)!(own, 'a.txt', 42))).rejects.toThrow();
    expect(saveText).toHaveBeenCalledTimes(1);
  });

  it('pickPhoto takes no arguments', async () => {
    await handlers.get(CHANNELS.pickPhoto)!(own);
    expect(pickPhoto).toHaveBeenCalledTimes(1);
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.pickPhoto)!(own, '/etc/passwd'))).rejects.toThrow();
  });

  it('passes checked arguments on', async () => {
    await handlers.get(CHANNELS.call)!(own, 'team.patch', { userId: '3' }, { role: 'admin' });
    // no turn given: -1 is passed, which is never the turn, so a call for a website's own address would be refused (api.ts)
    expect(api.call).toHaveBeenCalledWith('team.patch', { userId: '3' }, { role: 'admin' }, -1);
    await handlers.get(CHANNELS.call)!(own, 'posts.list', {}, undefined, 7);
    expect(api.call).toHaveBeenLastCalledWith('posts.list', {}, undefined, 7);
    for (const bad of [-1, 1.5, '7', null, Number.MAX_SAFE_INTEGER + 2]) {
      await expect(Promise.resolve().then(() => handlers.get(CHANNELS.call)!(own, 'posts.list', {}, undefined, bad)), String(bad)).rejects.toThrow();
    }
    await handlers.get(CHANNELS.login)!(own, 'a@b.co', 'pw');
    expect(api.login).toHaveBeenCalledWith('a@b.co', 'pw');
    await handlers.get(CHANNELS.accept)!(own, 'a@b.co', 'ABCDE23456', 'pw');
    expect(api.acceptInvite).toHaveBeenCalledWith('a@b.co', 'ABCDE23456', 'pw');
    await handlers.get(CHANNELS.codes)!(own, { emailOtp: 'K7P3M' });
    expect(api.submitCodes).toHaveBeenCalledWith({ emailOtp: 'K7P3M' });
    await handlers.get(CHANNELS.resend)!(own);
    expect(api.resendCode).toHaveBeenCalledTimes(1);
    await handlers.get(CHANNELS.cancelSignIn)!(own);
    expect(api.cancelSignIn).toHaveBeenCalledTimes(1);
    await handlers.get(CHANNELS.password)!(own, 'old password', 'new password!!', undefined, 'ABCD-EFGH-JKMNP');
    expect(api.changePassword).toHaveBeenCalledWith('old password', 'new password!!', undefined, 'ABCD-EFGH-JKMNP');
    await handlers.get(CHANNELS.createPassword)!(own, 'ann.writer', 'Ab3!Ab3&Ab3k', 'TesT.Pass123');
    expect(api.createPassword).toHaveBeenCalledWith('ann.writer', 'Ab3!Ab3&Ab3k', 'TesT.Pass123');
  });

  it('create-password: a stranger is refused and wrong shapes throw before main sees them', async () => {
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.createPassword)!(foreign, 'a', 'b', 'c'))).rejects.toThrow('forbidden');
    for (const bad of [[], ['a', 'b'], ['a', 'b', 'c', 'd'], ['a'.repeat(255), 'b', 'c'], ['a', 'b'.repeat(65), 'c'], ['a', 'b', 'c'.repeat(1025)], ['a', 1, 'c'], ['a', 'b', { x: 1 }]]) {
      await expect(Promise.resolve().then(() => handlers.get(CHANNELS.createPassword)!(own, ...bad))).rejects.toThrow('bad_arguments');
    }
    expect(api.createPassword).not.toHaveBeenCalled();
  });

  it('unlock takes the password and, when the app does not know the account, the email', async () => {
    await handlers.get(CHANNELS.unlock)!(own, 'pw');
    expect(api.unlock).toHaveBeenLastCalledWith('pw', undefined);
    await handlers.get(CHANNELS.unlock)!(own, 'pw', 'a@b.co');
    expect(api.unlock).toHaveBeenLastCalledWith('pw', 'a@b.co');
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.unlock)!(own, 'pw', 'x'.repeat(255)))).rejects.toThrow();
  });

  it('state answers only the three flags', async () => {
    expect(await handlers.get(CHANNELS.state)!(own)).toEqual({ signedIn: false, locked: false, canRemember: true });
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.state)!(own, 'extra'))).rejects.toThrow();
  });

  it('the OTP step takes only short OTP strings, and resend and cancel take nothing', async () => {
    const codes = handlers.get(CHANNELS.codes)!;
    for (const bad of [[], ['K7P3M'], [{ emailOtp: 42 }], [{ emailOtp: 'x'.repeat(17) }], [{ backup: 'x'.repeat(33) }], [{ emailCode: 'K7P3M' }], [{ recovery: 'ABCD' }], [{ key: 'K' }], [{}, 'extra']]) {
      await expect(Promise.resolve().then(() => codes(own, ...bad))).rejects.toThrow();
    }
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.resend)!(own, 'x'))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.cancelSignIn)!(own, 'x'))).rejects.toThrow();
    // a login with OTP arguments is refused: OTPs go only through the OTP step
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.login)!(own, 'a@b.co', 'pw', '123456'))).rejects.toThrow();
    expect(api.submitCodes).not.toHaveBeenCalled();
    expect(api.resendCode).not.toHaveBeenCalled();
    expect(api.cancelSignIn).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
  });

  it('cancel answers nothing back', async () => {
    expect(await handlers.get(CHANNELS.cancelSignIn)!(own)).toBeUndefined();
  });

  it('refuses arguments of the wrong type', async () => {
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.call)!(own, 42))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.login)!(own, 'a@b.co', { toString: 1 }))).rejects.toThrow();
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.unlock)!(own, 'x'.repeat(5000)))).rejects.toThrow();
    expect(api.call).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(api.unlock).not.toHaveBeenCalled();
  });
});

describe('pickPhotoFile', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'photo-'));
  const png = pngHead(640, 480);
  const jpg = jpegHead(640, 480);
  const webp = webpVp8x(640, 480);
  const dialog = (paths: string[], canceled = false) => ({ showOpenDialog: vi.fn(async () => ({ canceled, filePaths: paths })) });

  it('reads JPEG, PNG and WebP with their type, and offers only those', async () => {
    for (const [name, bytes, type] of [['a.png', png, 'image/png'], ['b.JPG', jpg, 'image/jpeg'], ['c.webp', webp, 'image/webp']] as const) {
      const f = join(dir, name);
      writeFileSync(f, bytes);
      const d = dialog([f]);
      expect(await pickPhotoFile(d, undefined)).toEqual({ name, type, bytes: new Uint8Array(bytes) });
      const opts = (d.showOpenDialog.mock.calls[0] as unknown[]).at(-1) as { filters: { extensions: string[] }[] };
      expect(opts.filters).toEqual([{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]);
    }
  });
  it('refuses files over 10 MB, wrong contents and other extensions', async () => {
    expect(MAX_PHOTO_PICK).toBe(10 * 1024 * 1024);
    const big = join(dir, 'big.png');
    writeFileSync(big, Buffer.concat([png, Buffer.alloc(MAX_PHOTO_PICK)]));
    expect(await pickPhotoFile(dialog([big]), undefined)).toEqual({ error: 'too_big' });
    const fake = join(dir, 'fake.jpg');
    writeFileSync(fake, png);
    expect(await pickPhotoFile(dialog([fake]), undefined)).toEqual({ error: 'not_image' });
    const gif = join(dir, 'a.gif');
    writeFileSync(gif, png);
    expect(await pickPhotoFile(dialog([gif]), undefined)).toEqual({ error: 'not_image' });
    expect(await pickPhotoFile(dialog([], true), undefined)).toBeNull();
  });
});

describe('saveTextFile', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'save-'));
  const dialog = (path: string | undefined, canceled = false) => ({ showSaveDialog: vi.fn(async () => ({ canceled, filePath: path })) });

  it.skipIf(process.platform === 'win32')('suggests the name, offers .txt and writes the file readable by the owner only', async () => {
    const f = join(dir, 'codes.txt');
    const d = dialog(f);
    expect(await saveTextFile(d, undefined, 'mayobe-backup-otps.txt', 'AAAA-BBBB\n')).toEqual({ saved: true });
    expect(readFileSync(f, 'utf8')).toBe('AAAA-BBBB\n');
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const opts = (d.showSaveDialog.mock.calls[0] as unknown[]).at(-1) as { defaultPath: string; filters: unknown };
    expect(opts.defaultPath).toBe('mayobe-backup-otps.txt');
    expect(opts.filters).toEqual([{ name: 'Text files', extensions: ['txt'] }]);
  });
  it.skipIf(process.platform === 'win32')('an existing wider file is narrowed to 0600; a path name is reduced to its file name', async () => {
    const f = join(dir, 'old.txt');
    writeFileSync(f, 'old');
    chmodSync(f, 0o644);
    const d = dialog(f);
    expect(await saveTextFile(d, undefined, '../../etc/passwd', 'new')).toEqual({ saved: true });
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const opts = (d.showSaveDialog.mock.calls[0] as unknown[]).at(-1) as { defaultPath: string };
    expect(opts.defaultPath).toBe('passwd.txt');
  });
  it.skipIf(process.platform === 'win32')('writes a temporary file and renames it over the target: no leftovers, a link at the target is replaced, not followed', async () => {
    const sub = mkdtempSync(join(dir, 'tmp-'));
    const other = join(sub, 'other.txt');
    writeFileSync(other, 'keep me');
    const f = join(sub, 'codes.txt');
    symlinkSync(other, f);
    expect(await saveTextFile(dialog(f), undefined, 'codes.txt', 'NEW-CODES\n')).toEqual({ saved: true });
    expect(readFileSync(other, 'utf8')).toBe('keep me');
    expect(lstatSync(f).isSymbolicLink()).toBe(false);
    expect(readFileSync(f, 'utf8')).toBe('NEW-CODES\n');
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readdirSync(sub).sort()).toEqual(['codes.txt', 'other.txt']);
  });
  it('a failed write leaves the existing file as it was and no temporary file', async () => {
    const sub = mkdtempSync(join(dir, 'fail-'));
    const f = join(sub, 'codes.txt');
    writeFileSync(f, 'OLD');
    // the write is made to fail (a full disk, say)
    await expect(saveTextFile(dialog(f), undefined, 'codes.txt', 'x', { write: async () => { throw new Error('disk full'); } })).rejects.toThrow('disk full');
    expect(readFileSync(f, 'utf8')).toBe('OLD');
    expect(readdirSync(sub)).toEqual(['codes.txt']);
  });
  it('adds .txt to a name without one', () => {
    expect(textFileName('codes')).toBe('codes.txt');
    expect(textFileName('')).toBe('mayobe-backup-otps.txt');
  });
  it('cancel saves nothing', async () => {
    expect(await saveTextFile(dialog(undefined, true), undefined, '', 'x')).toEqual({ saved: false });
  });
});

// Picture headers for the size check.
function pngHead(w: number, h: number): Buffer {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dims = Buffer.alloc(13);
  dims.writeUInt32BE(w, 0);
  dims.writeUInt32BE(h, 4);
  dims[8] = 8;
  dims[9] = 2;
  return Buffer.concat([head, dims, Buffer.alloc(4), Buffer.alloc(20)]);
}
function jpegHead(w: number, h: number, sof = 0xc0): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sofSeg = Buffer.from([0xff, sof, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, Buffer.from([0xff, 0xfe, 0x00, 0x04, 0x41, 0x42]), sofSeg, Buffer.from([0xff, 0xda]), Buffer.alloc(16)]);
}
function webpVp8x(w: number, h: number): Buffer {
  const chunk = Buffer.alloc(18);
  chunk.write('VP8X', 0);
  chunk.writeUInt32LE(10, 4);
  chunk.writeUIntLE(w - 1, 12, 3);
  chunk.writeUIntLE(h - 1, 15, 3);
  const body = Buffer.concat([Buffer.from('WEBP'), chunk]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
function webpVp8l(w: number, h: number): Buffer {
  const chunk = Buffer.alloc(13);
  chunk.write('VP8L', 0);
  chunk.writeUInt32LE(5, 4);
  chunk[8] = 0x2f;
  const bits = (w - 1) | ((h - 1) << 14);
  chunk.writeUInt32LE(bits >>> 0, 9);
  const body = Buffer.concat([Buffer.from('WEBP'), chunk]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
function webpVp8(w: number, h: number): Buffer {
  const chunk = Buffer.alloc(18);
  chunk.write('VP8 ', 0);
  chunk.writeUInt32LE(10, 4);
  chunk[8] = 0x10; chunk[9] = 0x02; chunk[10] = 0x00; // a key frame
  chunk[11] = 0x9d; chunk[12] = 0x01; chunk[13] = 0x2a;
  chunk.writeUInt16LE(w, 14);
  chunk.writeUInt16LE(h, 16);
  const body = Buffer.concat([Buffer.from('WEBP'), chunk]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

describe('imageSize (picture bombs are refused before decoding)', () => {
  it('reads the size from PNG, JPEG (baseline, extended, progressive) and WebP (VP8, VP8L, VP8X) headers', () => {
    expect(imageSize(new Uint8Array(pngHead(640, 480)), 'image/png')).toEqual({ width: 640, height: 480 });
    for (const sof of [0xc0, 0xc1, 0xc2]) expect(imageSize(new Uint8Array(jpegHead(1200, 800, sof)), 'image/jpeg')).toEqual({ width: 1200, height: 800 });
    expect(imageSize(new Uint8Array(webpVp8x(3000, 2000)), 'image/webp')).toEqual({ width: 3000, height: 2000 });
    expect(imageSize(new Uint8Array(webpVp8l(500, 400)), 'image/webp')).toEqual({ width: 500, height: 400 });
    expect(imageSize(new Uint8Array(webpVp8(320, 240)), 'image/webp')).toEqual({ width: 320, height: 240 });
  });
  it('gives null for a header it cannot read', () => {
    expect(imageSize(new Uint8Array(pngHead(1, 1).subarray(0, 20)), 'image/png')).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]), 'image/jpeg')).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff]), 'image/jpeg')).toBeNull(); // a segment length below 2
    expect(imageSize(new Uint8Array(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPJUNK'), Buffer.alloc(10)])), 'image/webp')).toBeNull();
  });
  it('pickPhotoFile refuses a picture claiming 30000 x 30000, over 40 megapixels, or with an unreadable header', async () => {
    const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'bomb-'));
    const dlg = (p: string) => ({ showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [p] })) });
    const cases: [string, Buffer, unknown][] = [
      ['bomb.png', pngHead(30000, 30000), { error: 'too_large_px' }],
      ['wide.png', pngHead(8001, 100), { error: 'too_large_px' }],
      ['many.jpg', jpegHead(7000, 7000), { error: 'too_large_px' }], // 49 MP, each side under 8000
      ['big.webp', webpVp8x(16000, 1000), { error: 'too_large_px' }],
      ['broken.png', pngHead(1, 1).subarray(0, 20), { error: 'not_image' }],
    ];
    for (const [name, bytes, want] of cases) {
      const f = join(dir, name);
      writeFileSync(f, bytes);
      expect(await pickPhotoFile(dlg(f), undefined), name).toEqual(want);
    }
    const ok = join(dir, 'ok.png');
    writeFileSync(ok, pngHead(6000, 6000)); // 36 MP: allowed
    expect(await pickPhotoFile(dlg(ok), undefined)).toMatchObject({ type: 'image/png' });
  });
});
