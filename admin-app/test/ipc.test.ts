import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, statSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { registerIpc, senderCheck, pickWebp, MAX_PICK, pickPhotoFile, MAX_PHOTO_PICK, saveTextFile } from '../src/main/ipc';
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
  const ipcMain = { handle: (ch: string, fn: H) => void handlers.set(ch, fn) };
  const api = {
    call: vi.fn(async () => ({ ok: true as const, data: 1 })),
    login: vi.fn(async () => ({ ok: true as const, data: {} })),
    acceptInvite: vi.fn(async () => ({ ok: true as const, data: {} })),
    unlock: vi.fn(async () => ({ ok: true as const, data: null })),
    changePassword: vi.fn(async () => ({ ok: true as const, data: null })),
    state: vi.fn(() => ({ signedIn: false, locked: false, canRemember: true })),
  };
  const pickImage = vi.fn(async () => null);
  const pickPhoto = vi.fn(async () => null);
  const saveText = vi.fn(async () => ({ saved: true }));
  const own = { senderFrame: frame('app://own') };
  const foreign = { senderFrame: frame('https://evil.example/') };

  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    registerIpc({ ipcMain, api, pickImage, pickPhoto, saveText, isTrusted: (e) => (e as typeof own).senderFrame?.url === 'app://own' });
  });

  it('registers exactly the agreed channels, all with the fixed prefix', () => {
    expect([...handlers.keys()].sort()).toEqual(Object.values(CHANNELS).sort());
    for (const ch of handlers.keys()) expect(ch.startsWith('cms:')).toBe(true);
  });

  it('a foreign frame is rejected and nothing runs', async () => {
    for (const [ch, fn] of handlers) {
      await expect(Promise.resolve().then(() => fn(foreign, 'me.get')), ch).rejects.toThrow();
    }
    expect(api.call).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(api.state).not.toHaveBeenCalled();
    expect(pickImage).not.toHaveBeenCalled();
    expect(pickPhoto).not.toHaveBeenCalled();
    expect(saveText).not.toHaveBeenCalled();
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
    expect(api.call).toHaveBeenCalledWith('team.patch', { userId: '3' }, { role: 'admin' });
    await handlers.get(CHANNELS.login)!(own, 'a@b.co', 'pw', '123456', undefined);
    expect(api.login).toHaveBeenCalledWith('a@b.co', 'pw', '123456', undefined);
    await handlers.get(CHANNELS.password)!(own, 'old password', 'new password!!', undefined, 'ABCD-EFGH');
    expect(api.changePassword).toHaveBeenCalledWith('old password', 'new password!!', undefined, 'ABCD-EFGH');
  });

  it('state answers only the three flags', async () => {
    expect(await handlers.get(CHANNELS.state)!(own)).toEqual({ signedIn: false, locked: false, canRemember: true });
    await expect(Promise.resolve().then(() => handlers.get(CHANNELS.state)!(own, 'extra'))).rejects.toThrow();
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

describe('pickWebp', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'pick-'));
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(20)]);
  const dialog = (paths: string[], canceled = false) => ({ showOpenDialog: vi.fn(async () => ({ canceled, filePaths: paths })) });

  it('reads a small WebP and offers only .webp files', async () => {
    const f = join(dir, 'cover.webp');
    writeFileSync(f, webp);
    const d = dialog([f]);
    const r = await pickWebp(d, undefined);
    expect(r).toEqual({ name: 'cover.webp', bytes: new Uint8Array(webp) });
    expect(r && 'bytes' in r && r.bytes).toBeInstanceOf(Uint8Array);
    const opts = (d.showOpenDialog.mock.calls[0] as unknown[]).at(-1) as { filters: { extensions: string[] }[] };
    expect(opts.filters).toEqual([{ name: 'WebP pictures', extensions: ['webp'] }]);
  });
  it('returns null when cancelled', async () => {
    expect(await pickWebp(dialog([], true), undefined)).toBeNull();
  });
  it('refuses big files and files that are not WebP', async () => {
    const big = join(dir, 'big.webp');
    writeFileSync(big, Buffer.concat([webp, Buffer.alloc(MAX_PICK)]));
    expect(await pickWebp(dialog([big]), undefined)).toEqual({ error: 'too_big' });
    const png = join(dir, 'fake.webp');
    writeFileSync(png, Buffer.from('\x89PNG\r\n\x1a\n0000000000000000'));
    expect(await pickWebp(dialog([png]), undefined)).toEqual({ error: 'not_webp' });
    const other = join(dir, 'a.png');
    writeFileSync(other, webp);
    expect(await pickWebp(dialog([other]), undefined)).toEqual({ error: 'not_webp' });
  });
});

describe('pickPhotoFile', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'photo-'));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(20)]);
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

  it('suggests the name, offers .txt and writes the file readable by the owner only', async () => {
    const f = join(dir, 'codes.txt');
    const d = dialog(f);
    expect(await saveTextFile(d, undefined, 'mayobe-recovery-codes.txt', 'AAAA-BBBB\n')).toEqual({ saved: true });
    expect(readFileSync(f, 'utf8')).toBe('AAAA-BBBB\n');
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const opts = (d.showSaveDialog.mock.calls[0] as unknown[]).at(-1) as { defaultPath: string; filters: unknown };
    expect(opts.defaultPath).toBe('mayobe-recovery-codes.txt');
    expect(opts.filters).toEqual([{ name: 'Text files', extensions: ['txt'] }]);
  });
  it('an existing wider file is narrowed to 0600; a path name is reduced to its file name', async () => {
    const f = join(dir, 'old.txt');
    writeFileSync(f, 'old');
    chmodSync(f, 0o644);
    const d = dialog(f);
    expect(await saveTextFile(d, undefined, '../../etc/passwd', 'new')).toEqual({ saved: true });
    expect(statSync(f).mode & 0o777).toBe(0o600);
    const opts = (d.showSaveDialog.mock.calls[0] as unknown[]).at(-1) as { defaultPath: string };
    expect(opts.defaultPath).toBe('passwd.txt');
  });
  it('cancel saves nothing', async () => {
    expect(await saveTextFile(dialog(undefined, true), undefined, '', 'x')).toEqual({ saved: false });
  });
});
